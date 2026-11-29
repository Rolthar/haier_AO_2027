# Panel review D: application security and data architecture

Lens: a public booth where anyone can touch an iPad, the Wi-Fi is visible, and devices can walk off. The data is phone numbers, emails and photos of faces, some of them children's. Haier is the APP entity, and Rootech runs the system as Haier's service provider.

Verdict: the five slices are strong on reliability, especially idempotent uploads and the outbox. They are weak on **access control inside the booth** and **inconsistent across slices**. Once every slice is fixed to one auth scheme and one data model, the combined design can be defended. As written, anyone who joins the booth Wi-Fi can start games, write to the TV leaderboards, watch the umpire-chair camera, see the day's photo thumbnails and download the Precision player database.

## 1. Threat model

| Threat | What the proposal does today | Gap / fix |
|---|---|---|
| **Guest escapes the bench iPad kiosk** | Guided Access, a reload after each game, HttpOnly pairing cookie (05) | Guided Access is not re-armed after a reboot (05 admits this). An escaped guest reaches Safari, then the booth LAN (`http://192.168.10.x`), then every station server. They can also open Settings and read the Wi-Fi password if the iPad has no passcode. **Put the bench iPads on their own internet-only SSID.** Set a device passcode, and give Guided Access a different passcode. |
| **Form tampering / consent fraud** | zod validation and rate limits | Devtools are out of reach on an iPad, so the real risk is a guest typing **someone else's** email (marketing sign-up without consent) or phone number (a stranger's photo goes to a stranger). Use double opt-in by email for marketing. Add a "Not you? Remove this photo" link on the download page that revokes the link and marks the photo for deletion. Escape every guest string before it goes into a CSV or XLSX (`=`, `+`, `-` and `@` lead to formula injection). |
| **Booth Wi-Fi to station servers** | No auth on the Precision `/amb` and `/admin` pages or the WebSocket; Rally binds `0.0.0.0:80`; the Photo Pi serves `/stream.mjpg`, `/snapshot.jpg`, `/api/queue` and fix-number openly; plain HTTP | The worst gap. The Precision admin page has a **"Download CSV/DB"** button (02). Rally's Unity "engine" channel accepts results, so a LAN client can post fake scores. The photo queue lists thumbnails and masked numbers. The MJPEG stream is a live camera on a children's photo spot. Section 2 covers the fixes. |
| **WebSocket hijack / DNS rebinding** | None | Check `Origin` on every WS upgrade and keep an allowlist of `Host` headers on the station HTTP servers. Accept the engine (Unity) and display (kiosk) channels only from `127.0.0.1`. |
| **Stolen photo Pi** | PII is purged 24 to 72 h after upload; the token lives on the card (04) | The SD card holds the device token, the Tailscale node key, the Wi-Fi PSK, phone numbers and full-resolution faces. Full-disk encryption on a headless Pi 5 is not realistic in 6 weeks, so **cut what is on the card**: null the phone number and name as soon as `complete` returns 200, and keep photos only until close of day. Write a runbook: revoke the device credential, remove the Tailscale node, rotate the station PSK, and run a Notifiable Data Breaches assessment. Fit tamper screws on the bracket and plinth. |
| **Stolen ambassador or photo iPad** | Nothing stored (04) | Fine, as long as the pairing token can be revoked from the station. Use Find My or MDM remote wipe and a device passcode. |
| **Guessing or sharing photo links** | 95-bit token, stored as a SHA-256 hash, 5-min signed image URL, rate limits (01) | Good. Additions: a **generic og:image** (otherwise iMessage and carrier link scanners fetch and cache the face); no name or number on the page; a shorter expiry for `minor_in_photo` (14 days); revocation on any deletion request. Link scanners inflate `open_count`, so never make links one-time. |
| **SMS pumping / toll fraud** | Rate limits on the public page only | The SMS trigger is the photo flow. Today anyone on the LAN can create a session for any international number, and fix-number and resend can redirect messages. Enforce caps **in the sweeper** (the single choke point): no more than 3 messages per number per day; a per-device daily cap; a global daily spend circuit breaker that pauses sending and alerts; a country allowlist (AU, NZ plus about 8 named countries); `MOBILE` numbers only. Turn off ClickSend auto top-up. **Disable the Supabase Auth phone provider**, because otherwise `/auth/v1/otp` with the public key is an open SMS cannon. |
| **Admin account takeover** | Email OTP + TOTP, allowlist (01) | Good start. The bigger holes are the **platform accounts** that bypass app RBAC: Supabase, Vercel, GitHub, ClickSend, Teltonika RMS and Tailscale. All need MFA and named members only, and the ClickSend API key goes in Vercel server env only. |
| **Export file leaking** | XLSX via ExcelJS, with an audit row (01) | ExcelJS **cannot write encrypted workbooks**, and sheet protection is not security. See section 5. |
| **Supabase RLS / service role** | "RLS on, service role server only" | Every route handler uses the service role, so RLS protects nothing on the app path. It only matters if PostgREST is reachable with the public key. See change 5. |
| **Secrets on devices** | 02 and 03 hint at syncing the Pi straight to Supabase; the golden SD card is cloned for the spare | **No Supabase key on any device, ever.** Devices talk only to `/api/v1/device/*`. The cloned spare card carries the same device identity, so inject tokens at provisioning time and keep them out of the image. Store them in `/data/secrets` with mode 0600, owned by the service user. |
| **Logs and third parties** | Sentry, Upstash | Turn off `sendDefaultPii` and scrub phone numbers, emails and tokens from Sentry and Vercel logs. Put Upstash in `ap-southeast-2`. Sentry has no AU region, so scrubbing it is what avoids an overseas disclosure. |

