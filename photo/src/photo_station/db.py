"""The durable upload queue: SQLite in WAL mode with synchronous=FULL.

One row per photo that passed "Use this one". The row is inserted only after web.jpg is on disk
(see `storage.durable_write`), so a row always points at a complete file unless the card fails.

`state`:
    held       waiting for the guest's details (number, consent tick) on the iPad
    pending    queued for upload
    uploading  the uploader is working on it (reset to pending at start-up)
    sent       the cloud confirmed `complete`
    attention  needs a person: file missing, or the cloud rejected it

`step` (where the uploader resumes): register → put → complete → done.
"""

from __future__ import annotations

import sqlite3
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .models import PhotoStatus, iso
from .storage import PhotoFiles

SCHEMA = """
CREATE TABLE IF NOT EXISTS photos (
    id TEXT PRIMARY KEY,
    link_token TEXT NOT NULL UNIQUE,
    captured_at TEXT NOT NULL,
    created_at REAL NOT NULL,
    adult_confirmed INTEGER NOT NULL,
    minor_in_photo INTEGER NOT NULL,
    phone_e164 TEXT,
    consent_version TEXT,
    frame_version TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    state TEXT NOT NULL,
    step TEXT NOT NULL DEFAULT 'register',
    upload_url TEXT,
    upload_expires_at REAL,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    next_attempt_at REAL NOT NULL DEFAULT 0,
    released_at REAL,
    registered_at REAL,
    confirmed_at REAL,
    cloud_photo TEXT,
    cloud_sms TEXT,
    cloud_phone_masked TEXT,
    cloud_link_active INTEGER,
    cloud_updated_at TEXT,
    status_checked_at REAL,
    original_deleted_at REAL,
    purged_at REAL,
    link_revoked_at REAL
);
CREATE INDEX IF NOT EXISTS photos_queue ON photos (state, next_attempt_at, released_at);
CREATE INDEX IF NOT EXISTS photos_created ON photos (created_at);
CREATE TABLE IF NOT EXISTS device_commands (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    received_at REAL NOT NULL
);
"""

MISSING_FILE_ERROR = "Photo file missing on the booth"


@dataclass(frozen=True)
class NewPhoto:
    id: str
    link_token: str
    captured_at: str
    adult_confirmed: bool
    minor_in_photo: bool
    frame_version: str
    sha256: str
    bytes: int


@dataclass(frozen=True)
class ReconcileReport:
    reset_uploading: int
    missing_files: list[str]
    orphan_dirs: list[str]


