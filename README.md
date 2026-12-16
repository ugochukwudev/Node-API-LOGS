# node-api-logs

Request logging, queued-job tracking, email alerts and a secure dashboard for Node.js APIs. Everything is stored in **your own MongoDB**: the full request and response of every call, with passwords, PINs and tokens masked before anything is saved.

Built for teams that handle money and personal data: secrets never reach the database, sensitive routes can keep no body at all, and every dashboard sign-in, view and export is recorded.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/overview-dark.png">
  <img alt="Overview: requests per day by outcome, with a line for the average response time, plus totals, slowest endpoints and status codes" src="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/overview-light.png">
</picture>

**See everything**
- **Every request, in full**: method, URL, status, duration, IP, headers, request and response bodies, and whatever your code logged to the console while handling it.
- **Search anything**: date range, status (`5xx`, `401,403`), URL, IP, duration, console output, body text, or a JSON field such as `event = order.paid`.
- **Queued jobs**: each job's payload, result or error and console output, linked to the request that queued it.
- **Email alerts that don't flood you**: on the first error, N failures in a row, or a spike, with a cap on emails per problem.

**Keep secrets out**
- **Masked before saving**: `password`, `pin`, `token`, `otp` and more, matched as whole words, so `newPassword` and `transactionPin` are caught too. Add your own fields from the dashboard.
- **Console output is masked too**: `password=…`, JSON fields, bearer tokens, JWTs, and passwords inside connection strings.
- **Keep nothing on sensitive routes**: no body, or only the fields you list, for sign-in, KYC or transfers.

**Control who sees it**
- **Two-step sign-in** (password and authenticator app) for everyone, invite links, and limits on wrong attempts per account and per IP.
- **Access log**: who signed in, failed, viewed, searched, exported or changed what, when, and from which IP.
- **Owner-only exports**, an optional **IP allowlist**, and roles set in code, not in the dashboard.

## Contents

