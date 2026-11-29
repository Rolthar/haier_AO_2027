# 03 Rally station software and the shared station framework

Scope: the Rally mini PC (Windows 11, Unity, L-TEK EX Pro pad, TV 2 in portrait), and how it shares a server, ambassador iPad page and leaderboard with the Precision Game. Based on HARDWARE.md and ACTIVATIONS.md (design agreed 27 Nov 2026) and current docs, checked 29 Nov 2026.

Timing note: "6-7 weeks" includes the Australian Christmas shutdown. Plan on about **4 working weeks before 24 Dec**, with bench testing done by mid-December. Every choice below favours simple, proven parts over clever ones.

---

## Recommendation

### 1. Server: a Node/TS sidecar from the Precision codebase, run as a Windows service

Run the **same station server as the Precision Pi** (TypeScript on Node LTS, `ws`, SQLite) on the mini PC as a **Windows service**. Unity becomes one more WebSocket client, connecting to `ws://127.0.0.1:8080/game`. The sidecar owns:

- the player and session records, and the session state machine
- the leaderboard (SQLite), settings and difficulty values, and the profanity filter
- the ambassador iPad page (static Svelte or React build) and its WebSocket
- a `/health` endpoint and a `/tv` web leaderboard page, used as a fallback (see section 2)

Unity owns only the game: attract mode, countdown, the step-rate mechanic, the art, and the result and leaderboard screens on TV 2.

Why:

- **Reuse.** Precision and Rally share one ambassador UI, one leaderboard store, one profanity filter and one protocol. The Rally server is about 50 lines of station config on top of the shared core.
- **Robustness.** A Unity crash (the more likely failure, given art-heavy builds and GPU drivers) leaves the leaderboard, the iPad page and any in-flight result intact. The iPad shows "Game restarting" rather than a dead page. A sidecar crash leaves the game playing, and Unity resends its result when the sidecar returns.
- **Ownership.** Rootech owns the sidecar, the protocol and a small Unity client package. Neon Badger owns art and scenes. Neither team edits the other's code.

**Packaging:** ship a pinned portable `node.exe` (Node 24 LTS, or Node 26 now that it is LTS) plus one esbuild-bundled `server.js` and the static UI folder. Use **`node:sqlite`** (built into Node, release candidate in v26) instead of `better-sqlite3`. It needs no native addon, so nothing has to be compiled on Windows and the same bundle runs on the Pi's arm64 Node. Hide it behind the shared `db` package so a fallback to `better-sqlite3` is a one-file change.

