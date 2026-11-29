"""The iPad API end to end with the fake camera and the fake cloud."""

from __future__ import annotations

import json
import os
import threading
import time
from collections.abc import Iterator
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from photo_station.app import Station, create_app
from photo_station.camera import FakeCamera
from photo_station.config import Settings
from photo_station.db import NewPhoto
from photo_station.fake_cloud import FakeCloud
from photo_station.ids import new_link_token, new_uuid

from .conftest import FAR_FUTURE, FlakyClient, finish, shoot_and_use, wait_for

# --- Shoot flow -------------------------------------------------------------------------------


def test_countdown_events_and_review(client: TestClient, station: Station) -> None:
    phases: list[tuple[str, Any]] = []

    def listen() -> None:
        last = -1
        while len(phases) < 50:
            seq = station.flow.events.wait(last, 2.0)
            if seq == last:
                return
            last = seq
            snap = station.flow.snapshot()
            if snap["session"]:
                phases.append((snap["session"]["phase"], snap["session"]["count"]))
                if snap["session"]["phase"] == "review":
                    return

    session = client.post("/api/sessions", json={}).json()["session"]
    listener = threading.Thread(target=listen)
    listener.start()
    assert client.post(f"/api/sessions/{session['id']}/shoot").status_code == 202
    listener.join(10)
    assert ("countdown", 3) in phases and ("countdown", 1) in phases
    assert phases[-1][0] == "review"
    assert phases.index(("countdown", 3)) < phases.index(("countdown", 1))

    state = client.get("/api/state").json()["session"]
    preview = client.get(state["take"]["previewUrl"])
    assert preview.status_code == 200 and preview.headers["content-type"] == "image/jpeg"
    assert (state["take"]["width"], state["take"]["height"]) == (1152, 2048)
    assert "link" not in state  # SMS only: no QR code or link on the iPad


def test_no_qr_route(client: TestClient) -> None:
    assert client.get("/api/qr/AAAAAAAAAAAAAAAA.svg").status_code == 404


def test_retake_discards_the_take(client: TestClient, station: Station) -> None:
    sid = client.post("/api/sessions", json={}).json()["session"]["id"]
    client.post(f"/api/sessions/{sid}/shoot")
    wait_for(lambda: client.get("/api/state").json()["session"]["phase"] == "review")
    first = client.get("/api/state").json()["session"]["take"]["photoId"]
    assert client.post(f"/api/sessions/{sid}/retake").json()["session"]["phase"] == "ready"
    assert client.get(f"/api/photos/{first}/web.jpg").status_code == 404
    client.post(f"/api/sessions/{sid}/shoot")
    wait_for(lambda: client.get("/api/state").json()["session"]["phase"] == "review")
    second = client.get("/api/state").json()["session"]["take"]["photoId"]
    assert second != first
    assert station.db.get(first) is None
    assert station.files.list_ids() == []  # takes never touch the disk


def test_wrong_phase_is_refused(client: TestClient) -> None:
    sid = client.post("/api/sessions", json={}).json()["session"]["id"]
    r = client.post(f"/api/sessions/{sid}/use")
    assert r.status_code == 409 and "error" in r.json()
    assert client.post("/api/sessions/nope/shoot").status_code == 404


def test_second_start_does_not_delete_the_current_photo(
    client: TestClient, station: Station
) -> None:
    session = shoot_and_use(client)
    photo_id = session["take"]["photoId"]
    r = client.post("/api/sessions", json={})
    assert r.status_code == 409
    assert "in progress" in r.json()["error"]
    assert station.db.get(photo_id)["state"] == "held"
    assert client.get("/api/state").json()["session"]["id"] == session["id"]

    # Only after the docent confirmed it.
    r = client.post("/api/sessions", json={"discardCurrent": True})
    assert r.status_code == 200
    assert station.db.get(photo_id) is None
    assert not station.files.dir(photo_id).exists()


def test_second_start_refused_during_review(client: TestClient) -> None:
    sid = client.post("/api/sessions", json={}).json()["session"]["id"]
    client.post(f"/api/sessions/{sid}/shoot")
    wait_for(lambda: client.get("/api/state").json()["session"]["phase"] == "review")
    assert client.post("/api/sessions", json={}).status_code == 409
    # A session that hasn't taken a photo yet can simply be replaced.
    client.post(f"/api/sessions/{sid}/retake")
    assert client.post("/api/sessions", json={}).status_code == 200


def test_send_clears_the_session(client: TestClient, station: Station) -> None:
    session = shoot_and_use(client)
    finish(client, session["take"]["photoId"])
    assert client.get("/api/state").json()["session"] is None
    assert station.db.get(session["take"]["photoId"])["state"] == "pending"
    r = client.post(
        f"/api/photos/{session['take']['photoId']}/finish",
        json={"phone": "0412345678", "numberConfirmed": True, "consent": True},
    )
    assert r.status_code == 409


