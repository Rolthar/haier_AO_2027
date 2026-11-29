"""The FastAPI app: the iPad API, live preview, QR codes, status and the built iPad page.

Run with one uvicorn worker only: the camera can be opened once (see __main__.py).
"""

from __future__ import annotations

import asyncio
import json
import logging
import threading
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime
from typing import Any

import httpx
import phonenumbers
import qrcode
import qrcode.image.svg
from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import __version__
from .camera import Camera, make_camera
from .cloud import CloudClient, Connectivity
from .cloud_sync import CloudSync, disk_free_mb
from .commands import CommandRelay
from .config import Settings
from .db import Database
from .ids import is_link_token, is_uuid
from .imaging import Framer
from .preview import BOUNDARY, FramePump, mjpeg_part
from .retention import Retention
from .shoot import FlowError, ShootFlow
from .status import (
    RECENT_WINDOW_S,
    banner,
    check_lan,
    photo_item,
    render_status_page,
)
from .storage import PhotoFiles
from .systemd import Watchdog, notify, watchdog_interval_s
from .uploader import Uploader

log = logging.getLogger(__name__)

COUNTRIES = ["AU", "NZ", "GB", "US", "CA", "IE", "IN", "CN", "JP", "SG", "FR", "DE", "IT", "ES"]
MAINTENANCE_S = 30.0
RETENTION_EVERY_S = 300.0


