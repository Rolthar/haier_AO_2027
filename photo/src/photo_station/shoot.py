"""The shoot flow for the photo iPad, one guest at a time:

    age question → ready → countdown (on the Pi's clock) → capturing → review
        → retake (back to ready) or use → saving → details (email, read-back, consent) → sent

Photos go by email only (a download link; the photo is never attached), so an address is required,
and only an adult gives one: the guest, or the adult responsible for a child in the photo.
Every session is therefore an adult's.

State changes are pushed to the iPad over SSE as a full snapshot, so a reloaded page catches up.
Takes that are not used never touch the disk. "Use this one" writes the framed web copy
durably and inserts a held queue row; "Send" releases it to the uploader.
"""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from PIL import Image

from .camera import Camera
from .config import Settings
from .db import Database, NewPhoto
from .email_address import EmailOk, parse_email
from .ids import new_link_token, new_uuid
from .imaging import EncodedPhoto, Framer, encode_jpeg
from .light import PhotoLight
from .models import iso, utcnow
from .signals import Signal
from .storage import PhotoFiles

log = logging.getLogger(__name__)


class FlowError(Exception):
    """A request that does not fit the current state. Shown to the docent."""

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


#: Phases in which a guest's photo would be lost by starting a new session.
IN_PROGRESS = ("countdown", "capturing", "review", "saving", "details")


@dataclass
class Session:
    id: str
    minor_in_photo: bool
    phase: str = "ready"
    count: int | None = None
    error: str | None = None
    take: Take | None = None
    touched_at: float = field(default_factory=time.monotonic)


