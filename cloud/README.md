# @haier/cloud

The cloud app (docs/PLAN.md, "Cloud app" and "Admin and data export"): Next.js 16 on Vercel
(`syd1`), Supabase Postgres and Storage (Sydney).

| Path | What |
|---|---|
| `/api/v1/device/*` | Device API (heartbeat, photos register/complete/commands/status, tennis entries). Bearer token per device |
| `/p/<token>` | Photo download page. On the download host (`DOWNLOAD_BASE_URL` with no path) it is served at `/<token>` |
| `/admin` | Admin: Overview, Photos & SMS, Leads, Devices, Users, Audit log, CSV export |
| `/api/cron/sms-sweep`, `/api/cron/cleanup` | Vercel Cron (`vercel.json`), `Authorization: Bearer $CRON_SECRET` |
| `/api/webhooks/clicksend/<secret>` | ClickSend delivery receipts |
| `/api/dev/storage/*` | Signed URLs of the local storage fake (only with `STORAGE_DRIVER=local`) |

`/play` (the tennis wrapper) is a separate package and is mounted later.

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
pnpm --filter @haier/cloud db:seed          # dev admin users and dev device tokens
pnpm --filter @haier/cloud dev              # http://localhost:3000/admin
```

The seed prints fixed dev device tokens (`dev-token-photo-1`, `dev-token-bench-1`,
`dev-token-precision-1`, …) for pointing the Photo Pi, stations and wrapper at a local cloud. The
fake SMS provider logs each message, with its download link, to the dev server console. Nothing
is ever sent to ClickSend outside production.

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

## Production set-up

- Supabase (Sydney): run the migrations (`DATABASE_URL=… pnpm --filter @haier/cloud db:migrate`,
  or `supabase db push`, not both). Create a **private** Storage bucket `photos`. Turn on email
  magic links and TOTP MFA in Auth; turn phone login off. Add every admin in Admin → Users (or
  insert into `admin_users`) before they sign in.
- Vercel: set the variables in `.env.example` (`STORAGE_DRIVER=supabase`, `SMS_PROVIDER=clicksend`,
  `ADMIN_DEV_BYPASS` unset). Point `p.<domain>` and `admin.<domain>` at the project; set
  `DOWNLOAD_BASE_URL=https://p.<domain>` and `APP_BASE_URL=https://admin.<domain>`.
- ClickSend: set the delivery-receipt URL to
  `https://admin.<domain>/api/webhooks/clicksend/<CLICKSEND_WEBHOOK_SECRET>`.
- Device tokens: Admin → Devices → Add a device. The token is shown once.
