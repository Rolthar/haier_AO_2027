"""The locked camera settings in calibration.json, written by calibrate.py at bump-in."""

from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field

from .storage import durable_write

log = logging.getLogger(__name__)

#: Australian mains is 50 Hz, so lights flicker at 100 Hz. Exposures in 10 ms steps avoid banding.
FLICKER_STEP_US = 10_000


class Calibration(BaseModel):
    exposure_time_us: int = Field(default=FLICKER_STEP_US, gt=0)
    analogue_gain: float = Field(default=2.0, ge=1.0, le=16.0)
    colour_gains: tuple[float, float] = (1.8, 1.6)
    #: Dioptres: 1 / distance in metres. 0.3 focuses at about 3.3 m.
    lens_position: float = Field(default=0.3, ge=0.0, le=15.0)
    sharpness: float = 1.0
    contrast: float = 1.0
    saturation: float = 1.0
    measured_at: str | None = None

    def controls(self) -> dict[str, Any]:
        """Picamera2 control names and values, minus the enum-typed ones the camera adds."""
        return {
            "AeEnable": False,
            "AwbEnable": False,
            "ExposureTime": self.exposure_time_us,
            "AnalogueGain": self.analogue_gain,
            "ColourGains": self.colour_gains,
            "LensPosition": self.lens_position,
            "Sharpness": self.sharpness,
            "Contrast": self.contrast,
            "Saturation": self.saturation,
        }


def load_calibration(path: Path) -> Calibration | None:
    try:
        return Calibration.model_validate_json(path.read_bytes())
    except FileNotFoundError:
        return None
    except ValueError as exc:
        log.error("Ignoring invalid %s: %s", path, exc)
        return None


def save_calibration(path: Path, calibration: Calibration) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    durable_write(path, json.dumps(calibration.model_dump(), indent=2).encode())


def lock_exposure(exposure_us: float, gain: float) -> tuple[int, float]:
    """Rounds the exposure to a 10 ms step (at least one step) and moves the difference into the
    gain, so the picture is just as bright without flicker banding."""
    steps = max(1, round(exposure_us / FLICKER_STEP_US))
    locked = steps * FLICKER_STEP_US
    new_gain = gain * exposure_us / locked
    return locked, round(min(max(new_gain, 1.0), 16.0), 3)