## 2. Local station security

**Network (RUTX50, RutOS supports multiple SSIDs, VLANs and firewall zones):**

- **No public SSID.** No guest needs Wi-Fi.
- **SSID `stations`** (WPA3-SAE, random PSK of 20+ characters): both Pis, the two ambassador iPads and the photo iPad. The Rally PC joins over Ethernet in the same zone. Clients may talk to each other.
- **SSID `bench`** (WPA3, separate VLAN, client isolation on): the three bench iPads. Internet only. Drop traffic to the station subnet and to the router's admin.
- WPA3 matters because with WPA2-PSK anyone who knows the passphrase can decrypt other clients' traffic. Bench-test WPA3 on the Pi 5's Wi-Fi early. If it fails, use WPA2-AES with a long PSK on `stations` only.
- Disable WPS and the WAN-side WebUI, update the router firmware, and set a strong admin password.

**TLS on the LAN:** plain HTTP on the isolated `stations` network is acceptable, because the link layer already encrypts it. Self-signed certificates on an iPad cost more trust-profile pain than they buy. One optional upgrade gives a secure context (and so service workers) with no self-signed pain: a real certificate for `precision.booth.<domain>` issued by DNS-01, with a local dnsmasq override that answers with the private IP. It is not required.

**Authentication on the stations (shared in `station-core`, so Rally gets it for free):**

1. **Pairing.** A one-time 6-digit code from the station's admin page, opened over Tailscale or shown on the TV in maintenance mode. It expires in 10 minutes, works once, and allows 5 attempts. It issues a random 256-bit token as an **HttpOnly, SameSite=Strict cookie** (no `Secure` flag on HTTP), which is sent on the WS upgrade too. Without the cookie, the station returns 401 on every page, API call, MJPEG stream and snapshot. Each pairing can be revoked from the station admin page.
2. **Staff PIN** (step-up) for the tech, settings and moderation pages, calibration, fix-number and resend, with a lockout after 5 tries. **Remove the CSV/DB download** from the station UI; backups come off over Tailscale with SSH.
3. Bind the engine and display channels to loopback. Set the OS firewall (nftables / Windows Firewall) to accept connections only from the `stations` subnet.
4. Cap the Photo Pi `/api/queue` at the last 2 hours with masked numbers. Thumbnails need the token.

## 3. Unified data model

Rules:

- **IDs are generated on the device.** UUIDv7 is preferred and v4 accepted. The server must never depend on the version, because Safari's `crypto.randomUUID` gives v4, Python 3.13 on Trixie has no `uuid7`, and Unity Mono lacks `Guid.CreateVersion7`.
- Store both `*_at_device` and `received_at`.
- Mutable synced rows carry `row_version`. The upsert is `ON CONFLICT (id) DO UPDATE ... WHERE excluded.row_version > t.row_version AND t.deleted_at IS NULL`.
- **Deletion means a tombstone:** null the PII, set `deleted_at`, and delete the storage objects. Keep the ID so that an outbox replay (`DO NOTHING`) cannot bring the row back. A `purge` device command removes local copies. Write down that Supabase daily backups keep deleted data for 7 days.

