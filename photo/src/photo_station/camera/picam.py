"""Picamera2 on the Raspberry Pi 5 with Camera Module 3. Only imported on the Pi.

Install Picamera2 from apt (`python3-picamera2`) and make the venv with system site packages,
see photo/README.md. This module cannot be tested off the Pi.
"""

from __future__ import annotations

import logging
import threading
from datetime import datetime
from typing import Any

from libcamera import controls  # type: ignore[import-not-found]
from picamera2 import Picamera2  # type: ignore[import-not-found]
from PIL import Image

from ..calibration import Calibration, load_calibration, lock_exposure, save_calibration
from ..config import Settings
from .base import Camera, rotate

log = logging.getLogger(__name__)

FRAME_DURATION_US = 100_000  # 10 fps


class PicameraCamera(Camera):
    """One full-resolution still configuration, started once and never switched, at 10 fps,
    with a low-res stream for the preview. A capture then needs no mode switch or settling."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self._lock = threading.Lock()
        self._picam: Any = None
        self._controls: dict[str, Any] = {}

    def start(self) -> None:
        if not Picamera2.global_camera_info():
            raise RuntimeError("No camera found. Check the ribbon cable")
        s = self.settings
        picam = Picamera2()
        calibration = load_calibration(s.calibration_path)
        self.calibrated = calibration is not None
        locked: dict[str, Any] = {"FrameDurationLimits": (FRAME_DURATION_US, FRAME_DURATION_US)}
        try:
            locked["NoiseReductionMode"] = controls.draft.NoiseReductionModeEnum.HighQuality
        except AttributeError:
            log.warning("This libcamera has no draft NoiseReductionMode control")
        if calibration is not None:
            locked.update(calibration.controls())
            locked["AfMode"] = controls.AfModeEnum.Manual
        else:
            log.error(
                "No calibration at %s: running with auto exposure, white balance and focus. "
                "Run photo-calibrate before the event",
                s.calibration_path,
            )
            locked["AfMode"] = controls.AfModeEnum.Continuous
        config = picam.create_still_configuration(
            main={"size": (s.still_width, s.still_height), "format": "RGB888"},
            # The Pi 5 ISP can output RGB on the low-res stream, so no YUV conversion is needed.
            lores={"size": (s.lores_width, s.lores_height), "format": "RGB888"},
            buffer_count=3,
            controls=locked,
        )
        picam.configure(config)
        picam.start()
        self._picam = picam
        self._controls = locked
        log.info("Camera started: %s, calibrated=%s", config["main"]["size"], self.calibrated)

    def stop(self) -> None:
        with self._lock:
            if self._picam is not None:
                self._picam.stop()
                self._picam.close()
                self._picam = None

    def lock_settings(self) -> None:
        """The same measurement as photo-calibrate, taken from the running camera: it has been
        on auto, so its current values are already settled on the scene in front of it."""
        with self._lock:
            if self._picam is None:
                raise RuntimeError("camera is not running")
            metadata = self._picam.capture_metadata()
            exposure, gain = lock_exposure(metadata["ExposureTime"], metadata["AnalogueGain"])
            calibration = Calibration(
                exposure_time_us=exposure,
                analogue_gain=gain,
                colour_gains=tuple(round(g, 4) for g in metadata["ColourGains"]),
                lens_position=round(metadata.get("LensPosition", 0.3), 3),
                measured_at=datetime.now().astimezone().isoformat(timespec="seconds"),
            )
            save_calibration(self.settings.calibration_path, calibration)
            locked = {**calibration.controls(), "AfMode": controls.AfModeEnum.Manual}
            self._picam.set_controls(locked)
            self._controls.update(locked)
            self.calibrated = True
        log.info("Camera settings locked: %s", calibration.model_dump())
        if gain > 4.0:
            log.warning("Gain above 4 means noisy photos. Ask for more light on the chair")

    def unlock_settings(self) -> None:
        with self._lock:
            if self._picam is None:
                raise RuntimeError("camera is not running")
            self.settings.calibration_path.unlink(missing_ok=True)
            auto = {"AeEnable": True, "AwbEnable": True, "AfMode": controls.AfModeEnum.Continuous}
            self._picam.set_controls(auto)
            for name in Calibration().controls():
                self._controls.pop(name, None)
            self._controls.update(auto)
            self.calibrated = False
        log.info("Camera settings unlocked: back to automatic")

    def grab_preview(self, want_image: bool) -> Image.Image | None:
        with self._lock:
            if self._picam is None:
                raise RuntimeError("camera is not running")
            request = self._picam.capture_request()
            try:
                image = request.make_image("lores").convert("RGB") if want_image else None
            finally:
                request.release()
        return rotate(image, self.settings.rotation) if image is not None else None

    def capture_still(self) -> Image.Image:
        with self._lock:
            if self._picam is None:
                raise RuntimeError("camera is not running")
            # flush=True: the first frame whose exposure started after this call.
            request = self._picam.capture_request(flush=True)
            try:
                image = request.make_image("main").convert("RGB")
            finally:
                request.release()
        return rotate(image, self.settings.rotation)

    def info(self) -> dict[str, Any]:
        return {**super().info(), "controls": {k: str(v) for k, v in self._controls.items()}}
