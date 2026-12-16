import { Request, Response } from 'express';
import mongoose from 'mongoose';
import { Access, ACCESS_LOG_DAYS } from '../models/access.model';

const PAGE_SIZE = 100;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Newest first, 100 at a time; `before` is the last _id of the previous page. */
export const listAccess = async (req: Request, res: Response) => {
    try {
        const filter: Record<string, unknown> = {};
        const q = req.query as Record<string, string | undefined>;
        if (q.email) filter.email = { $regex: escape(String(q.email).toLowerCase()) };
        if (q.action) filter.action = String(q.action);
        if (q.ip) filter.ip = String(q.ip);
        if (q.failed === '1') filter.ok = false;
        if (q.before && mongoose.isValidObjectId(q.before)) filter._id = { $lt: new mongoose.Types.ObjectId(String(q.before)) };
        const rows = await Access.find(filter).sort({ _id: -1 }).limit(PAGE_SIZE + 1).lean();
        const more = rows.length > PAGE_SIZE;
        const entries = rows.slice(0, PAGE_SIZE);
        res.json({
            entries,
            older: more ? String(entries[entries.length - 1]._id) : null,
            keptDays: ACCESS_LOG_DAYS,
            actions: await Access.distinct('action'),
        });
    } catch (error) {
        res.status(500).json({ message: `Server error: ${(error as Error).message}` });
    }
};
