import { useEffect, useState } from 'preact/hooks';
import { api, del, Me, post, put } from '../api';
import { Card, CopyButton, ErrorNote, Field, Help, Link, Modal, Spinner, toast, useData } from '../components';
import { dateTime, num, relative, toLocalInput } from '../format';

export const SettingsPage = ({ me }: { me: Me; onMeChange: (m: Me) => void }) => (
    <div class="page">
        <div class="page-head"><h1>Settings</h1></div>
        <Card title="Your account">
            <dl class="facts">
                <div><dt>Email</dt><dd>{me.email}</dd></div>
                <div><dt>Role</dt><dd>{me.role === 'admin' ? 'Admin' : 'Developer'}</dd></div>
                <div><dt>Backup codes left</dt><dd class={me.backupCodesLeft <= 2 ? 'tone-warn' : ''}>{me.backupCodesLeft}</dd></div>
            </dl>
            {me.backupCodesLeft <= 2 && (
                <p class="muted small pad-x">Running low. An admin can reset your two-step sign-in so you get new codes.</p>
            )}
        </Card>
        {me.role === 'admin' && (
            <>
                <TeamSection me={me} />
                <EmailSection />
                <MaskedFieldsSection />
                <DataSection />
                <OldLogsSection />
            </>
        )}
    </div>
);

const STATUS_LABEL: Record<string, string> = { invited: 'Invite pending', 'needs-2fa': 'Sets up 2FA at next sign-in', active: 'Active' };

