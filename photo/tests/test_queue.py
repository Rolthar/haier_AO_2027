"""Durable write and the start-up reconcile after a simulated crash."""

from __future__ import annotations

import hashlib
import os
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from photo_station import storage
from photo_station.app import Station
from photo_station.db import MISSING_FILE_ERROR, Database, NewPhoto
from photo_station.ids import new_link_token, new_uuid
from photo_station.storage import PhotoFiles, durable_write

from .conftest import shoot_and_use, wait_for


def new_photo(data: bytes = b"jpeg") -> NewPhoto:
    return NewPhoto(
        id=new_uuid(),
        link_token=new_link_token(),
        captured_at="2027-01-20T03:15:10.500Z",
        minor_in_photo=False,
        frame_version="test",
        sha256=hashlib.sha256(data).hexdigest(),
        bytes=len(data),
    )


def test_sqlite_is_wal_with_full_sync(tmp_path: Path) -> None:
    db = Database(tmp_path / "q.db")
    assert db.pragma("journal_mode") == "wal"
    assert db.pragma("synchronous") == 2  # FULL
    assert db.pragma("secure_delete") == 1


def test_durable_write_order(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    events: list[str] = []
    real_fsync, real_replace = os.fsync, os.replace

    def fsync(fd: int) -> None:
        kind = "dir" if os.path.isdir(f"/proc/self/fd/{fd}") else "file"
        events.append(f"fsync-{kind}")
        real_fsync(fd)

    def replace(src: str, dst: str) -> None:
        events.append("replace")
        real_replace(src, dst)

    monkeypatch.setattr(storage.os, "fsync", fsync)
    monkeypatch.setattr(storage.os, "replace", replace)
    target = tmp_path / "web.jpg"
    durable_write(target, b"hello")
    assert target.read_bytes() == b"hello"
    assert not (tmp_path / "web.jpg.tmp").exists()
    assert events == ["fsync-file", "replace", "fsync-dir"]


def test_crash_before_rename_leaves_no_file_and_no_row(
    client: TestClient, station: Station, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Power cut after writing the .tmp but before the rename: no row may point at the photo."""

    def crash(src: str, dst: str) -> None:
        raise OSError("power cut")

    session = client.post("/api/sessions", json={}).json()["session"]
    client.post(f"/api/sessions/{session['id']}/shoot")
    wait_for(lambda: client.get("/api/state").json()["session"]["phase"] == "review")
    photo_id = client.get("/api/state").json()["session"]["take"]["photoId"]
    monkeypatch.setattr(storage.os, "replace", crash)
    with pytest.raises(OSError):
        client.post(f"/api/sessions/{session['id']}/use")
    assert station.db.get(photo_id) is None
    assert not station.files.web(photo_id).exists()
    assert (station.files.dir(photo_id) / "web.jpg.tmp").exists()

    # Restart: reconcile removes the half-written folder, which never got a row.
    report = station.db.reconcile(station.files)
    assert report.orphan_dirs == [photo_id]
    assert not station.files.dir(photo_id).exists()


def test_use_writes_file_before_row(client: TestClient, station: Station) -> None:
    session = shoot_and_use(client)
    photo_id = session["take"]["photoId"]
    row = station.db.get(photo_id)
    assert row is not None and row["state"] == "held"
    data = station.files.web(photo_id).read_bytes()
    assert hashlib.sha256(data).hexdigest() == row["sha256"]
    assert len(data) == row["bytes"]


def test_reconcile_after_crash(tmp_path: Path) -> None:
    files = PhotoFiles(tmp_path / "photos")
    files.ensure_root()
    db = Database(tmp_path / "queue.db")

    interrupted = new_photo()
    files.write_web(interrupted.id, b"jpeg")
    db.insert_held(interrupted)
    db.release(interrupted.id, "+61412345678", "v1")
    db.mark_uploading(interrupted.id)

    lost = new_photo()
    files.write_web(lost.id, b"jpeg")
    db.insert_held(lost)
    db.release(lost.id, "+61412345678", "v1")
    files.delete_all(lost.id)  # the card lost the file

    held = new_photo()
    files.write_web(held.id, b"jpeg")
    db.insert_held(held)
    (files.dir(held.id) / "original.jpg.tmp").write_bytes(b"half")

    orphan = new_uuid()
    files.dir(orphan).mkdir()
    (files.dir(orphan) / "web.jpg.tmp").write_bytes(b"half")

    # Simulated crash: the process dies without closing anything. A new process opens the
    # same database file.
    del db
    db2 = Database(tmp_path / "queue.db")
    report = db2.reconcile(files)

    assert report.reset_uploading == 1
    assert db2.get(interrupted.id)["state"] == "pending"
    assert report.missing_files == [lost.id]
    lost_row = db2.get(lost.id)
    assert lost_row["state"] == "attention"
    assert lost_row["last_error"] == MISSING_FILE_ERROR
    assert db2.get(held.id)["state"] == "held"
    assert not (files.dir(held.id) / "original.jpg.tmp").exists()
    assert report.orphan_dirs == [orphan]
    assert not files.dir(orphan).exists()
    # Queue depth counts the resumed upload only (held ones are not queued yet).
    assert db2.queue_stats()[0] == 1


def test_failed_commit_is_rolled_back(tmp_path: Path) -> None:
    db = Database(tmp_path / "q.db")
    conn = db._conn
    conn.execute("CREATE TABLE parent (id INTEGER PRIMARY KEY)")
    conn.execute(
        "CREATE TABLE child (pid INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED)"
    )
    with pytest.raises(sqlite3.IntegrityError), db._tx() as tx:
        tx.execute("INSERT INTO child VALUES (42)")  # fails only at COMMIT
    assert not conn.in_transaction
    # The connection is usable again.
    photo = new_photo()
    db.insert_held(photo)
    assert db.get(photo.id) is not None
