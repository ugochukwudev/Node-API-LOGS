# node-api-logs

Request logging, queued-job tracking, email alerts and a secure dashboard for Node.js APIs. It stores everything in **your own MongoDB** and keeps the full request and response of every call, with passwords and tokens masked before anything is saved.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/overview-dark.png">
  <img alt="Overview: requests per day by outcome, with a line for the average response time, plus totals, slowest endpoints and status codes" src="docs/images/overview-light.png">
</picture>

- **Every request, in full**: method, URL, status, duration, IP, headers, request and response bodies, and whatever your code logged to the console while handling it.
- **Secrets never stored**: passwords, tokens, PINs, API keys and auth headers become `********`, including `newPassword` or `transactionPin` and console output. Add your own fields from the dashboard, or keep no body at all on routes like KYC.
- **Search anything**: date range, status (`5xx`, `401,403`), URL text, console output, body text, or a JSON field such as `event = order.paid`.
- **Queued jobs**: see each job's payload, result or error, console output, and the request that queued it.
- **Email alerts that don't flood you**: on the first error, N failures in a row, or a spike, with a limit on how many emails a problem can send.
- **Your data, readable forever**: export to CSV, Excel, SQLite or JSON Lines. Nothing is deleted unless you choose to.
- **Secure dashboard**: email, password and an authenticator app (2FA) for everyone, an access log of who viewed and exported what, owner-only exports, an optional IP allowlist, light and dark themes.

## Supported

| | |
| --- | --- |
| **Frameworks** | Express, Fastify, NestJS (on its Express or Fastify platform) |
| **Queues** | Bull, BullMQ, Agenda, pg-boss, and anything else with `trackJob()` |
| **Alert email** | Brevo, Resend, SendGrid, Mailgun, Postmark, SMTP, or your own function |
| **Runtime** | Node.js 18+, MongoDB 4.4+ |

