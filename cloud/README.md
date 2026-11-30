# @haier/cloud

The cloud app (docs/PLAN.md, "Cloud app" and "Admin and data export"). Everything runs on
services set up through Vercel, all in Sydney, with no other vendor account:

| Part | Service |
|---|---|
| App, API, crons | Next.js 16 on Vercel, functions in `syd1` (`vercel.json`) |
| Database | Neon Postgres from the Vercel Marketplace, AWS Sydney (`aws-ap-southeast-2`), `postgres` driver on the pooled `DATABASE_URL` |
| Photos | Vercel Blob, a **private** store in Sydney (`syd1`) |
| Admin login | Better Auth, self-hosted in this app, tables in Neon: email and password plus TOTP two-factor. No email provider |
| SMS | ClickSend (the existing account and number) |

| Path | What |
|---|---|
| `/api/v1/device/*` | Device API (heartbeat, photos register/complete/commands/status, tennis entries). Bearer token per device |
| `/api/v1/health` | `200 {ok:true}`, no auth, no detail. The tennis kiosk's reload probe |
| `PUT /api/v1/device/photos/<id>/upload` | Where the Pi uploads the photo: the signed URL register returns (HMAC, 2 hours) |
| `/p/<token>` | Photo download page. On the download host (`DOWNLOAD_BASE_URL` with no path) it is served at `/<token>` |
| `/p/<token>/image` | The photo itself, streamed from the private Blob store while the link is live (`private, no-store`, no referrer). Download and Share use it too |
| `/play` | The bench iPad tennis kiosk (`@haier/tennis-wrapper`). On the play host (`PLAY_BASE_URL`) it is served at `/` |
| `/admin` | Admin: Overview, Photos & SMS, Leads, Devices, Users, Audit log, CSV export |
| `/api/auth/*` | Better Auth (sign-in, two-factor, sign-out). Sign-up is off |
| `/api/cron/sms-sweep`, `/api/cron/cleanup` | Vercel Cron (`vercel.json`), `Authorization: Bearer $CRON_SECRET` |
| `/api/webhooks/clicksend/<secret>` | ClickSend delivery receipts |
| `/api/dev/sms` | Development only: the messages the fake SMS provider accepted |

`src/app/(site)/` holds the admin and download pages with their stylesheet; `src/app/play/` has
its own root layout, because the kiosk renders its own styles.

## Run locally

You need a Postgres 16+. With Docker:

```sh
docker run -d --name haier-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=haier -p 5432:5432 postgres:17
```

Then, from the repo root:

```sh
pnpm install
cp cloud/.env.example cloud/.env.local      # fake storage, fake SMS, admin dev bypass
pnpm --filter @haier/cloud db:migrate
pnpm --filter @haier/cloud db:seed          # dev admin users, consent texts, dev device tokens
pnpm --filter @haier/cloud dev              # http://localhost:3000/admin
```

Photos go to the local storage fake (`.data/storage`); nothing calls Vercel. `/admin` opens
through the dev bypass. To try the real login locally instead, set a local-only
`BETTER_AUTH_SECRET` in `.env.local` and create a login:
`ADMIN_PASSWORD='a long password' pnpm --filter @haier/cloud admin:create -- --email you@example.com`.

`next dev` narrows Turbopack's root to `cloud/` (plus `shared/`, `tennis-wrapper/` and the root
`node_modules`, see `next.config.ts`), so agent worktrees under `.claude/` and other packages'
build output don't make it recompile. That is also why `cloud/tsconfig.json` is a self-contained
copy of the base options rather than extending `../tsconfig.base.json`. Import another workspace
package from cloud? Add its folder to `turbopackAdditionalRoots` too.

The seed prints fixed dev device tokens (`dev-token-photo-1`, `dev-token-bench-1`,
`dev-token-precision-1`, …) for pointing the Photo Pi, stations and wrapper at a local cloud.
Nothing is ever sent to ClickSend outside production. The fake SMS provider logs only the
message reference (never the number, the text or the link token); open
http://localhost:3000/api/dev/sms to read what it would have sent, links included.

