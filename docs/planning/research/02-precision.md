# 02 - Precision Game software (Pi 5 + Plasma 2350)

Scope: the software on the Precision Pi and the Plasma 2350 firmware, designed so that the server and front ends can also be used for Rally. Sources: HARDWARE.md and ACTIVATIONS.md (design agreed 27 Nov 2026), plus current docs (Raspberry Pi OS Trixie, kernel 6.18 LTS, libgpiod 2.x, Pimoroni plasma).

## Recommendation (summary)

| Layer | Choice |
|---|---|
| OS | Raspberry Pi OS **Trixie** (Debian 13) 64-bit Desktop, the current image (Oct 2026, kernel 6.18 LTS). Bookworm is legacy now. |
| Server | **Node.js 24 LTS + TypeScript**, **Fastify 5** + `@fastify/websocket` + `@fastify/static`, `zod` for message schemas, `serialport` 13.x, `better-sqlite3` 12.x |
| Button | Run `gpiomon` from libgpiod v2 (Debian `gpiod` package, 2.2.x) as a child process, using `--event-clock=monotonic`. Node reads the kernel timestamps from its output. Do the debounce in the app, not the kernel |
| LED firmware | **C, Pico SDK 2.x**: hardware SPI1 to the APA102, TinyUSB CDC, a hardware watchdog, and a current limit applied to every frame. Use Pimoroni's stock MicroPython UF2 only for the first wiring test |
| LED protocol | **High-level commands, not streamed frames**: `LAUNCH(speed, zone, style)`, `ATTRACT n`, `IDLE`, heartbeat. The firmware animates the run from its own crystal. The Pi models the same motion equation and judges the hit |
| Front ends | **Vite 7 + React 19** static builds (ambassador, display, admin) served by the Pi. **WebSocket** for live state |
| Storage | SQLite in WAL mode on a separate ext4 `/data` partition. The root filesystem is read-only (overlayfs) once the image is final. Hourly `VACUUM INTO` backups, and an outbox table synced to Supabase when the 5G link is up |
| Ops | systemd units with `Restart=always`, Chromium kiosk started from labwc autostart, a DHCP reservation plus a NetworkManager static fallback, Tailscale, release folders deployed with rsync and switched by symlink, a cloned spare SD card |
| Repo | pnpm + Turborepo monorepo with `packages/protocol` (zod schemas), `packages/station-core` (players, sessions, leaderboard, WebSocket hub, SQLite), `packages/ui-*`, `apps/precision`, `apps/rally-bridge` |

## 1. Server runtime

**Node.js 24 LTS / TypeScript** is the best fit, mostly because it can be shared:

- **The cloud side is Next.js/TypeScript** (Vercel + Supabase). Zod schemas for players, results, consent and the sync payload can live in one `packages/protocol`, used by the Pi, the Rally mini PC and the cloud.
- **Rally:** Node runs natively on Windows (as a service via WinSW or NSSM). The same `station-core` can serve the Rally ambassador page and leaderboard. Unity connects to `ws://127.0.0.1:8080/engine` as a "game engine" client and receives `start{player, settings}`. It sends back `result{score}`. Unity then needs no web server and no database of its own. This is the main reason not to choose Python or Go.
- **Serial:** `serialport` 13.x has prebuilt arm64 and win-x64 binaries and handles hot-plug through close and reopen.
- **SQLite:** `better-sqlite3` 12.x is synchronous, fast, and has prebuilt binaries for arm64 and Windows. `node:sqlite` (`DatabaseSync`) is usable in Node 24 but is still marked experimental in the 24.x typings, so don't depend on it at an event.
- **Timing:** Node never has to time anything precisely in this design. Kernel timestamps time the press, and the Plasma's crystal times the light. Node only subtracts two monotonic numbers. `process.hrtime.bigint()` uses `CLOCK_MONOTONIC` on Linux, the same clock as `gpiomon --event-clock=monotonic`. Event-loop and GC jitter (1-5 ms) therefore does not reach the score.

GPIO is Node's weak spot. `node-libgpiod` lags behind libgpiod v2 and `onoff` uses the removed sysfs interface. Avoid native bindings and spawn `gpiomon` instead (see section 2).

## 2. Button timing

On the Pi 5, the 40-pin header GPIOs sit on the RP1 chip (`pinctrl-rp1`). RPi.GPIO and pigpio don't work there. Current kernels expose RP1 as **gpiochip0**; older images used gpiochip4, and some images have a compatibility symlink. Look the chip up by its label, not its number.

