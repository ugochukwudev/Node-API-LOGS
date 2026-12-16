import mongoose, { Schema } from 'mongoose';

/** How long the access log is kept. */
export const ACCESS_LOG_DAYS = 365;

/**
 * Who did what in the dashboard: sign-ins (and failed ones), viewing requests
 * and jobs, searches, exports, deletes and settings changes. Nothing in the
 * dashboard can delete these.
 */
export interface IAccess {
    at: Date;
    action: string;
    /** Whether it was allowed and worked (HTTP status below 400). */
    ok: boolean;
    status: number | null;
    userId: string | null;
    email: string | null;
    role: string | null;
    ip: string;
    /** Raw X-Forwarded-For, as evidence only. */
    forwardedFor: string | null;
    userAgent: string | null;
    details: Record<string, unknown> | null;
}

const AccessSchema = new Schema<IAccess>({
    at: { type: Date, default: Date.now },
    action: { type: String, required: true },
    ok: { type: Boolean, default: true },
    status: { type: Number, default: null },
    userId: { type: String, default: null },
    email: { type: String, default: null },
    role: { type: String, default: null },
    ip: { type: String, default: 'unknown' },
    forwardedFor: { type: String, default: null },
    userAgent: { type: String, default: null },
    details: { type: Schema.Types.Mixed, default: null },
}, { versionKey: false });

AccessSchema.index({ at: 1 }, { expireAfterSeconds: ACCESS_LOG_DAYS * 24 * 3600, name: 'access_ttl' });
AccessSchema.index({ at: -1, _id: -1 });
AccessSchema.index({ email: 1, at: -1 });
AccessSchema.index({ action: 1, at: -1 });

export const Access = mongoose.model<IAccess>('ApiLogsAccess', AccessSchema);

/** Failed sign-in steps per IP, for the per-IP limit. */
const AuthLimitSchema = new Schema({
    _id: { type: String },
    count: { type: Number, default: 0 },
    expiresAt: { type: Date },
}, { versionKey: false });
AuthLimitSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const AuthLimit = mongoose.model('ApiLogsAuthLimit', AuthLimitSchema);