The kiosk: set `TENNIS_GAME_URL`, `TENNIS_CONSENT_NOTICE` and `TENNIS_CONSENT_FULL_TEXT` in
`.env.local`, then open http://localhost:3000/play?device=bench-1&k=dev-token-bench-1. The
wrapper's mock game (`pnpm --filter @haier/tennis-wrapper dev`, http://localhost:5174/) only posts
to the origins in its `ALLOWED_PARENT_ORIGINS`, so add `http://localhost:3000` there to play it
end to end against this app. The bench heartbeat's `appVersion` is `APP_VERSION`, else the
deployed commit (`VERCEL_GIT_COMMIT_SHA`), else `cloud-<package version>`.

Run the cron jobs by hand:

```sh
curl -H "Authorization: Bearer dev-cron-secret" http://localhost:3000/api/cron/sms-sweep
curl -H "Authorization: Bearer dev-cron-secret" http://localhost:3000/api/cron/cleanup
```

## Tests

```sh
pnpm --filter @haier/cloud test        # Vitest; Postgres is PGlite in-process, no Docker needed
pnpm --filter @haier/cloud typecheck
pnpm --filter @haier/cloud build
```

## Consent texts

Every consent a device records must be on file in `consent_texts`, with the exact wording shown:

- **Photo:** the Photo Pi's `CONSENT_VERSION` and `CONSENT_TEXT` (defaults in
  `photo/src/photo_station/config.py`) must match a row with activation `photo`, purpose
  `delivery`. Register refuses an unknown version with a 400, which the Pi shows as needing
  attention. `db:seed` creates the Pi's default, `photo-delivery-v1`, and a test checks the
  wording still matches the Pi's.
- **Tennis:** `TENNIS_CONSENT_VERSION` must match a row with activation `tennis`, purpose
  `marketing`; its body is the opt-in label on the iPad. `/play` shows "setup needed" without it.
- New wording means a new version (a new row): existing versions are never edited.

## How the SMS outbox behaves

- Sent straight after upload; swept every minute. Retries back off from 30 s to 2 h for up to
  24 h, then the message is `failed` in admin (Resend, Edit number).
- Limits: allowed countries, 3 per number per Melbourne day, and a daily cap that pauses sending.
  A paused message stays queued until it is sent or its 24 h run out; ops get one alert SMS an
  hour (`OPS_ALERT_PHONE`) and a banner on the Overview.
- Retries and paused messages only go out from 08:00 to 21:00 in the recipient's time zone
  (Australia: Melbourne time in v1). The first, immediate send is never held.
- Lost responses (timeout, abort, ClickSend 5xx) are "unknown": the next attempt looks the
  attempt's `custom_string` up in ClickSend's SMS history and only resends if it is not there.
  Each attempt has its own `custom_string` (`<message id>.<attempt>`).
- A ClickSend 401 stops the sweep, keeps the messages queued with backoff, and alerts ops.
- `DUPLICATE_MESSAGE` is treated as "already sent". A deliberate Resend can't trip it: Resend (like
  Fix number) makes a new link, so the text differs. The old link stops working.
- Message text holds the link token, so it is cleared once a message is sent, failed or
  cancelled; only the token's hash (the download link) is kept.
- A message cancelled by Fix number while it was being sent stays `cancelled` (its `sent_at` is
  still recorded, so it counts towards the limits).

## Setup on Vercel

Do these in order. Everything is in the Vercel dashboard except steps 5 and 6, which run from a
laptop with this repo checked out (`pnpm install` done).

1. **Project.** Add New > Project > import the repo. Root Directory: `cloud`. Framework: Next.js.
   Functions run in Sydney (`regions: ["syd1"]` in `vercel.json`).
2. **Database: Neon.** Project > Storage > Create Database > **Neon** (Vercel Marketplace).
   Region: **AWS Asia Pacific (Sydney), `aws-ap-southeast-2`**. Connect it to the project for
   Production and Preview. The integration sets `DATABASE_URL` (the pooled host). Production
   refuses to serve unless it is a single Neon host in Sydney
   (`<endpoint>[-pooler].ap-southeast-2.aws.neon.tech`).
3. **Photos: Vercel Blob.** Project > Storage > Create Database > **Blob**. Access: **Private**.
   Region: **Sydney (`syd1`)**. **Neither can be changed after the store is created**: a public
   store or another region means making a new store. Connect it to the project; the integration
   sets `BLOB_READ_WRITE_TOKEN`.