| Table | Key columns |
|---|---|
| `devices` | id, slug, kind, station, revoked_at, last_seen_at, last_status |
| `device_credentials` | id, device_id, token_hash, scopes[], expires_at (event end), revoked_at, last_used_at. Two may be active at once, for rotation |
| `pairing_codes` | code_hash, device_slug, kind, expires_at, used_at, created_by |
| `consent_texts` | id, activation, purpose (transactional, marketing, guardian, prize), version, sha256, body |
| `contacts` | id (device), source_device_id, activation, first_name, email, phone_e164, postcode, adult_declared, is_guardian, created_at_device, received_at, retention_until, deleted_at |
| `consents` (append-only) | id, contact_id, consent_text_id, granted, captured_at, device_id, confirmed_at (double opt-in) |
| `photos` | id (Pi), contact_id, device_id, captured_at, frame_version, minor_in_photo, status, delete_after, deleted_at |
| `photo_files` | photo_id, variant (web, original), storage_path, bytes, sha256, uploaded_at; UNIQUE(photo_id, variant) |
| `download_links` | id, photo_id, token_hash UNIQUE, expires_at, revoked_at, open_count |
| `messages` (outbox) | id, idempotency_key UNIQUE (command UUID from the Pi), photo_id, channel, to_address, status, attempts, next_attempt_at, locked_until, provider_message_id, cost_cents |
| `game_plays` | id (station), station, device_id, contact_id NULL, display_name, score, score_unit, settings_version, played_at, hidden, row_version, deleted_at |
| `kiosk_events` | id, device_id, session_id, type, payload (no PII), occurred_at |
| `device_commands` | id, device_id, type (purge, reload, pause), payload, acked_at |
| `device_heartbeats`, `admin_users`, `audit_log` (insert-only), `exports` | as in 01, plus `exports(requested_by, dataset, filters, row_count, sha256, expires_at, downloaded_at)` |

This fixes three conflicts between the slices:

- 01's `UNIQUE(photo_id, channel)` blocks 04's resend and fix-number. An idempotency key on `messages` fixes it.
- 01 has one photo file per photo, while 04 makes web and original files. `photo_files` holds both.
- The age rules differ across slices (under 16, under 18 and under 15). Settle on one: 18.

Station SQLite holds the same `contacts`, `consents` and `game_plays` subset from `packages/protocol`. Sync PII only when it is needed: the display name and score for leaderboards, and lead fields only where consented.

## 4. Device to cloud auth and API surface

**One scheme** replaces 02's HMAC variant, 01's IndexedDB token and 03's direct-to-Supabase sync. It is `Authorization: Bearer dev_<credId>_<secret>` over TLS, scoped, and expiring at the end of the event. Idempotent IDs already make replays harmless, and HMAC would add a dependence on device clocks. Rotation: issue the new credential, the heartbeat delivers it, the device confirms, and the old one is revoked. Revocation takes effect on the next request (no caching). There is a kill switch for each device kind.

| Endpoint | Caller | Auth |
|---|---|---|
| `POST /api/v1/device/pair` | Kiosk or Pi at setup | One-time code, 5/min per IP |
| `POST /api/v1/device/heartbeat` (returns commands, rotation) | All devices | Device bearer, `heartbeat` |
| `POST /api/v1/device/commands/{id}/ack` | All devices | Device bearer |
| `POST /api/v1/device/photos`, `/{id}/complete`, `/{id}/messages` | Photo Pi | `photo:write` |
| `GET /api/v1/device/photos/status?ids=` | Photo Pi | `photo:write`, own device only, no PII |
| `POST /api/v1/device/game-plays` (batch) | Precision Pi, Rally PC | `games:write` |
| `POST /api/v1/kiosk/entries`, `/events`; `GET /config` | Bench iPads | `__Host-` HttpOnly cookie plus a check on `Origin` |
| `GET /p/{token}`, `GET /p/{token}/download`, `POST /p/{token}/remove` | Public | Token plus rate limit |
| `POST /api/webhooks/clicksend/{secret}` | ClickSend | Path secret; status is display-only |
| `GET /api/cron/*` | Vercel Cron, pg_net | `CRON_SECRET` |
| `/admin/**`, `POST /admin/api/exports`, `GET /admin/api/exports/{id}` | Staff | Supabase session at aal2 plus role check; exports need step-up |
| `GET /api/v1/health` | Anyone | None, and returns no detail |