[Supported](#supported) · [Quick start](#quick-start) · [First sign-in](#first-sign-in) · [Requests](#requests) · [Masking](#what-gets-masked) · [Sensitive routes](#keeping-less-on-sensitive-routes) · [Who can do what](#who-can-do-what) · [Access log](#access-log) · [Jobs](#queued-jobs) · [Alerts](#alerts) · [Your data](#your-data) · [Options](#options) · [Production checklist](#production-checklist) · [Security](#security) · [Performance](#performance) · [Upgrading from v2](#upgrading-from-v2)

## Supported

| | |
| --- | --- |
| **Frameworks** | Express, Fastify, NestJS (on its Express or Fastify platform) |
| **Queues** | Bull, BullMQ, Agenda, pg-boss, and anything else with `trackJob()` |
| **Alert email** | Brevo, Resend, SendGrid, Mailgun, Postmark, SMTP, or your own function |
| **Runtime** | Node.js 18+, MongoDB 4.4+ |

Using another framework or queue? [Open an issue](https://github.com/ugochukwudev/Node-API-LOGS/issues).

## Quick start

```bash
npm install node-api-logs
```

### Express

```js
const express = require('express');
const { createExpressLogger } = require('node-api-logs');

const app = express();
app.set('trust proxy', 1);  // the number of proxies in front of your app, so IPs are real
app.use(express.json());

// Add before your routes
createExpressLogger({
  app,
  mongoUri: process.env.MONGODB_URI,
  jwtSecret: process.env.LOGS_JWT_SECRET, // required: a long random string
  admins: ['cto@company.com'],             // required: the first one is the account owner
  beginswith: ['/api', '/webhooks'],       // optional: only log these paths
});

app.listen(3000);
```

### Fastify

```js
const Fastify = require('fastify');
const { fastifyLogger } = require('node-api-logs');

const app = Fastify({ trustProxy: 1 });
await app.register(fastifyLogger, {
  mongoUri: process.env.MONGODB_URI,
  jwtSecret: process.env.LOGS_JWT_SECRET,
  admins: ['cto@company.com'],
});
```

### NestJS (Express or Fastify platform)

```ts
import { NestFactory } from '@nestjs/core';
import { setupNestLogger } from 'node-api-logs';

const app = await NestFactory.create(AppModule);
await setupNestLogger(app, {
  mongoUri: process.env.MONGODB_URI,
  jwtSecret: process.env.LOGS_JWT_SECRET,
  admins: ['cto@company.com'],
});
await app.listen(3000);
```

The dashboard is at `/logs` on your app. The logger **refuses to start** without `jwtSecret` (or the `node_api_logger_jwtSecret` environment variable) and at least one admin.

## First sign-in

1. Start your app. For each admin who hasn't set up yet, the console prints a one-time setup link:
   ```
   node-api-logs: admin setup link for cto@company.com (valid 24h, single use): /logs/invite/…
   ```
2. Open it on your app's address (e.g. `https://api.company.com/logs/invite/…`), choose a password, and scan the QR code with **Google Authenticator** (or Microsoft Authenticator, Authy, 1Password).
3. Save the 10 backup codes. Each one signs you in once if you lose your phone.

From then on, sign in at `/logs` with email, password and the 6-digit code.

<table>
  <tr>
    <td width="25%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/auth-invite-dark.png">
        <img alt="Choose a password from the setup link" src="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/auth-invite-light.png">
      </picture>
      <br><sub><b>1.</b> Open the setup link and choose a password</sub>
    </td>
    <td width="25%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/auth-qr-dark.png">
        <img alt="QR code to scan with an authenticator app" src="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/auth-qr-light.png">
      </picture>
      <br><sub><b>2.</b> Scan the QR code and enter the 6-digit code</sub>
    </td>
    <td width="25%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/auth-backup-dark.png">
        <img alt="Ten one-time backup codes" src="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/auth-backup-light.png">
      </picture>
      <br><sub><b>3.</b> Save your backup codes</sub>
    </td>
    <td width="25%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/auth-code-dark.png">
        <img alt="Two-step sign-in asking for the 6-digit code" src="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/auth-code-light.png">
      </picture>
      <br><sub><b>Every sign-in:</b> password, then the code from your app</sub>
    </td>
  </tr>
</table>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/login-dark.png">
  <img alt="Sign-in page over a live stream of request logs" src="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/login-light.png">
</picture>

**Adding developers:** in **Settings → Team**, enter their email and copy the invite link. Send it yourself. It works once and expires in 24 hours. They choose their own password and set up their authenticator.

**Forgot your password?** Run `npx node-api-logs invite you@company.com` on the server for a new setup link (see [Server commands](#server-commands)).

## Requests

Every request, newest first. Choose a date range (last 24 hours, 7 days, 30 days, all time or custom), filter by status, method, URL, IP, duration, console output, body text or a JSON field, and page through any number of results.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/requests-dark.png">
  <img alt="Requests list with date range, method and status filters" src="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/requests-light.png">
</picture>

Open one to see its request and response bodies, headers and console output, with secrets already masked. Here `transactionPin` is caught by the built-in `pin`, `bvn` was added in code, and `deviceInfo.uniqueId` in the dashboard:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/request-detail-dark.png">
  <img alt="A transfer request whose transactionPin, bvn and deviceInfo.uniqueId fields show as ********" src="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/request-detail-light.png">
</picture>

The **Overview** page shows totals, error rate, average response time, requests per day (or hour) by outcome with a line for average response time, the slowest endpoints and status codes, for a preset or custom date range.

## What gets masked

Before anything is saved, these become `********` in request bodies, response bodies, headers, URL query strings and console output, at any depth and inside arrays.

**Fields:** `password`, `passwd`, `pwd`, `passcode`, `passphrase`, `secret`, `token`, `apiKey`, `authorization`, `cookie`, `otp`, `totp`, `pin`, `cvv`, `cardNumber`, `ssn`, `privateKey`, `mnemonic`, `seedPhrase`
**Headers:** `Authorization`, `Cookie`, `Set-Cookie`, `X-API-Key`

**Names match whole words** in a field's name, ignoring case, `_` and `-`:

| Name | Masks | Leaves alone |
| --- | --- | --- |
| `password` | `password`, `newPassword`, `confirm_password`, `passwords` | `passport` |
| `pin` | `pin`, `transactionPin`, `newPin`, `pins` | `shipping`, `spinner`, `pinned` |
| `token` | `token`, `accessToken`, `fcmToken`, `refresh_token` | `tokenizer` |

```json
// sent:   { "email": "ada@company.com", "newPassword": "hunter2", "transactionPin": "1234", "hasPin": true, "otp": "" }
// stored: { "email": "ada@company.com", "newPassword": "********", "transactionPin": "********", "hasPin": true, "otp": "" }
```

Empty values stay empty, so you can still tell "not sent" from "sent", and yes/no values (`hasPin: true`) are kept. Everything else is kept as sent.

**Add your own fields in the dashboard.** In **Settings → Masked fields**, admins type names like `bvn, nin, qrcode, signedUrl`. Changes apply to new logs straight away, and within 30 seconds on your other servers, with no redeploy.

- Use dots for one exact place: `deviceInfo.uniqueId` masks `uniqueId` only inside `deviceInfo`.
- Switch a built-in name off with its ×, or switch off a single field a word catches (say `tokenType`) by removing just that name.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/masked-fields-dark.png">
  <img alt="Masked fields settings: your fields, built-in fields and headers, each with a button to switch it off" src="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/masked-fields-light.png">
</picture>

You can also set them in code; the dashboard shows these as "in code" and only code can change them:

```js
createExpressLogger({ ..., redact: { add: ['bvn', 'nin'], remove: ['tokenType'] } });
```

**Console output is masked by pattern**: `password=…`, `"token": "…"`, `{ pin: '1234' }`, `?token=…`, bearer tokens, JWTs (`eyJ…`) and passwords inside connection strings (`mongodb://user:…@`). It covers job output and job errors too.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/console-masked-dark.png">
  <img alt="Console output of a change-password request, with currentPassword, newPassword and newPin shown as ********" src="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/console-masked-light.png">
</picture>

Free text can't be masked perfectly, so still avoid logging secrets yourself.

## Keeping less on sensitive routes

Masking hides named fields. Some routes carry personal data with no single secret field: BVN, NIN, addresses, KYC documents, bank details. For those, keep no body, or only the fields you list:

```js
createExpressLogger({
  ...,
  bodies: [
    // Nothing from sign-in, KYC or card routes
    { routes: ['/api/auth/*', '/api/kyc/*', '/api/cards/*'], request: 'none', response: 'none' },
    // Only these fields from money routes (dots reach inside objects and arrays)
    { routes: ['/api/transfers*'], request: ['amount', 'currency'], response: ['status', 'data.reference'] },
  ],
});
```

Routes use the same patterns as `specifics`: exact paths, prefixes ending in `*`, or `RegExp`s. The first matching rule wins. The request is still logged with its method, URL, status, timing, IP, headers and console output, and its body shows `[not kept for this route]`. Whatever is kept is masked as usual.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/body-rule-dark.png">
  <img alt="A KYC request whose body shows [not kept for this route]" src="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/body-rule-light.png">
</picture>

## Who can do what

Roles come from your config, so a stolen dashboard login can't promote anyone.

| | Owner (first email in `admins`) | Other admins | Developers (invited) |
| --- | :---: | :---: | :---: |
| View requests, jobs and the Overview | ✓ | ✓ | ✓ |
| Create alert rules for themselves | ✓ | ✓ | ✓ |
| **Export logs** | ✓ | only if in `exporters` | only if in `exporters` |
| Delete logs, change masked fields, mask old logs | ✓ | ✓ | |
| Invite and remove people, reset 2FA, email settings, team alert rules | ✓ | ✓ | |
| Read the access log | ✓ | ✓ | |

- **Admins** are the emails in `admins`. To make someone an admin, add their email and redeploy. You can read the list from an env var: `admins: process.env.LOGS_ADMINS.split(',')`.
- **Exports** are a full copy of your logs, so by default only the owner can make one. Allow others with `exporters: ['ops@company.com']`. Everyone else doesn't see the Export button, and a direct request is refused and recorded.
- **IP allowlist**: with `dashboardIps: ['203.0.113.7', '10.8.0.0/16']` (or the `node_api_logger_dashboardIps` env var), the dashboard answers only those addresses. Everyone else gets a plain 404, as if it didn't exist.

## Access log

Admins see every dashboard action in **Access log**: sign-ins, failed and blocked attempts, sign-outs, list views and searches with their filters, opened requests and jobs, exports, deletes, and changes to settings, alerts and the team. Each entry has who, when, the IP and the raw `X-Forwarded-For` header. Filter by person, action, IP or failures only.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/access-log-dark.png">
  <img alt="Access log listing sign-ins, failed sign-ins from one IP, a refused export, a search and an export" src="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/access-log-light.png">
</picture>

Nothing in the dashboard can delete it. Entries expire after 365 days.

## Queued jobs

Wrap the queue or scheduler instances you already have. Your job code and data don't change.

```js
const { trackBullQueue, trackBullMQQueue, bullmqProcessor, trackAgenda, trackPgBoss, trackJob } = require('node-api-logs');

// Bull
const emails = trackBullQueue(new Queue('emails'));
emails.process(async job => sendEmail(job.data));

// BullMQ
const queue = trackBullMQQueue(new Queue('emails', { connection }));
new Worker('emails', bullmqProcessor('emails', async job => sendEmail(job.data)), { connection });

// Agenda (call before agenda.define)
trackAgenda(agenda);

// pg-boss (call before boss.work)
trackPgBoss(boss);

// Anything else
await trackJob('send-invoice', { orderId }, () => sendInvoice(orderId));
```

Each run shows its status (waiting, delayed, active, completed, failed), masked payload, result or error, attempts, duration and console output.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/job-detail-dark.png">
  <img alt="A failed payout job with its error, payload and console output" src="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/job-detail-light.png">
</picture>

A job queued while your code handles a request is linked to that request both ways, with nothing to pass along yourself. Open a partner's webhook and see the jobs it started, and whether they failed:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/webhook-jobs-dark.png">
  <img alt="A Paystack webhook request listing the two jobs it queued: a completed receipt email and a failed payout" src="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/webhook-jobs-light.png">
</picture>

## Alerts

**1. Set up email** in **Settings → Email for alerts** (admins): pick a provider and paste its API key. Keys are stored encrypted and never shown again. Set **Dashboard URL** so emails link straight to the request.

| Provider | Sends via |
| --- | --- |
| Brevo, Resend, SendGrid, Mailgun (US/EU), Postmark | HTTPS. Works on hosts that block SMTP, such as Railway. |
| SMTP (Gmail, Zoho, Outlook…) | SMTP. Needs `npm install nodemailer`. |
| Your own function | Anything (Amazon SES, internal services) |

```js
createExpressLogger({ ..., alerts: { sendEmail: async ({ to, from, subject, text, html }) => { /* … */ } } });
```

**2. Create rules** in **Alerts**. Anyone can create rules for themselves; admins can create team rules that email everyone. A rule matches on status (`5xx`, `500,502`), URL text and slow requests (over N ms).

- **When:**
  - on the first match;
  - when one endpoint matches **N times in a row** (any other response, such as a 200, starts the count again);
  - or on a **spike** (N matches within M minutes).
- **How often:**
  - **once per problem**;
  - or **again every X minutes while it continues**, with an optional **limit on emails**. Matches in between are counted into the next email ("Plus 340 more"), and the last email says it's the last.

A problem is over when the endpoint responds normally again (for in-a-row rules) or after an hour without matches; a new failure after that alerts again. With several servers running, each alert is still sent once.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/alert-form-dark.png">
  <img alt="Alert rule: email when /webhooks returns 5xx 10 times in a row, at most every 15 minutes, up to 5 emails" src="https://raw.githubusercontent.com/ugochukwudev/Node-API-LOGS/v3.0.0/docs/images/alert-form-light.png">
</picture>

A **daily summary** email (yesterday's requests, errors and slowest endpoints) can be turned on per person.

## Your data

- **Export** (the owner, or `exporters`): on **Requests**, filter, then **Export** as CSV (Excel/Sheets), Excel (.xlsx, up to 100,000 rows), SQLite (one file you can query with SQL; needs Node 22.5+ on the server) or JSON Lines. These are open formats you can read without this package. Downloads start at once, stream straight to your browser (no copy is kept on the server), and are recorded in the access log.
- **Delete**: admins filter on **Requests** and choose **Delete matching**. It deletes exactly what the list shows (date range plus filters) and tells you how many first. Hourly totals are saved, so Overview charts keep their history. Nothing is ever deleted automatically.
- **Hourly totals** can be deleted too, in **Settings → Stored data**.
- **Logs from before v3** stored secrets as sent. Admins can mask them with **Settings → Secrets in logs from before v3**. See [Upgrading from v2](#upgrading-from-v2).

## Options

| Option | Default | |
| --- | --- | --- |
| `mongoUri` | required | MongoDB connection string. If Mongoose is already connected, that connection is used. |
| `admins` | required | Admin emails. Roles follow this list on every sign-in. The first one is the owner. |
| `jwtSecret` | `node_api_logger_jwtSecret` env | Signs dashboard sessions. Required. |
| `encryptionKey` | `node_api_logger_encryptionKey` env, else derived from `jwtSecret` | Encrypts authenticator secrets and email API keys. Set it if you may rotate `jwtSecret`; otherwise rotating it means everyone sets up 2FA again. |
| `exporters` | the owner | Emails allowed to export logs. |
| `dashboardIps` | `node_api_logger_dashboardIps` env, else anyone | Only these IPs or CIDR ranges can open the dashboard; everyone else gets a 404. |
| `dashboardPath` | `/logs` | Where the dashboard lives, e.g. `/_logs`. |
| `beginswith` | all paths | Only log paths starting with these prefixes. |
| `specifics` | none | Never log these paths: exact (`'/health'`), prefix (`'/internal/*'`) or `RegExp`. The query string is ignored. |
| `redact` | built-in list | `{ add: ['bvn'], remove: ['tokenType'] }`. Easier: **Settings → Masked fields**. |
| `bodies` | keep all (masked) | Per-route rules, see [Keeping less on sensitive routes](#keeping-less-on-sensitive-routes). |
| `maxBodyBytes` | `1048576` (1 MB) | Largest request or response body kept. Longer bodies are cut and marked `[TRUNCATED]`. |
| `alerts.sendEmail` | none | Send alert emails with your own function (see [Alerts](#alerts)). |

## Server commands

Run on the server, with `MONGODB_URI` set (or `--mongo-uri`):

```bash
npx node-api-logs invite you@company.com --url https://api.company.com   # setup link (new people, lost password)
npx node-api-logs reset-2fa you@company.com                               # set up the authenticator again
npx node-api-logs mask-old-logs --add bvn,nin                             # mask secrets in logs saved before v3 (also a button in Settings)
npx node-api-logs cleanup-bodies                                          # delete stored bodies no log uses
```

Use `--path /_logs` with `invite` if you changed `dashboardPath`.

## Production checklist

For an API that handles money or personal data:

1. **Secrets from the environment**: `jwtSecret` and `encryptionKey` from env vars, never in code.
2. **`trust proxy` set to the number of proxies** in front of your app (for example `2` on Railway, `1` behind one load balancer), never `true`. Otherwise IPs in the logs, the access log and the sign-in limit can be faked with an `X-Forwarded-For` header.
3. **Your field names** in **Settings → Masked fields**: national IDs, QR codes, signed URLs, device IDs.
4. **`bodies` rules** for sign-in, KYC, card and transfer routes.
5. **`exporters`** left at the default (the owner) unless someone else truly needs full copies.
6. **`dashboardIps`** if your team works from fixed IPs or a VPN.
7. **Upgrading from v2?** Mask the old logs, after step 3 (see below).

## Security

- **Sign-in**: email, password and authenticator code for every user; a password alone opens nothing. Each code works once, and backup codes are stored as hashes. An unknown email takes as long to reject as a wrong password.
- **Limits**: 5 wrong passwords or codes lock an account for 15 minutes. Separately, 20 failed sign-in steps from one IP, across any accounts, block that IP for 15 minutes on every server. IPv6 addresses count by their /64.
- **Roles and links**: admins come from config. Invite and setup links are single-use, expire after 24 hours, and only their hashes are stored.
- **Sessions**: cookies are `HttpOnly`, `SameSite=Lax`, `Secure` over HTTPS, scoped to the dashboard path, and last an hour.
- **IPs**: taken from your framework (Express `req.ip`, Fastify `request.ip`), so they follow your `trust proxy` setting and are never the first, client-supplied `X-Forwarded-For` value. The full header is still stored, as evidence.
- **The page**: a strict Content-Security-Policy, no framing, and logged values are always shown as text. CSV exports neutralise spreadsheet formulas.
- **Masking happens before hashing and saving**, so real secrets are never stored or fingerprinted.

Found a security issue? Please report it privately (GitHub → **Security** → **Report a vulnerability**) instead of opening a public issue.

## Performance

Logging adds no database work to your requests. Logs are buffered and written in batches about once a second, after responses are sent; masking, deduplication and alert checks happen at that point. Each unique body is stored once and reused, which keeps the database small. The dashboard is about 55 KB gzipped and only loads when someone opens it.

Memory stays bounded whatever your traffic does:

| Limit | Value |
| --- | --- |
| Console lines per request | 500 |
| Length of one console line | 16 KB |
| Request or response body | `maxBodyBytes` (1 MB) |
| Logs waiting to be written | 5,000, and 64 MB |

If MongoDB is slow or down, new logs are dropped with one warning a minute, and your app keeps running. In a soak test of 40,000 requests (with console output, masking, aborted requests and failed sign-ins), the heap stayed flat at about 28 MB.

## Upgrading from v2

See [MIGRATION.md](https://github.com/ugochukwudev/Node-API-LOGS/blob/v3.0.0/MIGRATION.md). In short: add `jwtSecret` and `admins`, everyone sets up two-step sign-in, then add your field names and mask the old logs, which v2 stored with secrets as sent.

## License

MIT