4. **Environment variables** (Project > Settings > Environment Variables, Production):
   - `STORAGE_DRIVER=vercel-blob`
   - `BETTER_AUTH_SECRET`: `openssl rand -base64 32`
   - `UPLOAD_SIGNING_SECRET`: another `openssl rand -base64 32` (a different value)
   - `NEXT_TELEMETRY_DISABLED=1`
   - `APP_BASE_URL=https://admin.<domain>`, `DOWNLOAD_BASE_URL=https://p.<domain>`,
     `PLAY_BASE_URL=https://play.<domain>`, `PRIVACY_POLICY_URL`, `PHOTO_EXPIRES_AT`
   - `SMS_PROVIDER=clicksend`, `CLICKSEND_USERNAME`, `CLICKSEND_API_KEY`, `CLICKSEND_FROM`,
     `CLICKSEND_WEBHOOK_SECRET` (random), `OPS_ALERT_PHONE`
   - `CRON_SECRET` (random; Vercel Cron sends it)
   - `TENNIS_GAME_URL`, `TENNIS_CONSENT_VERSION`, `TENNIS_CONSENT_NOTICE`,
     `TENNIS_CONSENT_FULL_TEXT`, and `TENNIS_PRIZE_DRAW`/`TENNIS_PRIZE_DRAW_LABEL` if there is a draw
   - Leave `ADMIN_DEV_BYPASS` unset.
   Then Settings > Domains: add `admin.<domain>`, `p.<domain>` and `play.<domain>`, and deploy.
5. **Migrate.** Copy the database URL from the Neon dashboard and pass it inline, from the repo
   root. Never write production secrets into `.env.local` or any file on the laptop:
   `DATABASE_URL='postgres://…ap-southeast-2.aws.neon.tech/…' pnpm --filter @haier/cloud db:migrate`.
   `scripts/migrate.ts` is the one way to migrate; it records what ran in `_migrations`.
6. **Consent texts and the first admin**, with the same inline `DATABASE_URL='…'` in front of each:
   - `pnpm --filter @haier/cloud consent:add -- --activation photo --purpose delivery --version <Pi CONSENT_VERSION> --text '<Pi CONSENT_TEXT, exactly>'`
   - `pnpm --filter @haier/cloud consent:add -- --activation tennis --purpose marketing --version <TENNIS_CONSENT_VERSION> --text '<opt-in label>'`
   - `BETTER_AUTH_SECRET='<same as Vercel>' APP_BASE_URL=https://admin.<domain> pnpm --filter @haier/cloud admin:create -- --email <you> --role admin`
     prints a starting password once (or set `ADMIN_PASSWORD` inline too).
7. **Sign in** at `https://admin.<domain>/admin/login`, and scan the QR code into an
   authenticator app (two-step sign in is required for every admin). Then Users: add the other
   admins with a starting password each (give it to them in person or by phone). Have everyone
   **sign in and set up two-step early**, well before the event (the plan says by 8 January).
8. **Devices:** Admin > Devices > Add a device, for each Pi, station and bench iPad. The token is
   shown once.
9. **ClickSend:** set the delivery-receipt URL to
   `https://admin.<domain>/api/webhooks/clicksend/<CLICKSEND_WEBHOOK_SECRET>`.
   **Check against ClickSend's Create Test SMS Receipt before go-live:** the receipt mapping
   (`status`, then `status_code` 201 = delivered and 300+ = failed, then `status_text`) and the
   test samples in `test/review-fixes.test.ts` follow ClickSend's documented fields, but were not
   checked against a live account. Also confirm the SMS history search
   (`GET /v3/sms/history?q=custom_string:<ref>`) and what `DUPLICATE_MESSAGE` means.
10. **Neon Badger's host** must send `frame-ancestors https://play.<domain>` for the tennis game.
11. **Go-live check: the Blob store.** The app cannot see the store's settings. In the Vercel
    dashboard (Project > Storage > the Blob store), confirm it shows **Private** and **Sydney
    (syd1)**. If either is wrong, create a new store and connect that one instead.

