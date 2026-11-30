"""sd_notify without a dependency: READY=1, STATUS= and the watchdog ping.

The watchdog is fed only while camera frames keep arriving, so a hung camera makes systemd
restart the service (photo/deploy/photo-station.service).
"""

from __future__ import annotations

import logging
import os
import socket
import threading
from collections.abc import Callable

log = logging.getLogger(__name__)


def notify(message: str) -> bool:
    address = os.environ.get("NOTIFY_SOCKET")
    if not address:
        return False
    if address.startswith("@"):
        address = "\0" + address[1:]
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as sock:
            sock.connect(address)
            sock.sendall(message.encode())
        return True
    except OSError as exc:
        log.warning("sd_notify failed: %s", exc)
        return False


def watchdog_interval_s() -> float | None:
    """Half of WatchdogSec, or None when systemd is not watching."""
    usec = os.environ.get("WATCHDOG_USEC")
    if not usec:
        return None
    pid = os.environ.get("WATCHDOG_PID")
    if pid and int(pid) != os.getpid():
        return None
    return int(usec) / 1_000_000 / 2


class Watchdog:
    def __init__(self, healthy: Callable[[], bool], interval_s: float) -> None:
        self.healthy = healthy
        self.interval_s = interval_s
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        self._thread = threading.Thread(target=self._run, name="watchdog", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()

    def _run(self) -> None:
        while not self._stop.wait(self.interval_s):
            if self.healthy():
                notify("WATCHDOG=1")
            else:
                log.error("Camera frames stopped: not feeding the systemd watchdog")
                notify("STATUS=Camera frames stopped")
