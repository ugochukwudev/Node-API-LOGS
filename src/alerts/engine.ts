import mongoose from 'mongoose';
import ApiLog from '../models/apilogs.model';
import User from '../models/user.model';
import { AlertRule, AlertState, IAlertRule, IAlertState } from '../models/alerts.model';
import { buildStatusQuery, escapeRegex } from '../core/search';
import { statsSource } from '../core/retention';
import { internalWarn } from '../core/capture';
import { getDashboardBasePath } from '../core/config';
import { emailConfigured, getEmailSettings, sendEmail } from './email';

export interface WrittenLog {
    _id: unknown;
    method: string;
    endpoint: string;
    status: number;
    responseTime: number;
    date: Date;
}

type Rule = IAlertRule & { _id: mongoose.Types.ObjectId };

const CACHE_MS = 30 * 1000;
let rulesCache: { at: number; rules: Rule[]; configured: boolean } | null = null;

/** Call after rules or email settings change. */
export const invalidateAlertCache = () => {
    rulesCache = null;
};

const loadRules = async () => {
    if (rulesCache && Date.now() - rulesCache.at < CACHE_MS) return rulesCache;
    const [rules, configured] = await Promise.all([
        AlertRule.find({ enabled: true }).lean() as Promise<Rule[]>,
        emailConfigured(),
    ]);
    rulesCache = { at: Date.now(), rules, configured };
    return rulesCache;
};

const pathOf = (endpoint: string) => endpoint.split('?')[0];

/** `5xx,401` style status test, in memory. */
const statusMatcher = (statuses: string) => {
    const parts = statuses.split(',').map(p => p.trim().toLowerCase()).filter(Boolean);
    if (!parts.length) return () => true;
    return (status: number) => parts.some(p => {
        const cls = /^([1-5])xx$/.exec(p);
        return cls ? Math.floor(status / 100) === Number(cls[1]) : Number(p) === status;
    });
};

export const ruleMatches = (rule: Pick<IAlertRule, 'statuses' | 'endpoint' | 'minMs'>, log: WrittenLog) =>
    statusMatcher(rule.statuses || '')(log.status) &&
    (!rule.endpoint || log.endpoint.toLowerCase().includes(rule.endpoint.toLowerCase())) &&
    (!rule.minMs || log.responseTime >= rule.minMs);

/** The same rule as a MongoDB filter, for spike counts. */
const ruleFilter = (rule: Rule, since: Date) => {
    const and: Record<string, unknown>[] = [{ date: { $gte: since } }];
    const status = buildStatusQuery(rule.statuses);
    if (status) and.push(status);
    if (rule.endpoint) and.push({ endpoint: { $regex: escapeRegex(rule.endpoint), $options: 'i' } });
    if (rule.minMs) and.push({ responseTime: { $gte: rule.minMs } });
    return { $and: and };
};

const escapeHtml = (value: unknown) =>
    String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

const recipientsFor = async (rule: Rule): Promise<string[]> => {
    const hasAccount = { password: { $exists: true, $ne: null } };
    if (rule.scope === 'team') return (await User.find(hasAccount, { email: 1 }).lean()).map(u => u.email);
    const owner = await User.findOne({ _id: rule.ownerId, ...hasAccount }, { email: 1 }).lean();
    return owner ? [owner.email] : [];
};

const logLink = async (logId: string) => {
    const settings = await getEmailSettings();
    const base = (settings?.dashboardUrl || '').replace(/\/$/, '');
    return base ? `${base}${getDashboardBasePath()}/requests/${logId}` : '';
};

interface Notice {
    rule: Rule;
    sample: NonNullable<IAlertState['sample']>;
    /** Matches this email reports (for in-a-row rules: the length of the run) */
    count: number;
    /** Matches held back by the cooldown since the previous email */
    held: number;
    kind: 'first' | 'follow-up' | 'spike' | 'streak';
    /** In-a-row rules: false when the run had already been reported */
    fresh?: boolean;
    /** No more emails will follow for this problem */
    last?: boolean;
}

const notifyMode = (rule: Pick<IAlertRule, 'notify'>) => rule.notify || 'interval';

/** Why no more emails will come, and when they start again. */
const lastNote = (n: Notice) => {
    const again = n.rule.consecutiveCount
        ? 'once this endpoint has responded successfully and fails again'
        : 'if it happens again after an hour without matches';
    return notifyMode(n.rule) === 'once'
        ? `This alert emails once per problem. You'll get another email ${again}.`
        : `This is the last email for this problem (limit of ${n.rule.maxEmails}). You'll get another email ${again}.`;
};

