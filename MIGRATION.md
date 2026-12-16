# Upgrading from v2 to v3

v3 keeps your existing logs and users, but sign-in and configuration change. Plan about 10 minutes.

## 1. Update the config

```diff
 createExpressLogger({
-  app: app as any,
+  app,
   mongoUri: process.env.MONGODB_URI,
+  jwtSecret: process.env.LOGS_JWT_SECRET,   // now required (or node_api_logger_jwtSecret)
+  admins: ['cto@company.com'],              // now required
   beginswith: ['/api'],
   specifics: ['/auth'],
 });
```

- **`jwtSecret` is required.** v2 fell back to a hard-coded secret, which let anyone forge a session. If you already set `node_api_logger_jwtSecret`, nothing changes.
- **`admins` is required.** v2 made whoever signed in first an admin. Roles now follow this list.
- **Node.js 18+** is required.
- `specifics` now matches the path and ignores the query string. `'/internal/*'` and regular expressions work.
- `app as any` is no longer needed for TypeScript.
- **Only the account owner can export** (the first email in `admins`). Add others with `exporters: ['ops@company.com']`.
- **Field names match whole words** now: `password` also masks `newPassword`, and `pin` masks `transactionPin`. Check **Settings → Masked fields** after upgrading; switch off any single field you need to see (for example `tokenType`).

## 2. Everyone sets up two-step sign-in

Existing sessions end when you deploy v3. Each person:

1. Signs in at `/logs` with their v2 email and password.
2. Scans a QR code with an authenticator app and saves their backup codes.

Admins without a password get a setup link printed in the server console at startup. Someone locked out? Run `npx node-api-logs invite them@company.com` on the server.

Adding people: v2's "add user with a password" is replaced by **invite links** in Settings → Team.

## 3. Dashboard URLs

| v2 | v3 |
| --- | --- |
| `/logs/home` | `/logs` (Overview) |
| `/logs` | `/logs/requests` |
| `/logs/<id>` | `/logs/requests/<id>` |
| `/js/*`, `/styles/*` at your app's root | removed; everything is under `/logs` |

Old links redirect. You can move the dashboard with `dashboardPath: '/_logs'`.

## 4. Recommended: mask secrets in old logs

v2 stored passwords, tokens, auth headers and console output as sent, and the dashboard shows those old logs as they are stored.

**First add your own field names** in **Settings → Masked fields** (for example `bvn, nin, qrcode, signedUrl, deviceInfo.uniqueId`). Each old log is rewritten once and then counts as done, so a field you add later won't be masked in logs that were already cleaned.

To mask them, and move their bodies to the new store-once format, an admin opens **Settings → Secrets in logs from before v3** and chooses **Mask secrets in old logs**. It runs in the background with your `redact` settings, plus any extra fields you type in for that run (like `nin, walletPhrase`), and shows its progress; if the server restarts, start it again and it carries on.

Or run it from the server instead:

```bash
MONGODB_URI=… npx node-api-logs mask-old-logs            # add --add bvn,nin to match your redact config
```

Either way it masks bodies, headers, URLs and console output, only touches v2 logs that haven't been cleaned yet, is safe to stop and start again, and can't be undone.

If secrets may already have been read from the old logs, masking them isn't enough: rotate whatever was exposed. That means your app's JWT secret (old tokens stay valid until you do), passwords and PINs of the affected users, and 2FA for anyone whose setup QR code or secret appears in a response.

## 5. Optional: new features

- Queue tracking: `trackBullQueue`, `trackBullMQQueue`, `trackAgenda`, `trackPgBoss`, `trackJob` (see README).
- Email alerts: Settings → Email for alerts, then the Alerts page.
- Fastify and NestJS: `fastifyLogger`, `setupNestLogger`.
- An access log (admins): who signed in, viewed, searched, exported or changed what, from which IP.
- `bodies`: keep no body, or only listed fields, on routes like sign-in, KYC and transfers.
- `dashboardIps`: open the dashboard only from your own IPs.

## Removed

- `CreateNextLogger` (it did nothing).
- `POST /logs/auth/add-user` (use invites).
- The repository's `cleanup-indexes.js` and `test-performance.js` scripts.
