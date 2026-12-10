# Precision Pi: provisioning, deploys and runbook

> **Name:** the guest-facing name of this game is **"Heat Zone"**. "Precision" is the internal name used in code, folders, hostnames and these docs.

The Pi runs two services and a kiosk:

| What | Port | Code |
|---|---|---|
| `precision-station.service`: the station server (players, sessions, leaderboard, ambassador page and settings, game API, backup). The same server Rally runs | 8080, LAN | `station/server` |
| `precision-game.service`: the game (button, LED controller, countdown, launch, judging, TV page) | 8081, loopback only | `precision` |
| `precision-kiosk.service` (user service): Chromium showing the TV page | | |

The game polls the station's game API on `127.0.0.1:8080/game/*`, exactly like Rally's Unity.

| File | Goes to | What |
|---|---|---|
| `provision.sh` | run once per SD card | Packages, Node (22 on 32-bit, 24 on 64-bit), the `haier` user, `/data/precision`, udev rule, services, kiosk, kanshi, auto-login, no blanking, clock-sync waiting, Wi-Fi power saving off, volatile journal |
| `precision-station.service`, `precision-game.service` | `/etc/systemd/system/` | `Type=notify` with `WatchdogSec=30`: systemd restarts a service whose event loop stops |
| `precision-kiosk.service` | `~haier/.config/systemd/user/` | Chromium kiosk on `http://127.0.0.1:8081/`, restarted if it exits |
| `99-plasma.rules` | `/etc/udev/rules.d/` | `/dev/plasma` for the Plasma 2350 (any board, so the spare works), autosuspend off |
| `install-release.sh` | run on the Pi for each release | Installs the release's dependencies, compiles `better-sqlite3` on 32-bit, and makes the release current |

## Hardware notes

- **Fit the RTC battery.** Without it, a power cut during a 5G outage boots the Pi with the wrong date, and results go on the wrong leaderboard day. Until the clock syncs, `/health` and the iPad show `clockSynced: false` (the iPad shows a yellow banner).
- **Put the strip's 5 V supply and the Pi on the same switched power board.** APA102 LEDs hold their last frame when data stops, so a strip powered on its own stays lit (possibly bright) while the Pi and the Plasma are off. The firmware blanks the strip only while it is running.

## New SD card

