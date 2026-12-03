"""Heartbeat every 60 s, and the email status of the last hour's photos, on one thread."""

from __future__ import annotations

import logging
import shutil
import threading
import time
from collections.abc import Callable
from datetime import datetime
from pathlib import Path

from . import __version__
from .cloud import CloudClient, CloudError
from .db import Database
from .models import HeartbeatResponse, PhotoHeartbeat, utcnow
from .storage import PhotoFiles

log = logging.getLogger(__name__)

STATUS_WINDOW_S = 3600
CPU_TEMP = Path("/sys/class/thermal/thermal_zone0/temp")


def cpu_temp_c() -> float | None:
    try:
        return round(int(CPU_TEMP.read_text().strip()) / 1000, 1)
    except (OSError, ValueError):
        return None


def disk_free_mb(path: Path) -> float | None:
    try:
        return round(shutil.disk_usage(path).free / 1_000_000, 1)
    except OSError:
        return None


class CloudSync:
    def __init__(
        self,
        db: Database,
        files: PhotoFiles,
        cloud: CloudClient,
        data_dir: Path,
        camera_ok: Callable[[], bool],
        last_error: Callable[[], str | None],
        on_command: Callable[[str, str | None], None],
        heartbeat_interval_s: float = 60.0,
        status_interval_s: float = 20.0,
    ) -> None:
        self.db = db
        self.files = files
        self.cloud = cloud
        self.data_dir = data_dir
        self.camera_ok = camera_ok
        self.last_error = last_error
        self.on_command = on_command
        self.heartbeat_interval_s = heartbeat_interval_s
        self.status_interval_s = status_interval_s
        self.started_at = time.monotonic()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        self._thread = threading.Thread(target=self._run, name="cloud-sync", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()

    def _run(self) -> None:
        next_heartbeat = 0.0
        next_status = 0.0
        while not self._stop.is_set():
            now = time.monotonic()
            if now >= next_heartbeat:
                next_heartbeat = now + self.heartbeat_interval_s
                self._safely(self.send_heartbeat)
            if now >= next_status:
                next_status = now + self.status_interval_s
                self._safely(self.refresh_status)
            self._stop.wait(max(0.5, min(next_heartbeat, next_status) - time.monotonic()))

    @staticmethod
    def _safely(fn: Callable[[], object]) -> None:
        try:
            fn()
        except CloudError as exc:
            log.warning("%s: %s", fn.__name__, exc)
        except Exception:
            log.exception("%s failed", fn.__name__)

    def build_heartbeat(self) -> PhotoHeartbeat:
        depth, oldest = self.db.queue_stats()
        last_capture = self.db.last_capture_at()
        error = self.last_error()
        return PhotoHeartbeat(
            sent_at=utcnow(),
            app_version=__version__,
            uptime_s=int(time.monotonic() - self.started_at),
            disk_free_mb=disk_free_mb(self.data_dir),
            cpu_temp_c=cpu_temp_c(),
            last_error=error[:500] if error else None,
            camera_ok=self.camera_ok(),
            last_capture_at=datetime.fromisoformat(last_capture) if last_capture else None,
            queue_depth=depth,
            oldest_pending_age_s=oldest,
        )

    def send_heartbeat(self) -> HeartbeatResponse:
        response = self.cloud.heartbeat(self.build_heartbeat())
        for command in response.commands:
            if self.db.remember_command(command.id, command.type):
                log.info("Device command %s (%s)", command.type, command.id)
                self.on_command(command.type, getattr(command, "message", None))
        return response

    def refresh_status(self) -> int:
        """Fetches the cloud state of photos sent in the last hour. A photo the cloud has no
        record of is sent again only if it was never confirmed."""
        ids = self.db.ids_to_refresh(time.time() - STATUS_WINDOW_S)
        updated = 0
        for start in range(0, len(ids), 100):
            response = self.cloud.status(ids[start : start + 100])
            for status in response.photos:
                self.db.set_cloud_status(status)
                updated += 1
            for photo_id in response.unknown_ids:
                row = self.db.get(photo_id)
                if row is None:
                    continue
                if row["confirmed_at"] is not None:
                    # The cloud confirmed it once and now has no record: it was deleted there
                    # (guest request, retention). Never upload it again.
                    log.warning("Cloud no longer has %s: not sending it again", photo_id)
                    self.db.mark_attention(photo_id, "The cloud no longer has this photo")
                else:
                    log.warning("Cloud has no record of %s: sending it again", photo_id)
                    self.db.mark_attention(photo_id, "The cloud has no record of this photo")
                    self.db.requeue_attention(photo_id)
        return updated
