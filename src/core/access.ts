import { Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import { Access, AuthLimit } from '../models/access.model';
import User from '../models/user.model';
import { clientIp, forwardedChain } from './client-ip';
import { internalWarn, runOutsideCapture } from './capture';

const MAX_DETAIL = 300;

/** Small, safe copy of request details: strings cut short, nothing nested. */
const trimDetails = (details?: Record<string, unknown> | null) => {
    if (!details) return null;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(details).slice(0, 20)) {
        if (v === undefined || v === '' || v === null) continue;
        out[k] = typeof v === 'number' || typeof v === 'boolean' ? v : (typeof v === 'object' ? JSON.stringify(v) : String(v)).slice(0, MAX_DETAIL);
    }
    return Object.keys(out).length ? out : null;
};

const emailCache = new Map<string, string | null>();
const emailOf = async (req: Request): Promise<string | null> => {
    if (req.user?.email) return req.user.email;
    const id = req.user?.id;
    if (!id || !mongoose.isValidObjectId(id)) return null;
    if (emailCache.has(id)) return emailCache.get(id)!;
    const user = await User.findById(id, { email: 1 }).lean();
    if (emailCache.size > 1000) emailCache.clear();
    emailCache.set(id, user?.email || null);
    return user?.email || null;
};

export interface AccessEntry {
    action: string;
    ok?: boolean;
    status?: number | null;
    /** For sign-in steps, before there's a session. */
    email?: string | null;
    userId?: string | null;
    details?: Record<string, unknown> | null;
}

/** Record one dashboard action. Never throws and never slows the response. */
export const recordAccess = (req: Request, entry: AccessEntry) => {
    runOutsideCapture(() => {
        (async () => {
            if (mongoose.connection.readyState !== 1) return;
            await Access.create({
                at: new Date(),
                action: entry.action,
                ok: entry.ok ?? true,
                status: entry.status ?? null,
                userId: entry.userId ?? req.user?.id ?? null,
                email: entry.email ?? (await emailOf(req)),
                role: req.user?.role ?? null,
                ip: clientIp(req),
                forwardedFor: forwardedChain(req),
                userAgent: String(req.headers['user-agent'] || '').slice(0, 200) || null,
                details: trimDetails(entry.details),
            });
        })().catch(err => internalWarn('could not record dashboard access:', err));
    });
};

/** Route middleware: records the action once the response is sent, with its outcome. */
export const audit = (action: string, details?: (req: Request) => Record<string, unknown> | null) =>
    (req: Request, res: Response, next: NextFunction) => {
        res.on('finish', () => {
            let extra: Record<string, unknown> | null = null;
            try {
                extra = details ? details(req) : null;
            } catch {
                /* details are best effort */
            }
            recordAccess(req, { action, ok: res.statusCode < 400, status: res.statusCode, details: extra });
        });
        next();
    };

/** Query-string filters, for "who searched for what". */
export const queryDetails = (req: Request) => ({ ...(req.query as Record<string, unknown>) });

// ---- Per-IP limit on failed sign-in steps (shared by all servers through the database) ----

export const IP_MAX_FAILURES = 20;
export const IP_WINDOW_MS = 15 * 60 * 1000;

const ipKey = (req: Request) => `ip:${clientIp(req)}`;

/** Minutes until this IP may try again, or 0. */
export const ipBlockedMinutes = async (req: Request) => {
    const doc = await AuthLimit.findById(ipKey(req)).lean<{ count: number; expiresAt: Date }>();
    if (!doc || doc.expiresAt.getTime() <= Date.now() || doc.count < IP_MAX_FAILURES) return 0;
    return Math.ceil((doc.expiresAt.getTime() - Date.now()) / 60000);
};

export const recordIpFailure = async (req: Request) => {
    const now = new Date();
    const live = { $gt: ['$expiresAt', now] };
    await AuthLimit.updateOne({ _id: ipKey(req) }, [{
        $set: {
            count: { $cond: [live, { $add: ['$count', 1] }, 1] },
            expiresAt: { $cond: [live, '$expiresAt', new Date(now.getTime() + IP_WINDOW_MS)] },
        },
    }], { upsert: true });
};

/** Middleware for sign-in steps: refuses an IP with too many recent failures. */
export const limitByIp = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const minutes = await ipBlockedMinutes(req);
        if (minutes) {
            recordAccess(req, { action: 'sign-in-blocked', ok: false, status: 429, details: { step: req.path } });
            return res.status(429).json({ message: `Too many failed attempts from your network. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.` });
        }
    } catch (err) {
        internalWarn('sign-in limit check failed:', err);
    }
    next();
};
