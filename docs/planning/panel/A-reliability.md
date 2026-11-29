# Panel review A: live-event reliability

Lens: what breaks on day 3 at 4 pm, 38 °C, a queue of guests, and a non-technical ambassador at the controls.

Overall: the reports are strong on *software* failure paths (idempotency, outboxes, watchdogs). They are weak on three things: **physical single points of failure** (router, Wi-Fi, mini PC, pad, prepaid data); **what the ambassador sees and does** when something fails; and **consistency**, since five agents designed five device APIs and consent flows. The scope is also too big for about 4 working weeks.

## 1. Per activation

### Cloud (01)
- **Endorse:** one app in Sydney; a Postgres outbox plus a cron sweep rather than a beta queue; signed direct upload; client UUIDs; a dead-letter view; the ACMA sender ID treated as the critical path.
- **Change:**
  - *Alerts run on what they monitor* (a Vercel cron sending through ClickSend). Add an **external dead-man's switch** on another vendor, pinged by the sweeper and the booth devices.
  - *Six attempts over about 2.5 h is too short* for a carrier outage. Retry for 24 h, then fall back to email.
  - *A number fix must revoke the old link token.*
  - Drop the second `pg_cron` trigger and the optional HMAC. They add mechanisms without changing the risk.
- **Missing:**
  - No defined "today" boundary. AO night sessions run past midnight, and Vercel runs on UTC.
  - No mid-event rehearsal of the export.
  - Admin MFA onboarding for Haier and Taboo, done before day 1.

