# @haier/cloud

The cloud app (docs/PLAN.md, "Cloud app" and "Admin and data export"). Everything runs on
services set up through Vercel, all in Sydney, plus Resend for the photo emails:

| Part | Service |
|---|---|
| App, API, crons | Next.js 16 on Vercel, functions in `syd1` (`vercel.json`) |
| Database | Neon Postgres from the Vercel Marketplace, AWS Sydney (`aws-ap-southeast-2`), `postgres` driver on the pooled `DATABASE_URL` |
| Photos | Vercel Blob, a **private** store in Sydney (`syd1`) |
| Admin login | Better Auth, self-hosted in this app, tables in Neon: email and password plus TOTP two-factor. It sends no email (an admin resets passwords) |
| Photo email | Resend (REST API with plain `fetch`), from a verified Haier sending domain. Resend has no Australian region: see "Data location" |

| Path | What |
|---|---|
| `/api/v1/device/*` | Device API for the Photo Pi (heartbeat, photos register/complete/commands/status). Bearer token per device |
| `/api/v1/health` | `200 {ok:true}`, no auth, no detail. The tennis kiosk's connectivity check before it reloads |
| `PUT /api/v1/device/photos/<id>/upload` | Where the Pi uploads the photo: the signed URL register returns (HMAC, 2 hours) |
| `/p/<token>` | Photo download page. On the download host (`DOWNLOAD_BASE_URL` with no path) it is served at `/<token>` |
| `/p/<token>/image` | The photo itself, streamed from the private Blob store while the link is live (`private, no-store`, no referrer). Download and Share use it too |
| `/play` | The bench iPad tennis kiosk (`@haier/tennis-wrapper`), a wrapper around the PlayCanvas game. It collects no guest data and reads no database. On the play host (`PLAY_BASE_URL`) it is served at `/` |
| `/admin` | Admin: Overview, Photos & email, Devices, Users, Audit log, CSV export |
| `/api/auth/*` | Better Auth (sign-in, two-factor, sign-out). Sign-up is off |
| `/api/cron/email-sweep`, `/api/cron/cleanup` | Vercel Cron (`vercel.json`), `Authorization: Bearer $CRON_SECRET` |
| `/api/webhooks/resend` | Resend webhooks (delivered, bounced, complained), Svix-signed |
| `/api/dev/email` | Development only: the emails the fake provider accepted (`?html=<n>` shows one) |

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
cp cloud/.env.example cloud/.env.local      # fake storage, fake email, admin dev bypass
pnpm --filter @haier/cloud db:migrate
pnpm --filter @haier/cloud db:seed          # dev admin users, photo consent text, dev device tokens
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

The seed prints a fixed dev device token (`dev-token-photo-1`) for pointing the Photo Pi at a
local cloud. The Photo Pi is the only device. The game stations (Precision, Rally) never call the
cloud, and the bench iPads have no token and call no device API.
Nothing is ever sent to Resend outside production. The fake email provider logs only the
idempotency key (never the address, the content or the link token); open
http://localhost:3000/api/dev/email to read what it would have sent, links included, and
http://localhost:3000/api/dev/email?html=0 to see the newest one as a mail app would.

The kiosk: set `TENNIS_GAME_URL` (and optionally `TENNIS_ATTRACT_VIDEO_URL`) in `.env.local`,
then open http://localhost:3000/play. The game URL is either an absolute URL on another origin
or a same-origin path such as `/game/index.html` for a PlayCanvas build unzipped into
`cloud/public/game/`. See `tennis-wrapper/README.md` for its mock game.

Run the cron jobs by hand:

```sh
curl -H "Authorization: Bearer dev-cron-secret" http://localhost:3000/api/cron/email-sweep
curl -H "Authorization: Bearer dev-cron-secret" http://localhost:3000/api/cron/cleanup
```

## Tests

```sh
pnpm --filter @haier/cloud test        # Vitest; Postgres is PGlite in-process, no Docker needed
pnpm --filter @haier/cloud typecheck
pnpm --filter @haier/cloud build
```

## Consent texts

Every consent the Photo Pi records must be on file in `consent_texts`, with the exact wording shown:

- **Photo:** the Photo Pi's `CONSENT_VERSION` and `CONSENT_TEXT` (defaults in
  `photo/src/photo_station/config.py`) must match a row with activation `photo`, purpose
  `delivery`. Register refuses an unknown version with a 400, which the Pi shows as needing
  attention. `db:seed` creates the Pi's default, `photo-delivery-v2`, and a test checks the
  wording still matches the Pi's.
- The Photo moment is the only activation that records consent (or any guest data). The tennis
  kiosk collects nothing, and Precision and Rally keep display names on the station only.
- New wording means a new version (a new row): existing versions are never edited.

## How the email outbox behaves

