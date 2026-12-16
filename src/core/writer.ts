import mongoose from 'mongoose';
import ApiLog from '../models/apilogs.model';
import { internalWarn, runOutsideCapture } from './capture';
import { prepareBlob, PreparedBlob, storeBlobs } from './blobs';
import { Redactor } from './redact';
import { BodyRule, keepBody } from './bodies';

/** A finished request as captured, before masking or storage. */
export interface RawLogEntry {
    /** Pre-assigned so jobs queued during the request can link to it. */
    _id?: string;
    method: string;
    endpoint: string;
    status: number;
    responseTime: number;
    requestBody: unknown;
    responseBody: unknown;
    headers: Record<string, unknown>;
    ip: string;
    date: Date;
    sessionLogs: string[];
    /** Rough size held in memory (request content-length + captured response), for the buffer budget. */
    approxBytes?: number;
}

export interface LogWriterOptions {
    redactor: Redactor;
    /** Which body rule applies to a request, if any. */
    bodyRule?: (url: string) => BodyRule | undefined;
    /** How often buffered logs are written. */
    flushIntervalMs?: number;
    /** Write early once this many logs are waiting. */
    maxBatch?: number;
    /** Hard cap on logs held in memory while the database is slow or down. */
    maxBuffer?: number;
    /** Hard cap on the bytes those logs hold. Default 64 MB. */
    maxBufferBytes?: number;
    /** Largest request body kept, in bytes; bigger ones are cut. Default 1 MB. */
    maxBodyBytes?: number;
    /** Whether the logs database is reachable right now. */
    isConnected?: () => boolean;
}

const WARN_EVERY_MS = 60 * 1000;

/**
 * Buffers captured requests and writes them in batches, off the request path.
 * Masking and hashing happen here, after the response has gone out. If the
 * database is unavailable, logs are dropped with a warning instead of piling up
 * in the host app's memory.
 */
export type WrittenListener = (docs: Array<Omit<RawLogEntry, 'requestBody' | 'responseBody' | 'headers'> & { _id: unknown }>) => Promise<void> | void;

export class LogWriter {
    private buffer: RawLogEntry[] = [];
    private listeners: WrittenListener[] = [];
    private timer: NodeJS.Timeout | null = null;
    private flushing: Promise<void> = Promise.resolve();
    private lastWarnAt = 0;
    private dropped = 0;
    redactor: Redactor;
    bodyRule: (url: string) => BodyRule | undefined;
    readonly flushIntervalMs: number;
    readonly maxBatch: number;
    readonly maxBuffer: number;
    readonly maxBufferBytes: number;
    maxBodyBytes: number;
    private bufferedBytes = 0;
    private readonly isConnected: () => boolean;

    constructor({
        redactor,
        bodyRule = () => undefined,
        flushIntervalMs = 1000,
        maxBatch = 100,
        maxBuffer = 5000,
        maxBufferBytes = 64 * 1024 * 1024,
        maxBodyBytes = 1024 * 1024,
        isConnected = () => mongoose.connection.readyState === 1,
    }: LogWriterOptions) {
        this.redactor = redactor;
        this.bodyRule = bodyRule;
        this.isConnected = isConnected;
        this.flushIntervalMs = flushIntervalMs;
        this.maxBatch = maxBatch;
        this.maxBuffer = maxBuffer;
        this.maxBufferBytes = maxBufferBytes;
        this.maxBodyBytes = maxBodyBytes;
    }

    enqueue(entry: RawLogEntry) {
        const bytes = entry.approxBytes || 0;
        if (this.buffer.length >= this.maxBuffer || this.bufferedBytes + bytes > this.maxBufferBytes) {
            this.drop(1, 'in-memory log buffer is full (database too slow?)');
            return;
        }
        this.bufferedBytes += bytes;
        this.buffer.push(entry);
        if (this.buffer.length >= this.maxBatch) {
            runOutsideCapture(() => setImmediate(() => void this.flush()));
        } else {
            this.ensureTimer();
        }
    }

    /** Write everything buffered so far. Safe to call concurrently. */
    flush(): Promise<void> {
        this.flushing = this.flushing.then(() => this.writeBatch());
        return this.flushing;
    }

    /** Called with each batch after it is saved (alerts use this). */
    onWritten(listener: WrittenListener) {
        this.listeners.push(listener);
    }

    stop() {
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
    }

    private ensureTimer() {
        if (this.timer) return;
        runOutsideCapture(() => {
            this.timer = setTimeout(() => {
                this.timer = null;
                void this.flush();
            }, this.flushIntervalMs);
            // Never keep the host process alive just to write logs.
            this.timer.unref();
        });
    }

    private drop(count: number, reason: string) {
        this.dropped += count;
        const now = Date.now();
        if (now - this.lastWarnAt >= WARN_EVERY_MS) {
            internalWarn(`dropped ${this.dropped} log(s): ${reason}`);
            this.lastWarnAt = now;
            this.dropped = 0;
        }
    }

    private async writeBatch() {
        if (!this.buffer.length) return;
        const batch = this.buffer.splice(0);
        this.bufferedBytes = 0;
        if (!this.isConnected()) {
            this.drop(batch.length, 'logs database is not connected');
            return;
        }
        try {
            const blobs = new Map<string, PreparedBlob>();
            const ref = (value: unknown, limit = Infinity) => {
                let blob = prepareBlob(value);
                if (!blob) return null;
                // MongoDB refuses documents over 16 MB; a huge request body is cut instead of losing the log.
                if (blob.size > limit) {
                    const json = typeof value === 'string' ? value : JSON.stringify(value);
                    blob = prepareBlob(`${json.slice(0, limit)}\n[TRUNCATED] request body over ${limit} bytes`)!;
                }
                blobs.set(blob.hash, blob);
                return blob.hash;
            };
            const docs = batch.map(e => {
                const rule = this.bodyRule(e.endpoint);
                return {
                    ...(e._id ? { _id: e._id } : {}),
                    method: e.method,
                    endpoint: this.redactor.url(e.endpoint),
                    status: e.status,
                    responseTime: e.responseTime,
                    // Per-route rules first (keep nothing / only some fields), then masking.
                    // Masking runs before hashing, so real secrets are never stored or fingerprinted.
                    requestBodyRef: ref(this.redactor.body(keepBody(rule?.request, e.requestBody)), this.maxBodyBytes),
                    responseBodyRef: ref(this.redactor.body(keepBody(rule?.response, e.responseBody))),
                    headersRef: ref(this.redactor.headers(e.headers)),
                    ip: e.ip,
                    date: e.date,
                    sessionLogs: e.sessionLogs.map(line => this.redactor.text(line)),
                };
            });
            // Blobs first: a log must never point at a blob that isn't there yet.
            await storeBlobs(Array.from(blobs.values()));
            const saved = await ApiLog.insertMany(docs, { ordered: false });
            if (this.listeners.length) {
                const written = saved.map(d => d.toObject()) as any;
                // Not awaited: a slow email provider must never hold up the next batch.
                for (const listener of this.listeners) {
                    Promise.resolve()
                        .then(() => listener(written))
                        .catch(err => internalWarn('log listener failed:', err));
                }
            }
        } catch (err) {
            internalWarn('failed to save API logs:', err);
        }
    }
}