class Station:
    """Everything the process owns, wired together."""

    def __init__(
        self, settings: Settings, camera: Camera | None = None, http: httpx.Client | None = None
    ) -> None:
        self.settings = settings
        self.files = PhotoFiles(settings.photos_dir)
        self.files.ensure_root()
        self.db = Database(settings.db_path)
        self.camera = camera or make_camera(settings)
        self.pump = FramePump(self.camera, settings.preview_quality)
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
            settings, self.camera, self.framer, self.db, self.files, on_queued=self.uploader.wake
        )
        self.relay = CommandRelay(self.db, self.cloud, settings.command_timeout_s)
        self.retention = Retention(
            self.db,
            self.files,
            settings.retention_hours,
            settings.close_of_day,
            settings.timezone,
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
        self.camera.start()
        self.pump.start()
        self._background = background
        if background:
            self.uploader.start()
            self.sync.start()
            threading.Thread(target=self._maintenance, name="maintenance", daemon=True).start()
            interval = watchdog_interval_s()
            if interval:
                self.watchdog = Watchdog(self.camera_ok, interval)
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
        self.pump.stop()
        self.camera.stop()
        self.db.close()

    def _maintenance(self) -> None:
        last_retention = float("-inf")
        while True:
            try:
                self.flow.expire()
                if time.monotonic() - last_retention >= RETENTION_EVERY_S:
                    last_retention = time.monotonic()
                    self.retention.run_once()
            except Exception:
                log.exception("Maintenance failed")
            if self._stop.wait(MAINTENANCE_S):
                return


# --- Request bodies ------------------------------------------------------------------------


class StartBody(BaseModel):
    adult: bool
    minorInPhoto: bool = False


class PhoneBody(BaseModel):
    number: str
    country: str | None = None


class FinishBody(BaseModel):
    consent: bool
    phone: str | None = None
    country: str | None = None


def qr_svg(url: str) -> bytes:
    qr = qrcode.QRCode(
        error_correction=qrcode.constants.ERROR_CORRECT_M,
        box_size=10,
        border=4,
        image_factory=qrcode.image.svg.SvgPathImage,
    )
    qr.add_data(url)
    qr.make(fit=True)
    return qr.make_image().to_string()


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
            "defaultCountry": settings.default_country,
            "countries": [
                {"code": c, "dial": f"+{phonenumbers.country_code_for_region(c)}"}
                for c in COUNTRIES
            ],
            "countdownFrom": settings.countdown_from,
            "version": __version__,
        }

    @app.get("/api/state")
    def state() -> dict[str, Any]:
        return st.flow.snapshot()

    @app.get("/api/events")
    async def events(request: Request) -> StreamingResponse:
        """Server-sent events: the full state on connect and on every change."""

        async def stream() -> AsyncIterator[bytes]:
            seen = -1
            idle_s = 0.0
            yield b"retry: 1000\n\n"
            while not await request.is_disconnected():
                if st.flow.events.seq != seen:
                    snap = st.flow.snapshot()
                    seen = snap["seq"]
                    idle_s = 0.0
                    yield f"event: state\ndata: {json.dumps(snap)}\n\n".encode()
                    continue
                # Short waits, so a closed connection or shutdown is noticed within a second.
                if await asyncio.to_thread(st.flow.events.wait, seen, 1.0) == seen:
                    idle_s += 1.0
                    if idle_s >= 15.0:
                        idle_s = 0.0
                        yield b": keep-alive\n\n"

        return StreamingResponse(
            stream(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
        )

    @app.post("/api/sessions")
    def start_session(body: StartBody) -> dict[str, Any]:
        return st.flow.start(body.adult, body.minorInPhoto)

    @app.post("/api/sessions/{session_id}/shoot", status_code=202)
    def shoot(session_id: str) -> dict[str, Any]:
        st.flow.shoot(session_id)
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

    @app.post("/api/phone/check")
    def phone_check(body: PhoneBody) -> dict[str, Any]:
        result = st.flow.check_phone(body.number, body.country)
        return {"e164": result.e164, "formatted": result.formatted, "country": result.country}

    @app.post("/api/photos/{photo_id}/finish")
    def finish(photo_id: str, body: FinishBody) -> dict[str, Any]:
        photo_id = check_id(photo_id)
        return st.flow.finish(photo_id, body.phone, body.country, body.consent)

    @app.get("/api/photos/{photo_id}/web.jpg")
    def take_jpeg(photo_id: str) -> Response:
        photo_id = check_id(photo_id)
        data = st.flow.take_jpeg(photo_id)
        if data is None:
            raise FlowError("Not the current guest's photo.", 404)
        return Response(data, media_type="image/jpeg", headers={"Cache-Control": "no-store"})

    @app.get("/api/qr/{token}.svg")
    def qr(token: str) -> Response:
        if not is_link_token(token) or not st.db.token_known(token):
            raise FlowError("Unknown link.", 404)
        url = f"{settings.public_photo_base_url}/p/{token}"
        return Response(
            qr_svg(url), media_type="image/svg+xml", headers={"Cache-Control": "no-store"}
        )

    # --- iPad: status tab --------------------------------------------------------------------

    @app.get("/api/photos/recent")
    def recent() -> dict[str, Any]:
        rows = st.db.recent(time.time() - RECENT_WINDOW_S)
        waiting, oldest = st.db.queue_stats()
        online = st.connectivity.online()
        attention = st.db.attention_count()
        return {
            "online": online,
            "waiting": waiting,
            "oldestPendingAgeS": oldest,
            "attention": attention,
            "banner": banner(online, waiting, attention),
            "photos": [photo_item(r) for r in rows],
        }

    @app.post("/api/photos/{photo_id}/fix-number")
    def fix_number(photo_id: str, body: PhoneBody) -> dict[str, Any]:
        photo_id = check_id(photo_id)
        phone = st.flow.check_phone(body.number, body.country)
        result = st.relay.fix_number(photo_id, phone.e164)
        st.uploader.wake()
        return result

    @app.post("/api/photos/{photo_id}/resend")
    def resend(photo_id: str) -> dict[str, Any]:
        photo_id = check_id(photo_id)
        return st.relay.resend(photo_id)

    # --- Live preview --------------------------------------------------------------------------

    @app.get("/stream.mjpg")
    async def stream_mjpg(request: Request) -> StreamingResponse:
        async def frames() -> AsyncIterator[bytes]:
            st.pump.add_viewer()
            try:
                seq = 0
                while not await request.is_disconnected():
                    seq, jpeg = await asyncio.to_thread(st.pump.wait_next, seq, 1.0)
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
        return {
            "ok": st.camera_ok(),
            "version": __version__,
            "camera": {
                **st.camera.info(),
                "framesFlowing": st.camera_ok(),
                "error": st.pump.camera_error,
                "viewers": st.pump.viewers,
            },
            "cloud": {
                "online": st.connectivity.online(),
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
        rows: list[tuple[str, bool, str]] = [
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
            (
                "Internet (cloud)",
                h["cloud"]["online"],
                "reachable" if h["cloud"]["online"] else h["cloud"]["lastError"] or "no contact",
            ),
        ]
        free = h["diskFreeMb"]
        rows.append(
            ("Photo disk", free is None or free > 3000, f"{free:.0f} MB free" if free else "?")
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