class Database:
    def __init__(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(
            path, check_same_thread=False, isolation_level=None, timeout=30
        )
        self._conn.row_factory = sqlite3.Row
        self._lock = threading.RLock()
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.execute("PRAGMA synchronous=FULL")
        self._conn.execute("PRAGMA foreign_keys=ON")
        self._conn.executescript(SCHEMA)

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def pragma(self, name: str) -> Any:
        with self._lock:
            return self._conn.execute(f"PRAGMA {name}").fetchone()[0]

    @contextmanager
    def _tx(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            self._conn.execute("BEGIN IMMEDIATE")
            try:
                yield self._conn
            except BaseException:
                self._conn.execute("ROLLBACK")
                raise
            self._conn.execute("COMMIT")

    def _one(self, sql: str, args: tuple[Any, ...] = ()) -> sqlite3.Row | None:
        with self._lock:
            return self._conn.execute(sql, args).fetchone()

    def _all(self, sql: str, args: tuple[Any, ...] = ()) -> list[sqlite3.Row]:
        with self._lock:
            return self._conn.execute(sql, args).fetchall()

    def _exec(self, sql: str, args: tuple[Any, ...] = ()) -> int:
        with self._tx() as conn:
            return conn.execute(sql, args).rowcount

    # --- Capture and the guest's details ------------------------------------------------------

    def insert_held(self, photo: NewPhoto, now: float | None = None) -> None:
        """Call only after web.jpg is durably on disk."""
        self._exec(
            """INSERT INTO photos (id, link_token, captured_at, created_at, adult_confirmed,
                   minor_in_photo, frame_version, sha256, bytes, state)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'held')""",
            (
                photo.id,
                photo.link_token,
                photo.captured_at,
                time.time() if now is None else now,
                int(photo.adult_confirmed),
                int(photo.minor_in_photo),
                photo.frame_version,
                photo.sha256,
                photo.bytes,
            ),
        )

    def release(
        self,
        photo_id: str,
        phone_e164: str | None,
        consent_version: str,
        now: float | None = None,
    ) -> bool:
        """The guest pressed Done: queue the photo for upload. False unless it was held."""
        now = time.time() if now is None else now
        return (
            self._exec(
                """UPDATE photos SET state='pending', phone_e164=?, consent_version=?,
                       released_at=?, next_attempt_at=?
                   WHERE id=? AND state='held'""",
                (phone_e164, consent_version, now, now, photo_id),
            )
            == 1
        )

    def delete_row(self, photo_id: str) -> None:
        self._exec("DELETE FROM photos WHERE id=?", (photo_id,))

    def expired_held(self, older_than: float) -> list[str]:
        rows = self._all(
            "SELECT id FROM photos WHERE state='held' AND created_at < ?", (older_than,)
        )
        return [r["id"] for r in rows]

    def get(self, photo_id: str) -> sqlite3.Row | None:
        return self._one("SELECT * FROM photos WHERE id=?", (photo_id,))

    def token_known(self, link_token: str) -> bool:
        return (
            self._one(
                "SELECT 1 FROM photos WHERE link_token=? AND purged_at IS NULL"
                " AND link_revoked_at IS NULL",
                (link_token,),
            )
            is not None
        )

    def set_phone_if_unsent(self, photo_id: str, phone_e164: str) -> bool:
        """Changes the number of a photo the cloud has not seen yet. False if it may have."""
        return (
            self._exec(
                """UPDATE photos SET phone_e164=? WHERE id=? AND state IN ('held', 'pending')
                   AND registered_at IS NULL""",
                (phone_e164, photo_id),
            )
            == 1
        )

    def revoke_link(self, photo_id: str) -> None:
        """Fix number made the cloud revoke the token the Pi made; the QR code stops working.
        The cloud mints the replacement link and sends it by SMS; the Pi never learns it."""
        self._exec(
            "UPDATE photos SET link_revoked_at=? WHERE id=? AND link_revoked_at IS NULL",
            (time.time(), photo_id),
        )

    def set_phone(self, photo_id: str, phone_e164: str) -> None:
        self._exec("UPDATE photos SET phone_e164=? WHERE id=?", (phone_e164, photo_id))

    # --- Uploader ----------------------------------------------------------------------------

    def next_due(self, now: float | None = None) -> sqlite3.Row | None:
        return self._one(
            """SELECT * FROM photos WHERE state='pending' AND next_attempt_at <= ?
               ORDER BY released_at, created_at LIMIT 1""",
            (time.time() if now is None else now,),
        )

    def next_wake_at(self) -> float | None:
        row = self._one("SELECT MIN(next_attempt_at) AS t FROM photos WHERE state='pending'")
        return row["t"] if row else None

    def reset_uploading(self) -> int:
        return self._exec("UPDATE photos SET state='pending' WHERE state='uploading'")

    def mark_uploading(self, photo_id: str) -> None:
        self._exec("UPDATE photos SET state='uploading' WHERE id=?", (photo_id,))

    def set_step(
        self,
        photo_id: str,
        step: str,
        upload_url: str | None = None,
        upload_expires_at: float | None = None,
    ) -> None:
        self._exec(
            """UPDATE photos SET step=?, upload_url=?, upload_expires_at=?,
                   registered_at=CASE WHEN ?='register' THEN registered_at
                                 ELSE COALESCE(registered_at, ?) END
               WHERE id=?""",
            (step, upload_url, upload_expires_at, step, time.time(), photo_id),
        )

    def mark_sent(self, photo_id: str, status: PhotoStatus, now: float | None = None) -> None:
        now = time.time() if now is None else now
        with self._tx() as conn:
            conn.execute(
                """UPDATE photos SET state='sent', step='done', upload_url=NULL,
                       upload_expires_at=NULL, last_error=NULL, confirmed_at=?
                   WHERE id=?""",
                (now, photo_id),
            )
            self._write_status(conn, status, now)

    def mark_retry(self, photo_id: str, error: str, next_attempt_at: float) -> None:
        self._exec(
            """UPDATE photos SET state='pending', attempts=attempts+1, last_error=?,
                   next_attempt_at=? WHERE id=? AND state='uploading'""",
            (error[:500], next_attempt_at, photo_id),
        )

    def mark_attention(self, photo_id: str, error: str) -> None:
        self._exec(
            "UPDATE photos SET state='attention', last_error=? WHERE id=?",
            (error[:500], photo_id),
        )

    def requeue(self, photo_id: str) -> None:
        """Start the three steps again, e.g. when the cloud says it has never seen the photo."""
        self._exec(
            """UPDATE photos SET state='pending', step='register', upload_url=NULL,
                   upload_expires_at=NULL, confirmed_at=NULL, next_attempt_at=?
               WHERE id=? AND purged_at IS NULL""",
            (time.time(), photo_id),
        )

    # --- Cloud status ------------------------------------------------------------------------

    @staticmethod
    def _write_status(conn: sqlite3.Connection, status: PhotoStatus, now: float) -> None:
        conn.execute(
            """UPDATE photos SET cloud_photo=?, cloud_sms=?, cloud_phone_masked=?,
                   cloud_link_active=?, cloud_updated_at=?, status_checked_at=?
               WHERE id=?""",
            (
                status.photo,
                status.sms,
                status.phone_masked,
                int(status.link_active),
                iso(status.updated_at),
                now,
                status.photo_id,
            ),
        )

    def set_cloud_status(self, status: PhotoStatus, now: float | None = None) -> None:
        with self._tx() as conn:
            self._write_status(conn, status, now or time.time())

    def ids_to_refresh(self, since: float, limit: int = 100) -> list[str]:
        rows = self._all(
            """SELECT id FROM photos WHERE state='sent' AND created_at >= ?
               ORDER BY created_at DESC LIMIT ?""",
            (since, limit),
        )
        return [r["id"] for r in rows]

    # --- iPad status, heartbeat --------------------------------------------------------------

    def recent(self, since: float) -> list[sqlite3.Row]:
        return self._all(
            """SELECT * FROM photos WHERE created_at >= ? AND state != 'held'
               ORDER BY created_at DESC""",
            (since,),
        )

    def queue_stats(self, now: float | None = None) -> tuple[int, int | None]:
        """Photos not yet confirmed by the cloud, and the age in seconds of the oldest."""
        now = time.time() if now is None else now
        row = self._one(
            """SELECT COUNT(*) AS n, MIN(COALESCE(released_at, created_at)) AS oldest
               FROM photos WHERE state IN ('pending', 'uploading')"""
        )
        if not row or not row["n"]:
            return 0, None
        return row["n"], max(0, int(now - row["oldest"]))

    def attention_count(self) -> int:
        row = self._one("SELECT COUNT(*) AS n FROM photos WHERE state='attention'")
        return row["n"] if row else 0

    def last_capture_at(self) -> str | None:
        row = self._one("SELECT captured_at FROM photos ORDER BY created_at DESC LIMIT 1")
        return row["captured_at"] if row else None

    # --- Retention ---------------------------------------------------------------------------

    def to_purge(self, confirmed_before: float) -> list[str]:
        rows = self._all(
            """SELECT id FROM photos WHERE confirmed_at IS NOT NULL AND confirmed_at < ?
               AND purged_at IS NULL""",
            (confirmed_before,),
        )
        return [r["id"] for r in rows]

    def mark_purged(self, photo_id: str, now: float | None = None) -> None:
        now = time.time() if now is None else now
        self._exec(
            """UPDATE photos SET phone_e164=NULL, upload_url=NULL, purged_at=?,
                   original_deleted_at=COALESCE(original_deleted_at, ?)
               WHERE id=?""",
            (now, now, photo_id),
        )

    def originals_before(self, created_before: float) -> list[str]:
        rows = self._all(
            """SELECT id FROM photos WHERE created_at < ? AND original_deleted_at IS NULL""",
            (created_before,),
        )
        return [r["id"] for r in rows]

    def mark_original_deleted(self, photo_id: str, now: float | None = None) -> None:
        self._exec(
            "UPDATE photos SET original_deleted_at=? WHERE id=?",
            (time.time() if now is None else now, photo_id),
        )

    # --- Device commands from the heartbeat --------------------------------------------------

    def remember_command(self, command_id: str, kind: str) -> bool:
        """True the first time a command id is seen."""
        with self._tx() as conn:
            cur = conn.execute(
                "INSERT OR IGNORE INTO device_commands (id, type, received_at) VALUES (?, ?, ?)",
                (command_id, kind, time.time()),
            )
            return cur.rowcount == 1

    # --- Start-up ----------------------------------------------------------------------------

    def reconcile(self, files: PhotoFiles) -> ReconcileReport:
        """After a crash or power cut: resume interrupted uploads, flag rows whose file is gone,
        and remove photo folders that never got a row (a crash between write and insert)."""
        with self._tx() as conn:
            reset = conn.execute(
                "UPDATE photos SET state='pending' WHERE state='uploading'"
            ).rowcount
            rows = conn.execute(
                "SELECT id FROM photos WHERE state IN ('held', 'pending')"
            ).fetchall()
            missing = [r["id"] for r in rows if not files.web(r["id"]).is_file()]
            for photo_id in missing:
                conn.execute(
                    "UPDATE photos SET state='attention', last_error=? WHERE id=?",
                    (MISSING_FILE_ERROR, photo_id),
                )
            known = {r["id"] for r in conn.execute("SELECT id FROM photos").fetchall()}
        orphans = [d for d in files.list_ids() if d not in known]
        for photo_id in orphans:
            files.delete_all(photo_id)
        for photo_id in known:
            stray = files.dir(photo_id)
            if stray.is_dir():
                for tmp in stray.glob("*.tmp"):
                    tmp.unlink(missing_ok=True)
        return ReconcileReport(reset_uploading=reset, missing_files=missing, orphan_dirs=orphans)