def test_discard_deletes_an_unfinished_photo(client: TestClient, station: Station) -> None:
    session = shoot_and_use(client)
    photo_id = session["take"]["photoId"]
    client.post(f"/api/sessions/{session['id']}/discard")
    assert station.db.get(photo_id) is None
    assert not station.files.dir(photo_id).exists()


def test_original_is_not_saved_after_a_discard(client: TestClient, station: Station) -> None:
    session = shoot_and_use(client)
    photo_id = session["take"]["photoId"]
    client.post(f"/api/sessions/{session['id']}/discard")
    from PIL import Image

    station.flow._save_original(photo_id, Image.new("RGB", (64, 32)))  # a late writer
    assert not station.files.dir(photo_id).exists()


def test_maintenance_removes_orphan_folders(station: Station, client: TestClient) -> None:
    orphan = new_uuid()
    station.files.write_original(orphan, b"late")
    station.maintenance_once(retention=False)
    assert station.files.dir(orphan).exists()  # too young: may be mid-write
    old = time.time() - 120
    os.utime(station.files.dir(orphan), (old, old))
    station.maintenance_once(retention=False)
    assert not station.files.dir(orphan).exists()


def test_unfinished_photo_expires(client: TestClient, station: Station) -> None:
    session = shoot_and_use(client)
    photo_id = session["take"]["photoId"]
    station.flow.expire(now_wall=time.time() + station.settings.held_timeout_s - 60)
    assert station.db.get(photo_id) is not None
    station.flow.expire(now_wall=time.time() + station.settings.held_timeout_s + 60)
    assert station.db.get(photo_id) is None
    assert client.get("/api/state").json()["session"] is None


def test_sse_sends_state(client: TestClient) -> None:
    got: list[dict[str, Any]] = []

    def read() -> None:
        with client.stream("GET", "/api/events") as r:
            assert r.headers["content-type"].startswith("text/event-stream")
            for line in r.iter_lines():
                if line.startswith("data: "):
                    got.append(json.loads(line[6:]))
                    return

    reader = threading.Thread(target=read, daemon=True)
    reader.start()
    reader.join(10)
    assert got and "session" in got[0] and got[0]["paused"] is False


# --- Preview and camera -----------------------------------------------------------------------


def test_snapshot(client: TestClient) -> None:
    wait_for(lambda: client.app.state.station.camera_ok())  # type: ignore[attr-defined]
    r = client.get("/snapshot.jpg")
    assert r.status_code == 200 and r.content[:2] == b"\xff\xd8"


def test_mjpeg(client: TestClient, station: Station) -> None:
    assert station.pump.viewers == 0
    parts: list[bytes] = []

    def read() -> None:
        with client.stream("GET", "/stream.mjpg") as r:
            assert r.headers["content-type"].startswith("multipart/x-mixed-replace")
            buffer = b""
            for chunk in r.iter_bytes():
                buffer += chunk
                if buffer.count(b"--frame") >= 2:
                    parts.append(buffer)
                    return

    reader = threading.Thread(target=read, daemon=True)
    reader.start()
    reader.join(10)
    assert parts and b"Content-Type: image/jpeg" in parts[0] and b"\xff\xd8" in parts[0]


def test_camera_health(client: TestClient, station: Station, camera: FakeCamera) -> None:
    wait_for(station.camera_ok)
    assert client.get("/health").json()["camera"]["framesFlowing"] is True
    camera.stalled = True
    station.settings.frame_stale_s = 0.3
    wait_for(lambda: not station.camera_ok(), 5)
    assert client.get("/health").status_code == 503
    camera.stalled = False
    wait_for(station.camera_ok, 5)


@pytest.fixture
def no_camera_client(
    settings: Settings, camera: FakeCamera, http: FlakyClient
) -> Iterator[tuple[TestClient, Station, FakeCamera]]:
    camera.missing = True
    settings.camera_reopen_s = 0.1
    station = Station(settings, camera=camera, http=http)
    with TestClient(create_app(station=station, background=False)) as client:
        yield client, station, camera


