"""The shoot flow for the photo iPad, one guest at a time:

    age question → ready → countdown (on the Pi's clock) → capturing → review
        → retake (back to ready) or use → details (QR, optional number, consent) → done

State changes are pushed to the iPad over SSE as a full snapshot, so a reloaded page catches up.
Takes that are not used never touch the disk. "Use this one" writes the framed web copy
durably and inserts a held queue row; "Done" releases it to the uploader.
"""

from __future__ import annotations

import logging
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from PIL import Image

from .camera import Camera
from .config import Settings
from .db import Database, NewPhoto
from .ids import new_link_token, new_uuid
from .imaging import EncodedPhoto, Framer, encode_jpeg
from .models import iso, utcnow
from .phone import PhoneOk, parse_phone
from .storage import PhotoFiles

log = logging.getLogger(__name__)


class FlowError(Exception):
    """A request that does not fit the current state. Shown to the ambassador."""

    def __init__(self, message: str, status: int = 409) -> None:
        super().__init__(message)
        self.status = status


@dataclass
class Take:
    photo_id: str
    link_token: str
    captured_at: datetime
    original: Image.Image | None
    web: EncodedPhoto


@dataclass
class Session:
    id: str
    adult: bool
    minor_in_photo: bool
    phase: str = "ready"
    count: int | None = None
    error: str | None = None
    take: Take | None = None
    touched_at: float = field(default_factory=time.monotonic)


class Broadcaster:
    """A sequence number and a condition, so SSE handlers can wait for the next change."""

    def __init__(self) -> None:
        self._cond = threading.Condition()
        self.seq = 0

    def bump(self) -> None:
        with self._cond:
            self.seq += 1
            self._cond.notify_all()

    def wait(self, after: int, timeout: float) -> int:
        with self._cond:
            self._cond.wait_for(lambda: self.seq > after, timeout)
            return self.seq


