"""Power-cut-safe file writes: `.tmp`, fsync, os.replace, fsync the directory."""

from __future__ import annotations

import os
import shutil
import time
from pathlib import Path


def fsync_dir(path: Path) -> None:
    fd = os.open(path, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def durable_write(path: Path, data: bytes) -> None:
    """After this returns, `path` holds exactly `data`, even across a power cut. A crash part way
    leaves either the old file or none, plus perhaps a stray `.tmp` that reconcile removes."""
    tmp = path.with_name(path.name + ".tmp")
    try:
        with open(tmp, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        # Disk full part way: don't leave a partial .tmp taking up the last of the space.
        tmp.unlink(missing_ok=True)
        raise
    fsync_dir(path.parent)


def make_dir_durable(path: Path) -> None:
    """Creates `path` (one level) and makes its directory entry durable."""
    if path.is_dir():
        return
    path.mkdir(parents=True, exist_ok=True)
    fsync_dir(path.parent)


class PhotoFiles:
    """`{photos_dir}/{photo_id}/web.jpg` (framed, uploaded) and `original.jpg` (never uploaded)."""

    def __init__(self, photos_dir: Path) -> None:
        self.root = photos_dir

    def ensure_root(self) -> None:
        if not self.root.is_dir():
            self.root.mkdir(parents=True, exist_ok=True)
            fsync_dir(self.root.parent)

    def dir(self, photo_id: str) -> Path:
        return self.root / photo_id

    def web(self, photo_id: str) -> Path:
        return self.dir(photo_id) / "web.jpg"

    def original(self, photo_id: str) -> Path:
        return self.dir(photo_id) / "original.jpg"

    def write_web(self, photo_id: str, data: bytes) -> Path:
        make_dir_durable(self.dir(photo_id))
        path = self.web(photo_id)
        durable_write(path, data)
        return path

    def write_original(self, photo_id: str, data: bytes) -> Path:
        make_dir_durable(self.dir(photo_id))
        path = self.original(photo_id)
        durable_write(path, data)
        return path

    def delete_original(self, photo_id: str) -> None:
        self.original(photo_id).unlink(missing_ok=True)

    def delete_all(self, photo_id: str) -> None:
        shutil.rmtree(self.dir(photo_id), ignore_errors=True)
        if self.root.is_dir():
            fsync_dir(self.root)

    def remove_orphans(self, known: set[str], min_age_s: float = 0.0) -> list[str]:
        """Deletes photo folders that have no queue row. `min_age_s` spares a folder that is
        being written right now, before its row is inserted."""
        removed = []
        now = time.time()
        for photo_id in self.list_ids():
            if photo_id in known:
                continue
            try:
                age = now - self.dir(photo_id).stat().st_mtime
            except FileNotFoundError:
                continue
            if age >= min_age_s:
                self.delete_all(photo_id)
                removed.append(photo_id)
        return removed

    def list_ids(self) -> list[str]:
        if not self.root.is_dir():
            return []
        return [p.name for p in self.root.iterdir() if p.is_dir()]
