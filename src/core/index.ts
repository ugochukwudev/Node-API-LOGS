import { IncomingMessage, ServerResponse } from 'http';
import { Types } from 'mongoose';
import { captureResponseBody, DEFAULT_MAX_BODY_BYTES, runWithCapture } from './capture';
import { createRedactor, RedactOptions } from './redact';
import { LogWriter } from './writer';
import { BodyRule, createBodyPolicy } from './bodies';

export interface CoreOptions {
    redact?: RedactOptions;
    /** Largest request or response body kept per request, in bytes. Default 1 MB. */
    maxBodyBytes?: number;
    /** Per-route rules for what to keep of request and response bodies. */
    bodies?: BodyRule[];
}

const state = {
    writer: new LogWriter({ redactor: createRedactor() }),
    /** `redact` from the app's code */
    codeRedact: {} as RedactOptions,
    /** Fields managed in the dashboard (Settings → Masked fields) */
    dashboardRedact: {} as RedactOptions,
    maxBodyBytes: DEFAULT_MAX_BODY_BYTES,
};

const union = (...lists: (string[] | undefined)[]) => Array.from(new Set(lists.flatMap(l => l || [])));

/** Code and dashboard settings together: what new logs are masked with. */
export const getRedactOptions = (): Required<RedactOptions> => ({
    add: union(state.codeRedact.add, state.dashboardRedact.add),
    remove: union(state.codeRedact.remove, state.dashboardRedact.remove),
});

export const getRedactSources = () => ({ code: state.codeRedact, dashboard: state.dashboardRedact });

const applyRedact = () => {
    state.writer.redactor = createRedactor(getRedactOptions());
};

export const configureCore = ({ redact, maxBodyBytes, bodies }: CoreOptions = {}) => {
    state.codeRedact = redact || {};
    applyRedact();
    state.writer.bodyRule = createBodyPolicy(bodies);
    if (maxBodyBytes) {
        state.maxBodyBytes = maxBodyBytes;
        state.writer.maxBodyBytes = maxBodyBytes;
    }
};

/** Use fields from the dashboard on top of the code settings. */
export const setDashboardRedact = (redact: RedactOptions) => {
    state.dashboardRedact = redact;
    applyRedact();
};

export const getWriter = () => state.writer;

/** What an adapter must read from its framework's request once the response is done. */
export interface RequestInfo {
    method: string;
    url: string;
    ip: string;
    headers: Record<string, unknown>;
    /** Read at the end, after the framework's body parser has run. */
    getBody: () => unknown;
}

/**
 * Framework-independent request tracking. An adapter calls this with the raw
 * Node request/response and runs the rest of its pipeline inside `next`.
 * Saves exactly once, whether the response finished or the client aborted.
 */
export const trackRequest = (res: ServerResponse, info: RequestInfo, next: () => void) => runWithCapture(store => {
    const startTime = Date.now();
    const readBody = captureResponseBody(res, state.maxBodyBytes);

    // Save exactly once, whether the response completed ('finish') or the
    // client aborted / connection dropped ('close' without 'finish').
    let saved = false;
    const save = () => {
        if (saved) return;
        saved = true;
        state.writer.enqueue({
            _id: store.requestLogId,
            method: info.method,
            endpoint: info.url,
            status: res.statusCode,
            responseTime: Date.now() - startTime,
            requestBody: info.getBody() ?? {},
            responseBody: readBody(),
            headers: info.headers,
            ip: info.ip,
            date: new Date(),
            sessionLogs: store.sessionLogs,
            approxBytes: (Number(info.headers['content-length']) || 0) + readBody.bytes(),
        });
    };
    res.on('finish', save);
    res.on('close', save);
    next();
}, { requestLogId: new Types.ObjectId().toHexString() });

export const ipOf = (req: IncomingMessage) => req.socket?.remoteAddress || 'unknown';