export const buildAlertEmail = (n: Notice, link: string) => {
    const { method, status, responseTime, date } = n.sample;
    const what = `${status} on ${method} ${pathOf(n.sample.endpoint)}`;
    const subject = n.kind === 'spike'
        ? `[API Logs] ${n.count} matching errors in ${n.rule.spikeWindowMin} min (${n.rule.name})`
        : n.kind === 'streak'
            ? `[API Logs] ${n.fresh === false ? 'Still failing, ' : ''}${n.count} in a row: ${what}`
            : n.kind === 'follow-up'
                ? `[API Logs] ${n.count} more: ${what}`
                : `[API Logs] ${what}`;
    const lines = [
        n.kind === 'follow-up'
            ? `${n.count} more matched in the last ${n.rule.cooldownMin} minutes.`
            : n.kind === 'spike'
                ? `${n.count} requests matched in the last ${n.rule.spikeWindowMin} minutes. Latest:`
                : n.kind === 'streak'
                    ? `${method} ${pathOf(n.sample.endpoint)} matched ${n.count} times in a row, with no other response in between.`
                    : `${n.count === 1 ? 'A request' : `${n.count} requests`} matched your alert.`,
        `Rule: ${n.rule.name}${n.rule.scope === 'team' ? ' (team)' : ''}`,
        `Request: ${method} ${n.sample.endpoint}`,
        `Status: ${status}`,
        `Response time: ${responseTime} ms`,
        `Time: ${new Date(date).toUTCString()}`,
        ...(n.held ? [`Plus ${n.held} more since the previous email.`] : []),
        ...(n.last ? ['', lastNote(n)] : []),
    ];
    const text = [...lines, '', link ? `View log: ${link}` : 'Set "Dashboard URL" in Settings to get links to the log.'].join('\n');
    const html = `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:14px;color:#111">
<p style="font-size:16px;font-weight:600;margin:0 0 12px">${escapeHtml(what)}</p>
${lines.map(l => `<div style="margin:2px 0">${escapeHtml(l)}</div>`).join('\n')}
${link ? `<p style="margin-top:16px"><a href="${escapeHtml(link)}">View log</a></p>` : ''}
</div>`;
    return { subject, text, html };
};

const notify = async (n: Notice) => {
    const to = await recipientsFor(n.rule);
    if (!to.length) return;
    const email = buildAlertEmail(n, await logLink(n.sample.logId));
    for (const address of to) {
        try {
            await sendEmail({ to: address, ...email });
        } catch (err) {
            internalWarn('alert email failed:', (err as Error).message);
        }
    }
};

const sampleOf = (log: WrittenLog) => ({
    method: log.method,
    endpoint: log.endpoint,
    status: log.status,
    logId: String(log._id),
    responseTime: log.responseTime,
    date: log.date,
});

/** A problem with no matches for this long is over: the next match starts a new one. */
export const QUIET_RESET_MS = 60 * 60 * 1000;

/**
 * Record matches for one problem (rule + error kind) and decide in a single
 * atomic update whether to email now:
 * - a new problem always emails;
 * - after that, `interval` rules email again once the cooldown has passed,
 *   up to maxEmails; `once` rules stay quiet.
 * Matches in between are counted for the next email. Being one update, several
 * server instances never send the same alert twice.
 */
const fire = async (
    rule: Rule,
    key: string,
    logs: WrittenLog[],
    kind: 'first' | 'spike' | 'streak',
    { total, newProblem = false }: { total?: number; newProblem?: boolean } = {}
) => {
    const now = new Date();
    const sample = sampleOf(logs[logs.length - 1]);
    const interval = notifyMode(rule) === 'interval';
    const cap = interval ? rule.maxEmails || Number.MAX_SAFE_INTEGER : 1;
    const or = (field: string, fallback: unknown) => ({ $ifNull: [field, fallback] });
    const state = await AlertState.collection.findOneAndUpdate(
        { _id: key as any },
        [
            { $set: { _new: { $or: [newProblem, { $lt: [or('$lastMatchAt', new Date(0)), new Date(now.getTime() - QUIET_RESET_MS)] }] } } },
            {
                $set: {
                    _held: { $cond: ['$_new', 0, or('$suppressed', 0)] },
                    _emails: { $cond: ['$_new', 0, or('$emails', 0)] },
                },
            },
            {
                $set: {
                    _send: {
                        $or: [
                            '$_new',
                            { $and: [interval, { $lte: [or('$lastSentAt', new Date(0)), new Date(now.getTime() - rule.cooldownMin * 60 * 1000)] }, { $lt: ['$_emails', cap] }] },
                        ],
                    },
                },
            },
            {
                $set: {
                    ruleId: rule._id,
                    sample: { $literal: sample },
                    lastMatchAt: now,
                    lastSentAt: { $cond: ['$_send', now, '$lastSentAt'] },
                    emails: { $cond: ['$_send', { $add: ['$_emails', 1] }, '$_emails'] },
                    // Only counted while another email can still go out.
                    suppressed: {
                        $cond: ['$_send', 0, { $cond: [{ $and: [interval, { $lt: ['$_emails', cap] }] }, { $add: ['$_held', logs.length] }, 0] }],
                    },
                },
            },
        ],
        { upsert: true, returnDocument: 'after' }
    );
    if (!state?._send) return;
    await notify({
        rule,
        sample,
        count: total ?? logs.length,
        held: state._held || 0,
        kind,
        fresh: state._new,
        last: !interval || (!!rule.maxEmails && state.emails >= rule.maxEmails),
    });
};

