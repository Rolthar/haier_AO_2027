# Panel review C: delivery lead / principal engineer

**Verdict:** each of the five research notes is sound on its own terms. Taken together they describe about 110 to 130 developer-days of work. We have about 70. Count it: 18 working days from 30 Nov to 23 Dec, 5 from 4 to 8 Jan, then bump-in. With three developers that is about 69 days, and testing and bump-in come out of that. Each note gold-plates its own slice, and the notes also disagree with each other: React vs Svelte, `better-sqlite3` vs `node:sqlite`, Turborepo vs plain pnpm, `/api/v1/device/photos` vs `/api/photos`, Precision pairing vs bench pairing. The job now is to pick one answer for each, cut hard, and protect the two real critical paths: **Rally (Unity plus Neon Badger art plus the mini PC)** and **the external approvals (ACMA sender ID, consent wording, NB's tennis build)**.

## 1. Keep / simplify / cut / defer

Effort is in developer-days (d) and covers what I would actually build.

### Cloud (Next.js on Vercel, Supabase): about 10 d

| Item | Call | Effort | Notes |
|---|---|---|---|
| One Next.js app, route groups, Sydney region | Keep | 1 | Right call. One project, one database |
| Photo init, signed direct upload, `complete`, idempotent by Pi UUID | Keep | 1.5 | This is simpler than the alternatives, not more complex |
| Postgres outbox table, `after()` kick, per-minute Vercel cron | Keep | 1.5 | Drop the second trigger (`pg_cron` + `pg_net`) |
| ClickSend send plus delivery-receipt webhook | Keep | 1 | Receipts are how the admin shows "delivered" |
| ClickSend `custom_string` lookup before retry | Defer | – | Rare edge case. Log it and fix by hand |
| Branded `/p/[token]` download page | Keep | 1 | Hash the token, keep the bucket private |
| Upstash rate limiting | Cut | – | Use a Vercel WAF rule, or nothing. The tokens carry about 95 bits |
| Email as a second channel | Defer | – | Add a "send by email" admin button only if the client asks |
| Admin auth: Supabase Auth, TOTP MFA, three roles | **Simplify** | 1 | Magic link, `admin_users` allowlist, two roles (`admin`, `viewer`). MFA enrolment for Haier and Taboo staff over Christmas will cause support calls. If anyone insists, require MFA for Rootech admins only |
| Admin screens | Simplify | 2.5 | Overview counts, Photos (resend, edit number), Leads, Devices (just `last_seen` and queue depth). Poll every 15 s, no Realtime. Skip the `device_heartbeats` history table |
| Export | Simplify | 0.5 | CSV only (Excel opens it). No `exceljs`. Build the end-of-event ZIP by hand |
| Device bearer tokens | Keep, no HMAC | 0.5 | |
| `audit_log` | Keep, minimal | incl. | One insert on export and resend |

### Precision (Pi 5 plus Plasma 2350): about 15 d

| Item | Call | Effort | Notes |
|---|---|---|---|
| Node 24, Fastify, WebSocket, zod, SQLite in WAL mode | Keep | 3 | Pick **`better-sqlite3`** for both stations. It has prebuilt binaries for arm64 and win-x64, and `serialport` is a native module anyway |
| `gpiomon` child process with leading-edge lockout | Keep | 1 | |
| **Plasma firmware in C on the Pico SDK** | **Simplify to MicroPython first** | 3 (C: 6 to 8) | Keep the *architecture* (a `LAUNCH` command, with the firmware animating from its own clock). That works in MicroPython too. Only the head, tail and zone pixels change each frame, so the 288-pixel loop goes away. Use `kbd_intr(-1)` and a hard brightness cap in code. Time-box to **11 Dec**: if a phone at 240 fps shows judder or under about 150 fps, switch to C, or to arduino-pico with FastLED, which is the same protocol |
| CRC-8 framing, `PASS` and `ACK` telemetry | Cut | – | Plain newline-terminated ASCII. USB CDC is already error-checked |
| React ambassador page, TV display page, minimal settings page | Keep | 4 | Settings are speed, zone, hold range and calibration offset. Store a settings version on each result. Skip the settings history |
| Profanity filter (`obscenity`) plus "hide" in admin | Keep | 0.5 | The ambassador typing the name already acts as approval |
| Chromium kiosk, systemd, Tailscale, DHCP reservation | Keep | 2 | |
| **Read-only root (overlayfs)** | **Defer, likely cut** | – | It complicates every deploy and fix on site. Use a high-endurance card, WAL with `synchronous=FULL`, and a cloned golden spare card. Turn it on only after freeze, and only if the power-pull test fails without it |
| Hourly `VACUUM INTO` backups | Simplify | incl. | A nightly backup plus a "download DB" button |
| Cloud sync of results | **Cut** (see below) | – | |
| Bench tuning with real people | Keep | 2 | |

### Rally (Windows mini PC, Unity): about 15 d, the critical path

| Item | Call | Effort | Notes |
|---|---|---|---|
| Station server as a sidecar plus Unity WebSocket client | Keep | 2 + 2 | It reuses the Precision server. The C# client is about 150 lines, `ClientWebSocket` plus Newtonsoft |
| Step-rate mechanic, alternation, stamina meter | Keep | 4 | Keyboard input from day 1. The real pad on the bench by week 2 |
| Unity package fetched from a git URL | **Simplify** | – | Rootech commits into **NB's Unity repo** under `Assets/Rootech/` with its own assembly definition. Pulling a private git URL from NB's machines means credential trouble |
| Golden fixtures tested in both CI runs | Simplify | 0.5 | One fixtures folder, with a hand-run EditMode test |
| WinSW service | Keep | 0.5 | Cheap, and it starts before login |
| `watchdog.ps1` that restarts Unity | Keep | 1 | |
| Open Edge on `/tv` after five crashes | Cut | – | That is a second display stack to test. Send a phone alert instead |
| Windows hardening (updates, power, USB suspend, Autologon, BIOS AC restore) | Keep | 2 | Necessary. Script it in `ops/windows` |
| NB art integration and polish | Keep | 3 | Depends on NB's delivery dates |

### Photo (Pi 5 plus camera): about 9 d

| Item | Call | Effort | Notes |
|---|---|---|---|
| **Python (FastAPI plus Picamera2) in a TypeScript stack** | **Keep two languages** | 3 | This is the one place Python earns its keep. Spawning `rpicam-still` from Node costs about 1 s per shot and gives no preview. Contain the cost: **one developer owns it**, it talks to the cloud through 3 endpoints (pydantic models checked against the shared zod schemas' JSON export), and its iPad page is built from the shared TS UI |
| Continuous full-res stream, locked exposure, focus and white balance | Keep | incl. | |
| MJPEG preview for the iPad | Keep | 1 | Skip the snapshot fallback until a test shows it is needed |
| Calibration page in the admin | Simplify | 0.5 | A CLI script run over SSH at bump-in |
| Three-shot burst and pick | Defer | – | MVP is one shot plus retake. Add the burst in week 4 if there is slack |
| Frame composited on the Pi, web-size copy uploaded first | Keep | 1 | |
| SQLite queue, fsync discipline, single uploader thread | Keep | 2 | Upload originals **after the event** or overnight, not alongside the web copies |
| iPad queue tab with delivery states, fix-number command outbox | **Simplify** | 1 | The iPad shows only local states (saved, uploaded) plus an outage banner. Fix number and resend happen in the **cloud admin** |
| **Countdown monitor under the lens** | **Defer / likely too late** | – | It needs a Taboo bracket, power and approval. Use iPad beeps plus the ambassador counting out loud, and burst later |
| RTC battery | Keep | 0 | A$8, plug in |
| Under-18 guardian flow | Keep | incl. | Legal, not optional |

### Tennis wrapper: about 6 d

| Item | Call | Effort | Notes |
|---|---|---|---|
| `/play` route, cross-origin iframe, reload after each game | Keep | 1.5 | |
| postMessage contract | Simplify | 1 | v1 is `game:ready`, `game:over` and `game:error` only. Our timers cover the rest. Ship the mock game page this week |
| **Service-worker offline mode** | **Cut** | – | If 5G is down the hosted game cannot load. Note 05 itself says to pause registration then. Offline caching of the form protects nothing useful |
| IndexedDB outbox for entries | Keep, small | 1 | Covers blips between submit and save. About 60 lines with `idb-keyval` |
| Pairing with 6-digit codes, heartbeat with remote commands, 14 analytics events | Cut | – | Use `?device=bench-1` in the Home Screen URL. Keep two events: entry and game over |
| Age gate, 5 fields, unticked opt-in, APP 5 notice | Keep | 1.5 | |
| Staff corner gesture with PIN | Keep | 0.5 | |
| Single App Mode via supervision | Defer | – | Needs Haier's consent to wipe the iPads. Guided Access is the baseline |

### Cross-cutting

- **Cloud sync of the local leaderboards: cut.** It touches three codebases, adds an outbox on each station and adds a cloud table. The client asked for "a data export at the end". Each station's admin page already has "download CSV". Pull those over Tailscale nightly into a private bucket, using a script on a laptop. If Haier wants live numbers on the dashboard, add sync in the week of 4 Jan, behind a flag.
- **Extra hardware: buy all four now.** They are cheap and all but the monitor are zero-effort: the Ethernet lead (and it settles the mini PC Wi-Fi question), **two** HDMI EDID emulators (one for each TV, about A$60), the RTC battery, and high-endurance SD cards. Defer the countdown monitor.

## 2. Monorepo, day 1

pnpm workspaces, **no Turborepo** (about 6 packages; `pnpm -r` is enough), TypeScript 5 strict, **Biome** for linting and formatting (one tool, no ESLint/Prettier config arguments), **Vitest**, GitHub Actions running lint, typecheck and tests. Node 24 LTS everywhere.

```
haier-ao27/
  packages/
    shared/          zod schemas (cloud API, station WS, Unity msgs), ranking, profanity, phone utils; JSON Schema export
    station-server/  Fastify + ws + better-sqlite3 + state machine + CSV export (used by precision and rally)
    station-ui/      React: ambassador page, leaderboard, settings form (Vite)
  apps/
    cloud/           Next.js: /api/device/*, /p/[token], /play, /admin, mock-game in /public
    precision/       station config, gpio, plasma serial, TV display page
    rally/           station config, esbuild bundle, WinSW xml, watchdog.ps1
    photo-pi/        Python (uv, pyproject), not in pnpm; web/ built from station-ui
  firmware/plasma/   main.py (MicroPython); c/ only if the time-box fails
  unity-client/      C# sources, copied into NB's repo; fixtures/
  ops/pi/  ops/windows/  supabase/migrations/
```

**Deploy paths**

- **Cloud:** Vercel git integration. `main` deploys to production, each PR gets a preview. Supabase migrations go out with `supabase db push`, run by hand. **No production deploys during session hours** after bump-in.
- **Pis:** `pnpm deploy:precision` / `deploy:photo`: build on a laptop, rsync over Tailscale to `/opt/haier/<app>`, then `systemctl restart`. Clone the golden SD card at freeze and again after any hot-fix.
- **Rally:** esbuild bundle plus portable `node.exe` in a zip, copied over Tailscale SSH, then `winsw restart`. Unity builds are made by whoever owns the Unity repo (agree this with NB) and copied into a versioned folder. The watchdog points at `current`.

## 3. Schedule (critical path in bold)

| Week | Build | External dependencies (must land) |
|---|---|---|
| **W1 30 Nov to 4 Dec** | Repo scaffold, shared schemas, Vercel/Supabase projects. Station server on a laptop with a keyboard "button". **Unity grey-box with keyboard input.** Wrapper form plus mock game. Photo Pi capture on any Pi with any camera | **Mon: order every part (strip, Plasma and spares first, they are online-only).** **Start ACMA sender ID with Haier's entity**, plus the fallback number. Register the domain. Send NB the postMessage and Unity contracts, the mini PC spec questions and the art dates. Client: fields, consent wording due 11 Dec |
| W2 7 to 11 Dec | Strip wiring test, MicroPython `LAUNCH`. Photo end to end: Pi to cloud to SMS (test sender). Cloud outbox and download page. **Pad on the bench, sidecar connected to Unity** | **Mini PC at Rootech by 7 Dec**, Windows Pro confirmed. Pad on the bench. NB tennis staging URL with `frame-ancestors` |
| **M1, Fri 11 Dec** | Every activation's happy path works end to end on the bench, ugly | Firmware time-box decision. Consent wording received |
| W3 14 to 18 Dec | Admin plus CSV, Precision tuning with people, Rally difficulty curve, Windows hardening, wrapper against NB's first real build | **NB Rally art drop 1 (scenes, UI) by 18 Dec**. NB tennis build that implements the contract |
| **M2, Fri 18 Dec** | Feature complete. Anything not done moves to the "after event" list | ACMA registration done, or the fallback number goes live |
| W4 21 to 23 Dec | Power-pull, outage (pull the SIMs) and kiosk soak tests. Bench test the RUTX50 inside a metal box. Golden images | |
| 24 Dec to 3 Jan | **Leave all stations running as a 10-day soak**, watched over Tailscale | NB works on final art if they are open |
| **W5 4 to 8 Jan** | **Integrate NB final Rally art.** 100-game soak of the tennis game on a bench iPad. Fix the soak findings. **M3 code freeze Fri 8 Jan** | **NB final Rally build and tennis build by 6 Jan** |
| W6 11 Jan onwards | Bump-in: 5G test on day 1, camera calibration, strip mount, tuning, iPad lock-down. Hot-fix only | Taboo: lighting, bracket, outlet P10, bench power |
| Event to about 31 Jan | Daily: check exports, golden card on hand | Final export and deletion on the agreed date |

## 4. MVP vs nice-to-have

- **Precision.** MVP: launch, judge, result, leaderboard, attract mode, a tuning page, spare card. Nice: CRC, telemetry, practice mode, settings history.
- **Rally.** MVP: grey-box mechanic with NB art, sidecar leaderboard on TV 2 rendered in Unity, iPad start and abort, watchdog. Nice: live rate mirrored on the iPad, kids' division, Edge fallback.
- **Photo.** MVP: locked-exposure single shot plus retake, frame composite, durable queue, SMS link, branded page, guardian flag, resend and edit in admin. Nice: burst and pick, countdown monitor, delivery chips on the iPad, uploading originals during the event.
- **Wrapper.** MVP: age gate, form, entry outbox, iframe, `ready`/`over`/`error`, reload, staff reset, Guided Access. Nice: service worker, pairing, remote commands, analytics funnel, Single App Mode.
- **Admin.** MVP: magic-link login, counts, photos and SMS status, leads, CSV. Nice: MFA, three roles, XLSX, Realtime, device history.

## 5. Good ideas that come too late

- **Countdown monitor under the lens:** needs a Taboo bracket and power that are probably already designed.
- **Single App Mode / supervision:** needs Haier's consent to wipe the iPads, and a Mac.
- **Hosting NB's static build on `play.` for an offline game:** depends on NB's build process. Ask, but plan without it.
- **Venue network line as a 5G fallback:** Taboo or the venue decides. Ask this week, but assume there is none.
- **Calibrating with a photodiode:** use a phone at 240 fps instead.
- **Windows Enterprise / Shell Launcher:** only if the mini PC already has it.
- **The OAIC children's code:** commencement is uncertain. The age gate and guardian flow already cover it.
- **ACMA "Haier" alpha tag:** *not* too late yet. It is too late if it doesn't start this week.

## 6. Top 10 changes (ranked)

1. Cut to the MVP lists above and hold a hard M2 feature freeze on 18 Dec. The combined proposal is about 120 developer-days against about 70 available.
2. Start the long-lead external items on Monday 30 Nov: the ACMA sender ID through Haier's entity (with a virtual-number fallback), the domain, the parts order, the NB contracts and the client's consent wording due 11 Dec.
3. Treat Rally as the critical path: a Unity grey-box with keyboard input this week, mini PC and pad on the bench by 7 Dec, NB art by 18 Dec, final build by 6 Jan, Rootech code committed directly into NB's repo.
4. Write the Plasma firmware in MicroPython with the `LAUNCH` command design and a brightness cap, time-boxed to 11 Dec. Switch to C on the Pico SDK only if measured smoothness fails.
5. Cut the wrapper's service worker, pairing flow and remote-command heartbeat. Keep a small entry outbox, `?device=` in the URL, a three-message postMessage contract and a reload after each game.
6. Simplify admin auth to a magic link, an allowlist and two roles, with no MFA (or MFA for Rootech only), 15-second polling and CSV-only export.
7. Cut cloud sync of the leaderboards. Pull each station's CSV over Tailscale nightly and at the end of the event.
8. Settle the agents' conflicts on day 1: pnpm without Turborepo, Biome and Vitest, React, `better-sqlite3`, Node 24, and one `shared` schema package used by the cloud, the stations and (as JSON Schema) Python and C#.
9. Keep Python on the Photo Pi but shrink it: one owner, single shot plus retake, local-only status on the iPad, fix and resend in the cloud admin, calibration as a script, and no countdown monitor.
10. Buy the cheap hardware insurance now (Ethernet lead, two EDID emulators, RTC battery, endurance SD cards). Skip the read-only root in favour of cloned golden cards, and use the Christmas break as a 10-day soak on the bench.
