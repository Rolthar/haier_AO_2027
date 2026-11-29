# 01 - Cloud side: photo queue, SMS link, data, admin

Research slice for the Haier Performance Lab, AO 2027. Written 29 Nov 2026. It covers the cloud only. Booth hardware and local games are out of scope, except where they talk to the cloud.

## What changed

The design docs (ACTIVATIONS.md, HARDWARE.md, agreed 27 Nov) say Vercel, Supabase and Resend email. The client now wants a **Next.js server with a queue for the photo moment, and an SMS carrying a link to download the photo**. Nothing else changes: the photo Pi still saves first and uploads later over a flaky dual-SIM 5G link from a steel container, the tennis wrapper still saves entries offline-first, and the two games stay local-first.

Expected load is small. Photo throughput is about one guest per 60 to 90 seconds at peak, so roughly 200 to 400 photos a day and 3,000 to 6,000 SMS over the event. That size matters, because nothing here needs to handle high volume. What it needs is **never lose a photo, never send a duplicate SMS, and show ops what is stuck**.

---

## Recommendation

### 1. App shape: one Next.js app, one Vercel project, Sydney region

- **Next.js 16.x, App Router** (16 has been Active LTS since Oct 2025; 16.2 and 16.3 shipped in 2026, and there was a security release on 3 Nov 2026). Pin the latest 16.x patch and keep up with security releases. Node 22 LTS (the minimum is 20.9).
- **Hosting: Vercel Pro** (about US$20 per seat per month), with functions pinned to **`syd1`**. **Supabase Pro** (US$25 a month) in **`ap-southeast-2` (Sydney)**. Keep both in Sydney, because AU personal data plus photos of children makes onshore storage the easy answer to the privacy question.
- **One app, organised by route groups**, not several apps:
  - `app/(public)/p/[token]` - branded photo download page
  - `app/(wrapper)/play` - tennis lead-gen wrapper (PWA with a service worker, offline form queue in IndexedDB, Neon Badger game in an iframe)
  - `app/admin/**` - admin
  - `app/api/v1/device/**` - device APIs (photo init/complete, heartbeat, game-result sync, tennis entries)
  - `app/api/webhooks/clicksend` - delivery receipts
  - `app/api/cron/**` - outbox sweeper, link expiry, heartbeat staleness
- **Why one app:** one small team, 6 to 7 weeks including Christmas, one auth setup, one database client, one deploy pipeline and one set of env vars. The pieces share the data model, the device auth and the admin views. Splitting them would buy deploy isolation that this project doesn't need. The one isolation worth having is cheap to get: give the wrapper its own hostname (e.g. `play.<domain>`) mapped to the same project, so its CSP (`frame-src` for Neon Badger) and cache headers are separate. Admin can still be split into a second Vercel project later if Haier's IT wants it on a separate domain.
- Packages: `@supabase/supabase-js` + `@supabase/ssr`, `zod` (all request bodies), `libphonenumber-js` (with `max` metadata), `exceljs` (XLSX), `@upstash/ratelimit` + Upstash Redis (or Vercel WAF rate-limit rules), `nanoid`/`crypto.randomBytes` for tokens, Sentry (`@sentry/nextjs`) for errors.

### 2. Photo ingest: signed direct-to-storage upload, client-generated IDs

The Pi keeps a local SQLite outbox (as the docs already describe). Each photo gets a **UUIDv7 generated on the Pi at capture time**, and that ID is the idempotency key for everything after it.

Flow, one photo:

1. **`POST /api/v1/device/photos`** `{id, captured_at, phone_e164, email?, consent_version, consent_flags, is_minor?, sha256, bytes}`.
   The server does `INSERT ... ON CONFLICT (id) DO NOTHING` and returns the existing row on a retry. If the object isn't in storage yet, it returns a **Supabase Storage signed upload URL** (`createSignedUploadUrl('photos/{yyyy-mm-dd}/{id}.jpg')`, valid for 2 hours).
