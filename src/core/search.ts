import ApiLogBlob from '../models/apilogblob.model';

/**
 * Filters shared by the logs list, export and delete. Everything is optional;
 * values come straight from query strings.
 */
export interface LogSearchParams {
    /** A preset period ending now: 1h, 24h, 7d, 30d, 90d or all. Ignored when from/to are set. */
    range?: string;
    /** ISO date-time bounds (a custom range) */
    from?: string;
    to?: string;
    /** `404`, `5xx`, or a comma list mixing both: `401,403,5xx` */
    status?: string;
    method?: string;
    /** Text anywhere in the URL */
    endpoint?: string;
    ip?: string;
    /** Slower than (ms) */
    minMs?: string;
    /** Text anywhere in the captured console output */
    consoleText?: string;
    /** Text anywhere in the request / response body */
    requestText?: string;
    responseText?: string;
    /** A JSON field equal to a value, e.g. request + event + order.paid */
    jsonTarget?: string;
    jsonPath?: string;
    jsonValue?: string;
}

export const SEARCH_PARAM_KEYS: (keyof LogSearchParams)[] = [
    'range', 'from', 'to', 'status', 'method', 'endpoint', 'ip', 'minMs',
    'consoleText', 'requestText', 'responseText', 'jsonTarget', 'jsonPath', 'jsonValue',
];

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** Callers that send no range or dates get the last 30 days... */
export const DEFAULT_WINDOW_DAYS = 30;
/** ...or the last 7 for text searches, so they stay fast. The dashboard always sends a range. */
export const DEFAULT_TEXT_WINDOW_DAYS = 7;

export const RANGES: Record<string, number | null> = {
    '1h': HOUR_MS, '24h': DAY_MS, '7d': 7 * DAY_MS, '30d': 30 * DAY_MS, '90d': 90 * DAY_MS, all: null,
};
/** Most stored bodies a single text or field search will match. */
export const MAX_BLOB_MATCHES = 10000;

export const parseSearchParams = (query: Record<string, unknown>): LogSearchParams => {
    const out: LogSearchParams = {};
    for (const key of SEARCH_PARAM_KEYS) {
        const value = query[key];
        if (typeof value === 'string' && value.trim() !== '') out[key] = value.trim();
    }
    return out;
};

export const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const containsText = (text: string) => ({ $regex: escapeRegex(text), $options: 'i' });

const parseDate = (value?: string) => {
    if (!value) return undefined;
    const d = new Date(value);
    return isNaN(d.getTime()) ? undefined : d;
};

/** `404` → 404, `5xx` → 500–599, `401,403,5xx` → either. */
export const buildStatusQuery = (status?: string): Record<string, unknown> | null => {
    if (!status) return null;
    const codes: number[] = [];
    const ranges: { status: { $gte: number; $lt: number } }[] = [];
    for (const part of status.split(',').map(p => p.trim().toLowerCase()).filter(Boolean)) {
        const cls = /^([1-5])xx$/.exec(part);
        if (cls) {
            const base = Number(cls[1]) * 100;
            ranges.push({ status: { $gte: base, $lt: base + 100 } });
        } else if (/^\d{3}$/.test(part)) {
            codes.push(Number(part));
        }
    }
    const clauses: Record<string, unknown>[] = [...ranges];
    if (codes.length) clauses.push({ status: codes.length === 1 ? codes[0] : { $in: codes } });
    if (!clauses.length) return null;
    return clauses.length === 1 ? clauses[0] : { $or: clauses };
};

// Field paths are used as Mongo keys: letters, digits, _ - and dots only.
const SAFE_PATH = /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/;

/** A query-string value can mean a string, number or boolean in the body. */
const jsonValueCandidates = (value: string): unknown[] => {
    const out: unknown[] = [value];
    if (value !== '' && !isNaN(Number(value))) out.push(Number(value));
    if (value === 'true') out.push(true);
    if (value === 'false') out.push(false);
    if (value === 'null') out.push(null);
    return out;
};

const matchingBlobIds = async (query: Record<string, unknown>, from?: Date) => {
    const blobs = await ApiLogBlob.find(from ? { ...query, lastSeenAt: { $gte: from } } : query, { _id: 1 })
        .limit(MAX_BLOB_MATCHES)
        .lean();
    return blobs.map(b => b._id);
};

export interface LogQuery {
    filter: Record<string, any>;
    /** True when the query can't use the plain indexes (text, contains, body search). */
    usesText: boolean;
    /** The dates covered; either may be missing (from the beginning / up to now). */
    from?: Date;
    to?: Date;
}

const isTextSearch = (params: LogSearchParams) =>
    !!(params.consoleText || params.requestText || params.responseText || (params.jsonPath && params.jsonValue !== undefined));

/**
 * The dates a search covers. List, export, count and delete all use this, so
 * deleting removes exactly what the list shows.
 */
export const resolveRange = (params: LogSearchParams, now = new Date()): { from?: Date; to?: Date } => {
    const from = parseDate(params.from);
    const to = parseDate(params.to);
    if (from || to) return { from, to };
    const span = params.range && params.range in RANGES
        ? RANGES[params.range]
        : (isTextSearch(params) ? DEFAULT_TEXT_WINDOW_DAYS : DEFAULT_WINDOW_DAYS) * DAY_MS;
    return span === null ? {} : { from: new Date(now.getTime() - span) };
};

/** Build the MongoDB filter for ApiLog from search params. */
export const buildLogQuery = async (params: LogSearchParams, now = new Date()): Promise<LogQuery> => {
    const usesText = isTextSearch(params) || !!params.endpoint;
    const { from, to } = resolveRange(params, now);

    const and: Record<string, unknown>[] = [];
    if (from || to) and.push({ date: { ...(from && { $gte: from }), ...(to && { $lte: to }) } });

    const status = buildStatusQuery(params.status);
    if (status) and.push(status);
    if (params.method) and.push({ method: params.method.toUpperCase() });
    if (params.endpoint) and.push({ endpoint: containsText(params.endpoint) });
    if (params.ip) and.push({ ip: params.ip });
    if (params.minMs && !isNaN(Number(params.minMs))) and.push({ responseTime: { $gte: Number(params.minMs) } });
    if (params.consoleText) and.push({ sessionLogs: containsText(params.consoleText) });

    // Body searches run over the unique stored bodies, then find the logs that use them.
    if (params.requestText) {
        and.push({ requestBodyRef: { $in: await matchingBlobIds({ text: containsText(params.requestText) }, from) } });
    }
    if (params.responseText) {
        and.push({ responseBodyRef: { $in: await matchingBlobIds({ text: containsText(params.responseText) }, from) } });
    }
    if (params.jsonPath && params.jsonValue !== undefined) {
        const path = params.jsonPath.replace(/^(body|request|response)\./, '');
        if (!SAFE_PATH.test(path)) throw new SearchError('JSON field may only contain letters, digits, _, - and dots');
        const ids = await matchingBlobIds({ [`data.${path}`]: { $in: jsonValueCandidates(params.jsonValue) } }, from);
        and.push(params.jsonTarget === 'response' ? { responseBodyRef: { $in: ids } } : { requestBodyRef: { $in: ids } });
    }

    const filter = and.length === 0 ? {} : and.length === 1 ? and[0] : { $and: and };
    return { filter, usesText, from, to };
};

/** A problem with the search itself (shown to the user as a 400). */
export class SearchError extends Error {}
