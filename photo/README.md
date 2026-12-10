# Photo station

The Photo Pi's software (docs/PLAN.md, "3. Photo moment"): one Python 3.13 process (FastAPI, one uvicorn worker) that owns the camera, serves the photo iPad page, keeps a durable upload queue and talks to the cloud's device API. `web/` is `@haier/photo-web`, the React page for the handheld photo iPad.

## Run it in development

No Pi and no cloud needed: the fake camera draws a test pattern, and a fake cloud implements the device API in memory.

```sh
cd photo
uv sync                                  # Python 3.13 and dependencies
uv run photo-fake-cloud                  # terminal 1: fake cloud on http://127.0.0.1:9000
DEV_MODE=true uv run photo-station       # terminal 2: photo service on http://127.0.0.1:8080
```

Build the iPad page once so the service can serve it (from the repo root):

```sh
pnpm install
pnpm --filter @haier/photo-web build     # writes photo/web/dist
```

Then open http://127.0.0.1:8080/ (the iPad page), http://127.0.0.1:8080/status (booth status) and http://127.0.0.1:9000/ (what the fake cloud has received). The fake cloud serves a bare download page at `/p/{token}`; it never sends an email (`emailsSent` on its index page counts what it would send). Without `DEV_MODE=true` (also set in `.env.example`) the fake camera shows as a problem on `/status` and `/health`, as it would in the booth.