| Option | Verdict |
|---|---|
| **`gpiomon` (libgpiod 2.2 CLI)** | **Chosen.** No code to write, kernel timestamps, easy to restart. Example: `gpiomon --chip gpiochip0 --bias=pull-up --edges=both --event-clock=monotonic --format='%e %S' 21` prints the edge type and `seconds.nanoseconds`. Check the exact flags with `gpiomon --help` on the image |
| Python `gpiod` 2.x | Good API (`timestamp_ns`). Only worth it if the server were Python |
| A 50-line C or Rust helper against libgpiod v2 | Fallback if gpiomon's output turns out awkward. Same kernel path |
| lgpio / rpi-lgpio | Works on the Pi 5 but timestamps events in user space. No benefit |
| gpiozero | Convenient but polls or uses callbacks without kernel timestamps. Rejected for timing |

**Debounce:** Don't use `--debounce-period` or the kernel's `debounce_period_us`. On RP1 the kernel debounces in software, and the event timestamp is then taken *after* the line has been stable. That makes every press look late by the debounce period plus scheduler noise. Use a **leading-edge lockout** instead: take the timestamp of the first falling edge and ignore every edge for 80 ms after it (and until a rising edge has been stable for 30 ms). The arcade microswitch bounces for 1-5 ms, and the first edge is the true contact time.

**Expected accuracy:** The kernel takes the timestamp in the GPIO interrupt handler, about 10-50 µs after the contact, with jitter well under 0.1 ms. The real errors are the microswitch's pre-travel (a constant) and the LED's end-to-end latency (also constant, below), both calibrated once. Show scores to whole milliseconds. Don't claim sub-millisecond precision.

**Where the hit is judged:** on the Pi, in `station-core`'s game engine, as `error_ms = t_press - t_target`. `t_target` comes from the Pi's own model of the run, not from anything the Plasma reports.

## 3. LED firmware and protocol

### Firmware: C on the Pico SDK (recommended) vs MicroPython vs Rust

- **Pimoroni MicroPython (`plasma` module)** offers `plasma.APA102(n)`, `set_rgb`, `set_brightness(0-31)` and `start(fps)`, which drives the strip by DMA into PIO on a fixed timer. It's ideal for a wiring test on day one with no code. As production firmware it has hazards. The REPL shares the CDC port, so binary bytes such as 0x03 raise KeyboardInterrupt unless `micropython.kbd_intr(-1)` is set. The GC can pause. A per-pixel Python loop over 288 LEDs at 300+ fps costs a lot of CPU. It also has no current limit for APA102 (Pimoroni's current sensing is Plasma 2040 only).
- **C on the Pico SDK 2.x (recommended):** about 400 lines. The APA102 data and clock pins on the Plasma are GP15/GP14, which match **SPI1 TX/SCK**, so hardware SPI at 8 MHz works directly. Check this against the 2350 schematic. A 288-LED frame is about 1,190 bytes, about 1.2 ms on the wire, so the firmware can render at **400 fps** with sub-pixel anti-aliasing. That matters because at a fair game speed (for example 2 m in 0.6 s, about 480 LEDs/s), a 60 fps stream would jump 8 LEDs per frame and look steppy. It includes TinyUSB CDC, `watchdog_enable()` and a per-board unique ID used as the USB serial number. It builds to one UF2 that is flashed identically onto the spare.
- **Rust with embassy-rp:** RP2350 support exists and is good, but it is less mature than the SDK and fewer people can maintain it. Not worth the schedule risk in 6 weeks.
- **arduino-pico (earlephilhower) + FastLED/DotStar:** an acceptable alternative if the developer prefers Arduino. Same architecture.

### Protocol: commands with the Pi as master clock (not full frames)

Streaming full frames from Node (288 x 4 B at 120 fps is only about 140 KB/s, so bandwidth is fine) puts Node's 1-5 ms timer jitter and the USB write jitter straight into the motion. It also caps smoothness at the stream rate. Instead:

1. The Pi decides everything: speed, zone size, colours and the random launch delay. When the countdown ends it writes `LAUNCH seq speed_leds_per_s zone_leds style` and records `t_launch = hrtime()` right after the `write()` drains.
2. The firmware starts the run as soon as the packet arrives and animates `pos(t) = speed * (t - t_rx)` from its 12 MHz crystal. A crystal error of ±30 ppm over a 3 s run is under 0.1 ms, so there is no drift worth mentioning. The Pi still "keeps the game clock" because it chose t0 and judges against its own copy of the equation. That keeps the design doc's intent. Update the sequence diagram, which currently says "light position, many times a second".
3. The Pi's target time is `t_target = t_launch + L_usb + L_led + d_target / speed`. `L_usb + L_led` (about 1-3 ms: USB full-speed 1 ms frames, render and SPI shift) is a **calibration constant** stored in settings. Measure it with a photodiode or a phone at 240 fps (see bench tests).
4. The firmware replies `ACK seq device_us` and `PASS seq device_us` when the head crosses the zone centre. These are for logging and sanity checks only (the Pi flags a run if the ACK latency exceeds 5 ms), never for scoring.
5. The other commands are `ATTRACT n`, `RESULT err_ms` (a flash pattern), `IDLE`, `BRIGHT x` (clamped by the firmware), `PING`→`PONG device_us`, and `FRAME <base64>` for diagnostics only.

Framing: newline-terminated ASCII with an `*XX` CRC-8 suffix. The message rate is tiny, so readability wins: the team can drive the strip from `picocom /dev/plasma`. Every command has a version check: `HELLO` returns the firmware version and board ID.

**TV sync:** TVs add 20-100 ms of processing latency, even in game mode. Don't try to show the moving light on the TV in sync with the strip. The TV shows the countdown, a "GO" cue and the result. Start the countdown on the TV, and add a randomised 0.6-1.8 s hold after "GO" before launch (a setting), so players react to the strip rather than to the TV's rhythm. Set the TV to game mode and turn off its motion processing.

### Safety in the firmware (not the Pi)

- **Current limit:** estimate the current per frame as `Σ(r+g+b)/255 × 20 mA × (gbright/31)` plus about 1 mA per LED idle. If it exceeds **2.5 A** (a compile-time constant), scale the whole frame down. Also apply a hard maximum global brightness, for example 16/31. No command from the Pi can lift either limit. Full white across 288 LEDs would draw about 17 A, so this matters.
- **Watchdog:** a hardware watchdog of 500 ms, fed by the render loop, catches firmware hangs. A **link watchdog** catches a silent Pi: the Pi sends `HB` at 4 Hz, and if nothing arrives for 2 s the firmware blanks the strip, then shows a dim "offline" pixel pattern after 10 s so staff can see it's waiting. Also blank on USB suspend or DTR drop.
- **Startup:** start blank and stay blank until `HELLO`.

### Device identification

Set the USB descriptors to Raspberry Pi's VID `0x2E8A`, the product string "HaierPlasma", and the RP2350 unique ID as the serial number. The udev rule `/etc/udev/rules.d/99-plasma.rules` is:
`SUBSYSTEM=="tty", ATTRS{idVendor}=="2e8a", ATTRS{product}=="HaierPlasma", SYMLINK+="plasma", MODE="0660", GROUP="dialout"`, plus `ATTR{power/control}="on"` on the USB device to stop autosuspend. Matching on the product rather than the serial number means **the spare Plasma works on swap** with no config change. The server opens `/dev/plasma`, retries every second if it is missing, and shows "LED controller disconnected" on the admin page.

## 4. Game state machine

`IDLE/ATTRACT → ARMED (player entered) → COUNTDOWN (3-2-1, ~3 s) → HOLD (random delay) → RUNNING → RESULT (~5 s) → LEADERBOARD (~8 s, player highlighted) → IDLE`

The server owns the state machine. Every client gets the full state snapshot on connect and on each change, so a reconnecting iPad or a restarted kiosk catches up immediately.

- **Score:** `error_ms = t_press - t_target` (negative means early). Also show `error_mm = |error_ms| × speed_mm_per_ms` and rank on `|error_ms|`. Show "in zone" when the head was inside the drawn zone at the press. Ties break on the earlier timestamp.
- **False start:** a press during COUNTDOWN or HOLD is a foul: the TV shows "Too early!" and there is a configurable number of free retries (default 1). A press in RUNNING before the light reaches the top of the zone is valid but scores badly. That is just a poor score.
- **Timeout/miss:** if the head runs off the bottom with no press, wait `miss_grace_ms` (300) and then show "Missed": no score, with an optional retry.
- **Ambassador controls:** an abort button on the iPad in any state; "replay" from RESULT.
- **Live settings** (stored in a `settings` table, changed on the admin page, applied at the next ARMED): light speed (LEDs/s or a "serve km/h" label), zone size (LEDs), constant speed vs. acceleration curve, hold delay range, retries, calibration offset (ms), colours, attract pattern, leaderboard window (today / all event, top N). Changes are versioned, and every result row stores the `settings_version` it was played under, so scores from different difficulties can be filtered or reset per day.
- **Practice mode:** a mode that doesn't save scores, for staff and the bench.

