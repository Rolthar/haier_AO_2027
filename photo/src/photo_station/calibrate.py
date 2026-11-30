"""Camera calibration, run at bump-in and whenever the lighting changes. Pi only.

Stop the service first (the camera opens once), put a grey card on the chair, then:

    sudo systemctl stop photo-station
    uv run photo-calibrate            # or: uv run python -m photo_station.calibrate
    sudo systemctl start photo-station

It runs auto exposure, auto white balance and autofocus for about 3 s, reads the values the
camera settled on, rounds the exposure to a 10 ms step (no banding under 50 Hz lighting), and
saves them to CALIBRATION_PATH. Every guest is then shot with identical, locked settings.
"""

from __future__ import annotations

import argparse
import logging
import time
from datetime import datetime

from .calibration import Calibration, lock_exposure, save_calibration
from .config import Settings

log = logging.getLogger(__name__)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--seconds", type=float, default=3.0, help="settling time (default 3)")
    parser.add_argument(
        "--lens-position",
        type=float,
        default=None,
        help="fix focus in dioptres (1 / metres) instead of using autofocus",
    )
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    settings = Settings()

    from libcamera import controls  # type: ignore[import-not-found]
    from picamera2 import Picamera2  # type: ignore[import-not-found]

    picam = Picamera2()
    config = picam.create_still_configuration(
        main={"size": (settings.still_width, settings.still_height), "format": "RGB888"},
        lores={"size": (settings.lores_width, settings.lores_height), "format": "RGB888"},
        buffer_count=3,
        controls={
            "FrameDurationLimits": (100_000, 100_000),
            "AeEnable": True,
            "AwbEnable": True,
        },
    )
    picam.configure(config)
    picam.start()
    try:
        if args.lens_position is None:
            picam.set_controls({"AfMode": controls.AfModeEnum.Auto})
            if not picam.autofocus_cycle():
                log.warning("Autofocus did not converge; check the scene and try again")
        else:
            picam.set_controls(
                {"AfMode": controls.AfModeEnum.Manual, "LensPosition": args.lens_position}
            )
        time.sleep(args.seconds)
        metadata = picam.capture_metadata()
    finally:
        picam.stop()
        picam.close()

    exposure, gain = lock_exposure(metadata["ExposureTime"], metadata["AnalogueGain"])
    calibration = Calibration(
        exposure_time_us=exposure,
        analogue_gain=gain,
        colour_gains=tuple(round(g, 4) for g in metadata["ColourGains"]),
        lens_position=round(
            args.lens_position
            if args.lens_position is not None
            else metadata.get("LensPosition", 0.3),
            3,
        ),
        measured_at=datetime.now().astimezone().isoformat(timespec="seconds"),
    )
    save_calibration(settings.calibration_path, calibration)
    log.info(
        "Camera settled at %s us, gain %.2f. Locked at %s us, gain %.2f",
        metadata["ExposureTime"],
        metadata["AnalogueGain"],
        exposure,
        gain,
    )
    log.info("Saved %s: %s", settings.calibration_path, calibration.model_dump())
    if gain > 4.0:
        log.warning("Gain above 4 means noisy photos. Ask for more light on the chair")


if __name__ == "__main__":
    main()