**Service wrapper: WinSW** (one exe and one XML file, auto-restart on failure, log rotation, `wrapper.exe install`). NSSM works too, but its last release was 2014 and some antivirus tools flag it. Node SEA and `bun build --compile` both make a single exe, but SEA does not handle native addons well. Bun would also put the two stations on different runtimes, which is a debugging cost with no payoff here. Data lives in `C:\ProgramData\HaierStation\rally\` (database, logs, nightly `.backup` copy).

Bind the server to `0.0.0.0:80` for the iPads, and have Unity connect to `127.0.0.1` rather than `localhost`, which can resolve to `::1` and miss an IPv4-only bind. Add a Windows Firewall inbound rule for `node.exe` on the Private profile.

### 2. Leaderboard display: Unity renders it on TV 2, fed by the sidecar

One app should own one display. Unity runs a single scene flow on TV 2: **Attract, Ready ("Next up: SAM"), Countdown, Rally, Result, Leaderboard, Attract**. The sidecar pushes a `leaderboard.update` (top 10 plus the current player's rank) on connect and after every result, so Unity never touches SQLite. Ranking, tie-breaks ("earliest wins") and name filtering are done in the sidecar, so Precision and Rally rank the same way.

Switching between Unity and a browser window on the same display (Z-order, focus, flashes of the desktop) is the classic kiosk failure, so do not do it. The sidecar's `/tv` web leaderboard (the same page Precision uses) is kept as a **break-glass fallback**. If Unity crash-loops, the watchdog opens Edge in kiosk mode on that page, so TV 2 still shows something on-brand.

Precision's TV is a web page, so its leaderboard component is shared code. Rally's in-game leaderboard is Unity UI and needs the same visual design from Neon Badger.

### 3. Unity to sidecar protocol

JSON over WebSocket. Each message is `{ "v": 1, "type": "...", "id": "<uuid>", ...payload }`. Schemas are defined once in the shared `protocol` package (zod), exported as JSON Schema, and checked against **golden JSON fixtures** that both the TS tests and a Unity EditMode test load. About a dozen C# DTOs are written by hand. Generating them is not worth it at this size.

| Direction | Type | Payload |
|---|---|---|
| Unity to server | `hello` | `role:"game"`, `station:"rally"`, `build`, `protocol:1`, `activeSessionId?`, `pendingResults[]` |
| Server to Unity | `welcome` | `settings`, `leaderboard`, `session` (current, if any) |
| Server to Unity | `session.ready` | `sessionId`, `player{displayName}`, `settingsVersion`. Unity shows "Next up" |
| Server to Unity | `session.start` | `sessionId`. Ambassador pressed Play; Unity starts the countdown |
| Server to Unity | `session.abort` | `sessionId`, `reason` |
| Unity to server | `game.state` | `phase`, `sessionId?`, `elapsedMs`, `rate`, `required` (2 to 4 Hz, mirrored live to the iPad) |
| Unity to server | `game.result` | `sessionId`, `durationMs`, `steps`, `peakRate`, `endedBy: too_slow, cap, abort`, `flags[]` |
| Server to Unity | `result.ack` | `sessionId`, `rank`, `entryId` |
| Server to Unity | `settings.update` | the full settings object plus `version` |
| Server to Unity | `leaderboard.update` | `entries[]`, `highlightEntryId?` |
| Unity to server | `device.status` | `padConnected`, `fps`, `display` |
| Both ways | `ping` / `pong` | every 2 s. The link is treated as dead after 6 s |

**Rules:**

- The sidecar is the authority on *who is playing*. Unity is the authority on *what happened*.
- Unity never needs the sidecar during a rally.
- Results are **idempotent by `sessionId`**. Unity writes an unacked result to `Application.persistentDataPath/pending.json` and resends it in `hello` and on every reconnect until it receives `result.ack`. The server ignores duplicates.
- The session row is written to SQLite as `ready` and then `playing` *before* the message is sent to Unity.

**Restart cases:**

- **Sidecar restarts mid-rally:** Unity carries on, reconnects with backoff (0.5 s, 1 s, 2 s, then 5 s maximum), and sends the pending result in `hello`. The server finds the `playing` row and accepts the result. Nothing is lost.
- **Unity restarts mid-rally:** the server sees the socket drop while the session is `playing` and marks it `interrupted`. The iPad shows "Game restarted. Replay [name]?", which re-queues the same player with one tap. When Unity sends `hello` with no result, the server tells it to go to attract mode. The server never resumes a half-played rally.
- **iPad disconnects:** harmless. iOS Safari kills WebSockets when the screen sleeps, so the iPad page reconnects on `visibilitychange` and re-syncs from a `station.status` snapshot.

**Unity library:** use .NET's built-in `System.Net.WebSockets.ClientWebSocket` (available in Unity 6 Mono and IL2CPP standalone), wrapped in about 150 lines: a receive loop on a background task, a `ConcurrentQueue` drained in `Update()`, and the reconnect loop. Use `com.unity.nuget.newtonsoft-json` for JSON, because `JsonUtility` cannot handle optional fields or unions. NativeWebSocket (endel) is the fallback. It is fine on Windows, but its maintenance status is unclear. Avoid websocket-sharp: it is unmaintained and has known threading issues.

### 4. Dance pad input and the step-rate mechanic

**How the pad appears:** L-TEK pads enumerate as a **generic USB HID joystick** (DirectInput-class, *not* XInput), with no driver needed. The arrow panels are joystick buttons. Recent L-TEK controllers advertise 1000 Hz polling. Some older EX Pro boards poll slower, and a DIY guide says the stock older board cannot reach 1000 Hz. Either rate is fine for step *rate*, because even 125 Hz (8 ms) is far below the roughly 100 ms gap between fast steps. Verify the board on day one with `joy.cpl` and the Unity **Input Debugger**, and record the VID/PID and button numbers.

**Unity Input System** (the package bundled with Unity 6, 1.11 or later): HID devices with GenericDesktop/Joystick usage are picked up automatically as a `Joystick` with `button2`, `button3` and so on. It is not mapped as a `Gamepad`, which is fine. The next steps:

- Write a small **custom layout matched on VID/PID** that names the panels `left`, `down`, `up`, `right`. Bindings and the art team then use readable names.
- Read panels through **`InputAction` callbacks (Press, Press Only) or `InputSystem.onEvent`**, not by polling `wasPressedThisFrame`. Callbacks see every state change in the event queue even if a press and release fall inside one frame, and give `context.time`, the event's own timestamp, so step times do not depend on frame rate.
- Set **`Application.runInBackground = true`** and **Input System Background Behaviour = Ignore Focus**, so a stray Windows popup that steals focus cannot freeze the pad.
- Handle `InputSystem.onDeviceChange`. On a pad unplug, pause or abort, send `device.status`, and let the iPad show "Pad disconnected".

**Latency:** USB adds 1 to 8 ms, Unity adds one frame (17 ms) and the TV adds 20 to 100 ms. Put TV 2 in **Game Mode**. Latency is cosmetic here, because the game scores a rate, not a moment.

**Counting steps (anti-cheat built in):**

1. A step is a **rising edge** (press) on an active panel. Holding a panel or standing on two panels produces no steps.
2. **Per-panel debounce:** ignore presses on the same panel within 60 ms, which removes contact bounce and heel-toe double hits.
3. **Alternation:** a press counts fully only if it is on a *different* panel from the last counted step. Same-panel repeats count 0, which defeats one foot tapping one panel. If on-the-spot running naturally means left and right arrows, the floor graphic should mark two footprints on those panels.
4. **Simultaneous presses** (within 40 ms on two panels, a jump) count as one step.
5. Rate = counted steps in a **sliding 2.0 s window** of timestamps, divided by 2, smoothed with an EMA (tau about 0.5 s) for the on-screen meter. Keep a ring buffer of the last 64 step times.
6. Flag (do not block) results with implausible rates (over 12 steps/s sustained). The ambassador can hide them from the iPad.

**Difficulty ramp** (every number is a setting, tuned on the bench and live-editable from the iPad tech page):

- `required(t)`: 0 for a 3 s grace period, then 2.5 steps/s rising linearly to 5.0 at 25 s, then on a steeper curve (`5.0 + 0.012*(t-25)^2`) to about 7.7 at 40 s and about 9.8 at 50 s. Brisk on-the-spot running is 4 to 5 steps/s, and fast-feet drills reach 8 or more for short bursts. Past 40 s even fit adults fail within seconds.
- **Stamina meter** instead of instant death: the meter drains while `rate < required` (scaled by the shortfall) and refills slowly while above. The rally ends when it is empty. This gives about 1 to 1.5 s of forgiveness, and the art team can show it as the ball getting harder to reach.
- **Hard cap** at 90 s, so a fault cannot run forever.
- Children share the curve. If Haier wants a kids board, it is a settings profile plus a `division` field, not new code.

### 5. Windows 11 kiosk hardening (mini PC)

First find out the Windows edition. Home has no Group Policy, and Shell Launcher or true Win32 kiosk mode needs Enterprise, Education or IoT. The plan below works on **Pro**:

- **Auto-login** a local standard user `kiosk`, using Sysinternals Autologon (stores the password encrypted, not in plain text in the registry).
- **Launch and watchdog:** a Task Scheduler task "At log on of kiosk" runs `watchdog.ps1`. The script (1) starts `Rally.exe -screen-fullscreen 1 -window-mode borderless`. (2) Restarts it within 2 s if it exits. (3) Polls the sidecar `/health` endpoint, which reports Unity's last ping, and kills and restarts Unity if it hangs for more than 10 s. (4) After 5 crashes in 5 minutes, opens Edge kiosk mode on `/tv` instead. The sidecar can't do this job because it runs as a service in session 0 and can't launch desktop apps. Set Windows Error Reporting `DontShowUI=1` so crash dialogs never block a restart.
- **Display:** set portrait **in Windows display settings** (Orientation: Portrait). Unity sees a native portrait resolution, and the art team authors 1080x1920 directly. Don't render rotated in Unity: it doubles the UI work and breaks the Input Debugger and screenshots. Run the desktop at **1080x1920** unless the mini PC's GPU comfortably holds 60 fps at 4K, and let the TV upscale. Use **borderless full screen (FullScreenWindow)**, not exclusive mode.
- **Fit an HDMI EDID emulator** (about AU$30) between the PC and TV 2. When a TV is switched off or changes input, Windows can see the display disappear, then reset rotation and resolution and move the Unity window. An EDID lock prevents this.
- **Windows Update:** fully update during bench week (about 14 to 18 Dec). Then set Group Policy *Configure Automatic Updates* = 2 (notify only), active hours 06:00 to 24:00, *No auto-restart with logged-on users*, and pause updates (35 days, which covers the event). Also mark the network connection as **metered** (doubly sensible on 5G) and turn off Microsoft Store auto-updates and Delivery Optimisation. In 2026 there are Microsoft Q&A reports of 25H2 rebooting despite policy, so the metered connection and pause are belt and braces.
- **Notifications and nags:** turn on Do Not Disturb permanently, set `ToastEnabled=0`, and turn off "Finish setting up your device" (SCOOBE), tips, the OneDrive and Backup prompts, and lock-screen spotlight.
- **Power:** set `powercfg` sleep, hibernate, display and disk timeouts to 0 on AC. Turn off Fast Startup (for a clean cold boot) and the screen saver. **Turn off USB selective suspend**, and untick "Allow the computer to turn off this device" on the USB hubs, because a suspended hub is a dead pad.
- **BIOS:** set *Restore on AC power loss = Power On*, check that boot lands straight in the game after a pulled plug, and disable any boot-time F1 prompts.
- **Network:** **plug the mini PC into the RUTX50 with a short Ethernet patch lead**. They share the same enclosure, and the RUTX50 has gigabit LAN ports. This settles the open "Mini PC Wi-Fi" question and takes the busiest station off the crowded Wi-Fi. Reserve a DHCP address on the router (for example 192.168.10.20) and set the network profile to Private.
- **Remote access:** Tailscale (works through 5G CGNAT) plus the built-in OpenSSH Server for scripted fixes, and RustDesk or AnyDesk for the screen. Unity's `Player.log` is overwritten on restart, so Unity also forwards warnings and errors to the sidecar's rotating log. Exclude the game and data folders from Defender scans.

### 6. Shared station framework (monorepo)

Use **pnpm workspaces**. Turborepo is optional: with about 8 packages, `pnpm -r build` is enough.

```
haier-stations/
  packages/
    protocol/         zod schemas, TS types, JSON Schema export, golden fixtures (shared)
    station-core/     HTTP + WS server, session state machine, settings, health, /tv  (shared)
    db/               node:sqlite wrapper, migrations, nightly backup                (shared)
    profanity/        word list + AU slang + leetspeak normalisation, ambassador override (shared)
    leaderboard/      ranking rules (score direction, tie-break), query helpers      (shared)
    cloud-sync/       outbox table -> Supabase when online; optional, off by default (shared)
    ambassador-ui/    Svelte app: player entry, Play/Abort, live status, tech PIN page (shared, per-station config)
    tv-leaderboard-ui/ web leaderboard component (Precision TV; Rally fallback /tv)  (shared)
  apps/
    precision/        GPIO button, Plasma serial, light game loop, TV game page     (Precision only)
    rally/            station config + Unity "game" channel + WinSW XML + watchdog.ps1 (Rally only)
  unity/
    com.rootech.station-client/  UPM package: C# DTOs, WS client, fixture tests     (Rally only)
  ops/
    windows/          Autologon, GPO/registry .reg, powercfg script, firewall rule
    pi/               systemd units, image notes
