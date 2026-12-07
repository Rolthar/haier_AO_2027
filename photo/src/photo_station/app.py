"""The FastAPI app: the iPad API, live preview, status and the built iPad page.

Run with one uvicorn worker only: the camera can be opened once (see __main__.py).
"""

from __future__ import annotations

import errno
import json
import logging
import threading
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime
from typing import Any, Literal

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import __version__
from .camera import Camera, FakeCamera, make_camera
from .cloud import CloudClient, Connectivity
from .cloud_sync import CloudSync, disk_free_mb
from .commands import CommandRelay
from .config import Settings
from .db import Database
from .email_address import mask_email
from .ids import is_uuid
from .imaging import Framer
from .light import PhotoLight
from .preview import BOUNDARY, FramePump, mjpeg_part
from .retention import Retention
from .shoot import FlowError, ShootFlow
from .status import (
    RECENT_WINDOW_S,
    TOKEN_REJECTED,
    banner,
    check_lan,
    photo_item,
    render_status_page,
)
from .storage import PhotoFiles
from .systemd import Watchdog, notify, watchdog_interval_s
from .uploader import Uploader

log = logging.getLogger(__name__)

MAINTENANCE_S = 30.0
RETENTION_EVERY_S = 300.0
#: The watchdog is fed while the camera pump keeps looping (frames, or retries of a missing
#: camera). Only a pump stuck inside the camera driver stops it.
PUMP_STUCK_S = 20.0
#: Folders this young may be mid-write, before their queue row exists.
ORPHAN_MIN_AGE_S = 60.0
DISK_FULL = "The booth's disk is full — tell the tech team."
FAKE_CAMERA = "Fake camera in use: set CAMERA=picamera2 and check Picamera2 is installed."


class Station:
    """Everything the process owns, wired together."""

    def __init__(
        self,
        settings: Settings,
        camera: Camera | None = None,
        http: httpx.Client | None = None,
        light: PhotoLight | None = None,
    ) -> None:
        self.settings = settings
        self.files = PhotoFiles(settings.photos_dir)
        self.files.ensure_root()
        self.db = Database(settings.db_path)
        self.camera = camera or make_camera(settings)
        self.light = light or PhotoLight(
            settings.flash_gpio, settings.data_dir / "flash-off", settings.flash_max_on_s
        )
        self.pump = FramePump(self.camera, settings.preview_quality, settings.camera_reopen_s)
        self.framer = Framer(settings.frame_path, settings.frame_version)
        self.connectivity = Connectivity(settings.offline_after_s)
        self.http = http or httpx.Client(follow_redirects=False)
        self.cloud = CloudClient(
            self.http,
            settings.cloud_base_url,
            settings.device_token,
            self.connectivity,
            settings.cloud_timeout_s,
        )
        self.uploader = Uploader(
            self.db, self.files, self.cloud, settings.backoff_base_s, settings.backoff_cap_s
        )
        self.flow = ShootFlow(
            settings,
            self.camera,
            self.framer,
            self.db,
            self.files,
            on_queued=self.uploader.wake,
            camera_ok=self.camera_ok,
            light=self.light,
        )
        self.relay = CommandRelay(self.db, self.cloud, settings.command_timeout_s)
        self.retention = Retention(
            self.db,
            self.files,
            settings.retention_hours,
            settings.close_of_day,
            settings.timezone,
            settings.unconfirmed_retention_hours,
        )
        self.sync = CloudSync(
            self.db,
            self.files,
            self.cloud,
            settings.data_dir,
            camera_ok=self.camera_ok,
            last_error=lambda: self.uploader.last_error,
            on_command=self.on_device_command,
            heartbeat_interval_s=settings.heartbeat_interval_s,
            status_interval_s=settings.status_interval_s,
        )
        self.watchdog: Watchdog | None = None
        self._stop = threading.Event()
        self._background = False

    def camera_ok(self) -> bool:
        return self.pump.frames_flowing(self.settings.frame_stale_s)

    def fake_camera_problem(self) -> str | None:
        """A fake camera outside dev mode means guests would get a test pattern: CAMERA=auto
        fell back because Picamera2 could not be imported, or CAMERA=fake was left set."""
        if isinstance(self.camera, FakeCamera) and not self.settings.dev_mode:
            return FAKE_CAMERA
        return None

    def on_device_command(self, kind: str, message: str | None) -> None:
        if kind == "reload":
            self.flow.request_reload()
        elif kind == "pause":
            self.flow.set_paused(True, message)
        elif kind == "resume":
            self.flow.set_paused(False)

    def start(self, background: bool = True) -> None:
        report = self.db.reconcile(self.files)
        log.info(
            "Reconcile: %d uploads resumed, %d files missing, %d orphan folders removed",
            report.reset_uploading,
            len(report.missing_files),
            len(report.orphan_dirs),
        )
        # The pump opens the camera, and keeps retrying if it is missing. The station starts
        # either way, so queued photos still upload and the status pages still work.
        self.pump.start()
        self._background = background
        if background:
            self.uploader.start()
            self.sync.start()
            threading.Thread(target=self._maintenance, name="maintenance", daemon=True).start()
            interval = watchdog_interval_s()
            if interval:
                self.watchdog = Watchdog(lambda: self.pump.alive(PUMP_STUCK_S), interval)
                self.watchdog.start()
        notify("READY=1")
        notify("STATUS=Running")

    def stop(self) -> None:
        notify("STOPPING=1")
        self._stop.set()
        if self.watchdog:
            self.watchdog.stop()
        if self._background:
            self.uploader.stop()
            self.sync.stop()
        self.light.close()
        self.pump.stop()
        self.db.close()

    def maintenance_once(self, retention: bool = True) -> None:
        self.flow.expire()
        self.flow.remove_orphans(ORPHAN_MIN_AGE_S)
        if retention:
            self.retention.run_once()

    def _maintenance(self) -> None:
        last_retention = float("-inf")
        while True:
            try:
                due = time.monotonic() - last_retention >= RETENTION_EVERY_S
                if due:
                    last_retention = time.monotonic()
                self.maintenance_once(retention=due)
            except Exception:
                log.exception("Maintenance failed")
            if self._stop.wait(MAINTENANCE_S):
                return