Using another framework or queue? [Open an issue](https://github.com/ugochukwudev/Node-API-LOGS/issues).

## Install

```bash
npm install node-api-logs
```

## Quick start

### Express

```js
const express = require('express');
const { createExpressLogger } = require('node-api-logs');

const app = express();
app.use(express.json());

// Add before your routes
createExpressLogger({
  app,
  mongoUri: process.env.MONGODB_URI,
  jwtSecret: process.env.LOGS_JWT_SECRET, // required: a long random string
  admins: ['cto@company.com'],             // required: who can manage the dashboard
  beginswith: ['/api', '/webhooks'],       // optional: only log these paths
});

app.listen(3000);
```

### Fastify

```js
const Fastify = require('fastify');
const { fastifyLogger } = require('node-api-logs');

const app = Fastify();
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
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/auth-invite-dark.png">
        <img alt="Choose a password from the setup link" src="docs/images/auth-invite-light.png">
      </picture>
      <br><sub><b>1.</b> Open the setup link and choose a password</sub>
    </td>
    <td width="25%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/auth-qr-dark.png">
        <img alt="QR code to scan with an authenticator app" src="docs/images/auth-qr-light.png">
      </picture>
      <br><sub><b>2.</b> Scan the QR code and enter the 6-digit code</sub>
    </td>
    <td width="25%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/auth-backup-dark.png">
        <img alt="Ten one-time backup codes" src="docs/images/auth-backup-light.png">
      </picture>
      <br><sub><b>3.</b> Save your backup codes</sub>
    </td>
    <td width="25%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/auth-code-dark.png">
        <img alt="Two-step sign-in asking for the 6-digit code" src="docs/images/auth-code-light.png">
      </picture>
      <br><sub><b>Every sign-in:</b> password, then the code from your app</sub>
    </td>
  </tr>
</table>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/login-dark.png">
  <img alt="Sign-in page over a live stream of request logs" src="docs/images/login-light.png">
</picture>

**Adding developers:** in **Settings → Team**, enter their email and copy the invite link. Send it yourself. It works once and expires in 24 hours. They choose their own password and set up their authenticator.

**Admins** are the emails in `admins`. Everyone invited from the dashboard is a developer. To make someone an admin, add their email and redeploy. A stolen dashboard login can't make anyone an admin. You can read the list from an env var so changing it needs no code change: `admins: process.env.LOGS_ADMINS.split(',')`.

**Forgot your password?** Run `npx node-api-logs invite you@company.com` on the server for a new setup link (see [Server commands](#server-commands)).

## Requests

Every request, newest first. Choose a date range (last 24 hours, 7 days, 30 days, all time or custom), filter by status, method, URL, IP, duration, console output, body text or a JSON field, and page through any number of results.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/requests-dark.png">
  <img alt="Requests list with date range, method and status filters" src="docs/images/requests-light.png">
</picture>

Open one to see its request and response bodies, headers and console output, with secrets already masked:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/request-detail-dark.png">
  <img alt="A transfer request whose pin and bvn fields show as ********" src="docs/images/request-detail-light.png">
</picture>

The **Overview** page shows totals, error rate, average response time, requests per day (or hour) by outcome with a line for average response time, the slowest endpoints and status codes, for a preset or custom date range.

## What gets masked

Before anything is saved, these become `********` in request bodies, response bodies, headers and URL query strings, at any depth and inside arrays. Empty values stay empty, so you can still tell "not sent" from "sent", and yes/no values (`hasPin: true`) are kept. Emails and everything else are kept.

**Fields:** `password`, `passwd`, `pwd`, `passcode`, `passphrase`, `secret`, `token`, `apiKey`, `authorization`, `cookie`, `otp`, `totp`, `pin`, `cvv`, `cardNumber`, `ssn`, `privateKey`, `mnemonic`, `seedPhrase`
**Headers:** `Authorization`, `Cookie`, `Set-Cookie`, `X-API-Key`

**Names match whole words** in a field's name, ignoring case, `_` and `-`. `password` also masks `newPassword`, `confirm_password` and `passwords`; `pin` masks `transactionPin` and `newPin`; `token` masks `accessToken` and `fcmToken`. Words that merely contain the letters are left alone: `pin` doesn't touch `shipping` or `spinner`, and `pass` isn't a rule, so `passport` is kept.

```json
// sent:   { "email": "ada@company.com", "newPassword": "hunter2", "transactionPin": "1234", "otp": "" }
// stored: { "email": "ada@company.com", "newPassword": "********", "transactionPin": "********", "otp": "" }
```

**Add your own fields in the dashboard.** In **Settings → Masked fields**, admins type names like `bvn, nin, qrcode, signedUrl`, or switch built-in ones off. Changes apply to new logs straight away, and within 30 seconds on your other servers, with no redeploy. Use dots for one exact place: `deviceInfo.uniqueId` masks `uniqueId` only inside `deviceInfo`. To keep a single field a word catches (say `tokenType`), switch just that name off.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/masked-fields-dark.png">
  <img alt="Masked fields settings: your fields, built-in fields and headers, each with a button to switch it off" src="docs/images/masked-fields-light.png">
</picture>

You can also set them in code; the dashboard shows these as "in code":

```js
createExpressLogger({ ..., redact: { add: ['bvn', 'nin'], remove: ['pin'] } });
```

**Console output is masked too**, by pattern: `password=…`, `"token": "…"`, `{ pin: '1234' }`, `?token=…`, bearer tokens, JWTs (`eyJ…`) and passwords inside connection strings (`mongodb://user:…@`). Free text can't be masked perfectly, so still avoid logging secrets.

### Keeping less on sensitive routes

Masking hides named fields; some routes carry personal data that has no single secret field (BVN, NIN, addresses, KYC documents, bank details). For those, keep no body, or only the fields you list:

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

Routes use the same patterns as `specifics`: exact paths, prefixes ending in `*`, or `RegExp`s; the first matching rule wins. The request is still logged (method, URL, status, timing, IP, headers, console output), and its body shows `[not kept for this route]`. What is kept is masked as usual.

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
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/job-detail-dark.png">
  <img alt="A failed payout job with its error, payload and console output" src="docs/images/job-detail-light.png">
</picture>

A job queued while your code handles a request is linked to that request both ways, with nothing to pass along yourself. Open a partner's webhook and see the jobs it started, and whether they failed:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/webhook-jobs-dark.png">
  <img alt="A Paystack webhook request listing the two jobs it queued: a completed receipt email and a failed payout" src="docs/images/webhook-jobs-light.png">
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
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/alert-form-dark.png">
  <img alt="Alert rule: email when /webhooks returns 5xx 10 times in a row, at most every 15 minutes, up to 5 emails" src="docs/images/alert-form-light.png">
</picture>

A **daily summary** email (yesterday's requests, errors and slowest endpoints) can be turned on per person.

## Your data

- **Export** (account owner only): on **Requests**, filter, then **Export** as CSV (Excel/Sheets), Excel (.xlsx, up to 100,000 rows), SQLite (one file you can query with SQL; needs Node 22.5+ on the server) or JSON Lines. These are open formats you can read without this package. Downloads start at once and appear in your browser's downloads. An export is a full copy of your logs, so only the first email in `admins` can export, unless you list others in `exporters`. Every export, and every refused one, is in the access log.
- **Access log**: admins see who signed in (and who failed or was blocked), viewed or searched requests, opened a request or job, exported, deleted or changed settings, when, and from which IP, in **Access log**. Nothing in the dashboard can delete it; entries expire after 365 days.
- **Delete**: admins filter on **Requests** and choose **Delete matching**. It deletes exactly what the list shows (date range plus filters) and tells you how many first. Hourly totals are saved, so Overview charts keep their history. Nothing is ever deleted automatically.
- **Hourly totals** can be deleted too, in **Settings → Stored data**.
- **Logs from before v3** stored secrets as sent. Admins can mask them with **Settings → Secrets in logs from before v3**. It runs in the background, shows its progress, and can't be undone, so export first if you need the originals.

## Options

| Option | Default | |
| --- | --- | --- |
| `mongoUri` | required | MongoDB connection string. If Mongoose is already connected, that connection is used. |
| `admins` | required | Admin emails. Roles follow this list on every sign-in. |
| `jwtSecret` | `node_api_logger_jwtSecret` env | Signs dashboard sessions. Required. |
| `encryptionKey` | `node_api_logger_encryptionKey` env, else derived from `jwtSecret` | Encrypts authenticator secrets and email API keys. Set it if you may rotate `jwtSecret`; otherwise rotating it means everyone sets up 2FA again. |
| `dashboardPath` | `/logs` | Where the dashboard lives, e.g. `/_logs`. |
| `beginswith` | all paths | Only log paths starting with these prefixes. |
| `specifics` | none | Never log these paths: exact (`'/health'`), prefix (`'/internal/*'`) or `RegExp`. The query string is ignored. |
| `redact` | built-in list | `{ add: ['bvn'], remove: ['pin'] }`. Easier: **Settings → Masked fields**. |
| `maxBodyBytes` | `1048576` (1 MB) | Largest response body kept per request. Longer bodies are cut and marked `[TRUNCATED]`. |
| `bodies` | keep all (masked) | Per-route rules: `[{ routes: ['/api/kyc/*'], request: 'none', response: ['status'] }]`. See [Keeping less on sensitive routes](#keeping-less-on-sensitive-routes). |
| `exporters` | first email in `admins` | Emails allowed to export logs. |
| `dashboardIps` | `node_api_logger_dashboardIps` env, else anyone | Only these IPs or CIDR ranges can open the dashboard (`['203.0.113.7', '10.0.0.0/8']`); everyone else gets a 404. |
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

## Performance

Logging adds no database work to your requests. Logs are buffered and written in batches about once a second, after responses are sent; masking, deduplication and alert checks happen at that point. Each unique body is stored once and reused, which keeps the database small. If MongoDB is slow or down, logs are dropped with one warning a minute, and your app keeps running. The dashboard is about 55 KB gzipped and only loads when someone opens it.

## Security

- Email, password and authenticator code for every user. A password alone opens nothing.
- 5 wrong passwords or codes lock an account for 15 minutes. Separately, 20 failed sign-in steps from one IP (across any accounts) block that IP for 15 minutes, on every server. Each code works once. Backup codes are stored as hashes.
- The access log records every sign-in, failed attempt, view, search, export, delete and settings change, with the IP and the raw `X-Forwarded-For` header.
- Exports are for the account owner only by default. Optionally, `dashboardIps` hides the dashboard from every address but yours.
- IPs come from your framework (Express `req.ip`, Fastify `request.ip`), so they follow your `trust proxy` setting and are never the first, client-supplied `X-Forwarded-For` value. Set `trust proxy` to the number of proxies in front of you, not `true`. The full header is still stored with each request.
- Admins come from config. Invite and setup links are single-use, expire after 24 hours, and only their hashes are stored.
- Session cookies are `HttpOnly`, `SameSite=Lax`, `Secure` over HTTPS, and scoped to the dashboard path. Behind a proxy, enable Express `trust proxy`.
- The dashboard sends a strict Content-Security-Policy and refuses to be framed. Logged values are always rendered as text.

## Upgrading from v2

See [MIGRATION.md](./MIGRATION.md).

## License

MIT
