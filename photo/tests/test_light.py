import time
from pathlib import Path

from fastapi.testclient import TestClient

from photo_station.light import PhotoLight

from .conftest import FakePin, wait_for


def shoot(client: TestClient) -> None:
    sid = client.post("/api/sessions", json={"minorInPhoto": False}).json()["session"]["id"]
    assert client.post(f"/api/sessions/{sid}/shoot").status_code == 202
    wait_for(lambda: client.get("/api/state").json()["session"]["phase"] == "review")


def test_light_is_on_for_the_photo_and_off_after(client: TestClient, pin: FakePin) -> None:
    assert client.get("/api/state").json()["flash"] is True
    shoot(client)
    wait_for(lambda: pin.events and pin.events[-1] == "off")
    assert pin.events.count("on") == 1
    assert pin.events.index("on") < len(pin.events) - 1


def test_flash_toggle_off_keeps_the_light_dark(client: TestClient, pin: FakePin) -> None:
    assert client.post("/api/flash", json={"on": False}).json()["flash"] is False
    shoot(client)
    assert "on" not in pin.events
    assert client.post("/api/flash", json={"on": True}).json()["flash"] is True


def test_lock_measures_with_the_light_on(client: TestClient, pin: FakePin) -> None:
    client.post("/api/camera/unlock")
    pin.events.clear()
    assert client.post("/api/camera/lock").json()["locked"] is True
    assert pin.events[0] == "on" and pin.events[-1] == "off"


def test_light_switches_itself_off(tmp_path: Path) -> None:
    pin = FakePin()
    light = PhotoLight(0, tmp_path / "flash-off", max_on_s=0.05, device=pin)
    assert light.on() is True
    time.sleep(0.3)
    assert pin.events == ["on", "off"] and light.lit is False
