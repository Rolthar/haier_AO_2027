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


def test_countdown_events_and_review(
    client: TestClient, station: Station, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Every state change the flow publishes, recorded as it happens (under the flow lock), so
    no countdown step can be missed however busy the machine is. A listener that reads the
    latest snapshot after waking may legitimately skip steps: SSE sends the latest state."""
    phases: list[tuple[str, Any]] = []
    real_changed = station.flow._changed

    def record() -> None:
        real_changed()
        s = station.flow.session
        if s is not None:
            phases.append((s.phase, s.count))

    monkeypatch.setattr(station.flow, "_changed", record)
    session = client.post("/api/sessions", json={}).json()["session"]
    assert client.post(f"/api/sessions/{session['id']}/shoot").status_code == 202
    wait_for(lambda: client.get("/api/state").json()["session"]["phase"] == "review")
    assert phases == [
        ("ready", None),
        ("countdown", 3),
        ("countdown", 3),
        ("countdown", 2),
        ("countdown", 1),
        ("capturing", 0),
        ("review", None),
    ]

    state = client.get("/api/state").json()["session"]
    preview = client.get(state["take"]["previewUrl"])
    assert preview.status_code == 200 and preview.headers["content-type"] == "image/jpeg"
    assert (state["take"]["width"], state["take"]["height"]) == (1152, 2048)
    assert "link" not in state  # email only: no QR code or link on the iPad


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
        json={"email": "kim@gmail.com", "emailConfirmed": True, "consent": True},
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
    station.db.release(photo_id, "kim@gmail.com", "v1")
    assert station.uploader.run_once(now=FAR_FUTURE).value == "sent"
    assert client.get("/api/photos/recent").json()["photos"][0]["state"] == "email_sent"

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
    assert item["emailMasked"] == "k•••@gmail.com"
    assert "kim@" not in json.dumps(body)

    http.network_down = False
    station.uploader.run_once(now=FAR_FUTURE)
    body = client.get("/api/photos/recent").json()
    assert body["online"] is True and body["banner"] is None
    assert body["photos"][0]["state"] == "email_sent"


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


def fix(client: TestClient, photo_id: str, email: str) -> httpx.Response:
    return client.post(f"/api/photos/{photo_id}/fix-email", json={"email": email})


def test_fix_email_before_any_register_changes_it_on_the_booth(
    client: TestClient, station: Station, cloud: FakeCloud
) -> None:
    session = shoot_and_use(client)
    photo_id = session["take"]["photoId"]
    finish(client, photo_id)
    r = fix(client, photo_id, " Kim.Lee@Gmail.com ")
    assert r.json() == {"result": "applied_on_booth", "emailMasked": "k•••@gmail.com"}
    assert cloud.calls["command"] == 0
    station.uploader.run_once(now=FAR_FUTURE)
    assert cloud.photos[photo_id].email == "kim.lee@gmail.com"


def test_fix_email_while_5g_is_down_changes_it_on_the_booth(
    client: TestClient, station: Station, cloud: FakeCloud, http: FlakyClient
) -> None:
    """Register attempts that never connected can't have reached the cloud, so the docent can
    still fix the address while the uploader keeps retrying offline."""
    session = shoot_and_use(client)
    photo_id = session["take"]["photoId"]
    finish(client, photo_id)
    http.network_down = True
    for _ in range(3):
        assert station.uploader.run_once(now=FAR_FUTURE).value == "retry"
    r = fix(client, photo_id, "kim.lee@gmail.com")
    assert r.status_code == 200, r.text
    assert r.json()["result"] == "applied_on_booth"
    http.network_down = False
    assert station.uploader.run_once(now=FAR_FUTURE).value == "sent"
    assert cloud.photos[photo_id].email == "kim.lee@gmail.com"
    assert cloud.calls["command"] == 0 and cloud.emails_sent[photo_id] == 1


def test_fix_email_after_an_unanswered_register_goes_through_the_cloud(
    client: TestClient, station: Station, cloud: FakeCloud, http: FlakyClient
) -> None:
    """Register may have reached the cloud with the old address even without a reply."""
    session = shoot_and_use(client)
    photo_id = session["take"]["photoId"]
    finish(client, photo_id)
    http.next_errors = [(httpx.ReadTimeout("no reply"), True)]  # cloud got it, reply lost
    assert station.uploader.run_once(now=FAR_FUTURE).value == "retry"
    assert cloud.photos[photo_id].email == "kim@gmail.com"
    r = fix(client, photo_id, "kim.lee@gmail.com")
    assert r.status_code == 200, r.text
    assert r.json()["result"] == "applied"
    assert cloud.photos[photo_id].email == "kim.lee@gmail.com"
    # The upload then completes and the email goes to the new address only.
    station.uploader.run_once(now=FAR_FUTURE)
    assert cloud.photos[photo_id].uploaded and cloud.photos[photo_id].email == "kim.lee@gmail.com"


def test_fix_email_after_upload(client: TestClient, station: Station, cloud: FakeCloud) -> None:
    session = shoot_and_use(client)
    photo_id = session["take"]["photoId"]
    finish(client, photo_id)
    station.uploader.run_once(now=FAR_FUTURE)
    r = fix(client, photo_id, "Lee.Kim@Outlook.com")
    assert r.status_code == 200, r.text
    assert r.json() == {"result": "applied", "emailMasked": "l•••@outlook.com", "delivery": "sent"}
    assert cloud.photos[photo_id].email == "lee.kim@outlook.com"
    assert cloud.emails_sent[photo_id] == 2
    assert station.db.get(photo_id)["email"] == "lee.kim@outlook.com"
    sent = list(cloud.commands_seen.values())
    assert sent[0]["type"] == "fix_email" and sent[0]["adultConfirmed"] is True


def test_fix_email_refuses_a_bad_address(client: TestClient, station: Station) -> None:
    photo_id = sent_photo(client, station)
    r = fix(client, photo_id, "kim@gmail")
    assert r.status_code == 422 and "email address" in r.json()["error"]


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
    assert cloud.emails_sent[photo_id] == 2


def test_resend_after_a_lost_reply_reuses_the_key(
    client: TestClient, station: Station, http: FlakyClient, cloud: FakeCloud
) -> None:
    """The cloud resent the email but the reply timed out. The docent retries: same key, so
    the cloud answers "duplicate" and no second email goes out."""
    photo_id = sent_photo(client, station)
    http.next_errors = [(httpx.ReadTimeout("no reply"), True)]
    r = client.post(f"/api/photos/{photo_id}/resend")
    assert r.status_code == 504
    assert "Not sure it went through" in r.json()["error"]
    assert "Nothing was changed" not in r.json()["error"]
    assert cloud.emails_sent[photo_id] == 2

    r = client.post(f"/api/photos/{photo_id}/resend")
    assert r.status_code == 200 and r.json()["result"] == "duplicate"
    assert cloud.emails_sent[photo_id] == 2
    assert len(cloud.commands_seen) == 1

    # Settled: the next Resend is a new intent with a new key.
    r = client.post(f"/api/photos/{photo_id}/resend")
    assert r.json()["result"] == "applied"
    assert cloud.emails_sent[photo_id] == 3


def test_resend_after_a_5xx_reuses_the_key(
    client: TestClient, station: Station, cloud: FakeCloud
) -> None:
    photo_id = sent_photo(client, station)
    cloud.fail_next("command", 502, after=True)
    r = client.post(f"/api/photos/{photo_id}/resend")
    assert r.status_code == 502 and "Not sure" in r.json()["error"]
    assert client.post(f"/api/photos/{photo_id}/resend").json()["result"] == "duplicate"
    assert cloud.emails_sent[photo_id] == 2


def test_fix_email_to_a_different_address_is_a_new_intent(
    client: TestClient, station: Station, http: FlakyClient, cloud: FakeCloud
) -> None:
    photo_id = sent_photo(client, station)
    http.next_errors = [(httpx.ReadTimeout("no reply"), False)]
    r = fix(client, photo_id, "kim.lee@gmail.com")
    assert r.status_code == 504
    r = fix(client, photo_id, "kim.lee@outlook.com")
    assert r.json()["result"] == "applied"
    assert cloud.photos[photo_id].email == "kim.lee@outlook.com"


# --- Email check and details ------------------------------------------------------------------


def test_email_check(client: TestClient) -> None:
    r = client.post("/api/email/check", json={"email": "  Kim@Gmial.com "})
    assert r.status_code == 200
    assert r.json() == {
        "email": "kim@gmial.com",
        "masked": "k•••@gmial.com",
        "suggestion": "kim@gmail.com",
    }
    r = client.post("/api/email/check", json={"email": "kim@gmail.com"})
    assert r.json()["suggestion"] is None
    for bad, message in [
        ("", "Type an email address."),
        ("Kim <kim@gmail.com>", "That doesn't look like an email address."),
        ("k@" + "a" * 250 + ".com", "That email address is too long."),
    ]:
        r = client.post("/api/email/check", json={"email": bad})
        assert r.status_code == 422 and r.json()["error"] == message
    assert client.post("/api/phone/check", json={"number": "0412345678"}).status_code in (
        404,
        405,
    )


def test_finish_needs_a_confirmed_address_and_consent(client: TestClient, station: Station) -> None:
    photo_id = shoot_and_use(client)["take"]["photoId"]
    url = f"/api/photos/{photo_id}/finish"
    good = {"email": "kim@gmail.com", "emailConfirmed": True, "consent": True}
    assert client.post(url, json=good | {"email": "kim@"}).status_code == 422
    r = client.post(url, json=good | {"emailConfirmed": False})
    assert r.status_code == 422 and "Read the address back" in r.json()["error"]
    assert client.post(url, json=good | {"consent": False}).status_code == 422
    assert station.db.get(photo_id)["state"] == "held"
    assert client.post(url, json=good).status_code == 200
    assert station.db.get(photo_id)["email"] == "kim@gmail.com"


def test_config_has_no_phone_settings(client: TestClient) -> None:
    body = client.get("/api/config").json()
    assert "countries" not in body and "defaultCountry" not in body
    assert "email" in body["consentText"]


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


def test_fake_camera_outside_dev_mode_is_a_loud_problem(
    settings: Settings, camera: FakeCamera, http: FlakyClient
) -> None:
    """CAMERA=auto falls back to the fake camera when Picamera2 can't be imported. In the
    booth (not dev mode) that must not pass quietly."""
    settings.dev_mode = False
    station = Station(settings, camera=camera, http=http)
    with TestClient(create_app(station=station, background=False)) as client:
        wait_for(station.camera_ok)
        health = client.get("/health")
        assert health.status_code == 503
        assert health.json()["problems"][0].startswith("Fake camera in use")
        assert health.json()["camera"]["fake"] is True
        assert "Fake camera in use" in client.get("/status").text


def test_fake_camera_in_dev_mode_is_fine(client: TestClient, station: Station) -> None:
    wait_for(station.camera_ok)
    health = client.get("/health").json()
    assert health["ok"] is True and health["problems"] == []
    assert "Fake camera in use" not in client.get("/status").text