No device scope can read contacts.

## 5. Admin app

**Hosts:** run admin on its own host (`admin.<domain>`) with host-only cookies and a strict CSP, apart from the public download page and the kiosk host. Keep Neon Badger's game on **a different registrable domain**, not `play.<ours>` as 05 suggests: a sibling subdomain is same-site, so SameSite cookies stop protecting the kiosk API from the game, and the game could toss cookies onto the parent domain.

**Roles:**

- **`haier_client`** sees aggregate dashboards and marketing-consented leads in full, because Haier is the APP entity and those leads are the deliverable. It **never sees photo-flow phone numbers** (collected for delivery only), never sees photos or anything about minors, and can export consented leads only.
- **`rootech_ops`** sees the photo queue with masked numbers and can search by the last 3 digits. It can resend and fix numbers, and can unmask a single record with a reason (audited, with step-up).
- **`rootech_admin`** manages devices and users, carries out deletion requests and runs full exports.

**Sessions:** aal2 is required, with an 8-hour absolute limit and a 30-minute idle timeout. Fresh TOTP is needed for an export, an unmask or a deletion. Never sign in to admin on booth devices.

**Audit log:** writes go through a SECURITY DEFINER function, and nobody holds UPDATE or DELETE. Log *reads* of PII (unmask, photo view, export) as well as changes.

**Export:**

- Generated into a private bucket and served through a **15-minute single-use signed URL**, after step-up. The file is watermarked with the requester and the time.
- Consented and non-consented rows are kept apart.
- Exported files are deleted after 7 days.
- For the final handover, upload into Haier's own tenant, or use a 7z AES-256 archive with the passphrase sent separately. Then delete the Supabase project on the agreed date.

**Live views:** use polling, not Supabase Realtime, which adds an authorisation surface for no gain.

## 6. Top 10 changes (ranked)

1. Segment the booth network: no public SSID; a WPA3 `stations` SSID; an internet-only, client-isolated `bench` SSID blocked from the station subnet and the router admin; router hardened.
2. Authenticate every station endpoint with paired-device HttpOnly tokens and a staff PIN for tech pages. Check `Origin`/`Host`, keep the engine and display channels on loopback, put the MJPEG stream and photo queue behind the token, and remove the CSV/DB download.
3. Put SMS abuse caps in the sweeper (per number, per device, global daily spend breaker, country allowlist, resend limits). Turn off ClickSend auto top-up and disable Supabase phone auth.
4. Use one device-auth scheme and one `/api/v1/device/*` surface: scoped, expiring, rotatable, revocable bearer credentials. No Supabase keys and no baked-in tokens on any device or golden image.
5. Lock down Supabase: no PostgREST grants for anon/authenticated, or tables in an unexposed schema; admin reads through the user JWT plus RLS checking aal2; private buckets; MFA on every platform account (Supabase, Vercel, GitHub, ClickSend, RMS, Tailscale).
6. Adopt the unified data model: device-generated UUIDs, `contacts` plus append-only `consents`, `photo_files`, a `messages` idempotency key, `row_version` upserts, and tombstones that stop deleted rows coming back from device replays.
7. Apply least-privilege RBAC: Haier sees aggregates and consented leads only, never photo phone numbers, photos or minors; ops get masked data with audited unmask; admin runs on its own host with aal2, step-up and read auditing.
8. Make exports step-up, audited, single-use 15-minute signed downloads with CSV-injection escaping and consent splitting; hand over through Haier's tenant or an AES-256 archive (ExcelJS cannot encrypt), then delete.
9. Minimise PII at rest: the Pi nulls phone and name on `complete` and clears photos daily; iPads have passcodes and MDM/Find My; keep a stolen-device runbook (revoke, remove the Tailscale node, rotate the PSK, run an NDB assessment).
10. Harden domains and links: separate admin, kiosk and download hosts; Neon Badger's game on a different registrable domain; generic og:image; shorter expiry for minors; self-service "Not you? Remove"; double opt-in for marketing; PII scrubbed from Sentry and logs.
