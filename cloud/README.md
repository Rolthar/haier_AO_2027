# @haier/cloud

The cloud app (docs/PLAN.md, "Cloud app" and "Admin and data export"): Next.js 16 on Vercel
(`syd1`), Supabase Postgres and Storage (Sydney).

| Path | What |
|---|---|
| `/api/v1/device/*` | Device API (heartbeat, photos register/complete/commands/status, tennis entries). Bearer token per device |
| `/api/v1/health` | `200 {ok:true}`, no auth, no detail. The tennis kiosk's reload probe |
| `/p/<token>` | Photo download page. On the download host (`DOWNLOAD_BASE_URL` with no path) it is served at `/<token>` |
| `/play` | The bench iPad tennis kiosk (`@haier/tennis-wrapper`). On the play host (`PLAY_BASE_URL`) it is served at `/` |
| `/admin` | Admin: Overview, Photos & SMS, Leads, Devices, Users, Audit log, CSV export |
| `/api/cron/sms-sweep`, `/api/cron/cleanup` | Vercel Cron (`vercel.json`), `Authorization: Bearer $CRON_SECRET` |
| `/api/webhooks/clicksend/<secret>` | ClickSend delivery receipts |
| `/api/dev/storage/*`, `/api/dev/sms` | Development only: the local storage fake's signed URLs, and the messages the fake SMS provider accepted |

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

The seed prints fixed dev device tokens (`dev-token-photo-1`, `dev-token-bench-1`,
`dev-token-precision-1`, …) for pointing the Photo Pi, stations and wrapper at a local cloud.
Nothing is ever sent to ClickSend outside production. The fake SMS provider logs only the
message reference (never the number, the text or the link token); open
http://localhost:3000/api/dev/sms to read what it would have sent, links included.

The kiosk: set `TENNIS_GAME_URL`, `TENNIS_CONSENT_NOTICE` and `TENNIS_CONSENT_FULL_TEXT` in
`.env.local`, then open http://localhost:3000/play?device=bench-1&k=dev-token-bench-1. The
wrapper's mock game (`pnpm --filter @haier/tennis-wrapper dev`, http://localhost:5174/) only posts
to the origins in its `ALLOWED_PARENT_ORIGINS`, so add `http://localhost:3000` there to play it
end to end against this app.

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

## Production set-up

- **Fail-safe config:** with `NODE_ENV=production`, every route that touches the database or providers answers 500 "Server misconfigured" (`/api/v1/health` still answers 200)
  unless `SMS_PROVIDER=clicksend`, `STORAGE_DRIVER=supabase`, their credentials, `DATABASE_URL`
  and `CRON_SECRET` are set.
- **Supabase (Sydney):**
  - Run the migrations (`DATABASE_URL=… pnpm --filter @haier/cloud db:migrate`, or
    `supabase db push`, not both). They turn RLS on with no policies and revoke everything in
    `public` from `anon` and `authenticated`.
  - Create a **private** Storage bucket `photos`.
  - Auth: turn on email magic links and TOTP MFA; **turn off public sign-ups** ("Allow new users to
    sign up") and phone login. The login page only sends a link to allowlisted emails, but with
    sign-ups off nobody else can create an account through the public API either.
  - Add every admin (Admin → Users) and have each one **sign in and enrol TOTP early**, well before
    the event (the plan says by 8 January).
- **Vercel:** set the variables in `.env.example` (`ADMIN_DEV_BYPASS` unset). Point
  `p.<domain>`, `play.<domain>` and `admin.<domain>` at the project; set
  `DOWNLOAD_BASE_URL=https://p.<domain>`, `PLAY_BASE_URL=https://play.<domain>` and
  `APP_BASE_URL=https://admin.<domain>`.
- **ClickSend:**
  - Set the delivery-receipt URL to
    `https://admin.<domain>/api/webhooks/clicksend/<CLICKSEND_WEBHOOK_SECRET>`.
  - **Check against ClickSend's Create Test SMS Receipt before go-live:** the receipt mapping
    (`status`, then `status_code` 201 = delivered and 300+ = failed, then `status_text`) and the
    test samples in `test/review-fixes.test.ts` follow ClickSend's documented fields, but were
    not checked against a live account. Also confirm the SMS history search
    (`GET /v3/sms/history?q=custom_string:<ref>`) and what `DUPLICATE_MESSAGE` means.
- **Tennis kiosk:** set `TENNIS_GAME_URL`, `TENNIS_CONSENT_*` and keep a `consent_texts` row
  (tennis, marketing) for `TENNIS_CONSENT_VERSION`. Neon Badger's host must send
  `frame-ancestors https://play.<domain>`.
- **Device tokens:** Admin → Devices → Add a device. The token is shown once.

## Logs and privacy

- Errors are logged as code and message only, never whole error objects (postgres errors carry
  parameters and rows). The fake SMS provider logs references only.
- The webhook secret is part of the URL path, so it appears in Vercel's request logs. Keep log
  access to the Rootech team and rotate `CLICKSEND_WEBHOOK_SECRET` if logs are shared.
- If Sentry is added: scrub phone numbers, emails, link tokens (16 base62 characters after
  `/p/` or on the download host), the `k=` device token on `/play`, and the
  `/api/webhooks/clicksend/<secret>` path in `beforeSend` and breadcrumbs.
