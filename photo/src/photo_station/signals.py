"""A change counter that threads bump and that both threads and asyncio tasks can wait on.

Async waiters get an `asyncio.Event` set through `call_soon_threadsafe`, so a long-lived SSE or
MJPEG connection never holds a worker thread. (Waiting with `asyncio.to_thread` would park one
default-executor thread per open connection, and a dozen iPad tabs could starve the server.)
"""

from __future__ import annotations

import asyncio
import contextlib
import threading


class Signal:
    def __init__(self) -> None:
        self._cond = threading.Condition()
        self._async_waiters: set[tuple[asyncio.AbstractEventLoop, asyncio.Event]] = set()
        self.seq = 0

    def bump(self) -> None:
        with self._cond:
            self.seq += 1
            self._cond.notify_all()
            waiters = list(self._async_waiters)
        for loop, event in waiters:
            with contextlib.suppress(RuntimeError):  # the loop has closed
                loop.call_soon_threadsafe(event.set)

    def wait(self, after: int, timeout: float) -> int:
        """Blocks a thread until `seq > after` or the timeout. Returns the current seq."""
        with self._cond:
            self._cond.wait_for(lambda: self.seq > after, timeout)
            return self.seq

    async def wait_async(self, after: int, timeout: float) -> int:
        """The same, without holding a thread."""
        loop = asyncio.get_running_loop()
        event = asyncio.Event()
        item = (loop, event)
        with self._cond:
            if self.seq > after:
                return self.seq
            self._async_waiters.add(item)
        try:
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(event.wait(), timeout)
        finally:
            with self._cond:
                self._async_waiters.discard(item)
        return self.seq

    @property
    def async_waiters(self) -> int:
        return len(self._async_waiters)