**Fail-safe config:** with `NODE_ENV=production`, every route that touches the database or
providers answers 500 "Server misconfigured: …" (`/api/v1/health` still answers 200) unless
`DATABASE_URL` is a single Neon host in Sydney, `APP_BASE_URL` starts with `https://`,
`STORAGE_DRIVER=vercel-blob` with `BLOB_READ_WRITE_TOKEN`, `SMS_PROVIDER=clicksend` with its
credentials, `BETTER_AUTH_SECRET` and `UPLOAD_SIGNING_SECRET` (32+ characters each) and
`CRON_SECRET` are set.

**Rotating `BETTER_AUTH_SECRET`** signs everyone out and also breaks every stored two-factor
secret (they are encrypted with it). Either rotate with Better Auth's versioned
`BETTER_AUTH_SECRETS` (`"2:<new>,1:<old>"`, newest first; old values still decrypt), or change
the secret and then reset two-step for every admin (Users screen) so they enrol again.

## How photos move

- **Upload.** Register returns a `SignedUpload` whose URL is our own
  `PUT /api/v1/device/photos/<id>/upload?exp=…&sig=…` (HMAC with `UPLOAD_SIGNING_SECRET`,
  2 hours), so the Pi's contract and code are unchanged and the Blob token never leaves the
  server. The Pi sends no device token on that PUT; the signature is the only way in. The body
  must be exactly the registered file (size and SHA-256) before anything is stored; otherwise
  the answer is **400**, which makes the Pi register again and re-upload (it reads a 409 as
  "already stored"). It is then written with
  `put(path, body, {access: "private", addRandomSuffix: false, allowOverwrite: false})`; since
  only exact files are stored, one that is already there counts as success. `complete` still
  re-checks size and SHA-256 and deletes a bad file. Vercel limits a request body to 4.5 MB; the
  framed JPEG is about 500 KB.
- **Read.** The download page loads `<token>/image`, which checks the token again and streams the
  private blob with `Cache-Control: private, no-store` and `Referrer-Policy: no-referrer`.
  Revoked, expired, deleted or unknown tokens get 404.
- **Delete.** `del()`, by the guest's "Delete my photo"/"Not your photo?", an admin, or the
  cleanup cron at the retention date.

## Admin login

- Better Auth with email and password, no public sign-up (`disableSignUp`), and TOTP two-factor
  (its two-factor plugin). `/admin` needs a session whose user has two-factor on: a first sign-in
  goes to `/admin/mfa` to enrol an authenticator app; later sign-ins ask for the code before a
  session exists. Completing the code check signs that admin out of every other session, so a
  password-only session elsewhere can't linger. No backup codes: a lost phone is an `admin`'s
  "Reset two-step" (the plugin's backup-code routes are turned off).
- Only active admins (on `admin_users`, not disabled) get a session at all
  (`session.create.before` hook).
- Rate limits (sign-in and two-factor attempts) are stored in Postgres (`auth_rate_limits`), so
  they hold across Vercel instances.
- The allowlist and the roles (`client`, `ops`, `admin`) stay in `admin_users`. Disabling a user
  signs them out everywhere.
- Admins are made by an `admin` in Users (with a starting password), or by `admin:create`.
  An `admin` can also set a new password (signs them out) and reset two-step for a lost phone.
- Its tables are `auth_users`, `auth_sessions`, `auth_accounts`, `auth_verifications`,
  `auth_two_factors` and `auth_rate_limits` (`migrations/2026120[23]*`, generated by
  `pnpm --filter @haier/cloud auth:schema`; run that again after a Better Auth upgrade).
- Dev bypass: unchanged. Only with `NODE_ENV=development`, `ADMIN_DEV_BYPASS=1` and no
  `BETTER_AUTH_SECRET`.

## Logs and privacy

- Errors are logged as code and message only, never whole error objects (postgres errors carry
  parameters and rows). The fake SMS provider logs references only.
- The webhook secret is part of the URL path, so it appears in Vercel's request logs. Keep log
  access to the Rootech team and rotate `CLICKSEND_WEBHOOK_SECRET` if logs are shared.
- If Sentry is added: scrub phone numbers, emails, link tokens (16 base62 characters after
  `/p/` or on the download host), the `k=` device token on `/play`, and the
  `/api/webhooks/clicksend/<secret>` path in `beforeSend` and breadcrumbs.
