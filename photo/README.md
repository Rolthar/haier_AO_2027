# Photo station

The Photo Pi's software (docs/PLAN.md, "3. Photo moment"): one Python 3.13 process (FastAPI, one uvicorn worker) that owns the camera, serves the photo iPad page, keeps a durable upload queue and talks to the cloud's device API. `web/` is `@haier/photo-web`, the React page for the handheld photo iPad.

## Run it in development

No Pi and no cloud needed: the fake camera draws a test pattern, and a fake cloud implements the device API in memory.

```sh
cd photo
uv sync                                  # Python 3.13 and dependencies
uv run photo-fake-cloud                  # terminal 1: fake cloud on http://127.0.0.1:9000
uv run photo-station                     # terminal 2: photo service on http://127.0.0.1:8080
```

Build the iPad page once so the service can serve it (from the repo root):

```sh
pnpm install
pnpm --filter @haier/photo-web build     # writes photo/web/dist
```

Then open http://127.0.0.1:8080/ (the iPad page), http://127.0.0.1:8080/status (booth status) and http://127.0.0.1:9000/ (what the fake cloud has received). The fake cloud serves a bare download page at `/p/{token}`, so with `PUBLIC_PHOTO_BASE_URL` set to your laptop's LAN address you can scan the QR code with a phone.