- The email has a link to the download page and no attachment (changed 7 December 2026, so a
  wrong address can be put right and deleting a photo deletes every copy). The photo file is
  still read at send time, only to check it exists. The email also has "available until <date>", the
  privacy policy and a note about "Not your photo?". It is factual only (no offers, no opt-ins),
  so it stays outside the Spam Act's commercial-message rules. `src/lib/email/message.ts`.
- Sent straight after upload; swept every minute (`FOR UPDATE SKIP LOCKED`). Retries back off
  from 30 s to 2 h for up to 24 h, then the message is `failed` in admin (the Resend button, Fix email).
  Emails go out at any hour.
- Limits: 3 per address per Melbourne day, and a daily cap (`EMAIL_DAILY_CAP`) that pauses
  sending. A paused message stays queued until it is sent or its 24 h run out; ops get one alert
  email an hour (`OPS_ALERT_EMAIL`) and a banner on the Overview.
- Every attempt of a message carries the same `Idempotency-Key` (`photo-email/<message id>`).
  Resend keeps keys for 24 hours, as long as the outbox retries, and answers a repeat with the
  first result. So a lost response (timeout, abort, 5xx, 429) is simply retried, and the guest
  never gets two copies. A 409 `concurrent_idempotent_requests` is retried; a 409
  `invalid_idempotent_request` (same key, different body) is a bug and fails the message.
- 400/422 (validation) fail the message. A 401/403 stops the sweep, keeps the messages queued
  with backoff, and alerts ops.
- Webhooks: `email.delivered` → delivered; `email.bounced` and `email.complained` → bounced
  ("Email bounced" on the iPad and in admin, with Fix email); `email.delivery_delayed` is only
  logged. Matched on Resend's email id.
- The Resend button and Fix email make a new link and revoke the old one. The email
  never carries the photo, so a wrong address is left with a link that no longer works. The
  download page says that the link is the only copy sent, and that deleting there is final.
- The message row holds the link (with its token), so it is cleared once a message is sent,
  failed or cancelled; only the token's hash (the download link) is kept.
- A message cancelled by Fix email while it was being sent stays `cancelled` (its `sent_at` is
  still recorded, so it counts towards the limits).

## Data location

The database and photos stay in Sydney. Resend has no Australian region: each photo email (the
address and the link, not the photo) is processed and kept for a while by Resend outside
Australia (choose the region closest to Australia when creating the account, and set the
shortest data retention Resend offers). Haier's privacy policy and the consent wording must
cover emailing the link through an overseas provider.

## The live deployment

Set up on 7 December 2026. This is the deployment the Photo Pi points at.

| | |
|---|---|
| Address | https://haier-ao-2027.vercel.app (the only domain so far; `admin.`, `p.` and `play.` domains are not set up) |
| Vercel project | `haier-ao-2027`, team "Rolthar's projects", deploys from `main` |
| Admin sign-in | https://haier-ao-2027.vercel.app/admin/login |
| First admin | Dominic, role `admin` (email and password are in `docs/CREDENTIALS.local.md`, which is not in git) |
| Health check | https://haier-ao-2027.vercel.app/api/v1/health returns `{"ok":true}` |

- **Sign-in is by email address.** There are no usernames: the login form and the accounts code only accept an email.
- **No credentials are written here.** This repo is public on GitHub. The admin email, the password and the Photo Pi's device token are in `docs/CREDENTIALS.local.md`, which git ignores, on Dominic's PC. To change the password, an admin uses the Users screen.
- **Two-step sign-in is required.** The first sign-in shows a QR code to scan into an authenticator app.
- **Already done on this deployment:** migrations (`db:migrate` reports "Database is up to date") and the consent wording for `photo-delivery-v2`.
- **Photo Pi connected:** a device was added under Admin > Devices on 7 December 2026 and its token is on the Pi as `DEVICE_TOKEN` (see [docs/PHOTO_PI_SETUP.md](../docs/PHOTO_PI_SETUP.md)). The first photo uploaded the same day.

`BETTER_AUTH_SECRET` is stored in Vercel as a sensitive variable, so it cannot be read back from the dashboard or the API. `admin:create` does not need the real one: it only hashes the password, which does not use the secret, so any placeholder value of 32 or more characters works there. The database URL can be read from Vercel (Storage > the Neon database, or the `DATABASE_URL` variable).

## Setup on Vercel

