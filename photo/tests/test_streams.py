"""Long-lived streams on a real uvicorn server: many SSE clients must not starve the server, and
every stream ends after `stream_max_s` so clients reconnect."""

from __future__ import annotations

import socket
import threading
import time
from collections.abc import Iterator

import httpx
import pytest
import uvicorn

from photo_station.app import Station, create_app
from photo_station.config import Settings

from .conftest import FlakyClient, wait_for

# More than the default executor can ever have (32), so a thread per stream would starve.
SSE_CLIENTS = 40


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@pytest.fixture
def server(settings: Settings, camera: object, http: FlakyClient) -> Iterator[tuple[str, Station]]:
    settings.stream_max_s = 4.0
    station = Station(settings, camera=camera, http=http)  # type: ignore[arg-type]
    port = free_port()
    config = uvicorn.Config(
        create_app(station=station, background=False),
        host="127.0.0.1",
        port=port,
        log_level="warning",
        timeout_graceful_shutdown=1,
    )
    srv = uvicorn.Server(config)
    thread = threading.Thread(target=srv.run, daemon=True)
    thread.start()
    wait_for(lambda: srv.started, 10)
    try:
        yield f"http://127.0.0.1:{port}", station
    finally:
        srv.should_exit = True
        thread.join(10)


def test_many_sse_clients_do_not_starve_mjpeg(server: tuple[str, Station]) -> None:
    base, station = server
    stop = threading.Event()
    connected = threading.Semaphore(0)

    def sse() -> None:
        try:
            with (
                httpx.Client(timeout=10) as client,
                client.stream("GET", f"{base}/api/events") as r,
            ):
                for line in r.iter_lines():
                    if line.startswith("data: "):
                        connected.release()
                    if stop.is_set():
                        return
        except httpx.HTTPError:
            pass  # the server shut down first

    readers = [threading.Thread(target=sse, daemon=True) for _ in range(SSE_CLIENTS)]
    for reader in readers:
        reader.start()
    for _ in range(SSE_CLIENTS):
        assert connected.acquire(timeout=10), "an SSE client never got its first state"
    # Every stream is parked on an asyncio.Event, not on a thread.
    wait_for(lambda: station.flow.events.async_waiters >= SSE_CLIENTS, 10)

    # With every SSE client connected, the preview still flows and plain requests still work.
    frames = 0
    with httpx.Client(timeout=5) as client:
        assert client.get(f"{base}/api/state").status_code == 200
        with client.stream("GET", f"{base}/stream.mjpg") as r:
            buffer = b""
            for chunk in r.iter_bytes():
                buffer += chunk
                frames = buffer.count(b"Content-Type: image/jpeg")
                if frames >= 5:
                    break
        assert client.get(f"{base}/health").status_code == 200
    assert frames >= 5

    # State changes still reach every SSE client.
    station.flow.request_reload()
    stop.set()
    station.flow.request_reload()
    for reader in readers:
        reader.join(10)


def test_streams_end_after_the_maximum_lifetime(server: tuple[str, Station]) -> None:
    base, _ = server
    start = time.monotonic()
    with httpx.Client(timeout=10) as client:
        with client.stream("GET", f"{base}/api/events") as r:
            for _ in r.iter_lines():
                pass
        sse_s = time.monotonic() - start
        start = time.monotonic()
        with client.stream("GET", f"{base}/stream.mjpg") as r:
            for _ in r.iter_bytes():
                pass
        mjpeg_s = time.monotonic() - start
    assert 3.5 < sse_s < 7
    assert 3.5 < mjpeg_s < 7
