from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Any

from PIL import Image

_TRANSPOSE = {
    90: Image.Transpose.ROTATE_270,  # Pillow rotates anticlockwise; 90 here means clockwise
    180: Image.Transpose.ROTATE_180,
    270: Image.Transpose.ROTATE_90,
}


def rotate(image: Image.Image, degrees_clockwise: int) -> Image.Image:
    """Rotates in software. libcamera can only flip, so a portrait mount needs this."""
    if degrees_clockwise == 0:
        return image
    return image.transpose(_TRANSPOSE[degrees_clockwise])


class Camera(ABC):
    """One open camera, streaming continuously from start() to stop().

    `grab_preview` and `capture_still` may be called from different threads; implementations
    serialise access themselves.
    """

    #: True when focus, exposure and white balance come from calibration.json.
    calibrated: bool = False

    @abstractmethod
    def start(self) -> None: ...

    @abstractmethod
    def stop(self) -> None: ...

    @abstractmethod
    def grab_preview(self, want_image: bool) -> Image.Image | None:
        """Blocks until the next low-res frame (about 10 fps) and returns it, rotated, if
        `want_image` is set. Returning at all proves frames are still flowing."""

    @abstractmethod
    def capture_still(self) -> Image.Image:
        """The first full-resolution frame exposed after the call, rotated."""

    def lock_settings(self) -> None:
        """Freezes focus, exposure and white balance at what the running camera has settled on,
        and saves them so they survive a restart. `calibrated` becomes True."""
        raise RuntimeError("This camera can't lock its settings")

    def unlock_settings(self) -> None:
        """Back to automatic focus, exposure and white balance, and forgets the saved values."""
        raise RuntimeError("This camera can't unlock its settings")

    def info(self) -> dict[str, Any]:
        return {"kind": type(self).__name__, "calibrated": self.calibrated}
