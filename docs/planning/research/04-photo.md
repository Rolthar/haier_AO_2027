# 04 - Photo Pi and photo iPad page

Scope: Raspberry Pi 5 + Camera Module 3 (Wide or standard), the iPad page it serves, and a reliable, idempotent hand-off to the cloud photo API. The cloud now sends an **SMS with a download link** (cloud side covered by another agent). Inputs: HARDWARE.md and ACTIVATIONS.md (design agreed 27 Nov 2026).

Facts from the docs that drive this design: the camera sits at the opposite end of the container from a 2.6 m umpire's chair (so the camera is probably mounted portrait), the Pi sits within 0.3 m of the camera, the iPad is a handheld remote, the booth runs on one 5G router, and photos must queue through a dropout.

---

## Recommendation

### 1. One Python service owns the camera

**Run the whole Photo Pi as a single Python process: FastAPI + uvicorn (one worker), Picamera2, a background uploader thread.** Serve the iPad page as static files built with the same TypeScript/React toolchain as the other stations. That way the front-end code (phone formatting, components, styling) is still shared TS, and only the station's backend is Python.

Why Python:
- Picamera2 is the only maintained high-level libcamera binding. Install it from apt (`python3-picamera2`), not pip, and create the venv with `--system-site-packages` so it sees the apt-built `libcamera` bindings.
- There is no maintained Node libcamera binding. The Node options all mean spawning `rpicam-still` / `rpicam-vid` per shot. That costs about 1 s of camera start per shot, cannot run a live preview and a still at the same time, and re-runs AE/AWB unless you pass every setting on every call.
- A "Python helper behind a TS server" adds a second process, IPC, and a second failure mode on the one station that has to survive power cuts and outages. It buys nothing the static TS front end doesn't already give.

Key Python packages: `python3-picamera2` (apt, which brings `simplejpeg`), `fastapi`, `uvicorn`, `pillow` (or `pyvips` if bench tests show Pillow too slow), `phonenumbers`, `httpx`, `sdnotify`. The camera can only be opened once, so run **exactly one** uvicorn worker.

OS: Raspberry Pi OS Lite 64-bit (Trixie, the current release; Bookworm also works), no desktop. Freeze the image before bump-in and `apt-mark hold` `libcamera*`, `python3-picamera2` and `rpicam-apps`. Do not apt upgrade during the event.

### 2. Capture: stream continuously at full resolution, grab a frame with no mode switch

Start one configuration at boot and never switch modes:

```python
picam2 = Picamera2()  # tuning file auto-picked: imx708_wide.json or imx708.json in /usr/share/libcamera/ipa/rpi/pisp/
cfg = picam2.create_still_configuration(
    main={"size": (4608, 2592), "format": "RGB888"},   # full 12 MP
    lores={"size": (768, 432), "format": "YUV420"},    # preview / MJPEG source
    display="lores", buffer_count=3,
    controls={"FrameDurationLimits": (100_000, 100_000)})  # 10 fps
picam2.configure(cfg); picam2.start()
```

Locked controls, loaded from a calibration JSON at start-up:

| Control | Setting | Notes |
|---|---|---|
| `AfMode` | `controls.AfModeEnum.Manual` | No autofocus hunting |
| `LensPosition` | dioptres = 1 / distance in metres, e.g. 0.3 for about 3.3 m | The Wide lens has a deep depth of field; check both a seated adult and a child |
| `AeEnable` | `False` | |
| `ExposureTime` | **10000 µs (1/100 s)** to start | Mains in Australia is 50 Hz. Use a multiple of 10 ms to avoid rolling-shutter banding under LED and fluorescent light. 1/100 s is fast enough for posing guests |
| `AnalogueGain` | 1.0 to 4.0, set to match Taboo's lighting | Higher gain means more noise. Push for brighter light rather than more gain |
| `AwbEnable` | `False` | |
| `ColourGains` | (r, b), measured | Measured on site, see below |
| `NoiseReductionMode` | `controls.draft.NoiseReductionModeEnum.HighQuality` | |
| `Sharpness`, `Contrast`, `Saturation` | Fixed values | Tune once on the bench |
| `ScalerCrop` | Optional | Digital framing if the bracket position is a little off |

**Calibration routine** (admin page, run at bump-in and whenever the lighting changes): enable AE/AWB for about 3 s on a grey card on the chair, read `ExposureTime`, `AnalogueGain` and `ColourGains` from `capture_metadata()`, round the exposure to 10 ms steps, and save the values to `/data/calibration.json`. Every guest then gets identical settings.