```

**Per-station differences, as config rather than code forks:** the score field and direction (Precision: error in ms, lower is better; Rally: duration, higher is better), the score format, the settings schema, the station name and colours, and whether the game is in-process (Precision) or external (Rally's Unity, connected over a socket).

**Unity project:** Neon Badger's Unity project pulls `com.rootech.station-client` from a git URL with `?path=/unity/com.rootech.station-client`. Rootech's mechanic code sits in its own assembly definition in the Unity project, which keeps the art and code split clean.

**How iPads find the station:** use the **fixed IP** as the source of truth. Save it as a Home Screen web app (`http://192.168.10.20/`, opening in standalone mode) and lock the iPad to it with Guided Access. As a convenience, add RUTX50 static DNS entries (`rally.lab`, `precision.lab`) through the router's dnsmasq. Don't rely on mDNS. iOS resolves `.local` names only when the host answers Bonjour properly. Avahi on the Pi does, but Windows' built-in mDNS responder is unreliable for advertising its own name, so `rally.local` would work on one station and not the other.

---

## Alternatives rejected and why

- **Server embedded in Unity** (HttpListener and WS inside the player): one process means one crash takes down the game, the iPad page and the leaderboard writes. It also duplicates the Precision server in C#, so there would be two ambassador back ends and two profanity filters. And it puts Rootech's server code inside Neon Badger's project and build cycle.
- **Unity standalone with its own UI, iPad as a thin remote:** this still needs a server for the iPad, and it doesn't match the client's "same pattern as Precision" request.
- **Leaderboard as a separate browser window on TV 2:** fragile window and focus juggling on one display. Kept only as the crash fallback.
- **Rendering portrait inside Unity:** extra work, and it breaks tooling. Windows rotation is free on any modern GPU.
- **NSSM, node-windows, Node SEA, Bun compile:** respectively old, adds a native dependency, struggles with native addons, and puts the stations on different runtimes.
- **`better-sqlite3`:** needs a prebuilt native binary per platform. `node:sqlite` needs none.
- **mDNS-only discovery:** inconsistent on iOS with a Windows host.
- **XInput mapping or a joystick-to-keyboard tool (JoyToKey):** an extra moving part, and keyboard input dies the moment focus is lost.