/**
 * In-a-row rules: per endpoint (method + path), count matching responses since
 * the last response that didn't match. Reaching the count starts a problem;
 * a non-matching response ends it.
 */
const evaluateStreaks = async (rule: Rule, logs: WrittenLog[]) => {
    const need = rule.consecutiveCount!;
    const byEndpoint = new Map<string, WrittenLog[]>();
    for (const log of [...logs].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())) {
        if (rule.endpoint && !log.endpoint.toLowerCase().includes(rule.endpoint.toLowerCase())) continue;
        const endpoint = `${log.method} ${pathOf(log.endpoint)}`;
        byEndpoint.set(endpoint, [...(byEndpoint.get(endpoint) || []), log]);
    }

    for (const [endpoint, group] of byEndpoint) {
        const matches = group.map(log => ruleMatches(rule, log));
        const lastOther = matches.lastIndexOf(false);
        const trailing = group.length - lastOther - 1;
        // One atomic update gives the run length before this batch.
        const before = await AlertState.collection.findOneAndUpdate(
            { _id: `${rule._id}|streak|${endpoint}` as any },
            lastOther === -1
                ? { $inc: { streak: trailing }, $set: { ruleId: null } }
                : { $set: { streak: trailing, ruleId: null } },
            { upsert: true, returnDocument: 'before' }
        );

        // Walk the batch: each run of matches either reaches the count, continues an
        // already-reported run, or stays below it.
        let streak = before?.streak || 0;
        let run: WrittenLog[] = [];
        let runStart = streak;
        const flush = async () => {
            if (!run.length) return;
            const problem = `${rule._id}|${endpoint}|in-a-row`;
            if (runStart < need && streak >= need) await fire(rule, problem, run, 'streak', { total: streak, newProblem: true });
            else if (runStart >= need) await fire(rule, problem, run, 'streak', { total: streak });
            run = [];
        };
        for (let i = 0; i < group.length; i++) {
            if (matches[i]) {
                if (!run.length) runStart = streak;
                streak++;
                run.push(group[i]);
            } else {
                await flush();
                streak = 0;
            }
        }
        await flush();
    }
};

/** Check freshly written logs against every enabled rule. */
export const evaluateLogs = async (logs: WrittenLog[]) => {
    if (!logs.length) return;
    const { rules, configured } = await loadRules();
    if (!configured || !rules.length) return;

    for (const rule of rules) {
        if (rule.consecutiveCount) {
            await evaluateStreaks(rule, logs);
            continue;
        }
        const matched = logs.filter(log => ruleMatches(rule, log));
        if (!matched.length) continue;

        if (rule.spikeCount) {
            const since = new Date(Date.now() - rule.spikeWindowMin * 60 * 1000);
            const total = await ApiLog.countDocuments(ruleFilter(rule, since));
            if (total >= rule.spikeCount) await fire(rule, `${rule._id}|spike`, matched, 'spike', { total });
            continue;
        }

        // Group by error kind: the same endpoint + method + status is one problem.
        const groups = new Map<string, WrittenLog[]>();
        for (const log of matched) {
            const key = `${rule._id}|${log.method} ${pathOf(log.endpoint)} ${log.status}`;
            groups.set(key, [...(groups.get(key) || []), log]);
        }
        for (const [key, group] of groups) await fire(rule, key, group, 'first');
    }
};