class ShootFlow:
    def __init__(
        self,
        settings: Settings,
        camera: Camera,
        framer: Framer,
        db: Database,
        files: PhotoFiles,
        on_queued: Any = None,
    ) -> None:
        self.settings = settings
        self.camera = camera
        self.framer = framer
        self.db = db
        self.files = files
        self.on_queued = on_queued or (lambda: None)
        self.events = Broadcaster()
        self._lock = threading.RLock()
        self.session: Session | None = None
        self.paused_message: str | None = None
        self.paused = False
        self.reload_seq = 0

    # --- Snapshot ----------------------------------------------------------------------------

    def qr_url(self, token: str) -> str:
        return f"/api/qr/{token}.svg"

    def download_url(self, token: str) -> str:
        return f"{self.settings.public_photo_base_url}/p/{token}"

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            s = self.session
            session: dict[str, Any] | None = None
            if s is not None:
                take = s.take
                session = {
                    "id": s.id,
                    "adult": s.adult,
                    "minorInPhoto": s.minor_in_photo,
                    "phase": s.phase,
                    "count": s.count,
                    "error": s.error,
                    "take": None
                    if take is None
                    else {
                        "photoId": take.photo_id,
                        "previewUrl": f"/api/photos/{take.photo_id}/web.jpg",
                        "width": take.web.width,
                        "height": take.web.height,
                    },
                    "link": None
                    if take is None or s.phase != "details"
                    else {
                        "linkToken": take.link_token,
                        "qrUrl": self.qr_url(take.link_token),
                        "downloadUrl": self.download_url(take.link_token),
                    },
                }
            return {
                "seq": self.events.seq,
                "paused": self.paused,
                "pausedMessage": self.paused_message,
                "reloadSeq": self.reload_seq,
                "session": session,
            }

    def _changed(self) -> None:
        if self.session is not None:
            self.session.touched_at = time.monotonic()
        self.events.bump()

    def _require(self, session_id: str, *phases: str) -> Session:
        s = self.session
        if s is None or s.id != session_id:
            raise FlowError("This guest's session has ended. Start again.", 404)
        if phases and s.phase not in phases:
            raise FlowError(f"Can't do that now (the photo is at '{s.phase}').")
        return s

    # --- Device commands from the heartbeat --------------------------------------------------

    def set_paused(self, paused: bool, message: str | None = None) -> None:
        with self._lock:
            self.paused = paused
            self.paused_message = message if paused else None
            self.events.bump()

    def request_reload(self) -> None:
        with self._lock:
            self.reload_seq += 1
            self.events.bump()

    # --- Flow --------------------------------------------------------------------------------

    def start(self, adult: bool, minor_in_photo: bool) -> dict[str, Any]:
        """Starts a new guest. Anything left from the previous guest is dropped."""
        with self._lock:
            if self.paused:
                raise FlowError(self.paused_message or "The photo booth is paused.", 503)
            self._drop_session()
            self.session = Session(
                id=new_uuid(),
                adult=adult,
                # A guest under 18 is in their own photo.
                minor_in_photo=minor_in_photo or not adult,
            )
            self._changed()
            return self.snapshot()

    def shoot(self, session_id: str) -> None:
        with self._lock:
            s = self._require(session_id, "ready", "error")
            s.phase, s.count, s.error, s.take = (
                "countdown",
                self.settings.countdown_from,
                None,
                None,
            )
            self._changed()
        threading.Thread(target=self._countdown, args=(s,), name="countdown", daemon=True).start()

    def _countdown(self, s: Session) -> None:
        """Runs on the Pi's monotonic clock, so Wi-Fi jitter can't move the shot."""
        step = self.settings.countdown_step_s
        start = time.monotonic()
        for i, count in enumerate(range(self.settings.countdown_from, 0, -1)):
            with self._lock:
                if self.session is not s:
                    return
                s.count = count
                self._changed()
            delay = start + (i + 1) * step - time.monotonic()
            if delay > 0:
                time.sleep(delay)
        with self._lock:
            if self.session is not s:
                return
            s.phase, s.count = "capturing", 0
            self._changed()
        try:
            captured_at = utcnow()
            still = self.camera.capture_still()
            web = self.framer.compose(still, self.settings.web_long_edge, self.settings.web_quality)
            take = Take(new_uuid(), new_link_token(), captured_at, still, web)
        except Exception as exc:
            log.exception("Capture failed")
            with self._lock:
                if self.session is s:
                    s.phase, s.count, s.error = "error", None, f"Capture failed: {exc}"
                    self._changed()
            return
        with self._lock:
            if self.session is not s:
                return
            s.phase, s.count, s.take = "review", None, take
            self._changed()

    def retake(self, session_id: str) -> None:
        with self._lock:
            s = self._require(session_id, "review")
            s.phase, s.take = "ready", None
            self._changed()

    def use(self, session_id: str) -> dict[str, Any]:
        """Saves the framed web copy durably and queues it as held. The QR code works from now."""
        with self._lock:
            s = self._require(session_id, "review")
            take = s.take
            assert take is not None
            self.files.write_web(take.photo_id, take.web.jpeg)
            self.db.insert_held(
                NewPhoto(
                    id=take.photo_id,
                    link_token=take.link_token,
                    captured_at=iso(take.captured_at),
                    adult_confirmed=s.adult,
                    minor_in_photo=s.minor_in_photo,
                    frame_version=self.framer.version,
                    sha256=take.web.sha256,
                    bytes=take.web.bytes,
                )
            )
            s.phase = "details"
            original, take.original = take.original, None
            self._changed()
        if original is not None:
            threading.Thread(
                target=self._save_original,
                args=(take.photo_id, original),
                name="save-original",
                daemon=True,
            ).start()
        return self.snapshot()

    def _save_original(self, photo_id: str, image: Image.Image) -> None:
        """The full-resolution original stays on the Pi only, until close of day."""
        try:
            data = encode_jpeg(image, self.settings.original_quality)
            if self.db.get(photo_id) is not None:
                self.files.write_original(photo_id, data)
        except Exception:
            log.exception("Could not save the original of %s", photo_id)

    def check_phone(self, number: str, country: str | None) -> PhoneOk:
        result = parse_phone(number, country or self.settings.default_country)
        if not result.ok:
            raise FlowError(
                {
                    "empty": "Type a mobile number.",
                    "invalid": "That doesn't look like a valid number.",
                    "not_mobile": "That isn't a mobile number.",
                }[result.reason],
                422,
            )
        return result

    def finish(
        self, photo_id: str, phone: str | None, country: str | None, consent: bool
    ) -> dict[str, Any]:
        """Done: the consent tick is required; a number is optional and adults only."""
        row = self.db.get(photo_id)
        if row is None or row["state"] != "held":
            raise FlowError("This photo is already finished or was discarded.", 409)
        if not consent:
            raise FlowError("Tick the consent box first.", 422)
        phone_e164: str | None = None
        if phone and phone.strip():
            if not row["adult_confirmed"]:
                raise FlowError("Only an adult can give a number. Use the QR code.", 422)
            phone_e164 = self.check_phone(phone, country).e164
        if not self.db.release(photo_id, phone_e164, self.settings.consent_version):
            raise FlowError("This photo is already finished.", 409)
        self.on_queued()
        with self._lock:
            s = self.session
            if s is not None and s.take is not None and s.take.photo_id == photo_id:
                # The guest is done: nothing about them stays in memory or on the iPad.
                self.session = None
                self._changed()
        return {"photoId": photo_id, "sms": phone_e164 is not None}

    def discard(self, session_id: str) -> None:
        """Ends the session. A photo that was used but never finished is deleted."""
        with self._lock:
            self._require(session_id)
            self._drop_session()
            self._changed()

    def _drop_session(self) -> None:
        s = self.session
        self.session = None
        if s is not None and s.take is not None and s.phase == "details":
            self._delete_held(s.take.photo_id)

    def _delete_held(self, photo_id: str) -> None:
        row = self.db.get(photo_id)
        if row is not None and row["state"] == "held":
            self.db.delete_row(photo_id)
            self.files.delete_all(photo_id)
            log.info("Discarded unfinished photo %s", photo_id)

    def expire(self, now_wall: float | None = None) -> None:
        """Drops a stalled session, and photos used but never finished within the timeout."""
        with self._lock:
            s = self.session
            if (
                s is not None
                and s.phase not in ("countdown", "capturing", "details")
                and time.monotonic() - s.touched_at > self.settings.session_idle_s
            ):
                self.session = None
                self._changed()
        now_wall = time.time() if now_wall is None else now_wall
        for photo_id in self.db.expired_held(now_wall - self.settings.held_timeout_s):
            with self._lock:
                s = self.session
                if s is not None and s.take is not None and s.take.photo_id == photo_id:
                    self.session = None
                    self._changed()
            self._delete_held(photo_id)

    def take_jpeg(self, photo_id: str) -> bytes | None:
        """The framed web copy of the current guest's photo, for the review screen."""
        with self._lock:
            s = self.session
            if s is None or s.take is None or s.take.photo_id != photo_id:
                return None
            return s.take.web.jpeg