## Risks

1. **No spare pad**, with 8 to 12 working days to replace from Europe. Rootech needs the pad (or a borrowed L-TEK) at the bench now. Build a keyboard input path for development, and a "manual end" button on the iPad. Protect the USB connector under the platform with strain relief, and tape the 5 m active extension at both ends.
2. **Christmas shutdown** shortens the build to about 4 working weeks. The art pipeline is the critical path. Rootech can run a grey-box game against the real sidecar by about 12 Dec.
3. **Unknown mini PC spec and Windows edition.** Without Pro, no Group Policy; with a weak iGPU at 4K, frame drops.
4. **Windows doing Windows things** (updates, display re-detection, focus theft). Mitigated by the metered connection, pause, EDID emulator and Ignore Focus, but it needs an overnight soak test.
5. **Heat in a steel container:** the mini PC is in an enclosure with the router. Check its temperature under a 2 hour attract-and-game loop, and ask Taboo for ventilation.
6. **Unclear EX Pro board revision or polling rate.** Low impact on gameplay, but confirm the button mapping early.
7. **Difficulty fairness** between children and adults, and between dancing pros and everyone else. Tune with real people on the bench and keep it a live setting.
8. **Protocol drift between TS and C#.** Mitigated by golden fixtures tested in both CI runs.