**Trigger to capture:** the sensor is already streaming with AE off, so there is nothing to settle. `picam2.capture_request(flush=True)` returns the first frame exposed after the call (`flush` is in recent Picamera2; check that the frozen image has it). That is about 100 ms or less at 10 fps plus the exposure time. Take the `main` array, release the request, and encode in a worker thread: about 0.3 to 0.6 s for 12 MP with `simplejpeg` at quality 92 on a Pi 5. Holding three full-res buffers needs about 110 MB of DMA memory. That is fine on 8 GB, but confirm there are no allocation errors after hours of running.

Fallback if full-res streaming misbehaves (heat, memory): preview in a 2304x1296 mode and use `switch_mode_capture_request_and_stop`. Expect about 0.3 s extra per shot. The Picamera2 docs warn that repeated mode switches fragment the CMA heap, so this is the fallback, not the default.

**HDR:** do not use it. The IMX708 sensor HDR (`wide_dynamic_range` via `v4l2-ctl`, set before the camera opens) is limited to 2304x1296 (3 MP). The Pi 5 ISP's software HDR modes (`HdrMode` SingleExposure/Night) merge several frames, which risks ghosting on people who are moving, and adds latency. Lighting inside the container is controlled, so put the effort into Taboo's lighting instead.

**Tuning file:** use the stock `imx708_wide.json` / `imx708.json` (Pi 5 path `/usr/share/libcamera/ipa/rpi/pisp/`). Ship a copy only if bench tests need a gentler contrast curve or less sharpening. Load it with `Picamera2.load_tuning_file()` and keep it in the repo.

**Orientation:** libcamera transforms only do flips and 180°, not 90°. If the camera is mounted portrait, rotate the pixels in software at encode time, for both the original and the web copy. Don't rely on the EXIF orientation tag, because some SMS link viewers and social apps ignore it.

### 3. Live preview: MJPEG over HTTP from the lores stream

Run the `lores` stream through Picamera2's `JpegEncoder` into a `FileOutput` buffer at 10 fps (the Pi 5 has no hardware video encoder, so this is software JPEG). Serve it as `multipart/x-mixed-replace` at `/stream.mjpg`. The iPad shows it in a plain `<img>` tag, which Safari supports. This follows Picamera2's `mjpeg_server` example.

- Bandwidth: 768x432 at quality about 70 is roughly 35 KB per frame. At 10 fps that is about 3 Mbit/s, small next to the router's Wi-Fi, and the stream runs only while the photo screen is open. Encode only while at least one client is connected.
- Latency: about 100 to 250 ms on the LAN, which is plenty for framing.
- Fallback: `/snapshot.jpg` polled every 200 ms. The page switches to it automatically if the MJPEG `<img>` stalls, for example after Safari suspends a background tab.
- Overlay the frame artwork as a translucent PNG over the `<img>` on the iPad, so the ambassador frames inside the branded border.

### 4. Countdown and guest flow

**The Pi runs the countdown, not the iPad.** The iPad sends `POST /sessions/{id}/shoot`. The Pi counts down on its own clock and captures at zero. It pushes `3, 2, 1, snap` events to the iPad over Server-Sent Events, so Wi-Fi jitter can't make the shot fire early or late.

**Where the guest sees it:** the guest on the chair is several metres away and looking at the lens, not at a handheld iPad. Recommend a **portable HDMI monitor (13 to 16 inch) mounted just under the lens**, driven by the Pi's free micro-HDMI port. It shows the live preview (a "mirror" the guest can pose to), giant countdown digits and a "look here" arrow. No desktop is needed: use Picamera2's `Preview.DRM` with `display="lores"` and draw the digits with `set_overlay()` (an RGBA array). The iPad also plays countdown beeps, and the ambassador counts out loud as the low-tech backup. **This is a hardware addition** (about A$200, plus Taboo bracket space and power at P5). Flag it to the hardware owner.

