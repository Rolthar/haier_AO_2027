"""Camera interface and its two implementations.

`PicameraCamera` runs on the Pi only, and Picamera2 is imported only when it is chosen.
Development and tests use `FakeCamera`.
"""

from __future__ import annotations

import importlib.util
import logging

from ..config import Settings
from .base import Camera, rotate
from .fake import FakeCamera

log = logging.getLogger(__name__)

__all__ = ["Camera", "FakeCamera", "make_camera", "picamera2_available", "rotate"]


def picamera2_available() -> bool:
    return importlib.util.find_spec("picamera2") is not None


def make_camera(settings: Settings) -> Camera:
    kind = settings.camera
    if kind == "auto":
        kind = "picamera2" if picamera2_available() else "fake"
    if kind == "picamera2":
        from .picam import PicameraCamera

        return PicameraCamera(settings)
    log.warning("Using the fake camera")
    return FakeCamera(
        still_size=(settings.fake_still_width, settings.fake_still_height),
        lores_size=(settings.lores_width, settings.lores_height),
        rotation=settings.rotation,
    )