## Things to agree with Neon Badger

1. **Mini PC**: model, CPU and GPU, RAM, **Windows edition (Pro minimum)**, an Ethernet port, a BIOS AC-restore option, and that Rootech gets admin rights to apply the hardening scripts. Also when it arrives at Rootech (ideally the first week of Dec).
2. **Unity**: version (Unity 6.x LTS, pinned), render pipeline (URP), target 1080x1920 at 60 fps, licence tier (Unity 6 Personal makes the splash screen optional), and who makes the release builds.
3. **Repo and split**: the Unity project's repo and version control (Git LFS or Unity Version Control). Rootech's code lives in its own assembly definition plus the UPM client package. Neon Badger owns scenes, art, animation and the result and leaderboard screen design, wired to Rootech's events (`OnStep`, `OnRateChanged`, `OnRallyEnded`, `OnLeaderboard`).
4. **Scene flow and states**: Attract, Ready, Countdown, Rally, Result, Leaderboard, and how long each lasts. That attract mode plays from boot with no sidecar. What the screen shows while the pad is disconnected or the sidecar is down.
5. **Leaderboard look**: matching visual language for Rally (Unity) and Precision (web), top N, how names are shown (first name and last initial), and the moderation flow on the iPad.
6. **Pad mapping and floor graphic**: which panels are the "feet", and that only rising edges and alternation count.
7. **TV 2 settings**: Game Mode, auto-off and eco features disabled, HDMI-CEC off, plus the EDID emulator.
8. **Support on site**: who holds remote access, the restart runbook, and who can approve a hot-fix build during the event.

---

## Sources

- Unity Input System, HID support: https://docs.unity3d.com/Packages/com.unity.inputsystem@1.8/manual/HID.html
- Unity Input System, Gamepad (generic HID pads surface as Joystick): https://docs.unity3d.com/Packages/com.unity.inputsystem@1.7/manual/Gamepad.html
- iAmats / L-TEK, PIU PRO Metal (1000 Hz controller): https://www.iamats.com/shop/dance-mat-piu-ex-pro-metal/
- iAmats, USB controller board for older EX PRO pads: https://www.iamats.com/shop/usb-controller-board-diy/
- Instructables, L-TEK 1000 Hz modification: https://www.instructables.com/Modifying-an-L-tek-Dance-Pad-to-Poll-at-1000hz-on-
- NativeWebSocket on OpenUPM: https://openupm.com/packages/com.endel.nativewebsocket/
- Node.js `node:sqlite` docs (v26): https://nodejs.org/download/release/v26.13.0/docs/api/sqlite.html
- Node.js single executable applications: https://nodejs.org/download/release/v27.0.0-alpha.0.0.0/docs/api/single-executable-applications.html
- Windows 11 indefinite pause (2026): https://pureinfotech.com/windows-11-update-pause-forever-overhaul/
- Microsoft Q&A, 25H2 reboot during active hours despite GPO: https://learn.microsoft.com/en-in/answers/questions/5916635/windows-11-25h2-forces-automatic-reboot-during-act
- Windows 11 25H2 IT pro guide: https://techcommunity.microsoft.com/blog/windows-itpro-blog/an-it-pros-guide-to-windows-11-version-25h2/4457409
