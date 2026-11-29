# Precision Pi: provisioning and deploys

| File | Goes to | What |
|---|---|---|
| `provision.sh` | run once per SD card | Packages, Node 24, the `haier` user, `/data/precision`, udev rule, services, auto-login, no blanking, Wi-Fi power saving off, volatile journal |
| `precision-station.service` | `/etc/systemd/system/` | The station server, `Restart=always` |
| `precision-kiosk.service` | `~haier/.config/systemd/user/` | Chromium kiosk on `http://127.0.0.1:8080/display/`, restarted if it exits |
| `99-plasma.rules` | `/etc/udev/rules.d/` | `/dev/plasma` for the Plasma 2350 (any board, so the spare works), autosuspend off |

## New SD card

1. Flash Raspberry Pi OS Trixie 64-bit (desktop) with Raspberry Pi Imager. Set the hostname `precision`, Wi-Fi for the booth network, and SSH.
2. Rotate the display to portrait in Screen Configuration (1080p60, not 4K) and save.
3. Copy this folder over and run `sudo ./provision.sh`.
4. Install Tailscale (`curl -fsSL https://tailscale.com/install.sh | sh && sudo tailscale up`).
5. Put the cloud settings in `/etc/haier/precision.env` (mode 600):

   ```sh
   CLOUD_URL=https://admin.<domain>
   DEVICE_TOKEN=<token from admin>
   APP_VERSION=<git sha>
   ```

   Leave `CLOUD_URL` out to run with no heartbeat.
6. Deploy the app (below) and reboot. From power on, the TV should show attract mode in about 35 s.

## Deploy

Build on a laptop and copy a release folder over Tailscale. The Pi installs dependencies itself, so the native modules (`better-sqlite3`, `serialport`) get their prebuilt arm64 binaries.

```sh
# On the laptop, at the repo root
pnpm install
pnpm --filter @haier/station-ui build
pnpm --filter @haier/precision build
sha=$(git rev-parse --short HEAD)
rsync -a --delete --exclude node_modules --exclude .git --exclude 'data/' \
  ./ haier@precision:/opt/precision/releases/$sha/

# On the Pi
cd /opt/precision/releases/$sha
pnpm install --frozen-lockfile --prod --filter @haier/precision...
ln -sfn /opt/precision/releases/$sha /opt/precision/current
sudo systemctl restart precision-station
systemctl --user restart precision-kiosk
```

Rollback: point `/opt/precision/current` at the previous release and restart. No deploys during session hours.

pnpm must be allowed to run no install scripts for this: `better-sqlite3` 13 and `serialport` 13 ship prebuilt binaries in their packages.

## Checks

- `curl http://127.0.0.1:8080/health` shows `"inputConnected": true` once gpiomon runs and `/dev/plasma` is open.
- `journalctl -u precision-station -f` for the server log; `journalctl --user -u precision-kiosk` for Chromium.
- `gpiodetect` should list `gpiochip0 [pinctrl-rp1]`. If the header is another chip, set `BUTTON_CHIP` in `/etc/haier/precision.env`. `BUTTON_LINE` (default 21) and `PLASMA_PATH` (default `/dev/plasma`) can also be set there.
- Kill Chromium (`pkill chromium`): the kiosk must come back within a few seconds.
- Stop the server: the LED strip must blank within 2 s (no heartbeat).

## Data

- SQLite at `/data/precision/station.db` (WAL, `synchronous=FULL`).
- A backup every night at 04:00 to `/data/precision/backups/precision-<day>.db`, keeping 14. Copy one off with `scp` at close of day if wanted.
- At code freeze, turn on the read-only root (`sudo raspi-config nonint do_overlayfs 0`) with `/data` on its own writable partition, then clone the golden card.
