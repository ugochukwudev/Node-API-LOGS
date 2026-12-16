import { useEffect, useState } from 'preact/hooks';
import { api, BASE, Me, post, qs } from '../api';
import { navigate } from '../router';
import { ErrorNote, Field, Help, Link, MethodBadge, Modal, Spinner, StatusBadge, toast, useData, Empty } from '../components';
import { dateTime, ms, num, shortDateTime, toLocalInput } from '../format';

export const FILTER_KEYS = [
    'range', 'endpoint', 'status', 'method', 'from', 'to', 'minMs', 'ip',
    'consoleText', 'requestText', 'responseText', 'jsonTarget', 'jsonPath', 'jsonValue',
] as const;
type FilterKey = typeof FILTER_KEYS[number];
type Filters = Partial<Record<FilterKey, string>>;

const ADVANCED: FilterKey[] = ['minMs', 'ip', 'consoleText', 'requestText', 'responseText', 'jsonPath', 'jsonValue'];
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'];
const STATUS_PRESETS = [
    { value: '', label: 'All' },
    { value: '2xx', label: '2xx' },
    { value: '3xx', label: '3xx' },
    { value: '4xx', label: '4xx' },
    { value: '5xx', label: '5xx' },
];
const PAGE_SIZE = 50;

type RangeKey = '24h' | '7d' | '30d' | 'all' | 'custom';
const RANGE_OPTIONS: { value: RangeKey; label: string }[] = [
    { value: '24h', label: 'Last 24 hours' },
    { value: '7d', label: '7 days' },
    { value: '30d', label: '30 days' },
    { value: 'all', label: 'All time' },
    { value: 'custom', label: 'Custom' },
];
const RANGE_TEXT: Record<string, string> = { '24h': 'in the last 24 hours', '7d': 'in the last 7 days', '30d': 'in the last 30 days', all: 'of any age' };

/** The period shown: dates set means custom; otherwise the chosen preset, all time by default. */
const rangeOf = (f: Filters): RangeKey => (f.from || f.to ? 'custom' : ((f.range as RangeKey) || 'all'));

/**
 * What the API gets: always explicit dates, so the list, export, count and
 * delete cover exactly the same requests.
 */
const apiFilters = (f: Filters): Filters => {
    const out: Filters = { ...f };
    if (rangeOf(f) === 'custom') delete out.range;
    else {
        delete out.from;
        delete out.to;
        out.range = rangeOf(f);
    }
    return out;
};

const filtersFrom = (query: URLSearchParams): Filters => {
    const f: Filters = {};
    for (const k of FILTER_KEYS) {
        const v = query.get(k);
        if (v) f[k] = v;
    }
    return f;
};

const toQuery = (f: Filters, cursor: { before?: string; after?: string } = {}) => qs({ ...f, ...cursor });

/** <input type=datetime-local> works in local time; the API takes ISO. */
const isoToLocal = (iso?: string) => (iso ? toLocalInput(new Date(iso)) : '');
const localToIso = (local: string) => (local ? new Date(local).toISOString() : '');

const describeRange = (f: Filters) => {
    const range = rangeOf(f);
    if (range !== 'custom') return RANGE_TEXT[range];
    return `between ${f.from ? dateTime(f.from) : 'the start'} and ${f.to ? dateTime(f.to) : 'now'}`;
};

/** The filters other than dates, in words. */
const describe = (f: Filters) => {
    const parts: string[] = [];
    if (f.endpoint) parts.push(`URL contains "${f.endpoint}"`);
    if (f.status) parts.push(`status ${f.status}`);
    if (f.method) parts.push(f.method);
    if (f.minMs) parts.push(`slower than ${f.minMs} ms`);
    if (f.ip) parts.push(`IP ${f.ip}`);
    if (f.consoleText) parts.push(`console has "${f.consoleText}"`);
    if (f.requestText) parts.push(`request has "${f.requestText}"`);
    if (f.responseText) parts.push(`response has "${f.responseText}"`);
    if (f.jsonPath) parts.push(`${f.jsonTarget === 'response' ? 'response' : 'request'}.${f.jsonPath} = "${f.jsonValue || ''}"`);
    return parts;
};

const TEXT_SEARCH: FilterKey[] = ['consoleText', 'requestText', 'responseText', 'jsonPath'];

