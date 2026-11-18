import ApiLog from '../models/apilogs.model';
import { Task } from '../models/task.model';
import { getWriter } from '.';
import { internalWarn } from './capture';
import { maskStoredLogs, V2_LOGS } from './migrate';

const MASK_TASK = 'mask-old-logs';
/** A running task with no progress for this long has stopped (server restarted or crashed). */
export const STALLED_MS = 2 * 60 * 1000;

/** How many logs from before v3 still store secrets as sent, and the last run. */
export const maskOldLogsStatus = async () => {
    const [remaining, task] = await Promise.all([
        // null when counting takes too long on a huge collection
        ApiLog.countDocuments(V2_LOGS).maxTimeMS(15000).catch(() => null),
        Task.findById(MASK_TASK).lean(),
    ]);
    const stalled = task?.status === 'running' && task.heartbeatAt.getTime() < Date.now() - STALLED_MS;
    return { remaining, task: task ? { ...task, running: task.status === 'running' && !stalled, stalled } : null };
};

/**
 * Start masking old logs in the background, with the app's own `redact`
 * settings. Only one run at a time across all server instances; a stalled run
 * can be started again and carries on where it stopped (masked logs are skipped).
 * Resolves once the run is claimed; `started: false` when one is already going.
 */
export const startMaskOldLogs = async (startedBy: string | null, { pauseMs = 100 } = {}) => {
    const now = new Date();
    const total = await ApiLog.countDocuments(V2_LOGS).maxTimeMS(15000).catch(() => 0);
    try {
        await Task.findOneAndUpdate(
            { _id: MASK_TASK, $or: [{ status: { $ne: 'running' } }, { heartbeatAt: { $lt: new Date(now.getTime() - STALLED_MS) } }] },
            { $set: { status: 'running', done: 0, total, startedAt: now, heartbeatAt: now, finishedAt: null, error: null, startedBy } },
            { upsert: true }
        );
    } catch (err: any) {
        // Duplicate key = it exists and is running.
        if (err?.code === 11000) return { started: false };
        throw err;
    }

    const run = maskStoredLogs(
        getWriter().redactor,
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