def test_station_runs_without_a_camera(
    no_camera_client: tuple[TestClient, Station, FakeCamera], cloud: FakeCloud
) -> None:
    client, station, camera = no_camera_client
    time.sleep(0.3)
    health = client.get("/health")
    assert health.status_code == 503
    assert "Camera not available" in health.json()["camera"]["error"]
    assert "Camera not available" in client.get("/status").text
    sid = client.post("/api/sessions", json={}).json()["session"]["id"]
    assert client.post(f"/api/sessions/{sid}/shoot").status_code == 503

    # Uploads and the status list still work: a photo queued before the camera went.
    photo_id = new_uuid()
    station.files.write_web(photo_id, b"jpeg-bytes")
    import hashlib

    station.db.insert_held(
        NewPhoto(
            photo_id,
            new_link_token(),
            "2027-01-20T03:15:10.500Z",
            False,
            "test",
            hashlib.sha256(b"jpeg-bytes").hexdigest(),
            10,
        )
    )
    station.db.release(photo_id, "+61412345678", "v1")
    assert station.uploader.run_once(now=FAR_FUTURE).value == "sent"
    assert client.get("/api/photos/recent").json()["photos"][0]["state"] == "sms_sent"

    # The camera comes back without a restart.
    camera.missing = False
    wait_for(station.camera_ok, 5)
    assert client.get("/health").status_code == 200


# --- Status tab and commands ------------------------------------------------------------------


def test_recent_list_and_offline_banner(
    client: TestClient, station: Station, http: FlakyClient
) -> None:
    session = shoot_and_use(client)
    finish(client, session["take"]["photoId"])
    http.network_down = True
    station.uploader.run_once(now=FAR_FUTURE)
    body = client.get("/api/photos/recent").json()
    assert body["online"] is False
    assert body["waiting"] == 1
    assert body["banner"]["text"].startswith("5G offline, 1 photo waiting")
    item = body["photos"][0]
    assert item["state"] == "saved" and item["label"] == "Saved on booth"
    assert item["phoneMasked"] == "+61 4•• ••• 678"
    assert "0412" not in json.dumps(body) and "412345678" not in json.dumps(body)

    http.network_down = False
    station.uploader.run_once(now=FAR_FUTURE)
    body = client.get("/api/photos/recent").json()
    assert body["online"] is True and body["banner"] is None
    assert body["photos"][0]["state"] == "sms_sent"


def test_token_rejected_hint(client: TestClient, station: Station, cloud: FakeCloud) -> None:
    cloud.device_token = "rotated"
    with pytest.raises(Exception, match="401"):
        station.sync.send_heartbeat()
    body = client.get("/api/photos/recent").json()
    assert body["tokenRejected"] is True
    assert "device token" in body["banner"]["text"]
    assert "device token" in client.get("/status").text
    cloud.device_token = "test-token"
    station.sync.send_heartbeat()
    assert client.get("/api/photos/recent").json()["tokenRejected"] is False


def test_fix_number_before_any_register_changes_it_on_the_booth(
    client: TestClient, station: Station, cloud: FakeCloud
) -> None:
    session = shoot_and_use(client)
    photo_id = session["take"]["photoId"]
    finish(client, photo_id)
    r = client.post(f"/api/photos/{photo_id}/fix-number", json={"number": "0412345679"})
    assert r.json()["result"] == "applied_on_booth"
    assert cloud.calls["command"] == 0
    station.uploader.run_once(now=FAR_FUTURE)
    assert cloud.photos[photo_id].phone == "+61412345679"


def test_fix_number_after_an_unanswered_register_goes_through_the_cloud(
    client: TestClient, station: Station, cloud: FakeCloud, http: FlakyClient
) -> None:
    """Register may have reached the cloud with the old number even without a reply."""
    session = shoot_and_use(client)
    photo_id = session["take"]["photoId"]
    finish(client, photo_id)
    http.next_errors = [(httpx.ReadTimeout("no reply"), True)]  # cloud got it, reply lost
    assert station.uploader.run_once(now=FAR_FUTURE).value == "retry"
    assert cloud.photos[photo_id].phone == "+61412345678"
    r = client.post(f"/api/photos/{photo_id}/fix-number", json={"number": "0412345679"})
    assert r.status_code == 200, r.text
    assert r.json()["result"] == "applied"
    assert cloud.photos[photo_id].phone == "+61412345679"
    # The upload then completes and the SMS goes to the new number only.
    station.uploader.run_once(now=FAR_FUTURE)
    assert cloud.photos[photo_id].uploaded and cloud.photos[photo_id].phone == "+61412345679"


def test_fix_number_after_upload(client: TestClient, station: Station, cloud: FakeCloud) -> None:
    session = shoot_and_use(client)
    photo_id = session["take"]["photoId"]
    finish(client, photo_id)
    station.uploader.run_once(now=FAR_FUTURE)
    r = client.post(f"/api/photos/{photo_id}/fix-number", json={"number": "0412 345 679"})
    assert r.status_code == 200, r.text
    assert r.json() | {"sms": None} == {
        "result": "applied",
        "phoneMasked": "+61 4•• ••• 679",
        "sms": None,
    }
    assert cloud.photos[photo_id].phone == "+61412345679"
    assert cloud.sms_sent[photo_id] == 2
    assert station.db.get(photo_id)["phone_e164"] == "+61412345679"
    sent = list(cloud.commands_seen.values())
    assert sent[0]["adultConfirmed"] is True