For hot reload of the page, run `pnpm --filter @haier/photo-web dev` (port 5174, proxying the API to `PHOTO_PI_URL`, default http://127.0.0.1:8080).

To use a real cloud, set `CLOUD_BASE_URL`, `DEVICE_TOKEN` and `PUBLIC_PHOTO_BASE_URL` (in the environment or a `.env` file in `photo/`, see `.env.example`). Never point it at ClickSend: only the cloud sends SMS.

## Tests and checks

```sh
uv sync --locked
uv run pytest
uv run ruff check && uv run ruff format --check
pnpm --filter @haier/photo-web typecheck
pnpm --filter @haier/photo-web build
```

The tests run the whole flow with the fake camera and the fake cloud in process. Every request the Pi sends, and every fake-cloud response, is checked against `shared/json-schema/device-api/*.json` with `jsonschema` (patterns via the `regex` module, as in `shared/scripts/validate_fixtures.py`), and the shared fixtures are parsed with the Pi's pydantic models.

## How it works

| Piece | Where |
|---|---|
| Camera interface, Picamera2 (Pi only, imported only when chosen) and `FakeCamera` | `src/photo_station/camera/` |
| Frame pump: reads low-res frames all the time (for the watchdog), JPEG-encodes only while someone watches `/stream.mjpg` or asks for `/snapshot.jpg` | `preview.py` |
| Shoot flow: session with the "18 or over?" answer, countdown on the Pi's clock, capture, retake or use, details | `shoot.py` |
| Framed 2048 px web copy (JPEG quality 85); placeholder frame | `imaging.py`, `assets/frame-placeholder.png` |
| Photo UUID and 16-character base62 link token, made at capture | `ids.py` |
| Durable writes (`.tmp`, fsync, `os.replace`, fsync dir) and the SQLite queue (WAL, `synchronous=FULL`) with start-up reconcile | `storage.py`, `db.py` |
| Uploader: one thread, register → PUT → complete, backoff with jitter capped at 5 min | `uploader.py`, `backoff.py`, `cloud.py` |
| Heartbeat (60 s) and SMS status of the last hour's photos (20 s) | `cloud_sync.py` |
| Fix number and resend, relayed to the cloud with an idempotency key | `commands.py` |
| Retention: files and number 24 h after the cloud confirms; originals at close of day | `retention.py` |
| Booth status page and the iPad status list | `status.py` |
| systemd notify and watchdog | `systemd.py`, `deploy/photo-station.service` |
| Calibration | `calibrate.py`, `calibration.py` |
| Fake cloud (development and tests only) | `fake_cloud.py` |

**Guest flow.** The iPad asks "Are you 18 or over?" and, for adults, "Is anyone in the photo under 18?". Take photo starts a countdown that the Pi runs on its own clock and pushes to the iPad over SSE (`/api/events`, the full state on every change); the iPad beeps on each step. The Pi captures, frames the web copy and shows it. Retake drops it (takes never touch the disk). **Use this one** writes the web copy durably, inserts a `held` queue row, and the QR code for `{PUBLIC_PHOTO_BASE_URL}/p/{token}` shows straight away. The guest may type a mobile number (adults only, AU by default, mobile only, checked by the Pi with `phonenumbers`, read back in large type) and must tick the consent box. **Done** releases the photo to the uploader and the iPad returns to a blank start screen.

A photo that reached "Use this one" but was never finished (the ambassador pressed Delete photo, or nobody pressed Done within `HELD_TIMEOUT_S`) is deleted and never uploaded, because nobody ticked the consent box.

**Upload.** One photo at a time, in order. Each step is saved, so a restart resumes where it stopped: `register` (sends the phone number, consent version, age answer and hash; returns a signed upload URL), a `PUT` of the JPEG to Storage (no device token is sent there; a "Duplicate" answer counts as done), then `complete`. Network errors, 5xx, 429, 401 and 403 are retried forever with backoff (2 s doubling to 5 min, with jitter). Any other 4xx marks the photo "Needs attention". A 404 from `complete`, or a photo the cloud reports as unknown, is registered again.

**Fix number** on a photo the cloud has not seen yet just changes it on the Pi. Otherwise it is relayed to the cloud with `adultConfirmed: true` and a new idempotency key; the cloud revokes the token the Pi made (so the Pi stops serving that QR code) and sends a new link by SMS. **Resend** is relayed the same way. Both fail visibly, and change nothing, when the cloud can't be reached.

## Settings

Environment variables (or `photo/.env`). Names are case-insensitive.

| Variable | Default | What |
|---|---|---|
| `CLOUD_BASE_URL` | `http://127.0.0.1:9000` | The cloud app, e.g. `https://admin.<domain>` |
| `DEVICE_TOKEN` | empty | This Pi's bearer token, made in admin. Set at device set-up, never in the SD image |
| `PUBLIC_PHOTO_BASE_URL` | `http://127.0.0.1:9000` | Base of the download link in the QR code: `{base}/p/{token}` |
| `HOST`, `PORT` | `0.0.0.0`, `8080` | Where the service listens |
| `DATA_DIR` | `./data` | Queue database and photos. On the Pi: the writable `/data` partition |
| `WEB_DIST` | `photo/web/dist` | The built iPad page |
| `CAMERA` | `auto` | `picamera2`, `fake`, or `auto` (Picamera2 if importable) |
| `CALIBRATION_PATH` | `./data/calibration.json` | Locked camera settings written by `photo-calibrate` |
| `ROTATION` | `90` | Clockwise software rotation: 0, 90, 180 or 270 |
| `STILL_WIDTH`, `STILL_HEIGHT` | `4608`, `2592` | Full-resolution sensor mode |
| `LORES_WIDTH`, `LORES_HEIGHT` | `768`, `432` | Preview stream size (before rotation) |
| `FAKE_STILL_WIDTH`, `FAKE_STILL_HEIGHT` | `2304`, `1296` | Fake camera still size |
| `FRAME_PATH` | bundled placeholder | Frame PNG with alpha, the size of the web copy (1152×2048 portrait) |
| `FRAME_VERSION` | `placeholder-1` | Sent with each photo |
| `WEB_LONG_EDGE`, `WEB_QUALITY` | `2048`, `85` | The uploaded copy |
| `ORIGINAL_QUALITY` | `92` | The full-resolution original, kept on the Pi only |
| `PREVIEW_QUALITY` | `70` | MJPEG frames |
| `COUNTDOWN_FROM`, `COUNTDOWN_STEP_S` | `3`, `1.0` | The countdown |
| `CONSENT_VERSION` | `photo-delivery-v1` | Version label of the consent wording |
| `CONSENT_TEXT` | placeholder wording | The tick-box text. Replace with Haier legal's wording |
| `DEFAULT_COUNTRY` | `AU` | For numbers typed without `+` |
| `HELD_TIMEOUT_S` | `1800` | An unfinished photo (no Done) is deleted after this |
| `SESSION_IDLE_S` | `600` | A stalled guest session is dropped after this |
| `HEARTBEAT_INTERVAL_S` | `60` | Heartbeat |
| `STATUS_INTERVAL_S` | `20` | Cloud status refresh for the last hour's photos |
| `BACKOFF_BASE_S`, `BACKOFF_CAP_S` | `2`, `300` | Upload retry backoff |
| `CLOUD_TIMEOUT_S`, `COMMAND_TIMEOUT_S` | `20`, `10` | Request timeouts |
| `OFFLINE_AFTER_S` | `90` | No successful cloud call for this long shows "offline" |
| `RETENTION_HOURS` | `24` | Photo files and number deleted this long after the cloud confirms |
| `TIMEZONE`, `CLOSE_OF_DAY` | `Australia/Melbourne`, `23:00` | Originals are deleted at close of day |
| `LAN_CHECKS` | `Precision=http://precision.lab:8080/,Rally=http://rally.lab:8080/` | Booth status page checks, `Name=URL` pairs |
| `LAN_CHECK_TIMEOUT_S` | `2` | Per check |
| `FRAME_STALE_S` | `5` | No camera frame for this long: camera not OK, watchdog not fed |

## On the Pi

Raspberry Pi OS Lite (Trixie, 64-bit), which ships Python 3.13. Picamera2 comes from apt and is reached through a venv with system site packages:

```sh
sudo apt install -y python3-picamera2 --no-install-recommends
sudo useradd --system --groups video --home /opt/haier photo
# Copy the repo to /opt/haier (rsync over Tailscale), then as the photo user:
cd /opt/haier/photo
uv venv --python /usr/bin/python3 --system-site-packages
uv sync --locked --no-dev
sudo mkdir -p /data/photo && sudo chown photo: /data/photo
```

`/etc/photo-station.env` (mode 600, owner root):

```sh
CLOUD_BASE_URL=https://admin.<domain>
DEVICE_TOKEN=<from admin>
PUBLIC_PHOTO_BASE_URL=https://p.<domain>
DATA_DIR=/data/photo
CALIBRATION_PATH=/data/photo/calibration.json
CAMERA=picamera2
LAN_CHECKS=Precision=http://precision.lab:8080/,Rally=http://rally.lab:8080/,Router=http://192.168.1.1/
```

Build the iPad page on a laptop (`pnpm --filter @haier/photo-web build`) and copy `photo/web/dist` across with the code. Then install the service:

```sh
sudo cp deploy/photo-station.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now photo-station
journalctl -u photo-station -f
```

The unit is `Type=notify`: it is ready once the camera streams, and the watchdog (30 s) is fed only while camera frames arrive, so a hung camera restarts the service. It does not wait for `network-online.target`, so the booth works without internet. Set `RuntimeWatchdogSec=15` in `/etc/systemd/system.conf` for the Pi's hardware watchdog.

**Calibrate** at bump-in and whenever the lighting changes, with a grey card on the chair:

```sh
sudo systemctl stop photo-station
sudo systemd-run --pty --uid=photo -p EnvironmentFile=/etc/photo-station.env \
  -p WorkingDirectory=/opt/haier/photo /opt/haier/photo/.venv/bin/photo-calibrate   # or --lens-position 0.3
sudo systemctl start photo-station
```

It lets auto exposure, white balance and autofocus settle for about 3 s, rounds the exposure to a 10 ms step (no banding under 50 Hz light) with the gain adjusted to match, and saves the values. Until a calibration exists the camera runs on auto, and the booth status page says "NOT calibrated".