export const RequestsPage = ({ me, query }: { me: Me; query: URLSearchParams }) => {
    const applied = filtersFrom(query);
    const before = query.get('before') || undefined;
    const after = before ? undefined : query.get('after') || undefined;
    const appliedKey = `${toQuery(applied)}|${before || ''}|${after || ''}`;
    const range = rangeOf(applied);
    const [customOpen, setCustomOpen] = useState(range === 'custom');

    const [draft, setDraft] = useState<Filters>(applied);
    const [showAdvanced, setShowAdvanced] = useState(ADVANCED.some(k => applied[k]));
    const [confirmDelete, setConfirmDelete] = useState(false);
    useEffect(() => {
        setDraft(applied);
        setCustomOpen(rangeOf(applied) === 'custom');
    }, [appliedKey]);

    const list = useData(() => api(`/api/logs${qs({ ...apiFilters(applied), before, after, limit: PAGE_SIZE })}`), [appliedKey]);
    const formats = useData(() => (me.canExport ? api('/api/export/formats') : Promise.resolve(null)), []);

    const set = (k: FilterKey, v: string) => setDraft(d => ({ ...d, [k]: v }));
    const apply = (f: Filters) => {
        const clean: Filters = {};
        for (const k of FILTER_KEYS) if (f[k]) clean[k] = f[k]!.trim();
        navigate(`/requests${toQuery(clean)}`);
    };
    const usesText = TEXT_SEARCH.some(k => applied[k]);
    const exportHref = (format: string) => `${BASE}/api/export${qs({ ...apiFilters(applied), format })}`;
    const pickRange = (value: RangeKey) => {
        if (value === 'custom') {
            setCustomOpen(true);
            if (!draft.from && !draft.to) {
                // Start from the period already shown (30 days for All time), up to now.
                const days = { '24h': 1, '7d': 7, '30d': 30 }[range as string] || 30;
                setDraft(d => ({ ...d, from: new Date(Date.now() - days * 24 * 3600 * 1000).toISOString(), to: new Date().toISOString() }));
            }
            return;
        }
        setCustomOpen(false);
        apply({ ...draft, range: value === 'all' ? '' : value, from: '', to: '' });
    };

    return (
        <div class="page">
            <div class="page-head">
                <h1>Requests</h1>
                <div class="row">
                    {me.canExport && (
                        <details class="menu">
                            <summary class="btn">Export</summary>
                            <div class="menu-list" role="menu">
                                {(formats.data?.formats || [{ format: 'csv', available: true }, { format: 'xlsx', available: true }, { format: 'jsonl', available: true }]).map((f: any) =>
                                    f.available ? (
                                        <a
                                            key={f.format}
                                            role="menuitem"
                                            href={exportHref(f.format)}
                                            download
                                            onClick={e => {
                                                (e.currentTarget.closest('details') as HTMLDetailsElement | null)?.removeAttribute('open');
                                                const n = list.data && !list.data.estimated ? `${num(list.data.total)} requests` : 'the matching requests';
                                                toast(`Exporting ${n}. The file appears in your browser's downloads; large exports can take a few minutes.`);
                                            }}
                                        >
                                            {{ csv: 'CSV (Excel, Sheets)', xlsx: 'Excel (.xlsx)', sqlite: 'SQLite database', jsonl: 'JSON Lines' }[f.format as string] || f.format}
                                        </a>
                                    ) : (
                                        <span key={f.format} class="menu-disabled" title="Needs Node.js 22.5 or newer on the server">SQLite (needs Node 22.5+)</span>
                                    )
                                )}
                                <p class="menu-note">Exports everything matching the current filters. Exports are recorded in the access log.</p>
                            </div>
                        </details>
                    )}
                    {me.role === 'admin' && (
                        <>
                            <button class="btn btn-danger-ghost" onClick={() => setConfirmDelete(true)}>Delete matching…</button>
                            <Help label="What does Delete matching do?">
                                <strong>What "Delete matching" deletes</strong>
                                <p>Exactly the requests this list shows: the date range chosen above (for example "30 days" or "All time") plus any filters you've applied.</p>
                                <p>You'll see how many requests that is before anything is deleted. Hourly totals are kept, so the Overview charts don't change.</p>
                                <p class="muted">Earlier versions deleted requests of any age when no start date was set. That no longer happens.</p>
                            </Help>
                        </>
                    )}
                </div>
            </div>

            <form
                class="filters card"
                onSubmit={e => {
                    e.preventDefault();
                    apply(draft);
                }}
            >
                <div class="filter-row">
                    <input
                        class="input grow"
                        type="search"
                        placeholder="Search URL, e.g. /webhooks/partner-x"
                        aria-label="URL contains"
                        value={draft.endpoint || ''}
                        onInput={e => set('endpoint', (e.target as HTMLInputElement).value)}
                    />
                    <select class="input" aria-label="Method" value={draft.method || ''} onChange={e => apply({ ...draft, method: (e.target as HTMLSelectElement).value })}>
                        <option value="">Any method</option>
                        {METHODS.map(m => <option key={m} value={m}>{m}</option>)}
                    </select>
                    <input
                        class="input w-status"
                        placeholder="Status: 404, 5xx, 401,403"
                        aria-label="Status"
                        value={draft.status || ''}
                        onInput={e => set('status', (e.target as HTMLInputElement).value)}
                    />
                    <button class="btn btn-primary">Search</button>
                </div>
                <div class="filter-row">
                    <div class="chips chips-plain" role="group" aria-label="Date range">
                        {RANGE_OPTIONS.map(o => (
                            <button
                                type="button"
                                key={o.value}
                                class={`chip ${(customOpen ? 'custom' : range) === o.value ? 'active' : ''}`}
                                aria-pressed={(customOpen ? 'custom' : range) === o.value}
                                onClick={() => pickRange(o.value)}
                            >
                                {o.label}
                            </button>
                        ))}
                    </div>
                    {customOpen && (
                        <>
                            <label class="inline-field">
                                From
                                <input class="input" type="datetime-local" value={isoToLocal(draft.from)} onChange={e => set('from', localToIso((e.target as HTMLInputElement).value))} />
                            </label>
                            <label class="inline-field">
                                To
                                <input class="input" type="datetime-local" value={isoToLocal(draft.to)} onChange={e => set('to', localToIso((e.target as HTMLInputElement).value))} />
                            </label>
                            <button type="button" class="btn btn-sm" onClick={() => apply({ ...draft, range: '' })}>Apply dates</button>
                        </>
                    )}
                </div>
                <div class="filter-row">
                    <div class="chips" role="group" aria-label="Status class">
                        {STATUS_PRESETS.map(p => (
                            <button
                                type="button"
                                key={p.value}
                                class={`chip ${(applied.status || '') === p.value ? 'active' : ''}`}
                                onClick={() => apply({ ...draft, status: p.value })}
                            >
                                {p.label}
                            </button>
                        ))}
                    </div>
                    <button type="button" class="btn btn-ghost" aria-expanded={showAdvanced} onClick={() => setShowAdvanced(s => !s)}>
                        {showAdvanced ? 'Fewer filters' : 'More filters'}
                    </button>
                    {Object.keys(applied).length > 0 && (
                        <button type="button" class="btn btn-ghost" onClick={() => apply({})}>Clear</button>
                    )}
                </div>
                {showAdvanced && (
                    <div class="advanced">
                        <Field label="Console output contains">
                            <input class="input" value={draft.consoleText || ''} placeholder="Payment provider timeout" onInput={e => set('consoleText', (e.target as HTMLInputElement).value)} />
                        </Field>
                        <Field label="Request body contains">
                            <input class="input" value={draft.requestText || ''} onInput={e => set('requestText', (e.target as HTMLInputElement).value)} />
                        </Field>
                        <Field label="Response body contains">
                            <input class="input" value={draft.responseText || ''} placeholder="insufficient funds" onInput={e => set('responseText', (e.target as HTMLInputElement).value)} />
                        </Field>
                        <Field label="JSON field equals" hint="Top-level or dotted path, e.g. event or data.orderId">
                            <div class="row nowrap">
                                <select class="input" aria-label="Body" value={draft.jsonTarget || 'request'} onChange={e => set('jsonTarget', (e.target as HTMLSelectElement).value)}>
                                    <option value="request">Request</option>
                                    <option value="response">Response</option>
                                </select>
                                <input class="input" aria-label="Field" placeholder="event" value={draft.jsonPath || ''} onInput={e => set('jsonPath', (e.target as HTMLInputElement).value)} />
                                <input class="input" aria-label="Value" placeholder="order.paid" value={draft.jsonValue || ''} onInput={e => set('jsonValue', (e.target as HTMLInputElement).value)} />
                            </div>
                        </Field>
                        <Field label="Slower than (ms)">
                            <input class="input" type="number" min="0" value={draft.minMs || ''} onInput={e => set('minMs', (e.target as HTMLInputElement).value)} />
                        </Field>
                        <Field label="IP address">
                            <input class="input" value={draft.ip || ''} onInput={e => set('ip', (e.target as HTMLInputElement).value)} />
                        </Field>
                        <p class="muted small span-all">Text searches over long date ranges can be slow on large databases; a shorter range is faster.</p>
                    </div>
                )}
            </form>

            <ErrorNote error={list.error} />
            <div class="card table-card">
                {list.loading && !list.data ? (
                    <div class="center-pad"><Spinner /></div>
                ) : list.data?.logs?.length ? (
                    <div class="table-scroll">
                        <table class={`table table-click ${list.loading ? 'is-loading' : ''}`}>
                            <thead>
                                <tr>
                                    <th>Time</th>
                                    <th>Method</th>
                                    <th>Status</th>
                                    <th>URL</th>
                                    <th class="num">Duration</th>
                                    <th class="hide-sm">IP</th>
                                </tr>
                            </thead>
                            <tbody>
                                {list.data.logs.map((l: any) => (
                                    <tr key={l._id} onClick={e => !(e.target as HTMLElement).closest('a') && navigate(`/requests/${l._id}`)}>
                                        <td class="nowrap muted" title={dateTime(l.date)}>{shortDateTime(l.date)}</td>
                                        <td><MethodBadge method={l.method} /></td>
                                        <td><StatusBadge status={l.status} /></td>
                                        <td class="mono truncate url-cell"><Link to={`/requests/${l._id}`}>{l.endpoint}</Link></td>
                                        <td class={`num nowrap ${l.responseTime >= 1000 ? 'tone-warn' : ''}`}>{ms(l.responseTime)}</td>
                                        <td class="mono muted hide-sm">{l.ip}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                ) : (
                    <Empty title="No requests match">
                        {Object.keys(applied).length ? 'Try fewer filters or a wider date range.' : 'Requests show up here as soon as your app handles them.'}
                    </Empty>
                )}
                {list.data && (
                    <div class="pagination">
                        <span class="muted">
                            {list.data.estimated || usesText ? 'Many requests' : `${num(list.data.total)} request${list.data.total === 1 ? '' : 's'}`} {describeRange(applied)}
                        </span>
                        <div class="pagination-buttons">
                            {(before || after) && (
                                <button type="button" class="btn btn-sm btn-ghost" onClick={() => navigate(`/requests${toQuery(applied)}`)}>Newest</button>
                            )}
                            <button type="button" class="btn btn-sm" disabled={!list.data.newer} onClick={() => navigate(`/requests${toQuery(applied, { after: list.data.newer })}`)}>
                                Newer
                            </button>
                            <button type="button" class="btn btn-sm" disabled={!list.data.older} onClick={() => navigate(`/requests${toQuery(applied, { before: list.data.older })}`)}>
                                Older
                            </button>
                        </div>
                    </div>
                )}
            </div>

            {confirmDelete && <DeleteModal filters={applied} onClose={() => setConfirmDelete(false)} onDone={() => list.reload()} />}
        </div>
    );
};

const DeleteModal = ({ filters, onClose, onDone }: { filters: Filters; onClose: () => void; onDone: () => void }) => {
    const parts = describe(filters);
    const [typed, setTyped] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const everything = parts.length === 0 && rangeOf(filters) === 'all';
    // The exact number that will go, counted with the same filters the delete uses.
    const count = useData(() => api(`/api/logs/count${qs(apiFilters(filters))}`), []);
    const howMany = count.loading
        ? 'Counting…'
        : count.data?.count == null
          ? 'A large number of requests (counting took too long)'
          : `${num(count.data.count)} request${count.data.count === 1 ? '' : 's'}`;

    return (
        <Modal
            title="Delete requests"
            onClose={onClose}
            footer={
                <>
                    <button class="btn" onClick={onClose}>Cancel</button>
                    <button
                        class="btn btn-danger"
                        disabled={busy || count.data?.count === 0 || (everything && typed !== 'delete all')}
                        onClick={async () => {
                            setBusy(true);
                            setError(null);
                            try {
                                const res = await post('/api/logs/delete', everything ? { all: true } : apiFilters(filters));
                                toast(`Deleted ${res.deletedLogs.toLocaleString()} requests. Chart totals were kept.`);
                                onDone();
                                onClose();
                            } catch (err) {
                                setError((err as Error).message);
                            } finally {
                                setBusy(false);
                            }
                        }}
                    >
                        {busy ? 'Deleting…' : 'Delete'}
                    </button>
                </>
            }
        >
            <ErrorNote error={error} />
            <p class="delete-count"><strong>{howMany}</strong> will be permanently deleted.</p>
            {everything ? (
                <>
                    <p>No filters are set and the range is <strong>All time</strong>, so this is <strong>every stored request</strong>.</p>
                    <Field label='Type "delete all" to confirm'>
                        <input class="input" value={typed} onInput={e => setTyped((e.target as HTMLInputElement).value)} />
                    </Field>
                </>
            ) : (
                <>
                    <p>These are the requests on screen: {describeRange(filters)}{parts.length ? ', where:' : '.'}</p>
                    {parts.length > 0 && <ul class="list">{parts.map(p => <li key={p}>{p}</li>)}</ul>}
                </>
            )}
            <p class="muted small">Hourly totals are saved first, so the Overview charts keep their history. Export first if you may need the full requests later.</p>
        </Modal>
    );
};