**Flow on the iPad (Safari, Guided Access, saved as a Home Screen web app):**
1. **Details:** the guest types their own mobile number, which avoids misheard digits and keeps the number off the ambassador's screen. Default country AU with a country picker for international numbers. Format as they type with `libphonenumber-js`, accept only mobile numbers, and store E.164 (`0412 345 678` becomes `+61412345678`). Then show a big read-back for the guest to confirm. First name is optional. The Pi re-checks with `phonenumbers`, and the cloud checks again.
2. **Consent:** one checkbox for "receive your photo by SMS" (transactional, required) and a separate, unticked marketing opt-in. Use the wording Taboo/Haier supply. Add an **"Is anyone in the photo under 18?"** toggle. If yes, a parent or guardian must be present, enters *their* mobile number, and ticks a guardian consent box. Store `minor_in_photo=true` so the cloud can exclude the photo from marketing and apply a shorter retention period.
3. **Shoot:** live preview, then the countdown, then **3 shots about 1.2 s apart**. Thumbnails come back from the lores frame immediately, then from the full-res encode.
4. **Pick:** the ambassador and guest pick one; "Send all 3" is an option if the client wants it. Retake starts a new burst in the same session. Only approved photos become upload jobs. Rejected takes are deleted when the session closes.
5. **Done:** "Your photo is on its way by SMS". Return to a blank details screen. No PII stays on the iPad.

### 5. Post-processing: composite the frame on the Pi, upload web size first

For each approved photo, write two files:
- `original.jpg`: full 12 MP, rotated, quality 92, about 4 to 6 MB, no overlay. Used for marketing (subject to consent) and as a source for re-renders.
- `web.jpg`: 2048 px on the long edge, **with the Haier + AO frame composited** (a PNG with alpha), quality about 85, roughly 400 to 700 KB. This is what the SMS link serves.

Composite on the Pi (Pillow `Image.alpha_composite`, about 100 to 200 ms at 2048 px), because:
- the approve screen shows *exactly* what the guest receives,
- the photo is complete and deliverable even if the cloud's image processing is down,
- it keeps the cloud dumb.

Record `frame_version` in the job metadata, and keep the original in the cloud so it can re-render if the artwork changes after the event. Strip all EXIF except the capture time.

### 6. Offline-first upload queue

**Storage layout:** `/data/photos/{photo_id}/original.jpg|web.jpg`, plus SQLite at `/data/queue.db` (WAL, `synchronous=FULL`).

**Durable write order (power-cut safe):** write `*.tmp`, `fsync(file)`, `os.replace()` to the final name, then `fsync(dir)`. Only then insert the job row in a transaction. At start-up, reconcile:
- reset rows left in `uploading` to `pending`,
- delete directories that have no row,
- mark rows whose files are missing as `needs_attention`.

**Tables:**
- `sessions`: id, phone_e164, name, consent flags, minor flag, created_at.
- `photos`: photo_id (UUID, made on the Pi at capture), session_id, sha256_web, sha256_orig, frame_version.
- `jobs`: job_id, photo_id, kind (`web` | `original` | `command`), status (`pending | uploading | uploaded | registered | failed | needs_attention`), attempts, next_attempt_at, last_error, cloud_status (`queued | sms_sent | delivered | undelivered`).
- `commands`: an outbox for "fix number" and "resend", each with its own UUID.

**Protocol (idempotent end to end):**
1. `POST /api/photos` with `{photo_id, session, consent, sha256, size}` and the header `Idempotency-Key: photo_id`. The cloud upserts and returns a short-lived signed upload URL, e.g. Supabase `createSignedUploadUrl` for `photos/{photo_id}/web.jpg`. Request the URL at upload time, never at capture time, so it doesn't expire during an outage.
2. `PUT` the bytes to the signed URL. A single PUT is fine: at 0.5 MB, and even 5 MB for the original, resumable/TUS uploads add complexity for no gain over 5G.
3. `POST /api/photos/{photo_id}/complete` with the sha256. The cloud checks the object exists and matches, then enqueues the SMS. A repeat call is a no-op that returns the current status.

**Uploader:** one background thread, one upload at a time. Web jobs are always sent before originals (strict priority). Exponential backoff with full jitter: base 5 s, x2, cap 5 min. A cheap connectivity probe (`GET /api/health`) runs before draining after a failure. Network errors, 5xx and 429 retry forever. Only a 4xx validation error (for example the cloud rejects the number) goes to `needs_attention` for the ambassador to fix.

**5G outage of minutes to hours:** capture is unaffected. At several hundred photos a day, a 4-hour outage is about 120 photos, roughly 80 MB of web files and 600 MB of originals. When the link returns, the web files drain in a few minutes. The cloud's SMS queue should rate-limit the burst.