1. Flash Raspberry Pi OS Trixie desktop with Raspberry Pi Imager. The Precision Pi runs the **32-bit** version, the same as the Photo Pi; 64-bit also works (see [32-bit and 64-bit](#32-bit-and-64-bit)). Set the hostname `precision`, Wi-Fi for the booth network, and SSH.
2. Copy this folder over and run `sudo ./provision.sh`.
3. Log in on the desktop as `haier`, rotate the display to portrait in Screen Configuration (1080p60, not 4K) and save. This writes `~/.config/kanshi/config`, which the labwc autostart applies with `kanshi &` at every login.
4. **Rotation check:** reboot with the TV connected, then switch the TV off and on again. The TV page must come back in portrait both times. With the EDID emulator fitted, also check after unplugging the HDMI cable. If it comes up landscape, open Screen Configuration again, save, and check `~/.config/kanshi/config` names the HDMI output.
   If the TV is mounted the other way up on site, no keyboard is needed: on the iPad, **Settings › Display rotation** turns the TV page by 90, 180 or 270 degrees on top of the desktop's rotation, within a second of saving. It also rescues a TV that came up landscape (choose 90 or 270).
5. Put the app version in `/etc/haier/precision.env`:

   ```sh
   APP_VERSION=<git sha>
   ```
6. Deploy the app (below) and reboot. From power on, the TV should show attract mode in about 35 s.

## Deploy

Build on a laptop and copy a release folder over the booth Wi-Fi. The Pi installs dependencies itself with `install-release.sh`, so the native modules (`better-sqlite3`, `serialport`) match the Pi.

```sh
# On the laptop, at the repo root
pnpm install
pnpm --filter @haier/station-ui build
pnpm --filter @haier/precision build
sha=$(git rev-parse --short HEAD)
rsync -a --delete --exclude node_modules --exclude .git --exclude 'data/' \
  ./ haier@precision:/opt/precision/releases/$sha/

# On the Pi
/opt/precision/releases/$sha/precision/ops/install-release.sh
sudo systemctl restart precision-station precision-game
systemctl --user restart precision-kiosk
```

Rollback: point `/opt/precision/current` at the previous release and restart. No deploys during session hours.

pnpm runs no install scripts for this: `better-sqlite3` 13 and `serialport` 13 ship prebuilt binaries in their packages.

## 32-bit and 64-bit

`dpkg --print-architecture` prints `armhf` on 32-bit and `arm64` on 64-bit. `uname -m` prints `aarch64` on both, because a Pi 5 on the 32-bit system still runs a 64-bit kernel. The scripts ask dpkg.

| | 32-bit (`armhf`) | 64-bit (`arm64`) |
|---|---|---|
| Node | 22, the newest release line with a 32-bit ARM download. Its support ends in April 2027 | 24 |
| `better-sqlite3` | No ready-made binary. `install-release.sh` compiles it on the Pi, a few minutes per release, and needs internet for the Node headers | Ready-made binary |
| `serialport` | Ready-made binary | Ready-made binary |

The code is the same on both. The test suites pass on Node 22 and Node 24.

## Checks

- `curl http://127.0.0.1:8080/health`: the station. `health.gameConnected` is true while the game polls; `clockSynced` should be true once online.
- `curl http://127.0.0.1:8081/health`: the game. `buttonConnected` and `plasmaConnected` should be true; `stationReachable` too.
- `journalctl -u precision-station -f` and `journalctl -u precision-game -f`; `journalctl --user -u precision-kiosk` for Chromium.
- **Sound on the TV.** The TV page plays the attract music and game sounds through Chromium, PipeWire and the HDMI cable (a Pi 5 has no other audio output). As `haier` on the Pi:
  - `wpctl status` must list an HDMI output under Sinks, marked `*` as the default. Only "Dummy Output" means PipeWire found no HDMI audio: check the TV is on and on the Pi's `HDMI0` port, then `systemctl --user restart wireplumber pipewire pipewire-pulse`.
  - `pw-play /usr/share/sounds/alsa/Front_Center.wav` plays a test voice without the browser. Silent here is the Pi or the TV; sound here but none from the page is Chromium (`journalctl --user -u precision-kiosk`).
  - The kiosk sets the output to full volume at start, so loudness is set with the TV's remote. The music's level against the game sounds is `MUSIC_VOLUME` in `precision/display/Display.tsx`.
  - **Check again with the EDID emulator fitted.** The emulator answers for the TV, so one that does not report audio support may leave the TV silent. Not yet tested on this Pi.
- gpiomon finds the button by its line name `GPIO21`. If that fails it falls back to `gpiochip0` line 21; `gpiodetect` should list `gpiochip0 [pinctrl-rp1]`. Override with `BUTTON_LINE_NAME`, `BUTTON_CHIP` and `BUTTON_LINE` in `/etc/haier/precision-game.env`; `PLASMA_PATH` (default `/dev/plasma`) too.
- Kill Chromium (`pkill chromium`): the kiosk must come back within a few seconds.
- If the game restarts mid-game (crash or deploy), it finds the session still playing and runs it again from the countdown: the player gets a fresh go. The game logs "session was already playing; starting it again".
- If the LED controller is missing at launch, the iPad shows "LED controller disconnected" as the last result. Check the USB cable to the Plasma, then Replay.
- Stop the game (`sudo systemctl stop precision-game`): the LED strip must blank within 2 s (no heartbeat).
- Firmware timing on the bench: with the game stopped, `printf 'STATS\n' > /dev/plasma; timeout 1 cat /dev/plasma` prints the slowest firmware loop since the last `STATS`.

## Runbook

- **Data:** SQLite at `/data/precision/station.db` (WAL, `synchronous=FULL`). A backup every night at 04:00 to `/data/precision/backups/precision-<day>.db`, keeping 14.
- **Event board:** set **Event start date** on the iPad settings page to the first public day. Results before it (rehearsals, bump-in tests) stay off the event board.
- **Code freeze (8 Jan): wipe the database** so no test plays or test names reach the event:

  ```sh
  sudo systemctl stop precision-game precision-station
  sudo -u haier mkdir -p /data/precision/pre-event
  sudo -u haier mv /data/precision/station.db* /data/precision/pre-event/
  sudo systemctl start precision-station precision-game
  ```

  The server starts with an empty database and default settings: enter the tuned settings again (speed, zone, pause, calibration offset, event start date) on the settings page, and check them before the first session.
- Then turn on the read-only root (`sudo raspi-config nonint do_overlayfs 0`) with `/data` on its own writable partition, and clone the golden card.
