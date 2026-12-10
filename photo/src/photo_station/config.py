"""Settings, read from environment variables and an optional `.env` file in the working directory.

Every setting is listed in photo/README.md.
"""

from __future__ import annotations

from datetime import time
from pathlib import Path
from typing import Literal

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

PACKAGE_DIR = Path(__file__).resolve().parent
DEFAULT_FRAME = PACKAGE_DIR / "assets" / "frame-placeholder.png"
DEFAULT_WEB_DIST = PACKAGE_DIR.parent.parent / "web" / "dist"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    # Server
    host: str = "0.0.0.0"
    port: int = 8080

    # Cloud
    cloud_base_url: str = "http://127.0.0.1:9000"
    device_token: str = ""
    cloud_timeout_s: float = 20.0
    command_timeout_s: float = 10.0

    # Storage
    data_dir: Path = Path("./data")
    web_dist: Path = DEFAULT_WEB_DIST

    #: Development: the fake camera is expected and not reported as a problem. Never in the
    #: booth, where a fake camera (CAMERA=auto without Picamera2) is a loud problem on /status.
    dev_mode: bool = False

    # Camera. The booth sets CAMERA=picamera2; `auto` (Picamera2 if importable, else the fake
    # camera) is for development.
    camera: Literal["fake", "picamera2", "auto"] = "auto"
    calibration_path: Path = Path("./data/calibration.json")
    #: Clockwise rotation applied in software, for a portrait mount.
    rotation: Literal[0, 90, 180, 270] = 90
    still_width: int = 4608
    still_height: int = 2592
    lores_width: int = 768
    lores_height: int = 432
    fake_still_width: int = 2304
    fake_still_height: int = 1296

    # Image
    frame_path: Path = DEFAULT_FRAME
    frame_version: str = "placeholder-2"
    web_long_edge: int = 2048
    web_quality: int = 85
    original_quality: int = 92
    preview_quality: int = 70

    # Photo light ("flash"): GPIO pin (BCM numbering) of the MOSFET switch, high = on.
    flash_gpio: int = 20
    #: The light comes on this long before the photo, so the frame is fully lit. Rounded up to
    #: a whole countdown step.
    flash_lead_s: float = 1.0
    #: Locking the camera settings: how long the light is on before they are measured.
    flash_settle_s: float = 3.0
    #: The light switches itself off after this, whatever the capture is doing.
    flash_max_on_s: float = 6.0

    # Shoot flow
    countdown_from: int = 3
    countdown_step_s: float = 1.0
    #: New wording needs a new version: the cloud's consent_texts must hold this version with
    #: exactly this text.
    consent_version: str = "photo-delivery-v2"
    consent_text: str = (
        "I am 18 or over (or the adult responsible for the child in this photo). I agree to "
        "Haier storing this photo and emailing it, with a download link, to this address. "
        "The photo and address are deleted by 28 February 2027."
    )
    #: A photo passed "Use this one" but never sent (no address, no consent) is deleted after
    #: this.
    held_timeout_s: int = 1800
    #: Shoot sessions that stall (iPad put down) are dropped after this.
    session_idle_s: int = 600

    # Background work
    heartbeat_interval_s: float = 60.0
    status_interval_s: float = 20.0
    backoff_base_s: float = 2.0
    backoff_cap_s: float = 300.0
    retention_hours: float = 24.0
    #: A photo the cloud never confirmed loses its address and files after this.
    unconfirmed_retention_hours: float = 72.0
    timezone: str = "Australia/Melbourne"
    close_of_day: time = time(23, 0)
    #: How long without a successful cloud call before the iPad shows "offline".
    offline_after_s: float = 90.0

    # Booth status page: "Name=URL,Name=URL"
    lan_checks: str = Field(
        default="Precision=http://precision.lab:8080/,Rally=http://rally.lab:8080/"
    )
    lan_check_timeout_s: float = 2.0

    # systemd: seconds without a camera frame before the watchdog stops being fed.
    frame_stale_s: float = 5.0
    #: How often to retry opening a missing camera.
    camera_reopen_s: float = 5.0
    #: SSE and MJPEG connections end after this, and the iPad reconnects.
    stream_max_s: float = 300.0

    @field_validator("cloud_base_url")
    @classmethod
    def _strip_slash(cls, value: str) -> str:
        return value.rstrip("/")

    @property
    def photos_dir(self) -> Path:
        return self.data_dir / "photos"

    @property
    def db_path(self) -> Path:
        return self.data_dir / "queue.db"

    def lan_check_list(self) -> list[tuple[str, str]]:
        checks: list[tuple[str, str]] = []
        for item in self.lan_checks.split(","):
            name, sep, url = item.strip().partition("=")
            if sep and name.strip() and url.strip():
                checks.append((name.strip(), url.strip()))
        return checks
