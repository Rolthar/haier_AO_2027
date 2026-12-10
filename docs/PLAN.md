# Software plan

The software architecture for the Haier Performance Lab (Australian Open 2027): the cloud app, the photo queue with email delivery, the two game stations, the photo station, the bench iPad wrapper for the tennis game, and the admin and data export.

- Hardware and wiring: [HARDWARE.md](HARDWARE.md). Guest experience: [ACTIVATIONS.md](ACTIVATIONS.md).
- Status: written 29 November 2026; photo delivery changed from SMS to email on 30 November 2026, and from an attached photo to a link only on 7 December 2026; on 2 December 2026 the photo moment became the only activation that collects guest information, the tennis game became a PlayCanvas game in a wrapper that collects nothing, and the game stations stopped talking to the cloud ([why](#changes-to-the-agreed-design)). The code is in this repo, in the folders listed under [Monorepo](#monorepo) and in the [README](../README.md). On 7 December 2026 the cloud went live at https://haier-ao-2027.vercel.app and the Photo Pi was built and run on the bench ([setup guide](PHOTO_PI_SETUP.md)); it is connected to the cloud and not yet calibrated.
- How it was made: five research agents each proposed one area ([research/](planning/research/)). A panel of four reviewers then critiqued the whole proposal: live-event reliability, Australian privacy, delivery, and security ([panel/](planning/panel/)). This document is the reconciled result. Where the reviewers disagreed, the decision and the reason are listed in [How disagreements were settled](#how-disagreements-were-settled).
- Guiding rule: **as simple as possible**. The research proposals added up to about 120 developer-days of work, and about 70 are available before bump-in. Everything here is sized to fit.

## Contents

- [Decisions at a glance](#decisions-at-a-glance)
- [Changes to the agreed design](#changes-to-the-agreed-design)
- [System architecture](#system-architecture)
- [Shared foundations](#shared-foundations)
- [1. Precision Game](#1-precision-game)
- [2. Rally](#2-rally)
- [3. Photo moment](#3-photo-moment)
- [4. iPad tennis wrapper](#4-ipad-tennis-wrapper)
- [Cloud app](#cloud-app)
- [Admin and data export](#admin-and-data-export)
- [Age, consent and data policy](#age-consent-and-data-policy)
- [Data residency and security](#data-residency-and-security)
- [Monitoring and on-site operations](#monitoring-and-on-site-operations)
- [Schedule](#schedule)
- [What is cut or deferred](#what-is-cut-or-deferred)
- [Actions this week](#actions-this-week)
- [Decisions needed from the client](#decisions-needed-from-the-client)
- [Risks](#risks)
- [How disagreements were settled](#how-disagreements-were-settled)

## Decisions at a glance

| Area | Decision |
|---|---|
| Repo | One monorepo. pnpm workspaces (no Turborepo), TypeScript strict, Biome, Vitest, GitHub Actions |
| Cloud | One Next.js 16 app on Vercel (Sydney, `syd1`). Everything is set up through Vercel: Neon Postgres from the Vercel Marketplace (AWS Sydney, `aws-ap-southeast-2`) and a private Vercel Blob store (Sydney). No Supabase, no AWS account |
| Photo queue | A plain Postgres outbox table. Sent straight away after upload, and swept by a per-minute Vercel cron. No separate queue service |
| Email | Resend, from a verified sending domain chosen by Haier and Taboo (SPF, DKIM, DMARC). Ops alerts go by email too. No SMS and no ClickSend |
| Photo delivery | One email with a link to a branded download page. The photo is not attached (changed 7 December 2026). An email address is required. No QR code, no SMS |
| Game stations | One generic station server (Node 24 LTS, Fastify, `better-sqlite3`, zod) per game station. It owns players, sessions and the leaderboard, and serves the docent's iPad page. Each game is a separate program that **polls** it over three local HTTP calls. Entirely local: a game station never talks to the cloud |
| Docent and TV pages | One React + Vite docent page, served by each station server. Precision's TV is a web page served by its game program; Rally's TV is Unity |
| Precision LEDs | The Pi sends a single `LAUNCH` command; the Plasma animates the light on its own clock; the Pi judges the hit. Firmware in MicroPython first, with C as the fallback |
| Rally | Unity polls the station server on the same PC. Unity shows attract mode, the game and the leaderboard |
| Photo station | One Python process (FastAPI + Picamera2). Its iPad page is built from the shared React code |
| Tennis wrapper | A route in the Next.js app that hosts Neon Badger's PlayCanvas game in a sandboxed iframe and does a full reload after each game. It collects no data. A small `postMessage` contract, which the wrapper can also do without |
| Station security | The password-protected booth Wi-Fi only. No logins on the station pages |
| Device → cloud | One API under `/api/v1/device/*`, with a bearer token, for the Photo Pi only. The game stations and the bench iPads call no device API |
| Admin | Better Auth inside the app (data in Neon): email, password and an authenticator code (required for every admin, asked at every sign-in), no public sign-up, three roles, CSV export. Haier sees counts only |
| Staffing | A docent runs every activation, including the tennis bench. "Ambassador" in this plan and in the code means the docent |
| Children | Only the photo moment takes contact details, and it asks "Are you 18 or over?". Nobody under 18 gives contact details |

## Changes to the agreed design

These change HARDWARE.md and ACTIVATIONS.md. Send them to the hardware owner and Taboo as one change request this week.

**Behaviour changes**

1. **Photos go out by email, as a download link only.** Changed on 7 December 2026: the photo is no longer attached. With a link only, a mistyped address can be put right (Fix email kills the old link), **Delete my photo** and the retention date remove every copy, and no image passes through Resend overseas. The cost is that the guest must open the link and save the photo before the link expires. Haier's privacy and legal contact has not yet been told of this change, and the consent wording ("emailing it, with a download link") was written for the attached version, so they should confirm it still fits. The rest of this point is the earlier decision, kept for the record: photos went out by email with the photo attached and a download link. Decided by the product owner on 30 November 2026, reversing the 29 November decision ("SMS link only, Resend email is dropped"). It matches Taboo's brief ("The photo is then emailed to the guests"), and an attachment stays with the guest after the link expires. ClickSend and SMS are removed completely, including ops alerts. The cost is that an attached copy cannot be recalled: **Delete my photo** and **Not your photo?** remove the cloud copy and kill the link, but the copy in the inbox stays, and a mistyped address sends the photo to a stranger. Hence the read-back and the typo suggestion on the iPad ([details](#3-photo-moment)). Haier's privacy and legal contact must sign this off, especially for photos with children in them.
2. **The Precision LED protocol.** The Pi sends one `LAUNCH` command and the Plasma 2350 animates the run from its own clock. The Pi still keeps the game clock: it picks the launch time and judges the hit against its own copy of the motion. The ACTIVATIONS.md flow step "light position, many times a second" becomes "launch command".
3. **The games collect a display name only.** No email or postcode at Precision or Rally.
4. **One age and consent policy** for the booth ([see below](#age-consent-and-data-policy)). Since 2 December the age question and consent exist at the photo moment only, because no other activation collects contact details.
5. **The photo is uploaded at web size only, with the frame added.** The 12 MP original is never uploaded and is not used for marketing.
6. **Only the photo moment sends or stores guest information.** Decided by the product owner on 2 December 2026. Its behaviour does not change.
   - **Precision and Rally are local-only leaderboards.** A display name lives on the station's own machine and nowhere else.
   - **The bench tennis game collects nothing.** No age question, form, email, postcode, consent, marketing opt-in, prize draw or entries. Neon Badger builds the game in PlayCanvas, not Unity WebGL. Our part is a thin wrapper that hosts it on the web and resets it for the next guest ([details](#4-ipad-tennis-wrapper)).
   - This removes the tennis entries and their consent texts, the admin Leads screen and the leads and prize draw exports. The bench iPads no longer have a device token or send a heartbeat.
7. **The game stations never talk to the cloud.** Decided by the product owner on 2 December 2026, replacing the station heartbeat that change 6 had kept. Precision and Rally each have their own local server, leaderboard page and docent iPad page, and nothing goes to the cloud.
   - No heartbeat, no device token and no device API call from either station. They are not on the admin Devices screen, and admin shows no game play counts.
   - Play counts live only in each station's local SQLite. Monitoring a game station is the docent at the station, who sees the game and its devices on the docent page.
   - The photo moment is unchanged: its Pi still syncs photos to the cloud for email and still sends its heartbeat. The bench iPads stay cloud-hosted web pages that collect nothing.
   - This removes the station device kind, the cloud's play counts table, the game play tiles on the admin Overview and the game rows of the counts export.

**Hardware additions (all cheap)**

| Item | Why | Approx. |
|---|---|---|
| Short Ethernet lead, mini PC to router | They share the enclosure. Settles the open "mini PC Wi-Fi" question and takes the busiest station off Wi-Fi. HARDWARE.md now lists it | A$10 |
| 2 HDMI EDID emulators, one per TV | Stops a TV being switched off from resetting portrait rotation on the Pi and mini PC | A$60 |
| 2 Raspberry Pi 5 RTC batteries | Without them, a reboot during a 5G outage gives the Pis the wrong date | A$15 |
| 4 high-endurance microSD cards (2 live, 2 cloned spares) | The bundle cards wear out and corrupt on power cuts | A$100 |
| Spare RUTX50 router with a cloned config | The router is the biggest single point of failure. If it dies, every activation stops | about A$700 |
| External 5G antennas through the container wall | The RUTX50 has SMA ports. A steel container blocks signal | A$150 to 300 |
| Power for the 3 bench iPads (Taboo) | Not in the power plan. WebGL all day drains them | outlet + chargers |
| Larger SIM data plans | Nobody has sized the data. The three bench iPads load the tennis game for every guest, and how much of it Safari can cache depends on how the build is hosted | see [Actions](#actions-this-week) |

Optional, only if Taboo can fit it: a 13 to 16 inch monitor under the camera lens showing the countdown, so the guest knows when to smile (about A$200). The plan works without it.

## System architecture

```mermaid
flowchart LR
    subgraph Booth["Booth Wi-Fi (password protected)"]
        AmbA["Docent iPad"] -. "http :8080" .-> PrecPi["Precision Pi<br/>station server + game program"]
        AmbB["Docent iPad"] -. "http :8080" .-> RallyPC["Rally mini PC<br/>station server + Unity"]
        PhotoiPad["Photo iPad"] -. "http :8080" .-> PhotoPi["Photo Pi<br/>Python + camera + upload queue"]
        Bench["3 bench iPads<br/>tennis wrapper, saves nothing"]
    end
    Router(["RUTX50 5G router"])
    subgraph Cloud["Cloud (Sydney)"]
        Next["Next.js on Vercel<br/>device API, /p download page,<br/>/play wrapper, /admin, cron"]
        DB[("Neon Postgres (Sydney)<br/>+ private Vercel Blob (Sydney)")]
    end
    RS["Resend email<br/>(no Australian region)"]
    Inbox["Guest's inbox"]
    NB["Neon Badger PlayCanvas game<br/>(hosting to be agreed)"]
    PhotoPi -- "photo upload, heartbeat" --> Router
    Bench -- "load wrapper and game" --> Router
    Router == 5G ==> Next
    Router == 5G ==> NB
    Next --> DB
    Next --> RS
    RS -- "delivery events" --> Next
    RS --> Inbox
```

What runs where:

| Device | Runs | Needs internet |
|---|---|---|
| Precision Pi | Station server, TV page (Chromium kiosk), button reader, Plasma serial link | No |
| Plasma 2350 | LED firmware: animation, current cap, watchdog | No |
| Rally mini PC | Station server (Windows service), Unity game, watchdog script | No |
| Photo Pi | Python photo service: camera, preview, frame, upload queue, iPad page | Yes, to deliver photos |
| Ambassador and photo iPads | The station's page, saved to the Home Screen, locked with Guided Access | No |
| Bench iPads | The `/play` wrapper and the PlayCanvas tennis game. Nothing is saved | Yes |
| Cloud | Device API, photo download page, wrapper (and the game, if we host it), admin, email outbox | n/a |

**Network.** One password-protected booth Wi-Fi on the RUTX50, on a fixed 5 GHz channel, with no public network. Each station gets a fixed address reserved on the router, plus a friendly name in the router's DNS (`precision.lab`, `rally.lab`, `photo.lab`). The iPads save the IP address, because `.local` names are unreliable on iOS. Turn off WPS and remote router admin.

**Domains.** Register a short Haier-approved domain this week (new domains are more likely to be filtered as spam). Use one Vercel project with three hostnames:

- `p.<domain>`: the photo download page
- `play.<domain>`: the tennis wrapper
- `admin.<domain>`: the admin

The tennis game is either on another origin (a build published by PlayCanvas or hosted by Neon Badger) or a PlayCanvas zip export served by the app itself under `play.<domain>`. Which one is still to be agreed with Neon Badger, and nobody has yet checked that PlayCanvas's own hosting lets our page frame the game ([details](#4-ipad-tennis-wrapper)). Photo emails come from a sending domain verified in Resend (see [Email](#cloud-app)).

## Shared foundations

### Monorepo

```
haier_AO_2027/
  shared/          zod schemas: cloud device API, game API, docent page messages, tennis postMessage contract;
                   ranking, profanity filter, email helpers; exported as JSON Schema with fixtures
  station/server/  generic station server: sessions, leaderboard (SQLite), docent page, game API
  station/ui/      React (Vite): docent page and settings page
  precision/       Precision game program: button, LED serial link, judging, TV page; firmware/; ops/
  rally/           Rally station config and packaging; unity/ (C# for Neon Badger); ops/windows/
  photo/           Python photo service (uv); web/ is the photo iPad page
  tennis-wrapper/  the bench iPad kiosk component that hosts the PlayCanvas game, and a mock game
  cloud/           Next.js: device API, /p download page, /play (mounts the wrapper), /admin, cron;
                   migrations/
  docs/
```

- Node 24 LTS everywhere except the Precision Pi, which runs the 32-bit system and so Node 22 (Node 24 has no 32-bit ARM download). React for every front end, `better-sqlite3` for both stations (prebuilt for arm64 and Windows, compiled on the 32-bit Pi), one port (8080) on every station.
- The `shared` schemas are the single source of truth. Python (pydantic) and C# check against the JSON Schema export and a folder of sample messages.
- Deploys:
  - Cloud: Vercel's git integration (`main` deploys to production).
  - Pis: build on a laptop, `rsync` from that laptop on the booth Wi-Fi, restart the service.
  - Rally: a zip with a portable `node.exe` and the bundled server, copied from a laptop on the booth network.
  - **No production deploys during session hours** once the event starts.

### Station server and game API (Precision and Rally)

One generic station server, identical at both game stations. It owns players, sessions, results and the leaderboard (SQLite), settings and the profanity filter, and it serves the docent's iPad page. It has no game logic.

- **Docent page:** display name (first name or nickname, at most 12 characters, checked by the profanity filter), Play, Abort, Replay, and the live state, kept up to date over a WebSocket. A simple settings page for tuning. Saved to the Home Screen and locked with Guided Access. No age question, because the games collect no contact details.
- **States:** `idle → ready (name entered) → waiting (Play pressed) → playing → idle`, with the last result shown on the iPad.
- **Game API.** Each game is a separate program on the same machine that polls the station server. Three calls, accepted from the same machine only:

  | Call | What it does |
  |---|---|
  | `GET /game/session` | Polled about every 500 ms. Returns the waiting or playing session (player name, settings) or nothing, plus today's top 10 |
  | `POST /game/session/{id}/start` | Marks the session in play in the database. Safe to repeat |
  | `POST /game/session/{id}/result` | Saves `{score, outcome}` and returns the rank and top 10. Refused (409) if the docent pressed Abort |

  Precision's game also reports whether the button and LED controller are working on each poll, so the docent sees it.
- **Restarts:** if the station server restarts mid-game, it restores the game in progress. If a game program restarts, it picks the session up again on its next poll.
- **No walk-up mode.** A docent runs every station.
- **Storage:** SQLite in WAL mode, `synchronous=FULL`, a nightly backup on the device. The leaderboard has "today" (from 5 am Melbourne time, so late night sessions count as the same day) and "event" views (from a settable event start date).
- **No cloud link.** The station server never talks to the cloud: no heartbeat, no device token, and no names, scores or play counts leave the machine. Play counts live only in the station's SQLite. The docent at the station does the monitoring, from the docent page.

### Device → cloud API

One API, one scheme: `Authorization: Bearer <device token>`, one token per device, created in admin, scoped and revocable. Every ID is a UUID made on the device, so every request can safely be repeated.

| Endpoint | Caller |
|---|---|
| `POST /api/v1/device/heartbeat` | Photo Pi |
| `POST /api/v1/device/photos` (register, get a signed upload URL) | Photo Pi |
| `PUT /api/v1/device/photos/{id}/upload` (the signed upload URL, which carries its own signature instead of the device token) | Photo Pi |
| `POST /api/v1/device/photos/{id}/complete` | Photo Pi |
| `POST /api/v1/device/photos/{id}/commands` (fix email, resend) | Photo Pi |
| `GET /api/v1/device/photos/status?ids=` | Photo Pi |
| `GET /p/{token}`, `GET /p/{token}/image`, `POST /p/{token}/remove` | Public |
| `GET /api/v1/health` | Public, no auth and no detail: the tennis wrapper's connectivity check before each reload |
| `POST /api/webhooks/resend` | Resend delivery, bounce and complaint events (Svix-signed) |
| `GET /api/cron/*` | Vercel Cron (with `CRON_SECRET`) |

No database or storage key is ever stored on a booth device. The Photo Pi's device token is set when it is set up, never baked into the SD card image. The game stations and the bench iPads have no device token and call none of these endpoints.

### Data model (Neon Postgres)

| Table | Key columns |
|---|---|
| `devices` | id, slug, kind (`photo`, the only kind), token_hash, scopes, revoked_at, last_seen_at, last_status (jsonb) |
| `consent_texts` | id, activation (photo only), purpose (delivery), version, sha256, body |
| `photos` | id (from the Pi), device_id, captured_at, email, adult_confirmed, minor_in_photo, consent_version, consent_text_id, storage_path, sha256, status, delete_after, flagged_at, deleted_at |
| `download_links` | id, photo_id, token_hash (unique), expires_at, revoked_at, open_count |
| `messages` (email outbox) | id, idempotency_key (unique), photo_id, to_address, body, status, attempts, next_attempt_at, locked_until, provider_message_id, sent_at, delivered_at, bounced_at, last_error |
| `photo_commands` | idempotency_key, photo_id, type (`fix_email` or `resend`), actor: Fix email and Resend, from the Pi or admin |
| `export_links` | One-time CSV export links, dataset `counts` or `delivery` |
| `ops_alerts` | The ops alerts shown in admin and emailed to `OPS_ALERT_EMAIL` |
| `admin_users`, `audit_log` (insert-only), and Better Auth's `auth_*` tables | |

Deletion clears the personal fields and sets `deleted_at`, but keeps the row id. A device re-sending an old record can then never bring it back.

## 1. Precision Game

> **Name:** the guest-facing name of this game is **"Heat Zone"**. "Precision" is the internal name used in code, folders, hostnames and these docs.

**Stack:** Raspberry Pi OS Trixie (32-bit desktop, the same as the Photo Pi) running two services: the station server, and the Precision game program (button, LEDs, judging, and the TV page it serves to a Chromium kiosk, which polls it for state). Plus the Plasma firmware.

**Button timing.** The Pi reads GPIO 21 through libgpiod v2's `gpiomon` with kernel timestamps on the same monotonic clock as Node. It takes the first edge and ignores the next 80 ms; kernel debounce is not used because it makes every press look late. Expected jitter is under 0.1 ms. The hit is judged on the Pi.

**LEDs.** The Pi sends newline-terminated text commands over USB serial (`/dev/plasma`, set by a udev rule so the spare Plasma works with no config change):

- `LAUNCH speed zone`: start a run
- `ATTRACT n`: attract pattern
- `RESULT ms`: result flash
- `IDLE`
- `HB`: heartbeat

The firmware animates the run from its own clock. The Pi records the launch time and works out the target time as `launch + calibration offset + distance / speed`. The 1 to 3 ms offset is measured once on the bench with a phone filming at 240 fps.

**Firmware.** Write it first in Pimoroni's MicroPython (keyboard interrupt off, only the moving pixels updated per frame). It must enforce, whatever the Pi sends:

- the 2.5 A current cap
- a maximum brightness
- blanking the strip if no heartbeat arrives for 2 s

**Time-box it to 11 December.** If the run looks steppy on a 240 fps phone video, rewrite it in C with the same commands.

**Game.** Countdown on the TV, then a random 0.6 to 1.8 s pause, then launch, so players react to the strip, not the TV. The TV lags 20 to 100 ms, so it never shows the moving light.

- Score is the error in ms from the target. Lower is better.
- Each player gets 3 tries and the best one is the score. A press before launch is "Too early!" and uses up that try.
- No press means "Missed".
- Settings (speed, zone size, pause range, calibration offset) are changed on the settings page.

**Kiosk and ops:**

- Auto-login, then Chromium kiosk at 1080p portrait. Restart on crash. No screen blanking, no cursor.
- systemd service with restart and watchdog. Wi-Fi power saving off.
- At code freeze, turn on the read-only root (overlayfs) with a separate writable `/data` partition, and clone the golden SD card.

**MVP:** launch, judge, result, leaderboard, attract mode, settings page, spare SD card.

## 2. Rally

**Stack:** Windows 11 Pro on Neon Badger's mini PC, the station server as a Windows service (WinSW), and Unity 6 as a client.

**Split of responsibility.** The station server owns who is playing and the leaderboard. Unity owns what happened.

- Unity polls the [game API](#station-server-and-game-api-precision-and-rally) every 500 ms in every state. When a session appears it calls start and runs countdown, rally, result and leaderboard in one scene flow on TV 2. The attract leaderboard comes from the poll.
- Unity saves each result to a small file first and sends it until the station accepts it. A refused result (the docent aborted) is dropped.
- If the session disappears from the poll mid-rally (the docent pressed Abort), Unity ends the rally.
- If Unity crashes, the leaderboard and iPad page carry on, and Unity picks the session up again when it restarts.
- Rootech's C# (a small HTTP poller, the result file, step counter and difficulty) lives in Neon Badger's Unity repo under `Assets/Rootech/`, in its own assembly.

**Dance pad.** The L-TEK pad appears in Windows as a generic HID joystick. Read it with Unity Input System event callbacks, with "ignore focus" set so a stray popup cannot freeze it. Step-counting rules:

- A step counts only on a fresh press of a different panel from the last step. That defeats one-foot tapping and holding a panel.
- A 60 ms per-panel lockout removes bounce.
- Rate is measured over a sliding 2 s window.
- The required rate ramps up with a stamina meter, so going past about 40 s is hard.
- Every number is a setting.
- There is a keyboard input path for development from day one.

**Windows kiosk (scripted in `ops/windows`):**

- Auto-login, and a logon task that starts Unity and restarts it within 2 s if it exits or hangs.
- Crash dialogs suppressed.
- Portrait set in Windows display settings.
- Windows Update paused and the connection marked as metered.
- Notifications off, sleep and USB selective suspend off.
- BIOS set to power on after a power loss.
- Ethernet to the router.
- The watchdog keeps the last good Unity build so it can be rolled back with one command.

**MVP:** grey-box mechanic with Neon Badger art, leaderboard in Unity, iPad start and abort, watchdog.

## 3. Photo moment

**Stack:** Raspberry Pi OS (Trixie; the Photo Pi was installed with the 32-bit desktop version on 7 December 2026, see [PHOTO_PI_SETUP.md](PHOTO_PI_SETUP.md)), one Python process (FastAPI, single uvicorn worker, Picamera2 from apt), and a React iPad page served by the Pi. Python is used here only because there is no maintained Node camera library. One developer owns this station.

**Capture.**

- Run one camera configuration from boot and never switch modes: full 12 MP at 10 fps, plus a small preview stream. A capture then takes about 100 ms, with no focus or exposure settling.
- Focus, exposure (10 ms, to avoid banding under Australia's 50 Hz lighting), gain and white balance are locked at bump-in, from the iPad's Status tab, with the photo light on. The photo light is a 12V LED switched from GPIO 20 for about a second around each photo: see [HARDWARE.md](HARDWARE.md#the-photo-light-the-flash).
- No HDR.
- If the camera is mounted in portrait, rotate in software.

**Guest flow on the photo iPad:**

1. "Are you 18 or over?", then "Is anyone in the photo under 18?" If a child is in the photo, the adult responsible for them must be present, and it is that adult's details that are used. Both answers are stored with the photo.
2. **Live preview** (MJPEG from the Pi, about 3 Mbit/s), then **Take photo**. The Pi runs a 3-2-1 countdown on its own clock, with beeps from the iPad and the ambassador counting aloud.
3. **Retake** or **Use this one**.
4. **Get your photo:**
   - The guest (or the responsible adult, when a child is in the photo) types their email address. The Pi checks it and suggests a fix for a likely typo ("Did you mean gmail.com?"), then the iPad reads it back in large type for them to confirm.
   - One required tick box for the delivery consent wording. There is no marketing opt-in at the photo station.
5. Done. The iPad returns to a blank screen. No personal data stays on it.

An email address is required: no address, no photo. The read-back matters: a mistyped address sends the link to a stranger until someone notices and uses Fix email, which kills that link.

**Frame and file.** The Pi adds the Haier frame to a 2048 px copy (about 500 KB), and that is the only file uploaded. The original is deleted at close of day.

**Upload queue.**

- Each photo is written to disk safely (`fsync` and rename) before a job row goes into SQLite.
- The Pi makes the photo's UUID and the download token at capture time, and the cloud registers the same token when the photo arrives.
- Three steps, each safe to repeat: register, upload with the signed URL, complete.
- One upload at a time. Back off up to 5 minutes. Never give up on network errors.
- Email address and photo are deleted from the Pi 24 hours after the cloud confirms, or 72 hours after capture if the cloud never confirms, so an address is never kept indefinitely.

**Status on the iPad.** A simple list of the last hour's photos with masked addresses (`k•••@gmail.com`): "Saved on booth", "Sent", "Email delivered", "Email bounced", with a banner such as "5G offline, 14 photos waiting, they will send automatically". **Fix email** and **Resend** go from the Pi to the cloud, which is the only place that changes a message. Fixing an email revokes the old link; a copy already emailed to the wrong address stays in that inbox.

**Ops:**

- systemd service with restart and a watchdog that checks camera frames are still arriving.
- RTC battery fitted.
- Heartbeat with queue depth.
- Read-only root at code freeze, with data on a separate partition.

**MVP:** locked single shot plus retake, frame, durable queue, email with a download link (no attachment), adult and guardian rule, fix email and resend.

## 4. iPad tennis wrapper

**What it is.** Neon Badger builds the tennis game in PlayCanvas. Our part is a PlayCanvas wrapper that hosts it on the web: a thin kiosk page that shows the game and resets for the next guest. It collects no data. There is no age question, form, email, postcode, consent, marketing opt-in, prize draw or entry. The wrapper stores nothing on the iPad and sends nothing to the cloud, and the game gets only an anonymous session id.

**Staffing:** a docent is at the bench. Guests just tap and play. The docent helps and uses the staff reset, and the idle timers are only a safety net.

**Stack:** the `/play` route in the Next.js app, opened on each bench iPad as a Home Screen web app (iPadOS 26 opens these full screen) at `https://play.<domain>/`, and locked with Guided Access. The URL carries no device name or token: the bench iPads have no device token, send no heartbeat and call no device API. The page never reads the database. Its only settings are environment variables: `TENNIS_GAME_URL`, and optionally `TENNIS_ATTRACT_VIDEO_URL` for the attract video. `PLAY_BASE_URL` makes `/` on the play hostname serve `/play`.

**Where the game is hosted.** `TENNIS_GAME_URL` can be either:

- an absolute URL on another origin, for a build published by PlayCanvas or hosted by Neon Badger; or
- a same-origin path such as `/game/index.html`, for a PlayCanvas build exported as a zip and self-hosted under `cloud/public/game/`.

Both work: the page's `frame-src` policy, the `postMessage` origin check and the connectivity check all follow the game's origin. Which one is used is still to be agreed with Neon Badger ([actions](#actions-this-week)). Two things are not verified yet:

- Whether PlayCanvas's own hosting can be framed by our page at all, and whether it wraps the build in a page of its own (the game's messages would then not reach us). Try the published URL in the wrapper's test harness before relying on it.
- Whether a PlayCanvas zip export runs from the `/game/` sub-folder unchanged.

See [tennis-wrapper/README.md](../tennis-wrapper/README.md) for both.

**Flow:**

1. Attract screen ("Tap to play"), with the optional attract video.
2. The game plays in an iframe.
3. The game ends: game over, no sign of play for too long, or the hard cap on game length.
4. A thank-you screen.
5. A connectivity check, then a full page reload, ready for the next guest.

**Game embedding.** The game loads in an iframe with `sandbox="allow-scripts allow-same-origin"`. There is no top-navigation, popup or alert permission. When the game is on another origin, that keeps it out of the wrapper page, so it cannot take a guest out of the kiosk, and its host must allow our domain in `frame-ancestors` and send no `X-Frame-Options`. When the game is a zip export on our own origin, the sandbox gives no isolation: the build can reach the wrapper page. That is accepted because the build is a static upload we review, the page holds no secrets and no guest data, and the admin runs on its own hostname, which does not serve the game.

**`postMessage` contract v1** (Neon Badger to implement if they can; we supply a mock game page this week):

```json
{ "proto": "haier-ao", "v": 1, "type": "game:over", "sessionId": "…", "payload": { "score": 1200, "appliance": "fridge", "durationMs": 95000, "outcome": "finished" } }
```

| Type | From | When |
|---|---|---|
| `game:ready` | game | Loaded and interactive |
| `game:over` | game | Match finished or guest quit |
| `game:error` | game | Fatal error, for example WebGL context lost |
| `game:activity` | game | Optional. The guest is touching the screen, sent at most every 10 s |

Both sides check the origin. The game gets only an opaque session id. The wrapper uses the messages only to run the kiosk and stores nothing from them.

The wrapper also works with a stock PlayCanvas build that sends no messages. The iframe's `load` event then counts as ready, and the hard cap and the staff reset end each game.

Timers cover everything else:

- no `ready` (or `load`) after 25 s: retry once, then "Game back in a moment"
- no `game:activity` for 60 s, once the game has sent one: "Still playing?" with a 10 s countdown, then the thank-you screen. Touches inside the iframe never reach the wrapper, so this check needs the game's help
- a hard cap on game length (6 minutes, counted from ready)

Staff reset is five taps within 3 s in the top-right corner. Like the reset after each game, it checks the internet before reloading.

**Resilience.**

- Nothing is saved, so a dropout loses no guest data. It only stops new games loading until the link returns.
- **Before each reload, the wrapper checks that the internet is reachable.** If it is not, the wrapper removes the game and shows "Game back in a moment" rather than a Safari error page, then reloads once the link returns. It also checks when a guest taps "Tap to play", because the attract screen can sit for hours, and a frame that fails to load still fires `load`.
- The reload after each game also frees Safari's WebGL memory, so memory does not build up from guest to guest.

**iPad set-up checklist:**

- Home Screen web app added from `https://play.<domain>/`.
- Passcode and Guided Access passcode set.
- Auto-Lock off.
- Automatic iPadOS updates off.
- Do Not Disturb on.
- Kept out of direct sun, on power.

The full checklist, with the settings the wrapper needs (rotation lock, Guided Access options, a test of the staff reset), is in [tennis-wrapper/README.md](../tennis-wrapper/README.md).

**Acceptance test with Neon Badger:** 100 games in a row on a real bench iPad with no crash, by 5 January.

**MVP:** attract screen, iframe with `game:ready` or `load`, thank-you, connectivity check and reload, offline screen, timers, staff reset.

## Cloud app

**Photo pipeline:**

1. The Pi registers the photo. The server inserts it if new (`ON CONFLICT DO NOTHING`) and returns a 2-hour signed upload URL that points at our own API.
2. The Pi uploads the framed photo (about 500 KB) to that URL, and the app writes it to the private Vercel Blob store in Sydney.
3. The Pi calls complete. The server checks the file's size and hash, then in one transaction marks it uploaded, creates the download link and inserts the email outbox row.
4. The complete handler sends the email straight away using Next.js `after()`. A Vercel cron runs every minute and claims any due rows (`FOR UPDATE SKIP LOCKED`). Retries back off from 30 s up to 2 h for up to 24 h, then the message goes to a "failed" list in admin with Resend and Edit email. Each message carries a Resend idempotency key, so a retry never sends it twice.

**Email (Resend).**

- One email per photo, with a link to the download page. The photo is **not attached**.
- Sent from a **verified sending domain** chosen by Haier and Taboo, with SPF, DKIM and DMARC records in its DNS. The reply-to (a monitored inbox, or no-reply) is still to be decided.
- Resend's delivery, bounce and complaint webhooks (signed with Svix) update the message status. A bounce shows "Email bounced" on the iPad and in admin, with **Fix email**.
- Sending limits are enforced in the sweeper: at most 3 emails per address per day, and a daily total cap that pauses sending and alerts ops. There is no send window (an email doesn't wake anyone) and no country list.
- Ops alerts go by email to `OPS_ALERT_EMAIL`, at most one an hour, plus a banner in admin.
- Budget: a Resend plan, likely a paid tier for about 5,000 to 10,000 emails. Confirm current pricing.

The email is factual only and identifies Haier as the sender. It has no marketing, offers or opt-ins, so it is not a commercial electronic message under the Spam Act and needs no marketing consent or unsubscribe. Example:

> Subject: Your Haier Performance Lab photo
>
> Your photo from the Haier Performance Lab at the Australian Open is ready. You can view, download or share it from this page until 28 February 2027: https://p.<domain>/Ab3dE9xQ

**Download page (`p.<domain>/<token>`).**

- The token is 16 random characters, stored hashed.
- The image is streamed through the app from the private Vercel Blob store (`/p/<token>/image`), so the store is never public.
- Buttons: Download, Share, **Delete my photo**, and **Not your photo?** (revokes the link and alerts ops). Both remove the photo and kill the link. Nothing is attached to the email, so no other copy exists unless the guest saved one.
- It also shows Haier's name and privacy link and the expiry date.
- **No marketing, offers or opt-ins**, because linked content can make the email a commercial message under the Spam Act.
- No analytics pixels. Not indexed. A generic preview image, so link scanners never cache a face.
- Rate-limited by a Vercel firewall rule.

**Other:**

- Email addresses and tokens are kept out of logs.
- MFA on every platform account (Vercel, Neon, GitHub, Resend, Teltonika RMS).

## Admin and data export

- **Login:** Better Auth inside the app: email and password plus an authenticator code (TOTP), required for every admin user. "Trust this device" is refused on the server, so every sign-in asks for the code. No public sign-up; an admin creates each user. Set up every user before 8 January.
- **Roles:**

  | Role | Who | Sees |
  |---|---|---|
  | `client` | Haier | Counts only: photos taken and uploaded, emails sent and delivered. Live count tiles, and export of the counts. Game play counts stay on each station |
  | `ops` | Rootech on site | Above, plus bounced, failed and queued emails and "Not your photo?" flags, the photo queue with masked addresses (`k•••@gmail.com`), search by a guest's full email address (results masked, and audited), email status, resend and fix email, device health, ops alerts, the email delivery export |
  | `admin` | Rootech lead | Above, plus deleting a photo, users, device tokens, and the audit log |

  No guest contact details are ever shown to `client`: no photos and no email addresses.
- **Screens** (refresh every 15 s):
  - Overview, for every role: today's counts. `ops` also sees outbox health, ops alerts and the "Photo Pi silent" banner (the 5G link or the Pi is down).
  - Photos and email (`ops`).
  - Devices (`ops`): the Photo Pi, green, amber or red from its heartbeat, plus queue depth. The game stations are not on it.
  - Users and Audit log (`admin`).
- **Export:** CSV (opens in Excel).
  - Datasets: photo and email counts by day (`client`); email delivery summary (`ops`).
  - Every field is escaped so a spreadsheet can't run a formula.
  - Each export is logged and downloaded through a one-time link.
  - The final handover is the counts export, sent to one named Haier person, followed by deletion on the agreed date. It holds no guest contact details.

## Age, consent and data policy

One policy for all four activations. Haier's legal team signs it off; this is not legal advice.

1. **Only the photo moment collects contact details**, so it is the only place that asks for consent and asks the age question: **"Are you 18 or over?"**, then whether anyone in the photo is under 18. Only the two yes or no answers are stored, never a date of birth.
2. **Nobody under 18 gives contact details.** Nothing in the booth offers marketing.
3. **Photo:** if anyone in the photo is under 18, the adult responsible for them must be present. It is that adult's email address that is used and that adult who ticks the consent box.
4. **Leaderboards:** a chosen first name or nickname of up to 12 characters, passed by the profanity filter and read aloud by the ambassador. Never a surname. It stays on the station's own machine and is never sent to the cloud.
5. **Tennis:** anyone can play, and nothing is asked or stored. No age question, form, email, consent or marketing opt-in.
6. **Photos are never used for Haier marketing.**
7. Every photo consent records the text version, time, device, the age answer and whether a child is in the photo.
8. **No phone numbers are collected anywhere in the booth.** The photo station takes an email address, the games a display name kept on the station, and the tennis bench nothing.

**Retention (proposed):**

| Data | Deleted |
|---|---|
| The 12 MP original on the Photo Pi | At close of day |
| Framed photo and email address on the Photo Pi | 24 h after the cloud confirms, or 72 h after capture if the cloud never confirms |
| Download links, cloud photos and photo email addresses | 28 Feb 2027 |
| Photos already emailed | Stay in the guest's inbox; cannot be recalled |
| Leaderboards and their backups | At teardown |
| Everything | Deletion certificate from Rootech by 31 Mar 2027 |

**Notices.** Haier owns a short on-screen privacy notice at each station, with the full text behind a button and a QR code to Haier's privacy policy. The policy itself must mention the activation, these deletion dates, that a link to the photo is emailed (the photo itself is not attached), and that email goes through Resend, an overseas processor.

## Data residency and security

**Where data is stored (in Australia):**

| Data | Where | Region |
|---|---|---|
| Photo email addresses, photo consents, email outbox, audit log | Neon Postgres | AWS Sydney (`aws-ap-southeast-2`); backups stay in region |
| Photos | Vercel Blob, private store | Sydney (`syd1`) |
| App code handling the data | Vercel Functions | Sydney (`syd1`) |
| Photos and email addresses before upload | Photo Pi at the booth | Deleted 24 h after the cloud confirms (72 h after capture if it never does); 12 MP originals at close of day |

The app refuses to run in production if its database is not in `ap-southeast-2`. The Neon project region and the Blob store region and private setting are fixed at creation, so they must be chosen correctly.

**Where data leaves Australia or our control:**

- **Resend** receives the guest's email address and the email text with the link. It does not receive the photo. Resend has no Australian region, so these pass through an overseas processor, and the privacy policy must say so. Which Resend region is used, and how long Resend keeps message data, is to be confirmed in writing.
- **The guest's mail provider** holds the delivered email with its link, outside our control. The link stops working when it is revoked or expires.
- **Vercel's edge network and logs.** Requests pass through Vercel's global edge (encrypted in transit). Runtime logs may be stored outside Sydney, so personal data is kept out of logs.
- **CSV exports** sit on the downloader's computer. The final handover goes to one named Haier person.
- **The tennis game** receives no guest data from the wrapper, only an anonymous session id. Whoever hosts it (PlayCanvas, Neon Badger or our own app) still sees ordinary web request data: the booth router's IP address, the browser's user agent and our wrapper's origin. What PlayCanvas's hosting logs or measures has not been checked; ask before choosing it.

**Pre-event security checklist:**

1. Resend's written confirmation of the region used and how long it keeps message data.
2. Haier's privacy policy names Resend as an overseas processor of email addresses and photos.
3. A Vercel Firewall rate-limit rule on the download page and the device API.
4. Confirm Vercel Blob encryption at rest.
5. MFA on every platform account, and every admin enrolled in two-factor (asked at every sign-in).
6. SPF, DKIM and DMARC records on the sending domain, verified in Resend.
7. A security review of the deployed configuration (actual env vars, regions, store access mode, firewall rules).

## Monitoring and on-site operations

- **Heartbeat** every 60 s from the Photo Pi. When it has been silent for over 10 minutes, admin shows a banner: the booth's 5G link is down, or the Pi is off. With the Photo Pi the only device, admin cannot tell the two apart. Staff at the booth can: if the Photo Pi's status page opens, the Pi is on.
- **Game stations** never call the cloud, so they are not on the admin Devices screen. The docent at each station watches it: the docent page shows whether the game, and at Precision the button and LED controller, are connected. Play counts are on the station only, in its SQLite and its nightly backup.
- **Bench iPads** send no heartbeat, so they are not on the admin Devices screen. The docent at the bench notices a dead iPad by looking at it: "Game back in a moment" means the game or the internet is down and the iPad will recover by itself; a frozen or blank screen needs the five-tap staff reset, then a restart of that iPad if the reset does not help. The bench runbook card says so, and the daily open includes a test game on each bench iPad.
- **External uptime monitor** (for example Healthchecks.io or Better Stack), so ops still hear about it when Vercel or the booth is down. It is pinged by the cron sweeper and the Photo Pi.
- **Booth status page** on the photo Pi, at `photo.lab:8080/status`. It checks every station over the Wi-Fi, so staff can open it on any iPad even with no internet.
- **Remote access:** Teltonika RMS for the router and its SIM data balance only. There is no remote access to the Pis or the mini PC: deploys and fixes are done on site, from a laptop on the booth network. At the game stations the operating system's clock sync is the only internet use; the station software itself never calls the cloud.
- **Laminated runbook cards per station**, in ambassador language: the symptom, the one thing to do, and who to call.
- **Daily open:** router first and wait for 5G; check the status page is all green; test-play each station and each bench iPad; send a test photo to a staff email address; check Guided Access is on.
- **Daily close:** photo queue at zero; leaderboard backup checked; iPads on charge.
- **Bump-in tests:**
  - 5G signal survey inside the closed container on both SIMs.
  - A power pull of the whole booth.
  - Photo emails to Gmail, Outlook/Hotmail, iCloud, Yahoo and BigPond inboxes, checking they land in the inbox, not spam, and that the link opens the photo.
  - A 2-hour SIMs-out test with 50 photos.
  - A rehearsal where ambassadors handle injected faults using the runbook.

## Schedule

About 18 working days before Christmas plus 5 in January, so roughly 70 developer-days for three developers. Critical path items are in bold.

| Week | Build | Must land from others |
|---|---|---|
| W1, 30 Nov to 4 Dec | Repo and shared schemas, Vercel project with Neon and Blob, station server on a laptop with a keyboard "button", **Unity grey-box with keyboard input**, wrapper plus mock game, photo capture on any Pi | **Parts ordered Monday** (strip and Plasma first; both are online-only). Domain registered. Contracts sent to Neon Badger. Mini PC spec questions answered |
| W2, 7 to 11 Dec | Strip test and MicroPython `LAUNCH`; photo end to end (Pi → cloud → email on a test sending domain); outbox and download page; **pad on the bench talking to Unity** | **Mini PC and pad at Rootech by 7 Dec.** Neon Badger's first PlayCanvas tennis build (staging URL or zip export) |
| **Milestone 1, Fri 11 Dec** | Every activation works end to end on the bench, unpolished. Firmware time-box decision | Photo consent wording from Haier |
| W3, 14 to 18 Dec | Admin and export, Precision tuning with real people, Rally difficulty curve, Windows hardening, wrapper against Neon Badger's first PlayCanvas build on real bench iPads | **Neon Badger Rally art drop 1** |
| **Milestone 2, Fri 18 Dec** | **Feature freeze.** Anything unfinished moves to after the event | Photo email from the real sending domain tested on the main mail providers |
| W4, 21 to 23 Dec | Power-pull, SIMs-out and kiosk soak tests; router tested in a metal box; golden SD images | |
| 24 Dec to 3 Jan | All stations left running on the bench as a 10-day soak test, checked in person | Neon Badger final art |
| W5, 4 to 8 Jan | **Integrate final Rally art**, 100-game tennis soak, fix soak findings. **Code freeze Fri 8 Jan**, read-only root on, SD cards cloned | **Neon Badger final Rally and tennis builds by 6 Jan** |
| W6, from 11 Jan | Bump-in: 5G test on day 1, camera calibration, strip mounting, tuning, iPad lock-down. Hot fixes only | Taboo: lighting, camera bracket, outlet P10, bench power |
| Event, then early Feb | Daily checks. Final export and handover | |

Rough effort:

| Area | Developer-days |
|---|---|
| Cloud | 10 |
| Admin | 4 |
| Precision | 14 |
| Rally | 15 |
| Photo | 9 |
| Wrapper | 6 |
| Testing and ops | 10 |
| **Total** | **about 68**, against about 70 available |

There is no slack, so the feature freeze is firm.

## What is cut or deferred

| Item | Status | Why |
|---|---|---|
| Logins, pairing and a staff PIN on station pages; a separate bench network | Cut | The booth Wi-Fi is password-protected (client decision) |
| SMS delivery of photos (ClickSend) | Cut on 30 Nov | Product owner decision: email only (with the photo attached at the time; a link only since 7 Dec) |
| QR code on the photo iPad | Cut | Client decision: one delivery channel only |
| Uploading the 12 MP original | Cut | Privacy, and no agreed use |
| 3-shot burst and pick | Deferred | One shot plus retake is faster at peak |
| Live sync of leaderboard names to the cloud | Cut | Leaderboards are local only |
| Game station heartbeat, device tokens and play counts in admin | Cut on 2 Dec | Product owner decision: the game stations never talk to the cloud |
| Tennis data capture: age question, form, entries, marketing opt-in, prize draw, and the admin Leads screen | Cut on 2 Dec | Product owner decision: only the photo moment collects guest information |
| Service worker / offline wrapper shell | Cut | The game can't load offline anyway. The pre-reload connectivity check covers it |
| Wrapper device tokens, heartbeat, pairing flow, remote commands, analytics funnel | Cut | The wrapper saves and sends nothing, so it needs no identity |
| C firmware for the Plasma | Only if needed | MicroPython first, time-boxed |
| XLSX export, live updates, device history charts | Deferred | CSV and 15 s polling are enough |
| Single App Mode via Apple supervision | Deferred | The iPads are hired, so it needs the hire company's consent to wipe them. Guided Access is the baseline |
| Countdown monitor under the camera | Optional | Only if Taboo can fit it |

## Actions this week

1. **Resend:** get the sending domain from Haier and Taboo, add its SPF, DKIM and DMARC records, set up the delivery, bounce and complaint webhook, choose the plan, and send test photo emails to the main mail providers.
2. **Order parts on Monday**, including the [hardware additions](#changes-to-the-agreed-design). The strip and Plasma come first: both are online-only and their spares matter most.
3. **Register the download domain** and point it at Vercel.
4. **Neon Badger:**
   - Send the `postMessage` contract and the mock game.
   - Send the Unity protocol and the plan for committing into their repo.
   - Ask for the mini PC model, its Windows edition (Pro needed) and an arrival date (by 7 Dec).
   - Ask how the PlayCanvas tennis game will be published: on another origin (PlayCanvas or Neon Badger hosting, which must allow our domain in `frame-ancestors`), or as a zip export we serve from the cloud app. Also its URL, build size, cache headers and memory budget, and whether it will send the `postMessage` messages. If PlayCanvas hosts it, check that the published URL can be framed by our page and does not wrap the game in a page of its own.
   - Agree art dates (18 Dec, 6 Jan), a deploy freeze during the event, and who approves hot fixes.
5. **Taboo:**
   - Bench iPad power.
   - Outlet P10.
   - Strip fixing.
   - Camera bracket and lighting plan.
   - Antenna route through the container wall.
   - Whether a venue network line exists.
   - Ask Tennis Australia, in writing, for their rules on data capture, photographing children and using AO marks.
6. **SIM data:** size it from Neon Badger's build size × about 1,000 tennis games, plus photos, and buy large plans or postpaid. That is the worst case, with nothing cached between guests; how much Safari can cache depends on the game host's cache headers, which nobody has checked yet.

## Decisions needed from the client

| By | Who | Decision |
|---|---|---|
| 5 Dec | Haier | Download domain |
| 5 Dec | Haier and Taboo | Email sending domain, and whether replies go to a monitored inbox or no-reply |
| 10 Dec | Haier privacy and legal | Sign off emailing a link to each photo (no attachment since 7 Dec), especially photos with children; confirm the consent wording still fits; and Resend as an overseas processor for the address and link |
| 10 Dec | Haier legal | Sign off the [age and consent policy](#age-consent-and-data-policy), including "photos never used for marketing" |
| 12 Dec | Haier | Retention dates, the named person who receives the export, admin users |
| 17 Dec | Haier legal | Final wording: the station notices, the photo consent line, the photo email |
| 5 Jan | Haier | Privacy policy updated and live |

## Risks

| Risk | Mitigation |
|---|---|
| Photo emails landing in spam | Factual wording, Haier named as sender, a verified sending domain with SPF, DKIM and DMARC, tests on the main mail providers |
| Rally is the critical path: Unity, Neon Badger art and the mini PC all have to land | Grey-box with keyboard this week; hardware by 7 Dec; firm art dates |
| No spare dance pad (8 to 12 working days to replace from Europe) | Protect the cable; ask L-TEK for a spare controller board |
| 5G in a steel container | External antennas, two carriers, early signal test, venue line asked about; photos queue safely and send when the link returns |
| Neon Badger's PlayCanvas build crashes Safari or sends no `postMessage` messages | Mock and contract this week. The wrapper works without the messages (the iframe `load` counts as ready; the hard cap and staff reset end a game). 100-game soak by 5 Jan, reload after each game |
| Tennis game hosting is not agreed, or its host refuses to be framed | Ask Neon Badger this week. The wrapper takes either another origin or a zip export served from the cloud app |
| Photo quality depends on lighting | Get Taboo's lighting plan and a light reading at the chair early |
| Mistyped email addresses send the photo's link to a stranger | Guest types the address, typo suggestion, large read-back, "Not your photo?" link, bounce shown on the iPad, fix email |
| Calendar: there is no slack | Feature freeze 18 Dec, code freeze 8 Jan |

## How disagreements were settled

| Question | Positions | Decision |
|---|---|---|
| Security on the station pages | Security reviewer: separate networks, pairing, staff PIN | **Client decision:** the password-protected Wi-Fi is enough. Kept: email sending limits, phone login off |
| Admin MFA | Delivery: none, to avoid support calls. Security and privacy: required | **Required** for every admin, at every sign-in ("trust this device" is refused on the server). It is built into Better Auth and the admin holds children's photo data. Users are set up before 8 Jan |
| What Haier sees in admin | Cloud research: everything. Privacy: counts only. Security: counts plus opted-in leads | Counts only. No activation collects leads (see [change 6](#changes-to-the-agreed-design)). Never photos or email addresses |
| Cloud sync of leaderboards | Cloud research: sync everything. Delivery: cut it. Privacy: no names | Nothing is synced. Counts and top scores without names went in a heartbeat until 2 Dec, when the product owner cut every cloud link from the game stations (see [change 7](#changes-to-the-agreed-design)) |
| Plasma firmware | Precision research: C. Delivery: MicroPython. Reliability: arduino-pico | MicroPython with the same commands, time-boxed to 11 Dec, then C if it looks steppy |
| Read-only root filesystem | Delivery: skip it. Reliability: mandatory | Turned on at code freeze (8 Jan), so it doesn't slow development |
| SQLite driver, UI framework, port | Research reports differed | `better-sqlite3`, React, port 8080 everywhere |
| Delivery channel | Cloud research: SMS plus email for internationals. Delivery and reliability: one channel | One channel. SMS on 29 Nov; changed to email (attachment plus link) on 30 Nov by the product owner, then to a link only on 7 Dec. ClickSend removed |
| 12 MP originals | Photo research: upload them later. Privacy: never | Never uploaded. Deleted from the Pi at close of day |
| Wrapper offline mode | Wrapper research: service worker. Delivery: cut | No service worker. A connectivity check before each reload stops Safari error pages |
| Fix email and resend | Photo research: queued on the Pi. Cloud research: in admin. Reliability: one writer only | The cloud is the only writer. The Pi relays commands; admin can do the same |