# --- Request bodies ------------------------------------------------------------------------


class StartBody(BaseModel):
    #: Is anyone in the photo under 18? The details are always an adult's: the guest's, or the
    #: responsible adult's.
    minorInPhoto: bool = False
    #: Sent only after the docent confirmed deleting the current guest's photo.
    discardCurrent: bool = False


class FlashBody(BaseModel):
    on: bool


class EmailBody(BaseModel):
    email: str


class FinishBody(BaseModel):
    email: str
    #: The guest confirmed the large read-back of their address.
    emailConfirmed: bool
    consent: bool


def create_app(
    settings: Settings | None = None,
    station: Station | None = None,
    background: bool = True,
) -> FastAPI:
    settings = settings or (station.settings if station else Settings())
    st = station or Station(settings)

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        st.start(background=background)
        try:
            yield
        finally:
            st.stop()

    app = FastAPI(title="Photo station", version=__version__, lifespan=lifespan)
    app.state.station = st

    @app.exception_handler(FlowError)
    async def flow_error(_: Request, exc: FlowError) -> JSONResponse:
        return JSONResponse({"error": str(exc)}, status_code=exc.status)

    @app.exception_handler(OSError)
    async def os_error(_: Request, exc: OSError) -> JSONResponse:
        """A full SD card (or another disk error) is shown to the docent, not a bare 500."""
        log.error("Disk error: %s", exc)
        if exc.errno == errno.ENOSPC:
            return JSONResponse({"error": DISK_FULL}, status_code=507)
        return JSONResponse(
            {
                "error": f"The booth couldn't save the photo ({exc.strerror or exc}). "
                "Tell the tech team."
            },
            status_code=500,
        )

    def check_id(photo_id: str) -> str:
        if not is_uuid(photo_id):
            raise FlowError("Not a photo id.", 404)
        return photo_id.lower()

    # --- iPad: shoot flow --------------------------------------------------------------------

    @app.get("/api/config")
    def config() -> dict[str, Any]:
        return {
            "consentText": settings.consent_text,
            "consentVersion": settings.consent_version,
            "countdownFrom": settings.countdown_from,
            "streamMaxS": settings.stream_max_s,
            "version": __version__,
        }

    @app.get("/api/state")
    def state() -> dict[str, Any]:
        return st.flow.snapshot()

    @app.get("/api/events")
    async def events(request: Request) -> StreamingResponse:
        """Server-sent events: the full state on connect and on every change. The stream ends
        after `stream_max_s` and EventSource reconnects, so no connection lives for ever."""

        async def stream() -> AsyncIterator[bytes]:
            seen = -1
            deadline = time.monotonic() + settings.stream_max_s
            last_sent = time.monotonic()
            yield b"retry: 1000\n\n"
            while time.monotonic() < deadline and not await request.is_disconnected():
                if st.flow.events.seq != seen:
                    snap = st.flow.snapshot()
                    seen = snap["seq"]
                    last_sent = time.monotonic()
                    yield f"event: state\ndata: {json.dumps(snap)}\n\n".encode()
                    continue
                # No thread is held while waiting; wake at least every second to notice a
                # closed connection or the deadline.
                await st.flow.events.wait_async(seen, 1.0)
                if time.monotonic() - last_sent >= 15.0:
                    last_sent = time.monotonic()
                    yield b": keep-alive\n\n"

        return StreamingResponse(
            stream(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
        )

    @app.post("/api/sessions")
    def start_session(body: StartBody) -> dict[str, Any]:
        return st.flow.start(body.minorInPhoto, body.discardCurrent)

    @app.post("/api/sessions/{session_id}/shoot", status_code=202)
    def shoot(session_id: str) -> dict[str, Any]:
        st.flow.shoot(session_id)
        return st.flow.snapshot()

    @app.post("/api/flash")
    def flash(body: FlashBody) -> dict[str, Any]:
        st.flow.set_flash(body.on)
        return st.flow.snapshot()

    @app.post("/api/sessions/{session_id}/retake")
    def retake(session_id: str) -> dict[str, Any]:
        st.flow.retake(session_id)
        return st.flow.snapshot()

    @app.post("/api/sessions/{session_id}/use")
    def use(session_id: str) -> dict[str, Any]:
        return st.flow.use(session_id)

    @app.post("/api/sessions/{session_id}/discard")
    def discard(session_id: str) -> dict[str, Any]:
        st.flow.discard(session_id)
        return st.flow.snapshot()

    @app.post("/api/email/check")
    def email_check(body: EmailBody) -> dict[str, Any]:
        result = st.flow.check_email(body.email)
        return {
            "email": result.email,
            "masked": mask_email(result.email),
            "suggestion": result.suggestion,
        }

    @app.post("/api/photos/{photo_id}/finish")
    def finish(photo_id: str, body: FinishBody) -> dict[str, Any]:
        photo_id = check_id(photo_id)
        return st.flow.finish(photo_id, body.email, body.emailConfirmed, body.consent)

    @app.get("/api/photos/{photo_id}/web.jpg")
    def take_jpeg(photo_id: str) -> Response:
        photo_id = check_id(photo_id)
        data = st.flow.take_jpeg(photo_id)
        if data is None:
            raise FlowError("Not the current guest's photo.", 404)
        return Response(data, media_type="image/jpeg", headers={"Cache-Control": "no-store"})

    # --- iPad: status tab --------------------------------------------------------------------

    @app.get("/api/photos/recent")
    def recent() -> dict[str, Any]:
        rows = st.db.recent(time.time() - RECENT_WINDOW_S)
        waiting, oldest = st.db.queue_stats()
        online = st.connectivity.online()
        attention = st.db.attention_count()
        token_rejected = st.connectivity.token_rejected()
        return {
            "online": online,
            "tokenRejected": token_rejected,
            "waiting": waiting,
            "oldestPendingAgeS": oldest,
            "attention": attention,
            "banner": banner(online, waiting, attention, token_rejected),
            "photos": [photo_item(r) for r in rows],
        }

    @app.post("/api/photos/{photo_id}/fix-email")
    def fix_email(photo_id: str, body: EmailBody) -> dict[str, Any]:
        photo_id = check_id(photo_id)
        checked = st.flow.check_email(body.email)
        result = st.relay.fix_email(photo_id, checked.email)
        st.uploader.wake()
        return result

    @app.post("/api/photos/{photo_id}/resend")
    def resend(photo_id: str) -> dict[str, Any]:
        photo_id = check_id(photo_id)
        return st.relay.resend(photo_id)

    @app.post("/api/photos/{photo_id}/retry")
    def retry(photo_id: str) -> dict[str, Any]:
        """Requeues a photo marked "Needs attention" that the cloud never confirmed."""
        photo_id = check_id(photo_id)
        if not st.files.web(photo_id).is_file():
            raise FlowError("The photo file is gone from the booth, so it can't be sent.", 409)
        if not st.db.requeue_attention(photo_id):
            raise FlowError("This photo can't be retried.", 409)
        st.uploader.wake()
        return {"photoId": photo_id, "state": "saved"}

    # --- Camera settings (the Status tab's lock and unlock) ------------------------------------

    def camera_settings() -> dict[str, Any]:
        return {
            "locked": st.camera.calibrated,
            "open": st.pump.camera_open,
            "flash": st.light.enabled,
        }

    @app.get("/api/camera")
    def camera_get() -> dict[str, Any]:
        return camera_settings()

    @app.post("/api/camera/{action}")
    def camera_set(action: Literal["lock", "unlock"]) -> dict[str, Any]:
        """Lock freezes focus, exposure and white balance at what the camera sees now (do it with
        someone in the chair under the booth lights). Unlock goes back to automatic."""
        if not st.pump.camera_open:
            raise FlowError("The camera isn't running, so its settings can't be changed.", 409)
        try:
            if action == "lock":
                # With Flash on, photos are taken under the photo light, so measure under it.
                if st.light.on():
                    time.sleep(settings.flash_settle_s)
                st.camera.lock_settings()
            else:
                st.camera.unlock_settings()
        except (RuntimeError, KeyError, OSError) as exc:
            raise FlowError(f"Couldn't {action} the camera settings: {exc}", 409) from exc
        finally:
            st.light.off()
        return camera_settings()

    # --- Live preview --------------------------------------------------------------------------

    @app.get("/stream.mjpg")
    async def stream_mjpg(request: Request) -> StreamingResponse:
        async def frames() -> AsyncIterator[bytes]:
            st.pump.add_viewer()
            deadline = time.monotonic() + settings.stream_max_s
            try:
                seq = st.pump.frames.seq
                while time.monotonic() < deadline and not await request.is_disconnected():
                    seq, jpeg = await st.pump.next_frame(seq, 1.0)
                    if jpeg is not None:
                        yield mjpeg_part(jpeg)
            finally:
                st.pump.remove_viewer()

        return StreamingResponse(
            frames(),
            media_type=f"multipart/x-mixed-replace; boundary={BOUNDARY}",
            headers={"Cache-Control": "no-store"},
        )

    @app.get("/snapshot.jpg")
    def snapshot() -> Response:
        jpeg = st.pump.snapshot()
        if jpeg is None:
            return JSONResponse({"error": "No camera frame"}, status_code=503)
        return Response(jpeg, media_type="image/jpeg", headers={"Cache-Control": "no-store"})

    # --- Health and booth status ---------------------------------------------------------------

    def health_body() -> dict[str, Any]:
        waiting, oldest = st.db.queue_stats()
        fake = st.fake_camera_problem()
        return {
            "ok": st.camera_ok() and fake is None,
            "version": __version__,
            "problems": [fake] if fake else [],
            "camera": {
                **st.camera.info(),
                "fake": isinstance(st.camera, FakeCamera),
                "open": st.pump.camera_open,
                "framesFlowing": st.camera_ok(),
                "error": st.pump.camera_error,
                "viewers": st.pump.viewers,
            },
            "light": st.light.info(),
            "cloud": {
                "online": st.connectivity.online(),
                "tokenRejected": st.connectivity.token_rejected(),
                "lastError": st.connectivity.last_error,
            },
            "queue": {
                "waiting": waiting,
                "oldestPendingAgeS": oldest,
                "attention": st.db.attention_count(),
                "lastError": st.uploader.last_error,
            },
            "diskFreeMb": disk_free_mb(settings.data_dir),
        }

    @app.get("/health")
    def health() -> JSONResponse:
        body = health_body()
        return JSONResponse(body, status_code=200 if body["ok"] else 503)

    @app.get("/status", response_class=HTMLResponse)
    async def booth_status() -> HTMLResponse:
        h = health_body()
        cam = h["camera"]
        q = h["queue"]
        cloud = h["cloud"]
        if cloud["tokenRejected"]:
            cloud_ok, cloud_detail = False, TOKEN_REJECTED
        elif cloud["online"]:
            cloud_ok, cloud_detail = True, "reachable"
        else:
            cloud_ok, cloud_detail = False, cloud["lastError"] or "no contact"
        rows: list[tuple[str, bool, str]] = [(problem, False, "") for problem in h["problems"]]
        rows += [
            (
                "Photo camera",
                cam["framesFlowing"],
                ("frames OK" if cam["framesFlowing"] else cam["error"] or "no frames")
                + ("" if cam["calibrated"] else ", NOT calibrated"),
            ),
            (
                "Photo uploads",
                q["attention"] == 0 and (q["oldestPendingAgeS"] or 0) < 900,
                f"{q['waiting']} waiting, {q['attention']} need attention",
            ),
            ("Internet (cloud)", cloud_ok, cloud_detail),
        ]
        free = h["diskFreeMb"]
        rows.append(
            (
                "Photo disk",
                free is None or free > 3000,
                "?" if free is None else f"{free:.0f} MB free",
            )
        )
        for check in await check_lan(settings.lan_check_list(), settings.lan_check_timeout_s):
            rows.append((check.name, check.ok, check.detail))
        return HTMLResponse(
            render_status_page(rows, datetime.now().strftime("%H:%M:%S")),
            headers={"Cache-Control": "no-store"},
        )

    # --- The built iPad page -------------------------------------------------------------------

    if (settings.web_dist / "index.html").is_file():
        app.mount("/", StaticFiles(directory=settings.web_dist, html=True), name="web")
    else:

        @app.get("/", response_class=HTMLResponse)
        def no_web() -> str:
            return (
                "<h1>Photo station</h1><p>The iPad page is not built. Run "
                "<code>pnpm --filter @haier/photo-web build</code>. "
                '<a href="/status">Booth status</a></p>'
            )

    return app
