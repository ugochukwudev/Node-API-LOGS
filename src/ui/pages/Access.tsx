import { useEffect, useState } from 'preact/hooks';
import { api, qs } from '../api';
import { navigate } from '../router';
import { Empty, ErrorNote, Help, Link, Spinner, useData } from '../components';
import { dateTime, relative } from '../format';

const ACTIONS: Record<string, string> = {
    'sign-in': 'Signed in',
    'sign-in-failed': 'Failed sign-in',
    'sign-in-blocked': 'Sign-in blocked',
    'sign-out': 'Signed out',
    'setup-link-used': 'Used a setup link',
    'view-requests': 'Viewed or searched requests',
    'view-request': 'Opened a request',
    'view-jobs': 'Viewed jobs',
    'view-job': 'Opened a job',
    export: 'Exported logs',
    'delete-requests': 'Deleted requests',
    'delete-summaries': 'Deleted hourly totals',
    'change-masked-fields': 'Changed masked fields',
    'mask-old-logs': 'Masked old logs',
    'change-email-settings': 'Changed email settings',
    'create-alert': 'Created an alert',
    'change-alert': 'Changed an alert',
    'delete-alert': 'Deleted an alert',
    'invite-user': 'Invited someone',
    'remove-user': 'Removed someone',
    'reset-2fa': 'Reset someone\'s 2FA',
    'view-access-log': 'Viewed the access log',
};

const label = (action: string) => ACTIONS[action] || action;

const detailText = (e: any) => {
    const d = e.details || {};
    if ((e.action === 'view-request' || e.action === 'view-job') && d.id) {
        return <Link to={`/${e.action === 'view-job' ? 'jobs' : 'requests'}/${d.id}`}>{d.id}</Link>;
    }
    const parts = Object.entries(d).map(([k, v]) => `${k}: ${v}`);
    return parts.length ? <span class="mono small">{parts.join(' · ')}</span> : <span class="muted">–</span>;
};

export const AccessPage = ({ query }: { query: URLSearchParams }) => {
    const email = query.get('email') || '';
    const action = query.get('action') || '';
    const ip = query.get('ip') || '';
    const failed = query.get('failed') === '1';
    const before = query.get('before') || '';
    const key = `${email}|${action}|${ip}|${failed}|${before}`;
    const [search, setSearch] = useState(email);
    useEffect(() => setSearch(email), [email]);

    const list = useData(() => api(`/api/access${qs({ email, action, ip, failed: failed ? '1' : '', before })}`), [key]);
    const go = (next: Record<string, string>) =>
        navigate(`/access${qs({ email, action, ip, failed: failed ? '1' : '', ...next, before: next.before ?? '' })}`);

    return (
        <div class="page">
            <div class="page-head">
                <h1>Access log</h1>
                <div class="row">
                    <span class="muted">Kept {list.data?.keptDays || 365} days</span>
                    <Help label="What is recorded?">
                        <strong>What the access log records</strong>
                        <p>Every sign-in (and failed or blocked attempt), sign-out, list view and search, opened request or job, export, delete and settings change in this dashboard: who, when, from which IP, and with which filters.</p>
                        <p>The IP is the one your app sees (Express <code>req.ip</code>, which follows <code>trust proxy</code>). The raw <code>X-Forwarded-For</code> header is kept next to it as evidence, because a client can fake it.</p>
                        <p class="muted">Nothing in the dashboard can delete these entries. They expire on their own after the period shown.</p>
                    </Help>
                </div>
            </div>

            <div class="filters card">
                <div class="filter-row">
                    <div class="chips" role="group" aria-label="Outcome">
                        <button type="button" class={`chip ${!failed ? 'active' : ''}`} onClick={() => go({ failed: '' })}>Everything</button>
                        <button type="button" class={`chip ${failed ? 'active' : ''}`} onClick={() => go({ failed: '1' })}>Failures</button>
                    </div>
                    <select class="input" aria-label="Action" value={action} onChange={e => go({ action: (e.target as HTMLSelectElement).value })}>
                        <option value="">All actions</option>
                        {(list.data?.actions || []).slice().sort().map((a: string) => <option key={a} value={a}>{label(a)}</option>)}
                    </select>
                    <form class="row nowrap grow" onSubmit={e => { e.preventDefault(); go({ email: search.trim() }); }}>
                        <input class="input grow" type="search" placeholder="Email" aria-label="Email" value={search} onInput={e => setSearch((e.target as HTMLInputElement).value)} />
                        <button class="btn">Search</button>
                    </form>
                    {ip && <button type="button" class="chip active" onClick={() => go({ ip: '' })}>IP {ip} ×</button>}
                </div>
            </div>

            <ErrorNote error={list.error} />
            <div class="card table-card">
                {list.loading && !list.data ? (
                    <div class="center-pad"><Spinner /></div>
                ) : list.data?.entries?.length ? (
                    <div class="table-scroll">
                        <table class={`table ${list.loading ? 'is-loading' : ''}`}>
                            <thead>
                                <tr><th>When</th><th>Who</th><th>What</th><th>Details</th><th>IP</th></tr>
                            </thead>
                            <tbody>
                                {list.data.entries.map((e: any) => (
                                    <tr key={e._id}>
                                        <td class="nowrap muted" title={dateTime(e.at)}>{relative(e.at)}</td>
                                        <td>{e.email ? <button type="button" class="link-btn" onClick={() => go({ email: e.email })}>{e.email}</button> : <span class="muted">unknown</span>}</td>
                                        <td class="nowrap">
                                            {label(e.action)}
                                            {!e.ok && <span class="badge badge-err access-flag">{e.status === 403 ? 'refused' : e.status === 429 ? 'blocked' : 'failed'}</span>}
                                        </td>
                                        <td>{detailText(e)}</td>
                                        <td class="nowrap">
                                            <button type="button" class="link-btn mono" title={e.forwardedFor ? `X-Forwarded-For: ${e.forwardedFor}` : undefined} onClick={() => go({ ip: e.ip })}>{e.ip}</button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                ) : (
                    <Empty title="Nothing recorded yet">Sign-ins, views, exports and changes in this dashboard appear here.</Empty>
                )}
                {list.data && (before || list.data.older) && (
                    <div class="pagination">
                        <span class="muted small">{before ? 'Older entries' : 'Newest entries'}</span>
                        <div class="pagination-buttons">
                            {before && <button type="button" class="btn btn-sm btn-ghost" onClick={() => go({ before: '' })}>Newest</button>}
                            <button type="button" class="btn btn-sm" disabled={!list.data.older} onClick={() => go({ before: list.data.older })}>Older</button>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
};