/** Email the "N more" follow-ups whose cooldown has ended (repeating rules, under their limit). */
export const sendFollowUps = async (now = new Date()) => {
    const pending = await AlertState.find({ suppressed: { $gt: 0 }, ruleId: { $ne: null } }).lean();
    for (const state of pending) {
        const rule = (await AlertRule.findById(state.ruleId).lean()) as Rule | null;
        if (!rule || !rule.enabled || !state.sample || notifyMode(rule) !== 'interval') continue;
        if (rule.maxEmails && (state.emails || 0) >= rule.maxEmails) continue;
        if (state.lastSentAt && state.lastSentAt.getTime() > now.getTime() - rule.cooldownMin * 60 * 1000) continue;
        const claimed = await AlertState.findOneAndUpdate(
            { _id: state._id, suppressed: state.suppressed, lastSentAt: state.lastSentAt },
            { $set: { lastSentAt: now, suppressed: 0 }, $inc: { emails: 1 } },
            { new: true }
        ).lean();
        if (claimed) {
            await notify({
                rule,
                sample: state.sample,
                count: state.suppressed,
                held: 0,
                kind: 'follow-up',
                last: !!rule.maxEmails && (claimed.emails || 0) >= rule.maxEmails,
            });
        }
    }
};

const localDay = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Hour (server local time) after which the daily summary goes out. */
export const DIGEST_HOUR = 8;

/** Yesterday's summary to everyone who turned it on. Sent once per day across instances. */
export const sendDailyDigests = async (now = new Date()) => {
    if (now.getHours() < DIGEST_HOUR) return false;
    const users = await User.find({ dailyDigest: true, password: { $exists: true, $ne: null } }, { email: 1 }).lean();
    if (!users.length || !(await emailConfigured())) return false;
    try {
        await AlertState.create({ _id: `digest|${localDay(now)}` });
    } catch (err: any) {
        if (err?.code === 11000) return false;
        throw err;
    }

    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const start = new Date(end.getTime() - 24 * 60 * 60 * 1000);
    const [stats] = await ApiLog.aggregate([
        ...statsSource(start, new Date(end.getTime() - 1)),
        {
            $facet: {
                totals: [{ $group: { _id: null, n: { $sum: '$n' }, t: { $sum: '$t' }, errors: { $sum: { $cond: [{ $gte: ['$status', 500] }, '$n', 0] } } } }],
                slow: [
                    { $group: { _id: '$endpoint', t: { $sum: '$t' }, n: { $sum: '$n' } } },
                    { $project: { avg: { $divide: ['$t', '$n'] } } },
                    { $sort: { avg: -1 } },
                    { $limit: 5 },
                ],
                errors: [
                    { $match: { status: { $gte: 500 } } },
                    { $group: { _id: { endpoint: '$endpoint', status: '$status' }, n: { $sum: '$n' } } },
                    { $sort: { n: -1 } },
                    { $limit: 5 },
                ],
            },
        },
    ]);
    const totals = stats?.totals[0] || { n: 0, t: 0, errors: 0 };
    const lines = [
        `Requests: ${totals.n}`,
        `Server errors (5xx): ${totals.errors}`,
        `Average response time: ${totals.n ? Math.round(totals.t / totals.n) : 0} ms`,
        '',
        'Slowest endpoints:',
        ...(stats?.slow || []).map((s: any) => `  ${Math.round(s.avg)} ms  ${s._id}`),
        '',
        'Most server errors:',
        ...((stats?.errors || []).length ? stats.errors.map((e: any) => `  ${e.n} × ${e._id.status}  ${e._id.endpoint}`) : ['  none']),
    ];
    const subject = `[API Logs] Daily summary for ${localDay(start)}`;
    const html = `<pre style="font-family:ui-monospace,Menlo,monospace;font-size:13px">${escapeHtml(lines.join('\n'))}</pre>`;
    for (const u of users) {
        try {
            await sendEmail({ to: u.email, subject, text: lines.join('\n'), html });
        } catch (err) {
            internalWarn('daily summary email failed:', (err as Error).message);
        }
    }
    return true;
};

let timers: NodeJS.Timeout[] = [];

/** Background checks for follow-ups (every minute) and the daily summary (every 10 minutes). */
export const startAlertTimers = () => {
    if (timers.length) return;
    const guarded = (fn: () => Promise<unknown>) => () => {
        if (mongoose.connection.readyState !== 1) return;
        fn().catch(err => internalWarn('alerts:', err));
    };
    timers = [
        setInterval(guarded(() => sendFollowUps()), 60 * 1000),
        setInterval(guarded(() => sendDailyDigests()), 10 * 60 * 1000),
    ];
    timers.forEach(t => t.unref());
};

export const stopAlertTimers = () => {
    timers.forEach(t => clearInterval(t));
    timers = [];
};