const TeamSection = ({ me }: { me: Me }) => {
    const users = useData(() => api('/auth/users'), []);
    const [email, setEmail] = useState('');
    const [link, setLink] = useState<{ email: string; url: string } | null>(null);
    const [error, setError] = useState<string | null>(null);

    const invite = async (address: string) => {
        setError(null);
        try {
            const res = await post('/auth/invites', { email: address });
            setLink({ email: res.email, url: window.location.origin + res.path });
            setEmail('');
            users.reload();
        } catch (err) {
            setError((err as Error).message);
        }
    };

    const act = async (fn: () => Promise<any>) => {
        try {
            const res = await fn();
            toast(res.message || 'Done');
            users.reload();
        } catch (err) {
            toast((err as Error).message, 'err');
        }
    };

    return (
        <Card title="Team">
            <form class="row pad" onSubmit={e => { e.preventDefault(); invite(email); }}>
                <input class="input grow" type="email" placeholder="dev@company.com" aria-label="Email to invite" value={email} onInput={e => setEmail((e.target as HTMLInputElement).value)} required />
                <button class="btn btn-primary">Create invite link</button>
            </form>
            <div class="pad-x"><ErrorNote error={error} /></div>
            {link && (
                <div class="note note-info pad-x">
                    <p>Send this link to <strong>{link.email}</strong>. It works once and expires in 24 hours.</p>
                    <div class="row nowrap">
                        <input class="input mono grow" readOnly value={link.url} onFocus={e => (e.target as HTMLInputElement).select()} />
                        <CopyButton text={link.url} />
                    </div>
                </div>
            )}
            {users.loading && !users.data ? (
                <div class="center-pad"><Spinner /></div>
            ) : (
                <table class="table">
                    <thead><tr><th>Person</th><th>Role</th><th>Status</th><th /></tr></thead>
                    <tbody>
                        {(users.data?.users || []).map((u: any) => {
                            const self = String(u._id) === String(me.id);
                            return (
                                <tr key={u._id}>
                                    <td>{u.email}{self && <span class="muted"> (you)</span>}</td>
                                    <td>{u.role === 'admin' ? 'Admin' : 'Developer'}</td>
                                    <td class={u.status === 'active' ? '' : 'muted'}>{STATUS_LABEL[u.status] || u.status}</td>
                                    <td class="actions">
                                        {!self && u.status === 'invited' && <button class="btn btn-ghost btn-sm" onClick={() => invite(u.email)}>New link</button>}
                                        {!self && u.status === 'active' && (
                                            <button
                                                class="btn btn-ghost btn-sm"
                                                onClick={() => confirm(`Reset two-step sign-in for ${u.email}? They'll scan a new QR code next time.`) && act(() => post(`/auth/users/${u._id}/reset-2fa`))}
                                            >
                                                Reset 2FA
                                            </button>
                                        )}
                                        {!self && u.role === 'dev' && (
                                            <button class="btn btn-danger-ghost btn-sm" onClick={() => confirm(`Remove ${u.email}?`) && act(() => del(`/auth/users/${u._id}`))}>
                                                Remove
                                            </button>
                                        )}
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            )}
            <p class="muted small pad">Admins are set in the logger config (<code>admins</code>). Locked out yourself? Run <code>npx node-api-logs invite you@company.com</code> on the server.</p>
        </Card>
    );
};

const PROVIDER_LABELS: Record<string, string> = {
    brevo: 'Brevo',
    resend: 'Resend',
    sendgrid: 'SendGrid',
    mailgun: 'Mailgun',
    postmark: 'Postmark',
    smtp: 'SMTP (Gmail, Zoho, Outlook…)',
};

const EmailSection = () => {
    const settings = useData(() => api('/api/alerts/settings'), []);
    const [form, setForm] = useState<any>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        if (settings.data) setForm({ ...settings.data, apiKey: '', smtpPassword: '' });
    }, [settings.data]);
    if (!form) return <Card title="Email for alerts"><div class="center-pad"><Spinner /></div></Card>;
    const set = (k: string, v: unknown) => setForm((f: any) => ({ ...f, [k]: v }));
    const s = settings.data;

    return (
        <Card title="Email for alerts">
            {s.customSender ? (
                <p class="pad">Alerts are sent by the <code>alerts.sendEmail</code> function in your logger config.</p>
            ) : (
                <form
                    class="form-grid pad"
                    onSubmit={async e => {
                        e.preventDefault();
                        setBusy(true);
                        setError(null);
                        try {
                            await put('/api/alerts/settings', form);
                            toast('Email settings saved');
                            settings.reload();
                        } catch (err) {
                            setError((err as Error).message);
                        } finally {
                            setBusy(false);
                        }
                    }}
                >
                    <div class="span-all"><ErrorNote error={error} /></div>
                    <Field label="Provider" hint="Hosts like Railway block SMTP; the others send over HTTPS and always work.">
                        <select class="input" value={form.provider || ''} onChange={e => set('provider', (e.target as HTMLSelectElement).value || null)}>
                            <option value="">Not set up</option>
                            {s.providers.map((p: string) => <option key={p} value={p}>{PROVIDER_LABELS[p] || p}</option>)}
                        </select>
                    </Field>
                    <Field label="Send from" hint="An address your provider lets you send from.">
                        <input class="input" type="email" value={form.fromEmail} placeholder="alerts@company.com" onInput={e => set('fromEmail', (e.target as HTMLInputElement).value)} />
                    </Field>
                    <Field label="Sender name">
                        <input class="input" value={form.fromName} onInput={e => set('fromName', (e.target as HTMLInputElement).value)} />
                    </Field>
                    {form.provider && form.provider !== 'smtp' && (
                        <Field label={form.provider === 'postmark' ? 'Server token' : 'API key'} hint={s.hasApiKey ? 'Saved. Leave empty to keep it.' : 'Stored encrypted.'}>
                            <input class="input" type="password" autocomplete="off" value={form.apiKey} placeholder={s.hasApiKey ? '••••••••' : ''} onInput={e => set('apiKey', (e.target as HTMLInputElement).value)} />
                        </Field>
                    )}
                    {form.provider === 'mailgun' && (
                        <>
                            <Field label="Mailgun domain">
                                <input class="input" value={form.mailgunDomain} placeholder="mg.company.com" onInput={e => set('mailgunDomain', (e.target as HTMLInputElement).value)} />
                            </Field>
                            <Field label="Region">
                                <select class="input" value={form.mailgunRegion} onChange={e => set('mailgunRegion', (e.target as HTMLSelectElement).value)}>
                                    <option value="us">US</option>
                                    <option value="eu">EU</option>
                                </select>
                            </Field>
                        </>
                    )}
                    {form.provider === 'smtp' && (
                        <>
                            <Field label="SMTP host"><input class="input" value={form.smtpHost} placeholder="smtp.gmail.com" onInput={e => set('smtpHost', (e.target as HTMLInputElement).value)} /></Field>
                            <Field label="Port"><input class="input" type="number" value={form.smtpPort} onInput={e => set('smtpPort', Number((e.target as HTMLInputElement).value))} /></Field>
                            <Field label="Username"><input class="input" value={form.smtpUser} onInput={e => set('smtpUser', (e.target as HTMLInputElement).value)} /></Field>
                            <Field label="Password" hint={s.hasSmtpPassword ? 'Saved. Leave empty to keep it.' : 'For Gmail, use an app password.'}>
                                <input class="input" type="password" autocomplete="off" value={form.smtpPassword} placeholder={s.hasSmtpPassword ? '••••••••' : ''} onInput={e => set('smtpPassword', (e.target as HTMLInputElement).value)} />
                            </Field>
                            <label class="check"><input type="checkbox" checked={form.smtpSecure} onChange={e => set('smtpSecure', (e.target as HTMLInputElement).checked)} /> Use TLS from the start (port 465)</label>
                        </>
                    )}
                    <Field label="Dashboard URL" hint="Your app's address, so emails can link to the request.">
                        <input class="input" value={form.dashboardUrl} placeholder="https://api.company.com" onInput={e => set('dashboardUrl', (e.target as HTMLInputElement).value)} />
                    </Field>
                    <div class="row span-all">
                        <button class="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
                        <button
                            type="button"
                            class="btn"
                            onClick={async () => {
                                try {
                                    const res = await post('/api/alerts/test');
                                    toast(res.message);
                                } catch (err) {
                                    toast((err as Error).message, 'err');
                                }
                                settings.reload();
                            }}
                        >
                            Send test email
                        </button>
                    </div>
                </form>
            )}
            {(s.lastError || s.lastSentAt) && (
                <div class="pad-x pad-b">
                    {s.lastError && (!s.lastSentAt || new Date(s.lastErrorAt) > new Date(s.lastSentAt)) ? (
                        <div class="note note-err">Last send failed {relative(s.lastErrorAt)}: {s.lastError}</div>
                    ) : (
                        <p class="muted small">Last email sent {relative(s.lastSentAt)}.</p>
                    )}
                </div>
            )}
        </Card>
    );
};

const DataSection = () => {
    const info = useData(() => api('/api/summaries'), []);
    const [before, setBefore] = useState('');

    return (
        <Card title="Stored data">
            <div class="pad stack">
                <p>
                    To delete requests, filter them on the <a href={`${document.documentElement.dataset.base}/requests`}>Requests</a> page and choose <strong>Delete matching</strong>.
                    Hourly totals are kept so the charts still show history.
                </p>
                <p class="muted">
                    Hourly totals stored: {info.data ? num(info.data.count) : '…'}
                    {info.data?.oldest && <> · oldest from {dateTime(info.data.oldest)}</>}
                </p>
                <form
                    class="row"
                    onSubmit={async e => {
                        e.preventDefault();
                        const label = before ? `before ${dateTime(new Date(before))}` : 'all of them';
                        if (!confirm(`Delete hourly totals ${label}? Charts for that period will be empty.`)) return;
                        try {
                            const res = await post('/api/summaries/delete', before ? { before: new Date(before).toISOString() } : {});
                            toast(`Deleted ${num(res.deleted)} hourly totals`);
                            info.reload();
                        } catch (err) {
                            toast((err as Error).message, 'err');
                        }
                    }}
                >
                    <label class="inline-field">
                        Delete totals before
                        <input class="input" type="datetime-local" value={before} max={toLocalInput(new Date())} onChange={e => setBefore((e.target as HTMLInputElement).value)} />
                    </label>
                    <button class="btn btn-danger-ghost">{before ? 'Delete older totals' : 'Delete all totals'}</button>
                </form>
            </div>
        </Card>
    );
};

/** Logs saved before v3 hold secrets as sent; admins can mask them in the background. */
const OldLogsSection = () => {
    const status = useData(() => api('/api/maintenance/mask-old-logs'), []);
    const [confirming, setConfirming] = useState(false);
    const [busy, setBusy] = useState(false);
    const [extra, setExtra] = useState('');
    const [startError, setStartError] = useState<string | null>(null);
    const task = status.data?.task;
    const settings = status.data?.settings;
    const remaining: number | null | undefined = status.data?.remaining;
    const running = !!task?.running;

    // Follow progress while it runs.
    useEffect(() => {
        if (!running) return;
        const timer = setInterval(() => status.reload(), 2000);
        return () => clearInterval(timer);
    }, [running]);

    const start = async () => {
        setBusy(true);
        setStartError(null);
        try {
            await post('/api/maintenance/mask-old-logs', { extraFields: extra });
            toast('Masking started. You can leave this page.');
            setConfirming(false);
            setExtra('');
            status.reload();
        } catch (err) {
            setStartError((err as Error).message);
        } finally {
            setBusy(false);
        }
    };

    if (!status.data) return null;
    if (!running && remaining === 0 && !task) return null;
    const pctDone = task?.total ? Math.min(100, (task.done / task.total) * 100) : 0;

    return (
        <Card
            title="Secrets in logs from before v3"
            actions={
                <Help label="What does masking old logs change?">
                    <strong>What masking changes</strong>
                    <p>In each log saved before v3:</p>
                    <ul class="list">
                        <li>Secret fields in request and response bodies, such as <code>password</code>, <code>token</code>, <code>apiKey</code>, <code>otp</code>, <code>pin</code>, <code>cvv</code>, the masked fields above and any extra fields you enter when you start, become <code>********</code>. Names match whole words, so <code>password</code> also covers <code>newPassword</code> and <code>pin</code> covers <code>transactionPin</code>.</li>
                        <li>The <code>Authorization</code>, <code>Cookie</code>, <code>Set-Cookie</code> and <code>X-API-Key</code> headers become <code>********</code>.</li>
                        <li>Secrets in URLs, like <code>?token=…</code>, become <code>********</code>.</li>
                        <li>Secrets in console output, like <code>password=…</code>, bearer tokens, JWTs and passwords in connection strings, become <code>********</code>.</li>
                        <li>Bodies move to the store-once format, so identical bodies are kept once and the database gets smaller.</li>
                    </ul>
                    <p><strong>Unchanged:</strong> emails and every other field, the URL path, status, timing, dates, IP, and the Overview charts.</p>
                    <p class="muted">The original values are overwritten in your database and can't be recovered. Logs saved by v3 are already masked and aren't touched.</p>
                </Help>
            }
        >
            <div class="pad stack">
                {running ? (
                    <>
                        <p>
                            Masking old logs… <strong>{num(task.done)}</strong> of {num(task.total)}. You can leave this page; it carries on in the background.
                        </p>
                        <span class="bar-track"><span class="bar-fill fill-ok" style={{ width: `${pctDone}%` }} /></span>
                    </>
                ) : remaining === 0 ? (
                    <p class="muted">
                        All logs are masked.{task?.status === 'done' && ` The last run masked ${num(task.done)} logs, ${relative(task.finishedAt)}.`}
                        {task?.extraFields?.length ? ` Extra fields: ${task.extraFields.join(', ')}.` : ''}
                    </p>
                ) : (
                    <>
                        <p>
                            {remaining == null ? 'Some logs' : <strong>{num(remaining)} logs</strong>} saved before v3 still contain passwords, tokens and other
                            secrets exactly as they were sent. Until they are masked, they show unmasked here and in exports.
                        </p>
                        <div class="note note-warn">
                            <strong>Before you start:</strong> this permanently changes these logs in your database. The original passwords, tokens and keys are
                            overwritten with <code>********</code> and can't be recovered. If you might need them, export the old logs first from{' '}
                            <Link to="/requests?range=all">Requests (All time) → Export</Link>.
                        </div>
                        {task?.stalled && (
                            <div class="note note-warn">
                                The last run stopped at {num(task.done)} of {num(task.total)}, probably because the server restarted. Start it again to
                                continue; logs already masked are skipped.
                            </div>
                        )}
                        {task?.status === 'failed' && <div class="note note-err">The last run failed: {task.error}</div>}
                        <div>
                            <button class="btn btn-danger-ghost" onClick={() => setConfirming(true)}>Mask secrets in old logs…</button>
                        </div>
                    </>
                )}
            </div>
            {confirming && (
                <Modal
                    title="Mask secrets in old logs"
                    onClose={() => setConfirming(false)}
                    footer={
                        <>
                            <button class="btn" onClick={() => setConfirming(false)}>Cancel</button>
                            <button class="btn btn-danger" disabled={busy} onClick={start}>
                                {busy ? 'Starting…' : remaining ? `Mask ${num(remaining)} logs` : 'Mask old logs'}
                            </button>
                        </>
                    }
                >
                    <ErrorNote error={startError} />
                    <p>
                        This permanently replaces passwords, tokens, API keys and other secrets in {remaining ? <strong>{num(remaining)} old logs</strong> : 'old logs'} with{' '}
                        <code>********</code>. Emails and everything else stay as they are.
                    </p>
                    {settings && (
                        <div class="stack-sm">
                            <span class="field-label">Masked already (built in{settings.added.length ? ' + your redact.add' : ''})</span>
                            <div class="tags">
                                {settings.fields.map((f: string) => (
                                    <code key={f} class={settings.added.includes(f) ? 'tag-added' : ''}>{f}</code>
                                ))}
                            </div>
                            <span class="muted small">Headers: {settings.headers.join(', ')}. Matching ignores case, _ and -.</span>
                            {settings.removed.length > 0 && <span class="muted small">Not masked (your redact.remove): {settings.removed.join(', ')}</span>}
                        </div>
                    )}
                    <Field
                        label="Also mask these fields (optional)"
                        hint="Separate with commas. They apply to this run only; to mask them in new logs too, add them to redact.add in your logger setup."
                    >
                        <input class="input" value={extra} placeholder="nin, walletPhrase" onInput={e => setExtra((e.target as HTMLInputElement).value)} />
                    </Field>
                    <p><strong>This can't be undone.</strong> Export the old logs first if you might need the original values.</p>
                    <p class="muted small">It runs in the background in small batches with short pauses, so your app keeps responding. You can leave this page.</p>
                </Modal>
            )}
        </Card>
    );
};

const norm = (name: string) => name.toLowerCase().replace(/[_\-\s]/g, '');
const sameField = (a: string) => (b: string) => norm(a) === norm(b);

/** Which fields are masked before logs are saved: built in, from code, and added here. */
const MaskedFieldsSection = () => {
    const data = useData(() => api('/api/masking'), []);
    const [input, setInput] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const d = data.data;

    const save = async (add: string[], remove: string[], message: string) => {
        setBusy(true);
        setError(null);
        try {
            await put('/api/masking', { add, remove });
            data.reload();
            toast(message);
            return true;
        } catch (err) {
            setError((err as Error).message);
            return false;
        } finally {
            setBusy(false);
        }
    };

    if (!d) return null;
    const ownAdd: string[] = d.dashboard.add;
    const ownRemove: string[] = d.dashboard.remove;

    const addFields = async (e: Event) => {
        e.preventDefault();
        const names = input.split(',').map(s => s.trim()).filter(Boolean);
        if (!names.length) return;
        if (await save([...ownAdd, ...names], ownRemove, `Now masking ${names.join(', ')} in new logs`)) setInput('');
    };

    const BuiltIn = ({ names }: { names: string[] }) => (
        <div class="tags">
            {names.map(f => {
                const offInCode = (d.code.remove as string[]).some(sameField(f));
                const off = offInCode || ownRemove.some(sameField(f));
                return (
                    <span key={f} class={`field-chip ${off ? 'off' : ''}`} title={off ? 'Not masked' : 'Masked'}>
                        <code>{f}</code>
                        {offInCode ? (
                            <span class="chip-note">off in code</span>
                        ) : off ? (
                            <button type="button" class="chip-btn" disabled={busy} title={`Mask ${f} again`}
                                onClick={() => save(ownAdd, ownRemove.filter(r => !sameField(f)(r)), `Masking ${f} again`)}>
                                Mask again
                            </button>
                        ) : (
                            <button type="button" class="chip-x" disabled={busy} aria-label={`Stop masking ${f}`} title={`Stop masking ${f}`}
                                onClick={() => {
                                    if (!confirm(`Stop masking "${f}"?\n\nNew logs will store it exactly as sent, readable by everyone with dashboard access.`)) return;
                                    save(ownAdd, [...ownRemove, f], `Stopped masking ${f}`);
                                }}>
                                ×
                            </button>
                        )}
                    </span>
                );
            })}
        </div>
    );

    return (
        <Card
            title="Masked fields"
            actions={
                <Help label="How masking works">
                    <strong>How masking works</strong>
                    <p>Before a log is saved, any field with one of these names becomes <code>********</code>, at any depth and inside arrays, in request bodies, response bodies, headers and URL query strings. Empty values stay empty.</p>
                    <p>A name matches whole words in a field's name, ignoring case, <code>_</code> and <code>-</code>: <code>password</code> also masks <code>newPassword</code> and <code>confirm_password</code>, and <code>pin</code> masks <code>transactionPin</code> and <code>pins</code>, but not <code>shipping</code> or <code>spinner</code>.</p>
                    <p>Use dots for one exact place: <code>deviceInfo.uniqueId</code> masks <code>uniqueId</code> only inside <code>deviceInfo</code>. Yes/no values (<code>hasPin: true</code>) are kept.</p>
                    <p>Console output is masked too: <code>password=…</code>, <code>"token": "…"</code>, bearer tokens, JWTs and passwords inside connection strings.</p>
                    <p>Changes apply to new logs straight away on this server and within {d.refreshSeconds} seconds on your other servers. Logs already saved don't change; for logs from before v3, use "Secrets in logs from before v3" below.</p>
                    <p class="muted">Fields set with the <code>redact</code> option in your code are shown too, and can only be changed in code.</p>
                </Help>
            }
        >
            <div class="pad stack">
                <p class="muted">These are replaced with <code>********</code> before anything is saved, so they never reach your database.</p>
                <ErrorNote error={error} />
                <form class="row" onSubmit={addFields}>
                    <input class="input grow" value={input} placeholder="Add fields, e.g. passcode, bvn, nin" aria-label="Fields to mask"
                        onInput={e => setInput((e.target as HTMLInputElement).value)} />
                    <button class="btn btn-primary" disabled={busy || !input.trim()}>Add</button>
                </form>

                <div class="stack-sm">
                    <span class="field-label">Your fields</span>
                    {ownAdd.length || d.code.add.length ? (
                        <div class="tags">
                            {(d.code.add as string[]).map(f => (
                                <span key={`code-${f}`} class="field-chip added" title="Set with the redact option in your code">
                                    <code>{f}</code><span class="chip-note">in code</span>
                                </span>
                            ))}
                            {ownAdd.map(f => (
                                <span key={f} class="field-chip added">
                                    <code>{f}</code>
                                    <button type="button" class="chip-x" disabled={busy} aria-label={`Remove ${f}`} title={`Stop masking ${f}`}
                                        onClick={() => save(ownAdd.filter(a => a !== f), ownRemove, `Stopped masking ${f}`)}>
                                        ×
                                    </button>
                                </span>
                            ))}
                        </div>
                    ) : (
                        <span class="muted small">None yet. Add the secret fields your API uses, like passcode or bvn.</span>
                    )}
                </div>

                <div class="stack-sm">
                    <span class="field-label">Built in</span>
                    <BuiltIn names={d.builtInFields} />
                </div>
                <div class="stack-sm">
                    <span class="field-label">Headers</span>
                    <BuiltIn names={d.builtInHeaders} />
                </div>
            </div>
        </Card>
    );
};
