"""Deletes personal data from the Pi (docs/PLAN.md, "Age, consent and data policy"):

- the photo files, email address and link token 24 h after the cloud confirms the upload
  (the database runs with secure_delete, so the address is overwritten on disk)
- the same 72 h after capture for a photo the cloud never confirmed (stuck, refused or
  needing attention), so an address is never kept indefinitely
- the 12 MP original at close of day, whether or not the upload has finished
"""

from __future__ import annotations

import logging
import time
from datetime import datetime, timedelta
from datetime import time as dtime
from zoneinfo import ZoneInfo

from .db import Database
from .storage import PhotoFiles

log = logging.getLogger(__name__)


def last_close_of_day(now: datetime, close: dtime, tz: ZoneInfo) -> datetime:
    """The most recent close-of-day time at or before `now`, in the booth's time zone."""
    local = now.astimezone(tz)
    candidate = datetime.combine(local.date(), close, tzinfo=tz)
    if candidate > local:
        candidate = datetime.combine(local.date() - timedelta(days=1), close, tzinfo=tz)
    return candidate


class Retention:
    def __init__(
        self,
        db: Database,
        files: PhotoFiles,
        retention_hours: float,
        close_of_day: dtime,
        timezone: str,
        unconfirmed_hours: float = 72.0,
    ) -> None:
        self.db = db
        self.files = files
        self.retention_s = retention_hours * 3600
        self.unconfirmed_s = unconfirmed_hours * 3600
        self.close_of_day = close_of_day
        self.tz = ZoneInfo(timezone)

    def run_once(self, now: float | None = None) -> tuple[int, int]:
        """Returns (photos purged, originals deleted)."""
        now = time.time() if now is None else now
        purged = 0
        for photo_id in self.db.to_purge(now - self.retention_s):
            self.files.delete_all(photo_id)
            self.db.mark_purged(photo_id, now)
            purged += 1
        for photo_id in self.db.unconfirmed_before(now - self.unconfirmed_s):
            self.files.delete_all(photo_id)
            self.db.mark_purged(
                photo_id, now, error="Never confirmed by the cloud: deleted from the booth"
            )
            purged += 1
        cutoff = last_close_of_day(datetime.fromtimestamp(now, self.tz), self.close_of_day, self.tz)
        originals = 0
        for photo_id in self.db.originals_before(cutoff.timestamp()):
            self.files.delete_original(photo_id)
            self.db.mark_original_deleted(photo_id, now)
            originals += 1
        if purged or originals:
            log.info("Retention: purged %d photos, deleted %d originals", purged, originals)
        return purged, originals