def sent_photo(client: TestClient, station: Station) -> str:
    session = shoot_and_use(client)
    photo_id = session["take"]["photoId"]
    finish(client, photo_id)
    station.uploader.run_once(now=FAR_FUTURE)
    return photo_id


def test_resend_when_offline_changes_nothing(
    client: TestClient, station: Station, http: FlakyClient, cloud: FakeCloud
) -> None:
    photo_id = sent_photo(client, station)
    http.network_down = True
    r = client.post(f"/api/photos/{photo_id}/resend")
    assert r.status_code == 503
    assert "Nothing was changed" in r.json()["error"]
    http.network_down = False
    r = client.post(f"/api/photos/{photo_id}/resend")
    assert r.status_code == 200 and r.json()["result"] == "applied"
    assert cloud.sms_sent[photo_id] == 2


def test_resend_after_a_lost_reply_reuses_the_key(
    client: TestClient, station: Station, http: FlakyClient, cloud: FakeCloud
) -> None:
    """The cloud resent the SMS but the reply timed out. The docent retries: same key, so the
    cloud answers "duplicate" and no second SMS goes out."""
    photo_id = sent_photo(client, station)
    http.next_errors = [(httpx.ReadTimeout("no reply"), True)]
    r = client.post(f"/api/photos/{photo_id}/resend")
    assert r.status_code == 504
    assert "Not sure it went through" in r.json()["error"]
    assert "Nothing was changed" not in r.json()["error"]
    assert cloud.sms_sent[photo_id] == 2

    r = client.post(f"/api/photos/{photo_id}/resend")
    assert r.status_code == 200 and r.json()["result"] == "duplicate"
    assert cloud.sms_sent[photo_id] == 2
    assert len(cloud.commands_seen) == 1

    # Settled: the next Resend is a new intent with a new key.
    r = client.post(f"/api/photos/{photo_id}/resend")
    assert r.json()["result"] == "applied"
    assert cloud.sms_sent[photo_id] == 3


def test_resend_after_a_5xx_reuses_the_key(
    client: TestClient, station: Station, cloud: FakeCloud
) -> None:
    photo_id = sent_photo(client, station)
    cloud.fail_next("command", 502, after=True)
    r = client.post(f"/api/photos/{photo_id}/resend")
    assert r.status_code == 502 and "Not sure" in r.json()["error"]
    assert client.post(f"/api/photos/{photo_id}/resend").json()["result"] == "duplicate"
    assert cloud.sms_sent[photo_id] == 2


def test_fix_number_to_a_different_number_is_a_new_intent(
    client: TestClient, station: Station, http: FlakyClient, cloud: FakeCloud
) -> None:
    photo_id = sent_photo(client, station)
    http.next_errors = [(httpx.ReadTimeout("no reply"), False)]
    r = client.post(f"/api/photos/{photo_id}/fix-number", json={"number": "0412345679"})
    assert r.status_code == 504
    r = client.post(f"/api/photos/{photo_id}/fix-number", json={"number": "0412345670"})
    assert r.json()["result"] == "applied"
    assert cloud.photos[photo_id].phone == "+61412345670"


# --- Heartbeat and booth status ---------------------------------------------------------------


def test_heartbeat_and_device_commands(
    client: TestClient, station: Station, cloud: FakeCloud
) -> None:
    session = shoot_and_use(client)
    finish(client, session["take"]["photoId"])
    pause = {"id": "6f1c2a9e-4b7d-4e2a-8c3f-1d2e3f4a5b01", "type": "pause", "message": "Back soon"}
    cloud.pending_device_commands = [pause]
    station.sync.send_heartbeat()
    beat = cloud.heartbeats[-1]
    assert beat["kind"] == "photo" and beat["queueDepth"] == 1
    assert beat["oldestPendingAgeS"] is not None
    assert client.get("/api/state").json()["paused"] is True
    assert client.post("/api/sessions", json={}).status_code == 503

    cloud.pending_device_commands = [
        pause,
        {"id": "6f1c2a9e-4b7d-4e2a-8c3f-1d2e3f4a5b02", "type": "resume"},
    ]
    station.sync.send_heartbeat()
    assert client.get("/api/state").json()["paused"] is False
    cloud.pending_device_commands = [pause]
    station.sync.send_heartbeat()
    assert client.get("/api/state").json()["paused"] is False


def test_booth_status_page(client: TestClient) -> None:
    r = client.get("/status")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/html")
    text = r.text
    assert "Photo camera" in text and "Nowhere" in text
    assert 'class="bad"' in text
    assert 'http-equiv="refresh"' in text
