import ApiLog from '../models/apilogs.model';
import { Task } from '../models/task.model';
import { getRedactOptions } from '.';
import { createRedactor, maskedFieldNames, maskedHeaderNames } from './redact';
import { internalWarn } from './capture';
import { maskStoredLogs, V2_LOGS } from './migrate';

const MASK_TASK = 'mask-old-logs';
/** A running task with no progress for this long has stopped (server restarted or crashed). */
export const STALLED_MS = 2 * 60 * 1000;

/** What masking covers with the app's settings: field names and headers. */
export const maskSettings = () => {
    const { add = [], remove = [] } = getRedactOptions();
    return { fields: maskedFieldNames({ add, remove }), added: add, removed: remove, headers: maskedHeaderNames({ remove }) };
};

/** Extra field names typed in the dashboard: `bvn, nin` or an array. */
export const parseExtraFields = (value: unknown): string[] => {
    const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
    const names = list.map(v => String(v).trim()).filter(Boolean);
    const bad = names.find(n => !/^[A-Za-z0-9_.-]{1,64}$/.test(n));
    if (bad) throw new Error(`"${bad}" isn't a field name. Use letters, numbers, _ - and dots, separated by commas.`);
    if (names.length > 50) throw new Error('Add at most 50 extra fields at a time');
    return Array.from(new Set(names));
};

/** How many logs from before v3 still store secrets as sent, and the last run. */
export const maskOldLogsStatus = async () => {
    const [remaining, task] = await Promise.all([
        // null when counting takes too long on a huge collection
        ApiLog.countDocuments(V2_LOGS).maxTimeMS(15000).catch(() => null),
        Task.findById(MASK_TASK).lean(),
    ]);
    const stalled = task?.status === 'running' && task.heartbeatAt.getTime() < Date.now() - STALLED_MS;
    return { remaining, settings: maskSettings(), task: task ? { ...task, running: task.status === 'running' && !stalled, stalled } : null };
};

/**
 * Start masking old logs in the background, with the app's own `redact`
 * settings plus any `extraFields` for this run. Only one run at a time across all server instances; a stalled run
 * can be started again and carries on where it stopped (masked logs are skipped).
 * Resolves once the run is claimed; `started: false` when one is already going.
 */
export const startMaskOldLogs = async (
    startedBy: string | null,
    { pauseMs = 100, extraFields = [] as string[] } = {}
) => {
    const now = new Date();
    const total = await ApiLog.countDocuments(V2_LOGS).maxTimeMS(15000).catch(() => 0);
    try {
        await Task.findOneAndUpdate(
            { _id: MASK_TASK, $or: [{ status: { $ne: 'running' } }, { heartbeatAt: { $lt: new Date(now.getTime() - STALLED_MS) } }] },
            { $set: { status: 'running', done: 0, total, startedAt: now, heartbeatAt: now, finishedAt: null, error: null, startedBy, extraFields } },
            { upsert: true }
        );
    } catch (err: any) {
        // Duplicate key = it exists and is running.
        if (err?.code === 11000) return { started: false };
        throw err;
    }

    const { add = [], remove = [] } = getRedactOptions();
    const run = maskStoredLogs(
        createRedactor({ add: [...add, ...extraFields], remove }),
        done => Task.updateOne({ _id: MASK_TASK }, { $set: { done, heartbeatAt: new Date() } }).then(() => undefined),
        { pauseMs }
    )
        .then(done => Task.updateOne({ _id: MASK_TASK }, { $set: { status: 'done', done, finishedAt: new Date() } }))
        .catch(err => {
            internalWarn('masking old logs failed:', err);
            return Task.updateOne({ _id: MASK_TASK }, { $set: { status: 'failed', error: String(err?.message || err), finishedAt: new Date() } });
        });
    return { started: true, run };
};