## 5. Front ends

**Vite 7 + React 19 + TypeScript**, built to static files and served by Fastify (`/amb`, `/display`, `/admin`). React suits a team that writes Next.js. A Next.js static export adds nothing here and its routing fights a single-page kiosk. Keep shared components (leaderboard, player form, settings form) in `packages/ui-*` so Rally gets the same ambassador page and leaderboard. Rally's TV is Unity's, so Rally may only use the ambassador and admin pages, plus perhaps a leaderboard overlay.

**Real-time:** **WebSocket** (`@fastify/websocket`). Messages go both ways (commands from the ambassador, heartbeats from the display), and the same hub serves Unity. Use typed zod messages, server-sent snapshots, client reconnection with backoff, and a 5 s ping. SSE would do for the display but would add a second mechanism.

**Ambassador iPad:**
- Fields: first name or nickname (leaderboard display name), optional email and postcode if Haier wants them (decided by the consent question), a consent checkbox (wording from Taboo/Haier, versioned and stored), and an "under 16 / parent consent" flag if required.
- **Names:** use both a profanity filter and approval. Run `obscenity` (npm, handles leetspeak) plus a custom AU slang list on the server. If the filter flags a name, the ambassador sees an inline warning and must edit it. The admin page has "hide from leaderboard" for anything that slips through. Recommend first name + last initial, max 12 characters.
- PWA: the Pi serves plain `http://` on the LAN, which is not a secure context, so **service workers won't register**. "Add to Home Screen" with `apple-mobile-web-app-capable` still gives a full-screen app icon. Lock the iPad with **Guided Access**, or with Single App Mode through MDM if they have it. If offline caching matters, Tailscale's HTTPS certificates are possible but not worth it. The page is useless without the Pi anyway.
- Fixed bottom "PLAY" button, large touch targets, connection status banner, current state mirror.

**TV display (Chromium kiosk on labwc/Wayland, Trixie):**
- Start it from `~/.config/labwc/autostart`, or better a systemd **user** service with `Restart=always`, which recovers from crashes. Command: `chromium --kiosk --app=http://127.0.0.1:8080/display --ozone-platform=wayland --noerrdialogs --disable-infobars --disable-session-crashed-bubble --password-store=basic --disable-features=Translate --autoplay-policy=no-user-gesture-required --check-for-update-interval=31536000`. Use a dedicated `--user-data-dir` and clear its "exited cleanly" flags before launch.
- Enable desktop auto-login (`raspi-config nonint do_boot_behaviour B4`). Turn off screen blanking (`raspi-config nonint do_blanking 1`). Use `cursor:none` in CSS and have no mouse attached. Rotate to portrait at the compositor (Screen Configuration writes the kanshi/wlr-randr output transform). Run the TV at **1080p60, not 4K**, for GPU headroom.
- The page polls `/health` and reloads itself if the WebSocket has been down for 10 s. The server watches display heartbeats and restarts the kiosk unit if they stop (via `systemctl --user restart`).
- Disable Chromium translate, password and restore prompts. Use `--disable-pinch` and `overscroll-behavior:none`.

## 6. Persistence

- **SQLite, `better-sqlite3`,** at `/data/precision.db`, with `PRAGMA journal_mode=WAL; synchronous=FULL; foreign_keys=ON`. The write rate is a few rows per minute, so FULL costs nothing and survives power cuts. Tables: `players`, `consents`, `sessions/results` (raw `t_press`, `t_target`, `error_ms`, `settings_version`, foul count, hidden flag), `settings`, `outbox`, `audit_log`.
- **SD wear and power cuts:** after the final image, enable **overlayfs on root** (`raspi-config nonint do_overlayfs 0`) so a pulled plug can't corrupt the OS. Put the data on a **separate ext4 partition `/data`**, read-write and outside the overlay. Use a **high-endurance card** (SanDisk High Endurance or Samsung PRO Endurance), not the bundle card. Keep journald volatile (`Storage=volatile`) and write app logs with pino to `/data/logs`, rotated and capped.
- **Backups:** hourly `VACUUM INTO /data/backups/precision-YYYYMMDD-HH.db` (keep 48), plus a "Download CSV/DB" button on the admin page that the team uses nightly.
- **Cloud sync (optional, behind a feature flag):** every result and player row goes into an `outbox` table. A background worker POSTs batches to a Vercel API route (`/api/stations/precision/ingest`, HMAC-signed with a per-station key) whenever the internet is reachable. Inserts are idempotent through a UUID primary key. The game never waits for this. That gives the admin dashboard near-live numbers when 5G is up and a full catch-up when it returns.