2. **Pi PUTs the JPEG straight to Supabase Storage** using the signed URL. Photos never pass through a Vercel function, which avoids the 4.5 MB body limit and timeouts on a slow uplink. Use `upsert: true` on the same path, so a re-upload overwrites the same file instead of making a duplicate. For files over about 6 MB, use Supabase's TUS resumable upload. A 12 MP JPEG at quality 85 is about 3 to 5 MB, so if 5G is very poor, have the Pi also make a 2048 px "delivery" version (about 600 KB) and upload that first.
3. **`POST /api/v1/device/photos/{id}/complete`**. The server checks that the object exists, that its size and SHA-256 match, and then **in one transaction** marks the photo `uploaded`, creates the `download_links` row and inserts the `sms_messages` outbox row (`UNIQUE(photo_id, channel)`). Running `complete` twice is a no-op.
4. The Pi deletes the photo from its outbox only after `complete` returns 200. It keeps the file on disk until the end of the day as a backup.

Retries from the Pi use exponential backoff with jitter (2 s doubling to 5 min), and every step can safely run again. A photo can be uploaded twice, but it can't make two rows or two SMS.

### 3. Queue: Postgres outbox table (SKIP LOCKED) + `after()` kick + per-minute cron sweep

**Pick: a plain transactional outbox in Supabase Postgres, not a separate queue service.**

- The `sms_messages` row *is* the job: `status`, `attempts`, `next_attempt_at`, `locked_until`, `last_error`. It is created in the same transaction as the photo completion, so a job can't be lost or orphaned between the database and a separate queue.
- **Fast path:** the `complete` handler calls `after(() => dispatch(id))` (`after` from `next/server`), so the SMS normally goes out within a second or two of upload.
- **Safety net:** a **Vercel Cron every minute** (Pro allows per-minute schedules) hits `/api/cron/sms-sweep`. It claims due rows with `UPDATE ... SET status='sending', locked_until=now()+'2 min' WHERE id IN (SELECT id FROM sms_messages WHERE status IN ('queued','retry') AND next_attempt_at<=now() ORDER BY created_at LIMIT 20 FOR UPDATE SKIP LOCKED) RETURNING *`. It also requeues rows whose lease has expired. A Supabase `pg_cron` + `pg_net` job calling the same endpoint is a second, independent trigger.
- **Retries:** backoff of 30 s, 2 min, 10 min, 30 min, 2 h, with a maximum of 6 attempts. Permanent provider errors (invalid number, blocked) go straight to `failed`.
- **Dead letter:** `status='dead'` plus an admin view with **Resend / Edit number / Send by email** buttons. Every action is audited.
- **Rate limit:** the sweeper's `LIMIT` and concurrency of 1 keep sends well under any ClickSend limit (the docs define HTTP 429 but don't publish a per-second figure, so treat a 429 as "retry later").
- **Observability:** the admin dashboard shows outbox counts by status, oldest queued age, and median capture→upload→SMS-sent→delivered latency, all from timestamps on the rows. Sentry catches exceptions. An ops alert (an SMS to the Rootech on-call through the same ClickSend account) fires when the oldest queued job is older than 10 minutes, or when the photo Pi's reported local queue depth is over 10.
- The same outbox pattern (rows + sweeper) handles any optional email sends and link-expiry jobs.

**Duplicate-send edge case:** ClickSend has no idempotency key. If the HTTPS call to ClickSend times out after ClickSend accepted the message, a retry would send a second SMS. The server-to-ClickSend link is datacentre to datacentre, so this is rare. Mitigation: send `custom_string = sms_messages.id`, and before retrying a row whose last attempt ended "unknown" (a timeout, not a 4xx or 5xx), look it up in ClickSend's SMS history and receipts by `custom_string`.

### 4. SMS: ClickSend, registered alphanumeric sender ID, branded link