**Clock:** fit the **Raspberry Pi 5 RTC battery** (official, plugs into the J5 connector, a few dollars). Otherwise a boot during an outage has the wrong time, which breaks timestamps, ordering and TLS validity checks.

**Disk (64 GB) and retention:**
- Delete rejected takes when the session closes.
- Delete local files 24 to 72 hours after the cloud confirms `registered` for both files. Purge PII columns on the same schedule.
- Disk guard: warn the ambassador and the cloud below 10 GB free; refuse new sessions below 3 GB.
- Use a high-endurance A2 card (Samsung PRO Endurance or SanDisk Max Endurance), not the bundle's card.
- If the Pi board dies, **move the SD card to the spare Pi**, so the queue survives. This works because the device identity (API token, device_id) lives on the card. Document this in the run sheet.

### 7. Status back to the ambassador

The iPad's **Queue** tab polls `GET /api/queue` on the Pi every 3 s (or uses SSE). It lists the day's sessions newest first, each with a thumbnail, first name and masked number (`+61 4•• ••• 678`), and a status chip:

`Saved on booth -> Uploading -> Sent to cloud -> SMS sent -> Delivered` (plus `Undelivered` / `Needs attention`).

- The Pi gets the cloud states from the `complete` response and from a batched `GET /api/photos/status?ids=…` on each heartbeat. Delivered/undelivered comes from ClickSend delivery receipts on the cloud side.
- A banner shows "5G offline, 14 photos waiting, they will send automatically", so ambassadors can reassure guests honestly.
- **Fix number:** edit the number, which queues a `command` with its own UUID. The cloud updates the recipient and re-sends, idempotently.
- **Resend:** limited to 3 per photo, with a 60 s cooldown.
- Search by the last 3 digits or by first name.

### 8. Ops

- **systemd** `photo-pi.service`: `Type=notify`, `Restart=always`, `RestartSec=2`, `WatchdogSec=30` (pinged from the app via `sdnotify` only while camera frames are flowing). Do *not* make it depend on `network-online.target`, because it must start with no internet. Also set `RuntimeWatchdogSec=15` in `/etc/systemd/system.conf` to enable the Pi's hardware watchdog.
- **Camera health:**
  - At start-up, `Picamera2.global_camera_info()` must list the imx708.
  - At runtime, check frame age is under 2 s and the `SensorTemperature` metadata.
  - Escalate in steps: restart the camera object, then the service, then reboot. `/health` exposes all of it.
  - A loose ribbon cable is the most likely real failure, so carry the spare 500 mm cable.
  - Set `dtoverlay=imx708` explicitly in `config.txt` if auto-detect proves flaky.
- **Network:**
  - DHCP reservation on the RUTX50, as in the docs, plus `avahi` `photo-pi.local` as a fallback.
  - Turn Wi-Fi power save off (NetworkManager `wifi.powersave = 2`).
  - Prefer 5 GHz.
- **Remote access:** Tailscale (works through 5G CGNAT) with SSH keys only. The RUTX50's RMS is a backup.
- **Logs:** journald, persistent, `SystemMaxUse=500M`, JSON log lines. Errors and summaries also go up with the heartbeat.
- **Heartbeat** every 60 s to the cloud, carrying:
  - app version, uptime,
  - camera ok, last capture time,
  - queue depth and oldest pending age,
  - disk free,
  - CPU temperature and `vcgencmd get_throttled`.
  The cloud alerts if the heartbeat is missing for more than 5 min, or the oldest pending photo is older than 15 min while the Pi is online.
- **Heat:** a covered bracket in a steel container in January in Melbourne. Keep the bundle's fan case and log the temperature. The camera module also gets warm, which can shift focus slightly, so re-check `LensPosition` when warm.
- **iPad:** Guided Access locked to the Home Screen web app at `http://<fixed-ip>/`. The page needs no internet. Plain HTTP on the LAN is fine because no camera or mic permissions are used on the iPad.

---

## Alternatives rejected and why

