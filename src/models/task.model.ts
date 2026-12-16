import mongoose, { Schema } from 'mongoose';

/**
 * A long-running maintenance task, one document per kind of task. Shared by
 * every server instance, so only one runs at a time and all show its progress.
 */
export interface ITask {
    _id: string;
    status: 'running' | 'done' | 'failed';
    /** Logs processed in this run */
    done: number;
    /** Logs left when the run started */
    total: number;
    startedAt: Date;
    /** Updated after each batch; a running task without one for a while has stopped */
    heartbeatAt: Date;
    finishedAt: Date | null;
    error: string | null;
    startedBy: string | null;
    /** Extra fields masked in this run, on top of the app's settings */
    extraFields: string[];
}

const TaskSchema = new Schema<ITask>({
    _id: { type: String, required: true },
    status: { type: String, enum: ['running', 'done', 'failed'], required: true },
    done: { type: Number, default: 0 },
    total: { type: Number, default: 0 },
    startedAt: { type: Date, required: true },
    heartbeatAt: { type: Date, required: true },
    finishedAt: { type: Date, default: null },
    error: { type: String, default: null },
    startedBy: { type: String, default: null },
    extraFields: { type: [String], default: [] },
}, { versionKey: false });

export const Task = mongoose.model<ITask>('ApiLogsTask', TaskSchema);