class ShootFlow:
    def __init__(
        self,
        settings: Settings,
        camera: Camera,
        framer: Framer,
        db: Database,
        files: PhotoFiles,
        on_queued: Callable[[], None] | None = None,
        camera_ok: Callable[[], bool] | None = None,
        light: PhotoLight | None = None,
    ) -> None:
        self.settings = settings
        self.camera = camera
        self.framer = framer
        self.db = db
        self.files = files
        self.on_queued = on_queued or (lambda: None)
        self.camera_ok = camera_ok or (lambda: True)
        self.light = light
        self.events = Signal()
        self._lock = threading.RLock()
        #: Guards photo files against a concurrent discard. Never held while taking `_lock`.
        self._files_lock = threading.Lock()
        self.session: Session | None = None
        self.paused_message: str | None = None
        self.paused = False
        self.reload_seq = 0

    # --- Snapshot ----------------------------------------------------------------------------

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            s = self.session
            session: dict[str, Any] | None = None
            if s is not None:
                take = s.take
                session = {
                    "id": s.id,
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
                }
            return {
                "seq": self.events.seq,
                "paused": self.paused,
                "pausedMessage": self.paused_message,
                "reloadSeq": self.reload_seq,
                "flash": self.light.enabled if self.light else False,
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

    def set_flash(self, on: bool) -> None:
        """The docent's Flash toggle. It applies from the next photo."""
        if self.light is not None:
            self.light.set_enabled(on)
        with self._lock:
            self.events.bump()

    def request_reload(self) -> None:
        with self._lock:
            self.reload_seq += 1
            self.events.bump()

    # --- Flow --------------------------------------------------------------------------------

    def start(self, minor_in_photo: bool, discard_current: bool = False) -> dict[str, Any]:
        """Starts a new guest. Refused while another guest's photo is in progress, unless the
        iPad confirmed discarding it (`discard_current`)."""
        with self._lock:
            if self.paused:
                raise FlowError(self.paused_message or "The photo booth is paused.", 503)
            s = self.session
            if s is not None and s.phase in IN_PROGRESS and not discard_current:
                raise FlowError(
                    "Another guest's photo is in progress. Finish it, or confirm to delete it.",
                    409,
                )
            self._drop_session()
            self.session = Session(id=new_uuid(), minor_in_photo=minor_in_photo)
            self._changed()
            return self.snapshot()

    def shoot(self, session_id: str) -> None:
        if not self.camera_ok():
            raise FlowError("The camera isn't working. Check the booth status page.", 503)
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
        try:
            self._countdown_and_capture(s)
        finally:
            # Whatever happened (photo taken, capture failed, guest cancelled): light off.
            if self.light is not None:
                self.light.off()

    def _countdown_and_capture(self, s: Session) -> None:
        """Runs on the Pi's monotonic clock, so Wi-Fi jitter can't move the shot."""
        step = self.settings.countdown_step_s
        start = time.monotonic()
        for i, count in enumerate(range(self.settings.countdown_from, 0, -1)):
            with self._lock:
                if self.session is not s:
                    return
                s.count = count
                self._changed()
            # ponytail: the light comes on at a countdown tick, so the lead is rounded up to a
            # whole step. Use a timer if a finer lead is ever needed.
            if self.light is not None and count * step <= self.settings.flash_lead_s + 1e-9:
                self.light.on()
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
        """Saves the framed web copy durably and queues it as held, waiting for the address.

        The phase becomes "saving" under the flow lock, then the fsyncs run without it, so the
        SSE stream and the status tab are never blocked by the SD card."""
        with self._lock:
            s = self._require(session_id, "review")
            take = s.take
            assert take is not None
            s.phase = "saving"
            original, take.original = take.original, None
            self._changed()
        try:
            with self._files_lock:
                self.files.write_web(take.photo_id, take.web.jpeg)
                self.db.insert_held(
                    NewPhoto(
                        id=take.photo_id,
                        link_token=take.link_token,
                        captured_at=iso(take.captured_at),
                        minor_in_photo=s.minor_in_photo,
                        frame_version=self.framer.version,
                        sha256=take.web.sha256,
                        bytes=take.web.bytes,
                    )
                )
        except BaseException:
            # Disk full or another write error: leave nothing half-written behind. The error
            # handler in app.py tells the docent.
            with self._files_lock:
                if self.db.get(take.photo_id) is None:
                    self.files.delete_all(take.photo_id)
            with self._lock:
                if self.session is s:
                    s.phase, take.original = "review", original
                    self._changed()
            raise
        with self._lock:
            still_ours = self.session is s
            if still_ours:
                s.phase = "details"
                self._changed()
        if not still_ours:
            # The session was discarded while the file was being written.
            self._delete_held(take.photo_id)
            raise FlowError("This guest's session has ended. Start again.", 404)
        if original is not None:
            threading.Thread(
                target=self._save_original,
                args=(take.photo_id, original),
                name="save-original",
                daemon=True,
            ).start()
        return self.snapshot()

    def _save_original(self, photo_id: str, image: Image.Image) -> None:
        """The full-resolution original stays on the Pi only, until close of day. The check and
        the write happen under the files lock, so a discard can't leave an orphan behind."""
        try:
            data = encode_jpeg(image, self.settings.original_quality)
            with self._files_lock:
                row = self.db.get(photo_id)
                if row is not None and row["purged_at"] is None:
                    self.files.write_original(photo_id, data)
        except Exception:
            log.exception("Could not save the original of %s", photo_id)

    def check_email(self, text: str) -> EmailOk:
        result = parse_email(text)
        if not result.ok:
            raise FlowError(
                {
                    "empty": "Type an email address.",
                    "invalid": "That doesn't look like an email address.",
                    "too_long": "That email address is too long.",
                }[result.reason],
                422,
            )
        return result

    def finish(self, photo_id: str, email: str, confirmed: bool, consent: bool) -> dict[str, Any]:
        """Send: the address is required, must have been read back and confirmed, and the
        consent box ticked."""
        row = self.db.get(photo_id)
        if row is None or row["state"] != "held":
            raise FlowError("This photo is already sent or was deleted.", 409)
        result = self.check_email(email)
        if not confirmed:
            raise FlowError("Read the address back to the guest and confirm it first.", 422)
        if not consent:
            raise FlowError("Tick the consent box first.", 422)
        if not self.db.release(photo_id, result.email, self.settings.consent_version):
            raise FlowError("This photo is already sent.", 409)
        self.on_queued()
        with self._lock:
            s = self.session
            if s is not None and s.take is not None and s.take.photo_id == photo_id:
                # The guest is done: nothing about them stays in memory or on the iPad.
                self.session = None
                self._changed()
        return {"photoId": photo_id}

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
        with self._files_lock:
            row = self.db.get(photo_id)
            if row is not None and row["state"] == "held":
                self.db.delete_row(photo_id)
                self.files.delete_all(photo_id)
                log.info("Deleted unfinished photo %s", photo_id)

    def expire(self, now_wall: float | None = None) -> None:
        """Drops a stalled session, and photos used but never finished within the timeout."""
        with self._lock:
            s = self.session
            if (
                s is not None
                and s.phase not in ("countdown", "capturing", "saving", "details")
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

    def remove_orphans(self, min_age_s: float = 60.0) -> list[str]:
        """Periodic clean-up of photo folders with no queue row."""
        with self._files_lock:
            return self.files.remove_orphans(self.db.known_ids(), min_age_s)

    def take_jpeg(self, photo_id: str) -> bytes | None:
        """The framed web copy of the current guest's photo, for the review screen."""
        with self._lock:
            s = self.session
            if s is None or s.take is None or s.take.photo_id != photo_id:
                return None
            return s.take.web.jpeg