**Provider: ClickSend** (already connected; Australian; part of Sinch, which also owns MessageMedia/Sinch Engage; on the ACMA approved provider list via Sinch; self-serve ACMA alpha-tag registration in its dashboard).

- **Sender ID rules (current):** under the *Telecommunications (SMS Sender ID Register) Industry Standard 2025*, from **1 July 2026 every alphanumeric sender ID sent to Australian mobiles must be in the ACMA SMS Sender ID Register**, or carriers replace it with **"Unverified"**. Registration has been open since 30 Nov 2025. It is two steps: register through ClickSend, then the entity confirms on **ACMA Assist** (myID-verified). Turnaround is usually about 24 hours once ACMA's confirmation email is answered; the usual hold-up is that email landing in spam. The sender ID must relate to the registering entity, so **"Haier" or "HaierAU" has to be registered by Haier Australia's ABN (or approved by Haier as the entity), with Rootech as an "entity associate"**. The ACMA requires the brand owner to authorise each sender ID for the associate. **This is on the critical path. Start it this week.** Fallback: a ClickSend **dedicated AU virtual mobile number** (about A$20 to A$40 a month) as the sender. Unlike an alpha tag, it can also receive replies.
- **Spam Act 2003:** a message that contains **only** the factual photo link ("Your Haier Performance Lab photo from AO27 is ready: <link>. Link expires 28 Feb.") can be a *designated commercial electronic message* (factual information), so it needs no consent or unsubscribe facility. **Any promotion in it (offers, "shop Haier", competitions) makes it commercial**, and then it needs consent, sender identification and a working unsubscribe. The ACMA has enforced against messages businesses called "transactional" (Ticketek; Latitude, A$3.96M in 2026). Rules: keep the SMS strictly factual, always identify Haier, put marketing opt-ins on the download page as a separate unticked checkbox, and record consent text plus version. Getting the photo does **not** grant marketing consent.
- **Cost:** ClickSend AU pricing is tiered by top-up and shown only in its calculator. Budget **about A$0.06 to A$0.08 ex GST per standard 160-char segment** at this volume (to verify in the dashboard). Twilio's published AU rate is US$0.0515 per segment (about A$0.08). **Budget A$400 to A$600** for 5,000 AU SMS plus international, which costs more per message and varies by country. Keep the body under 160 GSM-7 characters (no emoji, curly quotes or en dashes, since any of those switch to UCS-2 at 70 chars per segment).
- **Delivery receipts:** configure a ClickSend delivery-receipt webhook (the `automations/sms/receipts` rule) pointing at `/api/webhooks/clicksend/<long-random-path-secret>`. Correlate by `message_id` and `custom_string`, and store the raw payload. ClickSend's webhook signing is unclear from the public docs, so treat the path secret as the authenticator, check the `message_id` exists, and never trust the status for anything except display and retry decisions. A poller via `GET /v3/sms/receipts/{message_id}` covers missed webhooks.
- **Link design:**
  - URL: `https://<short-branded-domain>/p/<token>`. The token is 16 chars base62 from `crypto.randomBytes` (about 95 bits), stored **hashed (SHA-256)** in `download_links`. Use a domain Haier owns or approves (e.g. `haierlab.com.au`). **Do not use bit.ly or other public shorteners**, because AU carriers' scam filtering increasingly blocks shortener domains in A2P traffic.
  - The page is server-rendered with branding, the photo, a **Download** button and a **Share** button (Web Share API on mobile). The image comes through a **short-lived Supabase signed URL (5 minutes)** generated per view, so the raw bucket URL never appears. The bucket is private.
  - Expiry: default **30 to 60 days** (client decision), then a friendly "expired" page. A nightly cron deletes or archives photos past the retention date.
  - Rate limiting: per IP on `/p/*` (about 30 requests a minute) and on failed token lookups (about 10 a minute, then 429), via Upstash Ratelimit or a Vercel WAF rule. Record `first_opened_at`, `open_count` and `download_count` for reporting.
  - `noindex`, `Referrer-Policy: no-referrer`, and no third-party scripts on that page.