## 7. Ops

- **Services:** `precision-server.service` (system, `Restart=always`, `RestartSec=1`, `User=haier`, groups `gpio dialout`; it spawns and supervises `gpiomon` and restarts it if it exits). `kiosk.service` (user). Optional `outbox-sync` runs inside the server. Turn on `WatchdogSec=10` with sd_notify heartbeats from the server (`sd-notify` npm, or write to `$NOTIFY_SOCKET`).
- **Boot to app:** auto-login to the labwc desktop, then the kiosk. The server starts before the graphical target. From power on to game ready takes about 35 s. Measure it.
- **Network:** a DHCP reservation on the RUTX50, plus a NetworkManager profile with the same static IP as a fallback (`nmcli con mod ... ipv4.method manual`). **Turn off Wi-Fi power saving** (`wifi.powersave=2`). It causes 100-300 ms stalls to the iPad. Use 5 GHz with a fixed channel. Set the hostname to `precision.local`, with mDNS as a convenience only; the iPad uses the IP address.
- **Remote access:** **Tailscale** on the Pi. It works through 5G CGNAT outbound, so no port forwarding is needed. Add an ACL so only team devices can reach the station. Teltonika RMS is a backup way into the router. Use SSH key authentication only, with passwords disabled.
- **Updates on site:** CI (GitHub Actions) builds an arm64 tarball containing `node_modules` with the prebuilt natives. `deploy.sh` rsyncs it over Tailscale to `/opt/precision/releases/<git-sha>`, switches the `/opt/precision/current` symlink and restarts the service. Rollback is a symlink switch. Under overlayfs, `/opt` sits on the read-only root. Either put releases on `/data/releases`, which is simpler and recommended, or remount.
- **Spare card:** build the image with a scripted `provision.sh` (idempotent: apt packages, udev rule, units, kiosk, overlay). Rebuilding from the script is then a documented 20-minute fallback. Clone the golden card with `rpi-clone` or Imager's `dd` image. Settings and the leaderboard export and import from the admin page, so the spare can be brought up to date quickly.
- **Logging:** pino JSON logs with a per-run log line (all timestamps). An admin "diagnostics" panel shows the last 50 presses with raw timestamps, the Plasma's ACK latency, the firmware version, Wi-Fi RSSI, CPU temperature and throttling status (`vcgencmd get_throttled`).

## Alternatives rejected and why

- **Python + FastAPI:** the best GPIO bindings (`gpiod`), but it can't be shared with the TS cloud or the front-end schemas. Rally would need a second stack.
- **Go:** an excellent single-binary daemon (`go-gpiocdev` is good), but it shares nothing with the React/Next code. Worth revisiting only if Node's native modules cause trouble.
- **Bun:** `bun:sqlite` is nice, but native addon compatibility (`serialport`) on arm64 and the Windows service story are less proven. It isn't worth the risk for 6 weeks.
- **Streaming full frames from the Pi:** Node timer jitter shows up in the motion, and it adds per-frame bandwidth and a dependency on the Pi. Keep it for diagnostics only.
- **MicroPython as production firmware:** REPL/Ctrl-C hazards on the data port, GC pauses and no APA102 current limit. It's fine for the day-1 test.
- **Kernel debounce:** it shifts the timestamps (see section 2).
- **Next.js on the Pi:** a heavy runtime for three static pages.
- **SSE only:** the ambassador and Unity need to send messages too.

## Risks

