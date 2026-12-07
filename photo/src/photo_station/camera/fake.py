from __future__ import annotations

import threading
import time
from datetime import datetime

from PIL import Image, ImageDraw, ImageFont

from .base import Camera, rotate

_BARS = [
    (235, 235, 235),
    (235, 235, 16),
    (16, 235, 235),
    (16, 235, 16),
    (235, 16, 235),
    (235, 16, 16),
    (16, 16, 235),
    (16, 16, 16),
]


def draw_test_pattern(size: tuple[int, int], label: str, frame_no: int) -> Image.Image:
    """Colour bars, a moving marker and a timestamp, so a frozen preview is easy to spot."""
    width, height = size
    image = Image.new("RGB", size, (40, 40, 40))
    draw = ImageDraw.Draw(image)
    bar_w = width / len(_BARS)
    for i, colour in enumerate(_BARS):
        draw.rectangle([round(i * bar_w), 0, round((i + 1) * bar_w), height * 2 // 3], colour)
    marker = (frame_no * max(width // 50, 1)) % width
    draw.rectangle([marker, height * 2 // 3, marker + width // 25, height], (0, 160, 230))
    font = ImageFont.load_default(size=max(height // 12, 10))
    stamp = datetime.now().strftime("%H:%M:%S.%f")[:-3]
    draw.text((width // 40, height * 3 // 4), f"FAKE CAMERA  {label}  {stamp}", "white", font)
    return image


class FakeCamera(Camera):
    """Draws frames with Pillow at about 10 fps. Used for development and tests."""

    calibrated = True

    def __init__(
        self,
        still_size: tuple[int, int] = (2304, 1296),
        lores_size: tuple[int, int] = (768, 432),
        rotation: int = 90,
        fps: float = 10.0,
    ) -> None:
        self.still_size = still_size
        self.lores_size = lores_size
        self.rotation = rotation
        self.interval = 1.0 / fps
        self._lock = threading.Lock()
        self._frame_no = 0
        self._next_at = 0.0
        self._running = False
        #: Tests set these to simulate a camera that stops delivering frames, or is missing.
        self.stalled = False
        self.missing = False

    def start(self) -> None:
        if self.missing:
            raise RuntimeError("No camera found. Check the ribbon cable")
        self._running = True
        self._next_at = time.monotonic()

    def stop(self) -> None:
        self._running = False

    def _wait_for_frame(self) -> int:
        with self._lock:
            while self.stalled and self._running:
                time.sleep(self.interval)
            if not self._running:
                raise RuntimeError("camera is not running")
            delay = self._next_at - time.monotonic()
            if delay > 0:
                time.sleep(delay)
            self._next_at = max(self._next_at + self.interval, time.monotonic())
            self._frame_no += 1
            return self._frame_no

    def lock_settings(self) -> None:
        self.calibrated = True

    def unlock_settings(self) -> None:
        self.calibrated = False

    def grab_preview(self, want_image: bool) -> Image.Image | None:
        frame_no = self._wait_for_frame()
        if not want_image:
            return None
        return rotate(draw_test_pattern(self.lores_size, "preview", frame_no), self.rotation)

    def capture_still(self) -> Image.Image:
        frame_no = self._wait_for_frame()
        return rotate(draw_test_pattern(self.still_size, "still", frame_no), self.rotation)
