from __future__ import annotations

import json
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from photo_station.app import Station, create_app
from photo_station.camera import FakeCamera
from photo_station.config import Settings
from photo_station.fake_cloud import SCHEMA_DIR, FakeCloud, create_fake_cloud_app
from photo_station.light import PhotoLight

SHARED = SCHEMA_DIR.parents[1]
FIXTURES_DIR = SHARED / "fixtures" / "device-api"
FAR_FUTURE = time.time() + 10 * 365 * 86400


class FlakyClient(TestClient):
    """The fake cloud in process, plus a switch that makes every call a network error."""

    network_down = False

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        #: Raised by the next requests, in order. With `after=True` the request is processed
        #: first and only the reply is lost (a read timeout).
        self.next_errors: list[tuple[Exception, bool]] = []

    def request(self, method: str, url: Any, *args: Any, **kwargs: Any) -> httpx.Response:  # type: ignore[override]
        if self.network_down:
            raise httpx.ConnectError("Network is unreachable")
        if self.next_errors:
            error, after = self.next_errors.pop(0)
            if after:
                kwargs.pop("timeout", None)
                super().request(method, url, *args, **kwargs)
            raise error
        kwargs.pop("timeout", None)  # TestClient warns about per-request timeouts
        return super().request(method, url, *args, **kwargs)


def load_schema(name: str) -> dict[str, Any]:
    return json.loads((SCHEMA_DIR / f"{name}.json").read_text())


def load_fixture(name: str) -> dict[str, Any]:
    return json.loads((FIXTURES_DIR / f"{name}.json").read_text())


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    return Settings(
        _env_file=None,
        data_dir=tmp_path / "data",
        calibration_path=tmp_path / "data" / "calibration.json",
        web_dist=tmp_path / "no-web",
        cloud_base_url="http://testserver",
        device_token="test-token",
        countdown_step_s=0.01,
        flash_settle_s=0.0,
        dev_mode=True,
        lan_checks="Nowhere=http://127.0.0.1:9/",
        lan_check_timeout_s=0.5,
        backoff_base_s=2.0,
    )


@pytest.fixture
def cloud() -> FakeCloud:
    assert SCHEMA_DIR.is_dir(), "shared/json-schema/device-api is missing"
    cloud = FakeCloud(base_url="http://testserver", device_token="test-token")
    assert cloud.checker is not None, "the fake cloud must check every message"
    return cloud


@pytest.fixture
def http(cloud: FakeCloud) -> FlakyClient:
    return FlakyClient(create_fake_cloud_app(cloud), base_url="http://testserver")


@pytest.fixture
def camera() -> FakeCamera:
    return FakeCamera(still_size=(2304, 1296), lores_size=(384, 216), rotation=90, fps=50)


class FakePin:
    """Stands in for the GPIO pin: records every switch of the photo light."""

    def __init__(self) -> None:
        self.events: list[str] = []

    def on(self) -> None:
        self.events.append("on")

    def off(self) -> None:
        self.events.append("off")

    def close(self) -> None:
        self.events.append("close")


@pytest.fixture
def pin() -> FakePin:
    return FakePin()


@pytest.fixture
def station(settings: Settings, camera: FakeCamera, http: FlakyClient, pin: FakePin) -> Station:
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    light = PhotoLight(0, settings.data_dir / "flash-off", settings.flash_max_on_s, device=pin)
    return Station(settings, camera=camera, http=http, light=light)


@pytest.fixture
def client(station: Station) -> Iterator[TestClient]:
    with TestClient(create_app(station=station, background=False)) as client:
        yield client


def wait_for(predicate: Any, timeout: float = 10.0) -> Any:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(0.02)
    raise AssertionError("timed out")


def shoot_and_use(client: TestClient, minor: bool = False) -> dict[str, Any]:
    """Runs the iPad flow up to the details screen and returns the session snapshot."""
    session = client.post("/api/sessions", json={"minorInPhoto": minor}).json()
    sid = session["session"]["id"]
    assert client.post(f"/api/sessions/{sid}/shoot").status_code == 202
    wait_for(lambda: client.get("/api/state").json()["session"]["phase"] == "review")
    used = client.post(f"/api/sessions/{sid}/use")
    assert used.status_code == 200, used.text
    return used.json()["session"]


def finish(client: TestClient, photo_id: str, email: str = "Kim@Gmail.com") -> None:
    """Send: the address, its read-back confirmed, and the consent tick."""
    r = client.post(
        f"/api/photos/{photo_id}/finish",
        json={"email": email, "emailConfirmed": True, "consent": True},
    )
    assert r.status_code == 200, r.text