| Option | Why rejected |
|---|---|
| Node/TS backend spawning `rpicam-still` | About 1 s camera restart per shot, no preview alongside the still, AE/AWB re-run on every call, fragile process handling |
| TS server + Python capture helper | Two processes and IPC for no gain; the front end is TS anyway |
| WebRTC preview | Pi 5 has no hardware H.264 encoder, needs a signalling server, Safari quirks; its sub-100 ms latency isn't needed for framing |
| Snapshot polling as the main preview | Jerkier and more overhead per frame than MJPEG; kept only as the fallback |
| Autofocus / auto exposure per shot | Inconsistent results, focus hunting, banding under 50 Hz light |
| Sensor HDR / Pi 5 software HDR | 3 MP limit, or multi-frame ghosting; the lighting is controlled anyway |
| Compositing the frame in the cloud only | The approve screen wouldn't match what the guest gets, and adds a cloud dependency. The original is kept so the cloud *can* re-render |
| TUS/chunked resumable upload | The files are small; a signed single PUT + `complete` is simpler and just as idempotent |
| Countdown timed on the iPad | Wi-Fi jitter; the guest can't see a handheld screen from the chair |
| Mode switch per capture as the default | Slower, and the Picamera2 docs warn about CMA fragmentation; kept as the fallback |

## Risks

1. **Lighting quality** is the biggest risk to the photos. Pi camera noise climbs fast with gain. Get Taboo's lighting plan, and a lux reading at the chair, early.
2. **Guest can't see the countdown** if the monitor under the lens is not approved. The result is closed eyes and people looking away.
3. **Wrong mobile numbers.** Mitigated by the guest typing the number, the read-back, libphonenumber validation, and fix-number.
4. **Consent and minors:** the wording and retention rules are still open (ACTIVATIONS open decisions). Don't ship without them. The SMS must stay transactional unless the guest opted in to marketing (Spam Act 2003).
5. **5G down for a whole day:** photos are safe, but guests leave without their SMS. The cloud should send whenever the photo arrives, and the SMS wording should not promise "now".
6. **SD card corruption / wear from power cuts.** Mitigated by the endurance card, the fsync discipline and SQLite WAL. Optionally make the root filesystem read-only (overlayfs) with a separate writable `/data` partition.
7. **Full-res continuous streaming** heats the Pi and holds about 110 MB of DMA buffers. Soak test it.
8. **PII on the device:** an SD card holding phone numbers in a public booth. Purge after confirmation, and keep the Pi physically enclosed.
9. **Picamera2/libcamera API drift** (e.g. `flush`, `HdrMode` names). Pin versions in the frozen image.

## Things to bench-test first (week 1)

1. **Full-res continuous config at 10 fps for 8 hours:** dropped frames, CMA/DMA errors, CPU temperature in a warm box (about 40 °C ambient), `get_throttled`.
2. **Trigger-to-capture latency** with `capture_request(flush=True)`, and the time to encode, rotate and write both JPEGs. Target under 1 s from "snap" to thumbnail on the iPad.
3. **Wide vs standard lens** at the real distance: field of view on a 2.6 m chair, distortion at the edges, a `LensPosition` sweep for sharpness on a seated adult and child.
4. **Exposure at 10 ms vs 20 ms** under the actual LED fixtures: check for banding, and find the gain that is needed.
5. **MJPEG in iPad Safari** over the RUTX50 Wi-Fi: latency, recovery after the tab is backgrounded and the screen locks, the snapshot fallback.
6. **`Preview.DRM` + `set_overlay` countdown** on a portable HDMI monitor while MJPEG runs at the same time.
7. **Power-pull test:** cut power 20 times mid-capture and mid-upload. Expect no lost approved photos, no duplicate SMS, and a clean reconcile.
8. **Outage test:** pull both SIMs for 2 hours with 100 photos, restore, and confirm ordered drain, web before originals, and exactly one SMS each.
9. **Calibration routine** repeatability across a day's lighting.
10. **Spare-Pi swap:** move the SD card to the spare board and confirm the queue resumes.

Sources: [Picamera2 manual (Raspberry Pi)](https://pip-assets.raspberrypi.com/categories/1044-raspberry-pi-ai-camera/documents/RP-008156-DS-3-picamera2-manual.pdf), [Raspberry Pi camera software docs](https://raspberrypi.com/documentation/computers/camera_software.html), [Tom's Hardware: Camera Module 3 with Picamera2 (HDR 2304x1296, LensPosition)](https://www.tomshardware.com/how-to/raspberry-pi-camera-module-3-python-picamera-2), [libcamera HdrMode patches](https://patchwork.libcamera.org/api/patches/20041/?format=api), [Pi 5 mode-switch delay report](https://forums.balena.io/t/rpi-cm5-picamera2-switch-config-results-in-failed-to-queue-buffer-0-invalid-argument-error-rpistream-rpi-stream-cpp-276-failed-to-queue-buffer-for-cfe-image/377874).