For hot reload of the page, run `pnpm --filter @haier/photo-web dev` (port 5174, proxying the API to `PHOTO_PI_URL`, default http://127.0.0.1:8080).

### The iPad page's look

The page uses the same dark navy and red look as the other two booth iPad pages (`station/ui/src/styles.css`), through the same `--hpl-*` colour tokens. It is laid out for an iPad in either orientation and for a phone (tested at 412 x 915, a Pixel), so staff can also use it from a phone.

| File in `web/src/` | What it styles |
|---|---|
| `styles.css` | Colour tokens, type, buttons, header and tabs, banners |
| `flow.css` | Age questions, live preview, countdown, review |
| `details.css` | Email entry, read-back, consent |
| `status.css` | Status tab: photo list and delivery chips |

- **No Haier logo file is in the repo**, so the header is a text wordmark. Put an official logo in `web/public/` and use it in `App.tsx` when one is supplied.
- **One session for every screen.** The Pi holds a single photo session, so every open copy of the page shows the same step. Clicking through the page from a second device moves the first one too.
- **Nothing loads from the internet.** Fonts are system fonts, so the page works with the booth offline.

To use a real cloud, set `CLOUD_BASE_URL` and `DEVICE_TOKEN` (in the environment or a `.env` file in `photo/`, see `.env.example`). The Pi never sends email itself: only the cloud does.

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
| Framed 2048 px web copy (JPEG quality 85); placeholder frame with the AO + Haier lockup | `imaging.py`, `assets/frame-placeholder.png`, `assets/lockup.png` |
| Photo UUID and 16-character base62 link token, made at capture | `ids.py` |
| Durable writes (`.tmp`, fsync, `os.replace`, fsync dir) and the SQLite queue (WAL, `synchronous=FULL`) with start-up reconcile | `storage.py`, `db.py` |
| Uploader: one thread, register → PUT → complete, backoff with jitter capped at 5 min | `uploader.py`, `backoff.py`, `cloud.py` |
| Email checks (same rules as `shared/src/email.ts`, tested against `shared/vectors/email.json`) | `email_address.py` |
| Heartbeat (60 s) and email status of the last hour's photos (20 s) | `cloud_sync.py` |
| Fix email and resend, relayed to the cloud with an idempotency key | `commands.py` |
| Retention: files and email address 24 h after the cloud confirms; originals at close of day | `retention.py` |
| Booth status page and the iPad status list | `status.py` |
| systemd notify and watchdog | `systemd.py`, `deploy/photo-station.service` |
| Calibration | `calibrate.py`, `calibration.py` |
| Fake cloud (development and tests only) | `fake_cloud.py` |

**Guest flow.** A docent runs the station. Photos go by email only (a download link; the photo is not attached), so an email address is required, and only an adult gives one. The iPad asks "Are you 18 or over?". Yes: "Is anyone in the photo under 18?". No: the guest fetches the parent or guardian, who answers for the photo ("The adult is here"), so there is no dead end and every session is an adult's. Take photo starts a countdown that the Pi runs on its own clock and pushes to the iPad over SSE (`/api/events`, the full state on every change); the iPad beeps on each step. The Pi captures, frames the web copy and shows it. Retake drops it (takes never touch the disk). **Use this one** writes the web copy durably and inserts a `held` queue row. The guest (or the responsible adult, when a child is in the photo) types their email address. The Pi checks it as they type (`/api/email/check`: trimmed, lower case, a conservative ASCII pattern) and suggests a fix for a likely typo of a common domain ("Did you mean kim@gmail.com?"). The guest confirms the large read-back ("Yes, this is my email") and ticks the consent box. **Send my photo** releases the photo to the uploader and the iPad returns to a blank start screen.

Starting a new guest while a photo is in review or waiting for its address is refused (409) unless the iPad sends `discardCurrent: true`, which it does only after the docent confirms. A photo that reached "Use this one" but was never sent (the docent pressed Delete photo, or nobody pressed Send within `HELD_TIMEOUT_S`) is deleted and never uploaded.

**Upload.** One photo at a time, in order. Each step is saved, so a restart resumes where it stopped: `register` (sends the email address, consent version, age answer and hash; returns a signed upload URL; a repeat takes the current hash), a `PUT` of the JPEG to that URL (the cloud's `/api/v1/device/photos/{id}/upload`, with no device token: the URL's signature is the way in; a 200 says `created`, `exists` or `already_uploaded`, and a 409 means the photo was deleted in the cloud, so the Pi goes straight on to `complete`, which reports it), then `complete`. Network errors, 5xx, 429, 401 and 403 are retried forever with backoff (2 s doubling to 5 min, with jitter). Any other 4xx marks the photo "Needs attention". A 404 or 409 from `complete` (no registration, no file yet, or a hash mismatch), or a photo the cloud reports as unknown, is registered again.

**Disk full.** A full SD card during **Use this one** removes the half-written file and tells the docent "The booth's disk is full — tell the tech team" (HTTP 507); the take stays on screen. `/status` shows the free space, including 0 MB.

**Fix email** changes the address on the Pi only if no register call can have reached the cloud. `register_attempted_at` is committed before each first register request leaves, and cleared again only if that request certainly never left the Pi (connection refused, DNS failure, connect timeout), so a docent can fix an address on the booth while 5G is down, but never after a request that may have arrived (any HTTP answer, or a timeout after sending). Otherwise it is relayed to the cloud as `fix_email` with `adultConfirmed: true`; the cloud revokes the old link and emails the photo to the new address. A copy already emailed to a wrong address can't be recalled; only its link stops working. **Resend** is relayed the same way. Each intent has one idempotency key, stored on the Pi and reused on every retry until the cloud gives a definite answer, so a retry after a lost reply can't send a second email.

**Status list.** "Saved on booth", "Uploading", "Uploaded", "Email queued", "Email sent", "Email delivered", "Email bounced — fix the address", "Email failed", "Deleted by guest", "Needs attention", each with the masked address (`k•••@gmail.com`). A connection that never opened says "Nothing was changed"; a timeout or 5xx says "Not sure it went through. Check the status before retrying" (retrying is safe).

**Needs attention.** A photo the cloud refused (a 4xx other than 404 at register) shows a **Retry** button that queues it again. A photo the cloud confirmed and later has no record of (the guest or retention deleted it there) is never uploaded again. A device token rejected with 401 or 403 is retried, and shown as a hint on the iPad status tab and on `/status`.

**No camera.** The service starts without a camera, reports it in `/health` and `/status`, keeps uploading and serving status, and retries opening the camera every `CAMERA_REOPEN_S`.

**Streams.** SSE and MJPEG wait on `asyncio.Event`s set from the camera and flow threads, so an open connection holds no worker thread. Each stream ends after `STREAM_MAX_S`, and the iPad reconnects.

## Settings

Environment variables (or `photo/.env`). Names are case-insensitive.

| Variable | Default | What |
|---|---|---|
| `CLOUD_BASE_URL` | `http://127.0.0.1:9000` | The cloud app, e.g. `https://admin.<domain>` |
| `DEVICE_TOKEN` | empty | This Pi's bearer token, made in admin. Set at device set-up, never in the SD image |
| `HOST`, `PORT` | `0.0.0.0`, `8080` | Where the service listens |
| `DATA_DIR` | `./data` | Queue database and photos. On the Pi: the writable `/data` partition |
| `WEB_DIST` | `photo/web/dist` | The built iPad page |
| `CAMERA` | `auto` | `picamera2`, `fake`, or `auto` (Picamera2 if importable, else the fake camera). The booth sets `picamera2` (the systemd unit does too) |
| `DEV_MODE` | `false` | Development: the fake camera is not reported as a problem. Never set in the booth, where a fake camera shows "Fake camera in use" on `/status` and fails `/health` |
| `CALIBRATION_PATH` | `./data/calibration.json` | Locked camera settings written by `photo-calibrate` |
| `ROTATION` | `90` | Clockwise software rotation: 0, 90, 180 or 270 |
| `STILL_WIDTH`, `STILL_HEIGHT` | `4608`, `2592` | Full-resolution sensor mode |
| `LORES_WIDTH`, `LORES_HEIGHT` | `768`, `432` | Preview stream size (before rotation) |
| `FAKE_STILL_WIDTH`, `FAKE_STILL_HEIGHT` | `2304`, `1296` | Fake camera still size |
| `FRAME_PATH` | bundled placeholder | Frame PNG with alpha, the size of the web copy (1152×2048 portrait) |
| `FRAME_VERSION` | `placeholder-2` | Sent with each photo |
| `WEB_LONG_EDGE`, `WEB_QUALITY` | `2048`, `85` | The uploaded copy |
| `ORIGINAL_QUALITY` | `92` | The full-resolution original, kept on the Pi only |
| `PREVIEW_QUALITY` | `70` | MJPEG frames |
| `COUNTDOWN_FROM`, `COUNTDOWN_STEP_S` | `3`, `1.0` | The countdown |
| `FLASH_GPIO` | `20` | Pin (BCM numbering) of the photo light's switch. High is on |
| `FLASH_LEAD_S` | `1.0` | How long the light is on before the photo. Rounded up to a whole countdown step |
| `FLASH_SETTLE_S` | `3.0` | How long the light is on before Lock measures the camera settings |
| `FLASH_MAX_ON_S` | `6.0` | The light switches itself off after this, whatever else is happening |
| `CONSENT_VERSION` | `photo-delivery-v2` | Version label of the consent wording; the cloud's `consent_texts` must hold it with exactly `CONSENT_TEXT` |
| `CONSENT_TEXT` | placeholder wording (adult, email with a link, deletion date) | The tick-box text. Replace with Haier legal's wording, under a new version |
| `HELD_TIMEOUT_S` | `1800` | An unsent photo (no Send) is deleted after this |
| `SESSION_IDLE_S` | `600` | A stalled guest session is dropped after this |
| `HEARTBEAT_INTERVAL_S` | `60` | Heartbeat |
| `STATUS_INTERVAL_S` | `20` | Cloud status refresh for the last hour's photos |
| `BACKOFF_BASE_S`, `BACKOFF_CAP_S` | `2`, `300` | Upload retry backoff |
| `CLOUD_TIMEOUT_S`, `COMMAND_TIMEOUT_S` | `20`, `10` | Request timeouts |
| `OFFLINE_AFTER_S` | `90` | No successful cloud call for this long shows "offline" |
| `RETENTION_HOURS` | `24` | Photo files, email address and link token deleted this long after the cloud confirms (SQLite `secure_delete` overwrites the address on disk) |
| `UNCONFIRMED_RETENTION_HOURS` | `72` | The same for a photo the cloud never confirmed (stuck or refused) |
| `TIMEZONE`, `CLOSE_OF_DAY` | `Australia/Melbourne`, `23:00` | Originals are deleted at close of day |
| `LAN_CHECKS` | `Precision=http://precision.lab:8080/,Rally=http://rally.lab:8080/` | Booth status page checks, `Name=URL` pairs |
| `LAN_CHECK_TIMEOUT_S` | `2` | Per check |
| `FRAME_STALE_S` | `5` | No camera frame for this long: camera not OK |
| `CAMERA_REOPEN_S` | `5` | How often a missing camera is opened again |
| `STREAM_MAX_S` | `300` | SSE and MJPEG streams end after this; the iPad reconnects |

## On the Pi

Raspberry Pi OS (Trixie), which ships Python 3.13. The Photo Pi runs the **32-bit** desktop version (`dpkg --print-architecture` prints `armhf`); 64-bit and Lite work the same way. Getting a blank Pi to the point of SSH login is in [docs/PHOTO_PI_SETUP.md](../docs/PHOTO_PI_SETUP.md).

Picamera2 comes from apt and is reached through a venv with system site packages. Pillow has no ready-made 32-bit wheel, so `uv sync` compiles it on the Pi (about a minute) and needs the four `-dev` packages (`libfreetype-dev` is only for the fake camera's text, which the tests use). On 64-bit they are not needed and do no harm.

```sh
sudo apt install -y python3-picamera2 --no-install-recommends
sudo apt install -y libjpeg-dev zlib1g-dev libfreetype-dev python3-dev   # to compile Pillow on 32-bit
curl -LsSf https://astral.sh/uv/install.sh | sudo env UV_INSTALL_DIR=/usr/local/bin UV_NO_MODIFY_PATH=1 sh
sudo useradd --system -U --groups video --home /opt/haier photo
# Copy the repo to /opt/haier (rsync from a laptop on the booth Wi-Fi), then as the photo user:
cd /opt/haier/photo
uv venv --python /usr/bin/python3 --system-site-packages
uv sync --locked --no-dev
sudo mkdir -p /data/photo && sudo chown photo: /data/photo
```

`/etc/photo-station.env` (mode 600, owner root):

```sh
CLOUD_BASE_URL=https://admin.<domain>
DEVICE_TOKEN=<from admin>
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

The unit is `Type=notify`. The watchdog (30 s) is fed while the camera loop keeps running (frames, or retries of a missing camera), so a camera driver that hangs restarts the service, while a missing camera does not cause a restart loop. It does not wait for `network-online.target`, so the booth works without internet. Set `RuntimeWatchdogSec=15` in `/etc/systemd/system.conf` for the Pi's hardware watchdog.

**Lock the camera** at bump-in and whenever the lighting or the camera position changes. The easy way is the iPad page: Status tab > **Focus and brightness** > Lock. Do it with someone (or a grey card) in the chair under the booth lights, after the preview has had a few seconds to settle. It freezes focus, exposure and white balance at what the camera sees, rounds the exposure to a 10 ms step, and saves the values to `CALIBRATION_PATH`, so they survive a restart. **Unlock** deletes the saved values and returns the camera to automatic. The setting belongs to the Pi, so every open page shows the same state. The API is `GET /api/camera` and `POST /api/camera/lock` or `/unlock`.

**The photo light (the "flash").** A 12V LED light beside the camera, switched from GPIO 20 through a MOSFET module (parts and wiring: [docs/HARDWARE.md](../docs/HARDWARE.md#the-photo-light-the-flash)). The Pi turns it on for the last second of the countdown and off straight after the capture (`light.py`). It is only ever fully on or off, never dimmed. It is also turned off at start-up, on a capture error, when the guest cancels, and by its own timer after `FLASH_MAX_ON_S`.

- **The Flash button** on the Take photo screen turns it on or off for the photos that follow. The choice is saved on the Pi (`flash-off` in `DATA_DIR`), so it survives a restart and every open page shows the same state. The API is `POST /api/flash` with `{"on": true}`.
- **Lock with Flash on.** Lock turns the light on for `FLASH_SETTLE_S` and then measures, so the saved settings are right for a lit photo. There is one set of locked settings: after changing Flash for good, unlock and lock again, or photos come out too dark or too bright.
- **The live preview is darker than the photo** once the camera is locked with Flash on, because the preview shows the chair without the light.
- `/health` reports `light`: `enabled`, `lit` and `error` (set when the pin could not be opened). The Pi cannot tell whether a light is actually connected.
- The service user needs the `gpio` group: the service file adds it.

The command-line tool does the same measurement with the service stopped, and is the only way to fix the focus at a chosen distance (`--lens-position`):

```sh
sudo systemctl stop photo-station
sudo systemd-run --pty --uid=photo -p EnvironmentFile=/etc/photo-station.env \
  -p WorkingDirectory=/opt/haier/photo /opt/haier/photo/.venv/bin/photo-calibrate   # or --lens-position 0.3
sudo systemctl start photo-station
```

It lets auto exposure, white balance and autofocus settle for about 3 s, rounds the exposure to a 10 ms step (no banding under 50 Hz light) with the gain adjusted to match, and saves the values. Until a calibration exists the camera runs on auto, and the booth status page says "NOT calibrated".