- **Phone validation (on the photo iPad and again on the server):** `libphonenumber-js/max`, country selector defaulting to **AU (+61)**, accept `04xx xxx xxx` and `+61 4...`, and require type `MOBILE` (or `FIXED_LINE_OR_MOBILE` for countries where the two are ambiguous). Store as E.164. Show the formatted number back for the guest to confirm, because a typo is the most likely failure. Common visitor countries (NZ, CN, IN, US, UK, JP, KR) work through ClickSend international, but alpha sender IDs are rewritten or blocked in some countries (US/Canada notably). For non-AU numbers, either send from the dedicated number or offer email.
- **Email: keep it as an optional secondary channel, not the default.** Offer it for international visitors and for guests who prefer it. Resend is cheap (free tier 3,000 a month, Pro US$20), and the outbox is channel-agnostic (`channel IN ('sms','email')`). The marginal build cost is about a day, and it saves the guests whose SMS would fail. If the client wants SMS only, the column simply stays unused.

### 5. Data model (Supabase Postgres, RLS on, service role only on the server)

There are no guest profiles across stations, matching the "independent activations" principle. Each capture carries its own contact and consent.

| Table | Key columns |
|---|---|
| `devices` | `id` (slug, e.g. `photo-pi-1`), `kind` (photo_pi, precision_pi, rally_pc, bench_ipad, photo_ipad), `token_hash`, `scopes[]`, `revoked_at`, `last_seen_at`, `last_status jsonb` |
| `device_heartbeats` | `device_id`, `received_at`, `app_version`, `uptime_s`, `queue_depth`, `disk_free_mb`, `cpu_temp_c`, `wifi_rssi`, `last_error`; pruned after 7 days |
| `consent_texts` | `version`, `activation`, `text`, `sha256`, `effective_from` |
| `photos` | `id uuid` (from the Pi), `device_id`, `captured_at`, `uploaded_at`, `storage_path`, `bytes`, `sha256`, `phone_e164`, `email`, `consent_version`, `consent_photo`, `consent_marketing`, `is_minor`, `guardian_consent`, `status` (pending_upload, uploaded, deleted), `delete_after` |
| `download_links` | `id`, `photo_id`, `token_hash UNIQUE`, `expires_at`, `first_opened_at`, `open_count`, `download_count`, `revoked_at` |
| `sms_messages` (outbox) | `id`, `photo_id`, `channel`, `to_address`, `body`, `provider`, `provider_message_id`, `status` (queued, sending, retry, sent, delivered, failed, dead), `attempts`, `next_attempt_at`, `locked_until`, `last_error`, `cost_cents`, `sent_at`, `delivered_at`, `dlr_raw jsonb`; `UNIQUE(photo_id, channel)` |
| `tennis_entries` | `id uuid` (client-generated in the wrapper), `device_id`, `fields jsonb` (exact fields still to be decided), `first_name`, `email`, `phone_e164`, `postcode`, `consent_version`, `consent_marketing`, `created_at_client`, `received_at` |
| `game_results` | `id uuid` (from the local game server), `game` (precision, rally), `device_id`, `display_name`, `score`, `score_unit`, `played_at`, `received_at`, `moderation_status` |
| `admin_users` | `user_id` (Supabase auth), `email`, `role` (`rootech_admin`, `rootech_ops`, `client_viewer`), `active` |
| `audit_log` | `id`, `actor_user_id`, `action`, `entity`, `entity_id`, `details jsonb`, `ip`, `at`; insert-only (no UPDATE or DELETE grant) |

**Opportunistic game sync:** the Precision Pi and the Rally mini PC each keep their leaderboard locally (unchanged) and add a tiny local outbox. Every 60 seconds, if online, they batch-POST unsynced results to `/api/v1/device/game-results` (upsert on `id`). The cloud copy is reporting only. The games never read from it.

### 6. Admin

