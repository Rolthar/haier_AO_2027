"""The camera pump: reads low-res frames all the time (proof the camera is alive, for the systemd
watchdog), but JPEG-encodes them only while someone is watching the MJPEG stream or wants a
snapshot."""

from __future__ import annotations

import io
import logging
import threading
import time

from .camera import Camera

log = logging.getLogger(__name__)

BOUNDARY = "frame"
SNAPSHOT_MAX_AGE_S = 0.5


class FramePump:
    def __init__(self, camera: Camera, quality: int = 70) -> None:
        self.camera = camera
        self.quality = quality
        self._cond = threading.Condition()
        self._jpeg: bytes | None = None
        self._jpeg_at = 0.0
        self._seq = 0
        self._viewers = 0
        self._snapshot_waiters = 0
        self.last_frame_at: float | None = None  # monotonic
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

    @property
    def viewers(self) -> int:
        return self._viewers

    def frames_flowing(self, max_age_s: float) -> bool:
        return self.last_frame_at is not None and time.monotonic() - self.last_frame_at < max_age_s

    def _run(self) -> None:
        while not self._stop.is_set():
            want = self._viewers > 0 or self._snapshot_waiters > 0
            try:
                image = self.camera.grab_preview(want)
            except Exception as exc:
                if self._stop.is_set():
                    return
                self.camera_error = str(exc)
                log.exception("Camera frame failed")
                self._stop.wait(1.0)
                continue
            self.last_frame_at = time.monotonic()
            self.camera_error = None
            if image is None:
                continue
            buffer = io.BytesIO()
            image.save(buffer, "JPEG", quality=self.quality)
            with self._cond:
                self._jpeg = buffer.getvalue()
                self._jpeg_at = time.monotonic()
                self._seq += 1
                self._cond.notify_all()

    # --- Consumers ---------------------------------------------------------------------------

    def add_viewer(self) -> None:
        with self._cond:
            self._viewers += 1

    def remove_viewer(self) -> None:
        with self._cond:
            self._viewers = max(0, self._viewers - 1)

    def wait_next(self, after_seq: int, timeout: float = 1.0) -> tuple[int, bytes | None]:
        """Blocks until a frame newer than `after_seq` (or the timeout)."""
        with self._cond:
            self._cond.wait_for(lambda: self._seq > after_seq, timeout)
            return self._seq, self._jpeg if self._seq > after_seq else None

    def snapshot(self, timeout: float = 2.0) -> bytes | None:
        with self._cond:
            if self._jpeg is not None and time.monotonic() - self._jpeg_at < SNAPSHOT_MAX_AGE_S:
                return self._jpeg
            self._snapshot_waiters += 1
            seq = self._seq
            try:
                self._cond.wait_for(lambda: self._seq > seq, timeout)
            finally:
                self._snapshot_waiters -= 1
            return self._jpeg if self._seq > seq else None


def mjpeg_part(jpeg: bytes) -> bytes:
    return (
        f"--{BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: {len(jpeg)}\r\n\r\n".encode()
        + jpeg
        + b"\r\n"
    )