### Precision (02)
- **Endorse:** the `LAUNCH` command with the Pi as master clock; `gpiomon` kernel timestamps; the firmware current limit and link watchdog; a udev name that lets the spare work on swap; overlayfs with `/data`; the 20-pull power test.
- **Change:**
  - *Over-engineered for the calendar* (4 to 5 developer-weeks by the report's own estimate). Ship arduino-pico firmware with the current limit first, and write the 400 fps C firmware only if the bench shows stepping. Cut live settings to speed, zone and calibration. Drop Turborepo.
- **Missing:**
  - **An RTC battery.** A power cut plus a 5G outage gives a wrong clock, which breaks the "today" leaderboard and timestamps.
  - **Walk-up mode.** Hold the button for 3 s to start a nameless game when the iPad or Wi-Fi is down.
  - A spare SD card per Pi. HARDWARE lists only one.

### Rally (03)
- **Endorse:** the sidecar outside Unity; idempotent result replay; never resuming a half-played rally; Windows Update pause plus a metered connection; BIOS restore on AC; the EDID emulator; Ethernet to the router.
- **Change:**
  - *A crash loop has no recovery path:* after 5 crashes the watchdog only shows the leaderboard. Have it **auto-roll back to the last known-good build**, and agree a hot-fix approver and response time with Neon Badger.
  - Pick one SQLite driver (see conflicts).
- **Missing:**
  - **No spare mini PC:** at least a disk image and a second imaged PC. Ask L-TEK for a spare pad controller board.
  - A temperature probe in the router and PC enclosure, with the heat soak run in Taboo's real enclosure.

### Photo (04)
- **Endorse:** one Python process owning the camera; exposure locked at 1/100 s; the countdown run by the Pi; web size uploaded first; fsync write order with a reconcile at start-up; the guest typing their own number with a read-back; the honest Queue banner.
- **Change:**
  - *A 3-shot burst plus a pick screen adds about 20 s per guest at peak.* Default to one shot with Retake.
  - Make overlayfs **mandatory** and journald volatile.
  - Put `/data` on a **USB SSD**. "Move the card to the spare Pi" assumes the board died, not the card.
- **Missing:**
  - **A QR code on the done screen** that opens the photo page on the guest's own phone, showing "uploading" until it lands. This removes most wrong numbers and works while 5G is down.

### Wrapper (05)
- **Endorse:** a sandboxed cross-origin iframe; a versioned `postMessage` contract with a mock; a reload per game; an IndexedDB outbox; SW updates only on reload; the 100-game soak; the AutoFill leak checklist.
- **Change:**
  - *Nobody has sized data.* Three iPads reload the game per guest over **prepaid** SIMs, plus photo originals. Size the data from Neon Badger's build, buy headroom, and make caching an acceptance criterion.
- **Missing:**
  - **iPad heat:** charging plus WebGL at 38 °C triggers the "iPad needs to cool down" lock-out. Keep them out of direct sun and give them airflow.
  - A Neon Badger deploy freeze, matching our own.

## 2. Cross-report conflicts

| Topic | Conflict | Resolve to |
|---|---|---|
| Station stack | 02: Fastify, `better-sqlite3`, React, Turborepo, port 8080, Unity on `/engine`. 03: `ws`, `node:sqlite` (02 rejected it as experimental), **Svelte** UI, port 80, Unity on `/game` | One `station-core`: Fastify, `better-sqlite3` with prebuilt binaries, React, one port, one path. Decide in week 1 |
| Device API | 01 `/api/v1/device/*` with bearer tokens; 02 `/api/stations/precision/ingest` with HMAC; 04 `/api/photos`, `/api/health`; 05 `/api/kiosk/*` with cookie pairing | One `/api/v1/device/*` contract, owned by 01 |
| Wrapper hostname | 01 puts the wrapper on `play.<domain>`; 05 keeps `play.` for Neon Badger's build and puts the wrapper at `/kiosk` | Name them now: `kiosk.` and `game.` |
| Bench iPad enrolment | 01 uses a one-time URL into IndexedDB; 05 says a URL opened in Safari stores the token in the wrong place, and pairs inside the app | 05 |
| Storage layout | 01 `photos/{date}/{id}.jpg`, TUS for large files; 04 `photos/{id}/web.jpg` plus original, no TUS, bursts of 3 | 04 layout, no TUS |
| Fix number / resend | 04 queues commands on the Pi; 01 has Edit and Resend in admin. That is two writers to the same row | The cloud is the only writer. The Pi's button calls the cloud API, and fails visibly if offline |
| Age and consent | Precision "under 16"; photo "under 18" with a guardian's mobile; wrapper "18+, under-18s give no data"; marketing opt-in on the iPad (04) *and* the download page (01) | One age threshold, one versioned consent registry, and the opt-in captured in one place |
| Heartbeats | Every 60 s (01, 04) or 30 s (05); stale after 90 s, 2 min or 5 min; station sync "off by default" (03), so the cloud never sees Precision or Rally | One schema and one interval. Station heartbeats on, even if result sync is off |
| Logs on SD | 02 volatile; 04 persistent 500 MB | Volatile, with errors in the heartbeat |
| Hardware not agreed | HDMI monitor, RTC ×2, EDID emulator, Ethernet lead (HARDWARE says "no network cables"), endurance cards, USB SSD, bench power, ferrite | One change request to the hardware owner this week |

## 3. Failure-mode walkthrough

- **5G down for 2 hours.** The games carry on and about 60 photos queue. The bench takes entries but can't load games. *Gaps:* every device goes stale at once, which causes an alert storm, so group alerts as "uplink down" using RMS. There is no venue line or third SIM. Fit **external antennas through the container wall** (the RUTX50 has SMA ports). The QR code means guests still leave with their photo.
- **Booth Wi-Fi down.** *Every* iPad-driven activation stops, photos included. The router is the biggest single point of failure and **has no spare**. Keep a cold-spare RUTX50 with the config cloned. Add walk-up starts for Precision and Rally, and fixed 5 GHz channels.
- **Power cut.** The router takes 2 to 3 minutes to come back. The Pis and PC recover if the BIOS is set and the RTC is fitted. Add a **small UPS on P3 and P5**, two confirmed circuits, and a power-on order in the runbook.
- **SD card corruption.** Precision: clone card plus the nightly leaderboard export. Photo: queued photos are lost unless `/data` is on an SSD or mirror. Each spare card needs its *own* device token issued from admin.
- **Unity crash loop.** Restart, then roll back to the last good build, then the `/tv` fallback with "Rally paused" on the iPad and a printed sign. Logs are forwarded so Neon Badger can diagnose remotely.
- **Cloud incident.** The booth queues and the wrapper shell runs from its cache. Links already sent must show a branded "temporarily unavailable" page, not a 500. The local Queue tab becomes the source of truth. The external monitor is how you find out.
- **Wrong number.** Prevent it with the guest typing it, the read-back and the QR code. An "undelivered" receipt shows on the iPad. If the SMS was *delivered to a stranger*, revoke the link, re-send, and log a privacy incident.
- **Chrome and Safari updates.** On the Pis, `apt-mark hold` plus overlayfs. On the PC, Windows and Edge updates paused. **iPadOS is the exposure:** all six iPads can auto-update overnight, reboot out of Guided Access and change WebKit. Turn auto-update off, test on the exact build, and check it each morning.

## 4. On-site operations

- **Monitoring:** the cloud ops dashboard (01), plus a **local booth status page** on the photo Pi that checks every station over the LAN and opens from any iPad. Without it, Wi-Fi and LAN faults are invisible to the cloud. Add SIM data balance and signal through RMS, and device temperatures in the heartbeats.
- **Alerting:** an external dead-man's switch, on-call cover for AO session hours (about 10:00 to 01:00 AEDT), severity levels, and suppression of downstream alerts while the uplink is down.
- **Remote access:** Tailscale on both Pis and the mini PC, RMS for the router, and remote reload through the heartbeat for every iPad page, not only the bench (05). Test break-glass access over the backup SIM.
- **Runbook:** a laminated card per station in ambassador language (symptom, the one thing to do, who to call), plugs labelled in power-on order, and a separate tech runbook.
- **Spares to add:** a router, an imaged SD card per Pi, an imaged mini PC or disk, a pad controller board, a camera module and ribbon cable, one enrolled spare iPad, chargers, an EDID emulator, SIM data top-ups and a USB keyboard.
- **Bump-in tests:** a 5G survey in the closed enclosure on both SIMs and a failover test; a Wi-Fi channel survey; a whole-booth power pull; SMS to Telstra, Optus and Vodafone handsets *with the registered sender ID*; a 2-hour SIM-out test with 50 photos; an 8-hour soak; and a **dress rehearsal where ambassadors run the runbook unaided** while faults are injected.
- **Daily open:** router first and wait for 5G; the status page all green; test-play each station; a test photo through to SMS on a staff phone; Guided Access, battery and temperature checks; SIM data balance; confirm iPadOS has not updated.
- **Daily close:** the photo queue at 0 (or the count logged); leaderboards exported; the nightly backup verified; iPads on charge out of the sun; incidents noted for handover.

## 5. Top 10 changes (ranked)

1. Add a cold-spare 5G router with the config cloned, plus external antennas through the container wall, and settle the venue line now.
2. Merge the five device APIs, heartbeats and consent flows into one contract and one consent registry in week 1, with one station stack.
3. Add an external dead-man's-switch monitor on a different vendor from Vercel, Supabase and ClickSend, with uplink-down alert grouping.
4. Size and fund SIM data (postpaid or big prepaid) from Neon Badger's build size and photo volume, and monitor the balance through RMS.
5. Show a QR code on the photo done screen as a second delivery path, and revoke old tokens on every number fix.
6. Add offline degraded modes: Precision button walk-up start, Rally pad-hold start, and a local booth status page on the LAN.
7. Fit RTC batteries on both Pis, use mandatory overlayfs and volatile logs, put the photo Pi's `/data` on a USB SSD, and keep one cloned card per Pi.
8. Plan Rally crash-loop recovery: auto-rollback to the last good Unity build, an imaged spare mini PC, and a Neon Badger hot-fix SLA and deploy freeze.
9. Lock iPadOS updates and manage iPad heat and charging on all six iPads. Test on the exact OS version, with one spare enrolled iPad.
10. Cut scope to fit about 4 weeks (simple firmware first, a single photo shot, no email channel, no Turborepo or HMAC). Spend the time saved on a fault-injection dress rehearsal with ambassadors and laminated runbooks.