Do these in order. Everything is in the Vercel dashboard except steps 5 and 6, which run from a
laptop with this repo checked out (`pnpm install` done), and step 9, in Resend.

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
   - `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, `EMAIL_FROM`
     (`Haier Performance Lab <photos@<sending domain>>`), `EMAIL_REPLY_TO` (optional),
     `RESEND_WEBHOOK_SECRET` (from step 9; redeploy after setting it), `OPS_ALERT_EMAIL`
   - `CRON_SECRET` (random; Vercel Cron sends it)
   - `TENNIS_GAME_URL`, and `TENNIS_ATTRACT_VIDEO_URL` if there is an attract video
   - Leave `ADMIN_DEV_BYPASS` unset.
   Then Settings > Domains: add `admin.<domain>`, `p.<domain>` and `play.<domain>`, and deploy.
5. **Migrate.** Copy the database URL from the Neon dashboard and pass it inline, from the repo
   root. Never write production secrets into `.env.local` or any file on the laptop:
   `DATABASE_URL='postgres://…ap-southeast-2.aws.neon.tech/…' pnpm --filter @haier/cloud db:migrate`.
   `scripts/migrate.ts` is the one way to migrate; it records what ran in `_migrations`.
6. **The photo consent text and the first admin**, with the same inline `DATABASE_URL='…'` in front of each:
   - `pnpm --filter @haier/cloud consent:add -- --version <Pi CONSENT_VERSION> --text '<Pi CONSENT_TEXT, exactly>'`
   - `BETTER_AUTH_SECRET='<same as Vercel>' APP_BASE_URL=https://admin.<domain> pnpm --filter @haier/cloud admin:create -- --email <you> --role admin`
     prints a starting password once (or set `ADMIN_PASSWORD` inline too).
7. **Sign in** at `https://admin.<domain>/admin/login`, and scan the QR code into an
   authenticator app (two-step sign in is required for every admin). Then Users: add the other
   admins with a starting password each (give it to them in person or by phone). Have everyone
   **sign in and set up two-step early**, well before the event (the plan says by 8 January).
8. **Devices:** Admin > Devices > Add a device, for the Photo Pi. The token is shown once. The
   game stations need no device: they never call the cloud. Nor do the bench iPads: their Home
   Screen URL is just `https://play.<domain>/`.
9. **Resend** (resend.com, an account for Haier or Rootech):
   - **Domain.** Domains > Add domain: a subdomain Haier controls, e.g. `photos.haier.com.au`
     or `mail.<domain>`. Add the DNS records Resend shows: the **SPF** (`TXT` on the `send`
     subdomain, and its `MX` for bounces) and **DKIM** (`TXT` `resend._domainkey`) records, and a
     **DMARC** record on the domain (`TXT` `_dmarc`, at least `v=DMARC1; p=none;
     rua=mailto:<a monitored mailbox>`, tightening to `quarantine` once reports are clean). Wait
     until Resend shows the domain as Verified. `EMAIL_FROM` must use this domain.
   - **API key.** API Keys > Create: permission **Sending access**, restricted to that domain.
     Put it in `RESEND_API_KEY`.
   - **Webhook.** Webhooks > Add endpoint: `https://admin.<domain>/api/webhooks/resend`, events
     `email.delivered`, `email.bounced`, `email.complained` and `email.delivery_delayed`. Copy
     its signing secret (`whsec_…`) into `RESEND_WEBHOOK_SECRET` and redeploy.
   - **Before go-live:** send a test photo to a Gmail, an Outlook and an iCloud address; check it
     arrives in the inbox (not spam) and its link opens the photo, that "show original" says SPF,
     DKIM and DMARC pass, and that admin shows it as delivered. Send one to
     `bounced@resend.dev` and check admin shows "Email bounced".
10. **The tennis game.** If `TENNIS_GAME_URL` is on another origin, that host must allow
    framing by `https://play.<domain>` (`frame-ancestors`). A build self-hosted under
    `cloud/public/game/` needs nothing more.
11. **Go-live check: the Blob store.** The app cannot see the store's settings. In the Vercel
    dashboard (Project > Storage > the Blob store), confirm it shows **Private** and **Sydney
    (syd1)**. If either is wrong, create a new store and connect that one instead.

**Fail-safe config:** with `NODE_ENV=production`, every route that touches the database or
providers answers 500 "Server misconfigured: …" (`/api/v1/health` still answers 200) unless
`DATABASE_URL` is a single Neon host in Sydney, `APP_BASE_URL` starts with `https://`,
`STORAGE_DRIVER=vercel-blob` with `BLOB_READ_WRITE_TOKEN`, `EMAIL_PROVIDER=resend` with
`RESEND_API_KEY`, `EMAIL_FROM` and a `whsec_` `RESEND_WEBHOOK_SECRET`, `BETTER_AUTH_SECRET` and `UPLOAD_SIGNING_SECRET` (32+ characters each) and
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
  parameters and rows). Guests' email addresses are never logged in full (admin shows them
  masked, `k•••@gmail.com`; the audit log never holds them). The fake email provider logs
  idempotency keys only. Resend's error messages and bounce texts can quote the address, so only
  the status, error name and bounce type are kept.
- The Resend webhook is authenticated by its Svix signature, not a secret in the URL, so nothing
  secret appears in request logs.
- If Sentry is added: scrub email addresses and link tokens (16 base62 characters after `/p/` or
  on the download host) in `beforeSend` and breadcrumbs.