- **Auth: Supabase Auth with email OTP or magic link, restricted to an allowlist** (`admin_users`, checked in middleware and in RLS; public sign-ups disabled), with **TOTP MFA required** (check `aal2` via `auth.mfa.getAuthenticatorAssuranceLevel()` before any `/admin` route). Sessions last 12 hours.
- **Roles:**
  - `client_viewer` (Haier, Taboo): dashboards, leads, photos, SMS status, export.
  - `rootech_ops`: adds device health, resend/edit SMS, revoke links.
  - `rootech_admin`: adds user management, device token issue/revoke, deletion and retention actions.
- **Screens:** Live overview (today's photos, SMS sent and delivered, tennis entries, game plays, outbox health); Photos (thumbnail, phone masked as `+61 4•• ••• 123` unless ops, delivery timeline, resend); Leads; Game results; Devices (green, amber over 2 minutes, red over 5 minutes since last heartbeat, queue depth, version); Audit log. Refresh with Supabase Realtime or 15-second polling.
- **Export:** `/admin/export?dataset=leads|photos|sms|games&format=csv|xlsx&from=&to=`. CSV is streamed from a route handler; XLSX uses `exceljs` streaming `WorkbookWriter`, one sheet per dataset, and includes the consent version and text hash. Each export writes an `audit_log` row. Marketing-consented leads export separately from non-consented ones, so Haier can't accidentally load them all into a CRM. A final **end-of-event archive** (ZIP of CSVs plus XLSX plus a photo manifest) is handed over, followed by deletion on the agreed date.

### 7. Booth device → cloud auth and heartbeat

- **Per-device bearer tokens**: 32 random bytes, shown once, stored as a SHA-256 hash in `devices`, scoped (`photo:write`, `heartbeat`, `games:write`, `tennis:write`) and revocable from admin. Sent as `Authorization: Bearer dev_<id>_<secret>` over TLS. Add **HMAC signing** (`X-Timestamp`, `X-Signature = HMAC-SHA256(secret, method|path|ts|sha256(body))`, ±5 minutes) only on the Pis, if the team wants replay protection. Idempotency keys already make replays harmless, so the bearer token alone is acceptable here.
- **Bench iPads (tennis wrapper)** are browsers, so they can't keep a secret from a determined user. Provision each iPad once through a one-time enrolment URL that drops a scoped `tennis:write` token into IndexedDB, then lock the iPad with Guided Access. Server-side checks still apply: zod validation, rate limits per device token, and anomaly alerts.
- **Heartbeat:** `POST /api/v1/device/heartbeat` every 60 seconds with the fields listed in `device_heartbeats`. It updates `devices.last_seen_at` and `last_status`. A cron raises an ops alert when the photo Pi has been stale for over 5 minutes or its queue is over 10. Heartbeats also tell ops whether 5G is up (missed heartbeats from every device at once means the link is down, not a device). Optionally add Teltonika RMS for router and SIM-level signal history.

### Rough running cost (event month)

| Item | Approx. |
|---|---|
| Vercel Pro, 2 seats | US$40 |
| Supabase Pro (Sydney), small compute | US$25 to 40 |
| ClickSend SMS (about 5k AU + some international) + dedicated number | A$400 to 650 |
| Resend (optional email) | US$0 to 20 |
| Upstash Redis (rate limits) | about US$0 to 10 |
| Sentry Team | about US$26 |
| **Total** | **about A$700 to 1,000** |

---

## Alternatives rejected and why

- **Supabase Queues (pgmq):** good, and already in the stack, but it has no built-in dead-letter queue or max-retry setting (you build both on `read_ct`), and messages live in a separate queue table from the status the admin needs to show. An outbox table gives the same delivery guarantees with one source of truth. Revisit if volume ever grows 100-fold.
- **Vercel Queues:** still **public beta** (since Feb 2026). It's not worth adopting a beta product for a live event with no second chance.
- **Upstash QStash:** mature (retries, DLQ, flow control, about US$1 per 100k messages), but it adds a second system that must stay consistent with Postgres (you'd still need an outbox to avoid lost publishes), and its DLQ lives outside the admin's view.
- **Inngest / Trigger.dev:** excellent durable-workflow tools, but too much for a single "send one SMS" step, they add vendor accounts and dashboards, and they don't solve the booth-to-cloud flakiness, which is handled by the Pi outbox plus idempotency.
- **Uploading photos through a Next.js API route:** runs into Vercel's 4.5 MB request body limit and function time limits on a slow 5G uplink. Signed direct upload is simpler and more robust.
- **Twilio:** best developer experience and signed webhooks, but pricier for AU (about A$0.08 per segment), needs separate ACMA registration through Twilio, and isn't connected yet. It would be the fallback if ClickSend registration stalls.
- **MessageMedia / Sinch Engage:** same parent company as ClickSend, more enterprise sales process, from about 5.5c per part. No advantage here.
- **Cheaper AU bulk providers (e.g. Mobile Message, about 2c):** fine for marketing blasts, but thinner API, delivery-receipt and international support. The saving is about A$200 and doesn't justify switching away from an already-connected provider.
- **Separate apps for photo, wrapper and admin:** triples deploy, auth and config surface for a 2-week event with a small team.
- **Self-hosted Next.js (VPS, Fly, Render) in Sydney:** workable, but means Rootech carries uptime and patching through the event. Vercel `syd1` plus managed Supabase removes that.
- **Raw public storage URLs in the SMS:** guessable or long-lived, no branding, no expiry, no analytics, and no way to revoke a link.

## Risks

1. **ACMA sender ID registration (highest).** It needs Haier Australia's ABN entity to act on ACMA Assist through myID, and Haier to authorise Rootech/ClickSend. Corporate sign-off over Christmas could slip. If "Haier" isn't registered by bump-in, messages show as **"Unverified"**, which looks like a scam. Mitigations: start now, and have a dedicated number ready as a fallback.
2. **Carrier scam filtering of links.** Use a branded, established-looking domain registered **now** (new domains are more likely to be filtered), keep the wording consistent, and send test messages to Telstra, Optus and Vodafone handsets during bench testing.
3. **Mistyped phone numbers.** These are the main cause of "never got it". Read the number back on the iPad, and allow ambassador edit and resend from admin.
4. **Privacy of children's photos.** Under the Privacy Act and APPs (and the OAIC Children's Online Privacy Code now being finalised), get guardian consent, a short retention period, onshore storage, minimal access to admin views, and an audit log. The client must supply the consent wording.
5. **5G outage longer than the Pi's queue window.** Photos are delayed, not lost. Size the Pi's SD card for a full day, and the admin shows the Pi's queue depth from heartbeats.
6. **ClickSend duplicate on timeout** (rare). Handled by the `custom_string` lookup before retrying.
7. **Timeline.** The core path (ingest, outbox, SMS, download page) is about 1.5 weeks; admin plus exports about 1 week; the wrapper is separate. Leave a full week for bench testing with a real 5G router in a metal enclosure.

## Open questions for the client

1. Which legal entity owns the sender ID ("Haier"? "HaierAU"?), and who at Haier Australia can complete ACMA Assist verification this week?
2. SMS only, or SMS plus optional email (recommended for international visitors)?
3. The download domain: can we use a Haier subdomain, or register a new short domain?
4. Photo retention and link expiry period (we suggest links last 60 days and photos are deleted at 90 days), and who receives the final archive?
5. Consent wording for the photo (including guardian consent for under-18s) and any marketing opt-in. Does the SMS stay purely factual (recommended)?
6. Tennis wrapper fields, and whether those entries should feed a Haier CRM or only the end-of-event export.
7. Who from Haier or Taboo needs admin access, and is MFA acceptable to them?
8. Should game results (names and scores) be synced to the cloud for reporting, or stay booth-only?
9. Is there a budget ceiling for international SMS, or should non-AU numbers default to email?
