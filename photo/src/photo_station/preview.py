"""The camera pump: opens the camera (and keeps retrying if it is missing), reads low-res frames
all the time (proof the camera is alive), and JPEG-encodes them only while someone is watching
the MJPEG stream or wants a snapshot.

The station runs without a camera: uploads, status and the booth status page keep working, and
the pump retries opening the camera every `reopen_s`.
"""

from __future__ import annotations

import io
import logging
import threading
import time

from .camera import Camera
from .signals import Signal

log = logging.getLogger(__name__)

BOUNDARY = "frame"
SNAPSHOT_MAX_AGE_S = 0.5
#: Consecutive frame failures before the camera is closed and opened again.
REOPEN_AFTER_FAILURES = 10


class FramePump:
    def __init__(self, camera: Camera, quality: int = 70, reopen_s: float = 5.0) -> None:
        self.camera = camera
        self.quality = quality
        self.reopen_s = reopen_s
        self.frames = Signal()
        self._lock = threading.Lock()
        self._jpeg: bytes | None = None
        self._jpeg_at = 0.0
        self._viewers = 0
        self._snapshot_waiters = 0
        self.camera_open = False
        self.last_frame_at: float | None = None  # monotonic
        #: Updated on every pass of the loop, frame or handled failure. The systemd watchdog is
        #: fed from this, so only a pump stuck inside the camera driver restarts the service.
        self.last_loop_at = time.monotonic()
        self.camera_error: str | None = None
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        self._thread = threading.Thread(target=self._run, name="frame-pump", daemon=True)
        self._thread.start()

    def stop(self, timeout: float = 3.0) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(timeout)
        if self.camera_open:
            try:
                self.camera.stop()
            except Exception:
                log.exception("Camera stop failed")
            self.camera_open = False

    @property
    def viewers(self) -> int:
        return self._viewers

    def frames_flowing(self, max_age_s: float) -> bool:
        return self.last_frame_at is not None and time.monotonic() - self.last_frame_at < max_age_s

    def alive(self, max_age_s: float) -> bool:
        return time.monotonic() - self.last_loop_at < max_age_s

    def _open(self) -> bool:
        try:
            self.camera.start()
        except Exception as exc:
            self.camera_error = f"Camera not available: {exc}"
            log.error("%s. Retrying in %.0f s", self.camera_error, self.reopen_s)
            return False
        self.camera_open = True
        self.camera_error = None
        log.info("Camera open")
        return True

    def _run(self) -> None:
        failures = 0
        while not self._stop.is_set():
            self.last_loop_at = time.monotonic()
            if not self.camera_open and not self._open():
                self._stop.wait(self.reopen_s)
                continue
            want = self._viewers > 0 or self._snapshot_waiters > 0
            try:
                image = self.camera.grab_preview(want)
            except Exception as exc:
                if self._stop.is_set():
                    return
                failures += 1
                self.camera_error = f"Camera frame failed: {exc}"
                log.exception("Camera frame failed")
                if failures >= REOPEN_AFTER_FAILURES:
                    failures = 0
                    self.camera_open = False
                    try:
                        self.camera.stop()
                    except Exception:
                        log.exception("Camera stop failed")
                self._stop.wait(0.5)
                continue
            failures = 0
            self.last_frame_at = time.monotonic()
            self.camera_error = None
            if image is None:
                continue
            buffer = io.BytesIO()
            image.save(buffer, "JPEG", quality=self.quality)
            with self._lock:
                self._jpeg = buffer.getvalue()
                self._jpeg_at = time.monotonic()
            self.frames.bump()

    # --- Consumers ---------------------------------------------------------------------------

    def add_viewer(self) -> None:
        with self._lock:
            self._viewers += 1

    def remove_viewer(self) -> None:
        with self._lock:
            self._viewers = max(0, self._viewers - 1)

    def latest(self) -> bytes | None:
        with self._lock:
            return self._jpeg

    async def next_frame(self, after_seq: int, timeout: float = 1.0) -> tuple[int, bytes | None]:
        """Waits, without holding a thread, for a frame newer than `after_seq`."""
        seq = await self.frames.wait_async(after_seq, timeout)
        return seq, (self.latest() if seq > after_seq else None)

    def snapshot(self, timeout: float = 2.0) -> bytes | None:
        """Called from a worker thread (a plain `def` endpoint), so blocking is fine here."""
        with self._lock:
            if self._jpeg is not None and time.monotonic() - self._jpeg_at < SNAPSHOT_MAX_AGE_S:
                return self._jpeg
            self._snapshot_waiters += 1
            seq = self.frames.seq
        try:
            new = self.frames.wait(seq, timeout)
        finally:
            with self._lock:
                self._snapshot_waiters -= 1
        return self.latest() if new > seq else None


def mjpeg_part(jpeg: bytes) -> bytes:
    return (
        f"--{BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: {len(jpeg)}\r\n\r\n".encode()
        + jpeg
        + b"\r\n"
    )