1. **The calibration offset is unknown** until it is measured. Without it, every score has a constant bias. That is fair between players but looks wrong if staff test with a camera.
2. **Wi-Fi to the iPad** inside a steel container that is full of phones (the AO crowd): the 2.4 GHz band will be saturated. Use 5 GHz and turn off power saving. The game itself runs locally, so a dropout only blocks starting games.
3. **Native modules** (`better-sqlite3`, `serialport`) must be built for arm64 with Node 24. Pin the versions and ship prebuilt.
4. **The Plasma 2350 pin and SPI mapping and the APA102/SK9822 clock and data swap.** The forums report swapped data and clock. Verify on the bench.
5. **USB cable and autosuspend glitches,** and EMI from the 5V supply at the base of the strip. Handle them with the link watchdog and reconnection, use a ferrite on the USB cable, and share the ground only through the JST lead as designed.
6. **Heat in the plinth:** the Pi 5 throttles at 85 °C, and the lid is off. Monitor `get_throttled`. Throttling affects the kiosk frame rate, not the scoring.
7. **Schedule:** the firmware, server, three UIs and ops add up to about 4-5 developer-weeks. Freeze the protocol in week 1.
8. **Consent and data retention** are not yet decided. Don't block on them: store the consent text version and make the fields configurable.

## Things to bench-test first (week 1)

1. **Pimoroni MicroPython UF2** + 2 m strip: confirm the pins, the colour order (APA102 BGR) and data/clock, and measure the current at the planned attract brightness with a USB/DC meter.
2. **`gpiodetect` / `gpiomon` on Trixie:** confirm that gpiochip0 is pinctrl-rp1, that the monotonic timestamps line up with `process.hrtime`, and look at the bounce pattern with `--edges=both`.
3. **End-to-end latency:** wire a second GPIO to a photodiode (or use a 240 fps phone video showing the button and strip together). Measure `LAUNCH write → LED lit` and press → kernel timestamp. Run 100 trials and record the mean and spread. That gives the calibration constant and confirms jitter under 1 ms.
4. **The C firmware:** 400 fps render, current limit (try a full white frame and see it scaled to 2.5 A), the link watchdog (kill the server and the strip must blank within 2 s), unplugging and replugging the USB, and swapping in the spare Plasma with no config change.
5. **Kiosk:** cold boot to a ready game, `kill -9` Chromium (it must recover), 12 hours with no blanking, portrait rotation, and cursor hidden.
6. **Power cut:** pull the plug 20 times mid-game, then check that the database is intact (`PRAGMA integrity_check`) and that the overlay root boots cleanly.
7. **iPad:** Add to Home Screen, Guided Access, WebSocket reconnection after Wi-Fi toggles and sleep.
8. **Tune difficulty with real people:** speed and zone sweeps. Target a median error of about 60-120 ms for the public, with the top 1% under 10 ms, so the leaderboard spreads out.

## Sources

- [Raspberry Pi OS downloads (Trixie, kernel 6.18)](https://www.raspberrypi.com/software/operating-systems/)
- [Raspberry Pi: Trixie, the new version of Raspberry Pi OS](https://www.raspberrypi.com/news/trixie-the-new-version-of-raspberry-pi-os/)
- [Linux Today: Raspberry Pi OS on kernel 6.18 LTS](https://www.linuxtoday.com/blog/latest-raspberry-pi-os-release-is-powered-by-linux-kernel-6-18-lts/)
- [raspberrypi/linux PR 6144: RP1 GPIO renumbered gpiochip4 → gpiochip0](https://github.com/raspberrypi/linux/pull/6144)
- [Raspberry Pi white paper: history of GPIO usage and best practices](https://pip-assets.raspberrypi.com/categories/685-app-notes-guides-whitepapers/documents/RP-006553-WP-2-A%20history%20of%20GPIO%20usage%20on%20Raspberry%20Pi%20devices,%20and%20current%20best%20practices.pdf)
- [libgpiod v2.3 edge event docs](https://libgpiod.readthedocs.io/en/v2.3/core_edge_event.html), [Debian libgpiod 2.2.3 Python examples](https://sources.debian.org/src/libgpiod/2.2.3-1/bindings/python/examples/watch_line_value.py), [gpiomon man page](https://man.archlinux.org/man/gpiomon.1.en)
- [pimoroni/plasma repo and releases](https://github.com/pimoroni/plasma), [plasma.md API docs](https://raw.githubusercontent.com/pimoroni/plasma/main/docs/plasma.md), [Plasma 2350 product page](https://shop.pimoroni.com/products/plasma-2350), [Pimoroni forum: Plasma 2350 W and APA102](https://forums.pimoroni.com/t/plasma-2350-w-and-apa102-leds/27261)
- [Node.js 24 `node:sqlite` docs](https://nodejs.org/download/release/latest-krypton/docs/api/sqlite.html)
