"""The iPad API end to end with the fake camera and the fake cloud."""

from __future__ import annotations

import json
import threading
import time
from typing import Any

import qrcode
import qrcode.image.svg
from fastapi.testclient import TestClient

from photo_station.app import Station, qr_svg
from photo_station.fake_cloud import FakeCloud

from .conftest import FAR_FUTURE, FlakyClient, shoot_and_use, wait_for


def finish(client: TestClient, photo_id: str, phone: str | None = "0412345678") -> None:
    r = client.post(f"/api/photos/{photo_id}/finish", json={"consent": True, "phone": phone})
    assert r.status_code == 200, r.text


# --- QR code ----------------------------------------------------------------------------------


def test_qr_endpoint(client: TestClient) -> None:
    session = shoot_and_use(client)
    link = session["link"]
    token = link["linkToken"]
    assert len(token) == 16 and token.isalnum()
    assert link["downloadUrl"] == f"https://p.example.com/p/{token}"
    r = client.get(link["qrUrl"])
    assert r.status_code == 200
    assert r.headers["content-type"] == "image/svg+xml"
    assert r.content.startswith(b"<?xml") or b"<svg" in r.content[:200]
    # The SVG encodes exactly the download URL.
    assert r.content == qr_svg(f"https://p.example.com/p/{token}")
    reference = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M)
    reference.add_data(f"https://p.example.com/p/{token}")
    reference.make(fit=True)
    assert reference.version <= 3  # small enough to scan from a phone at arm's length


def test_qr_refuses_unknown_tokens(client: TestClient) -> None:
    assert client.get("/api/qr/AAAAAAAAAAAAAAAA.svg").status_code == 404
    assert client.get("/api/qr/short.svg").status_code == 404


def test_qr_works_before_upload(client: TestClient, station: Station, cloud: FakeCloud) -> None:
    session = shoot_and_use(client)
    assert cloud.calls["register"] == 0
    assert client.get(session["link"]["qrUrl"]).status_code == 200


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

    session = client.post("/api/sessions", json={"adult": True}).json()["session"]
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
    assert state["link"] is None  # no QR until "Use this one"


def test_retake_discards_the_take(client: TestClient, station: Station) -> None:
    sid = client.post("/api/sessions", json={"adult": True}).json()["session"]["id"]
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
    sid = client.post("/api/sessions", json={"adult": True}).json()["session"]["id"]
    r = client.post(f"/api/sessions/{sid}/use")
    assert r.status_code == 409 and "error" in r.json()
    assert client.post("/api/sessions/nope/shoot").status_code == 404


def test_done_clears_the_session(client: TestClient, station: Station) -> None:
    session = shoot_and_use(client)
    finish(client, session["take"]["photoId"])
    assert client.get("/api/state").json()["session"] is None
    assert station.db.get(session["take"]["photoId"])["state"] == "pending"
    # Done twice is refused.
    r = client.post(f"/api/photos/{session['take']['photoId']}/finish", json={"consent": True})
    assert r.status_code == 409


def test_discard_deletes_an_unfinished_photo(client: TestClient, station: Station) -> None:
    session = shoot_and_use(client)
    photo_id = session["take"]["photoId"]
    client.post(f"/api/sessions/{session['id']}/discard")
    assert station.db.get(photo_id) is None
    assert not station.files.dir(photo_id).exists()


def test_unfinished_photo_expires(client: TestClient, station: Station) -> None:
    session = shoot_and_use(client)
    photo_id = session["take"]["photoId"]
    station.flow.expire(now_wall=time.time() + station.settings.held_timeout_s - 60)
    assert station.db.get(photo_id) is not None
    station.flow.expire(now_wall=time.time() + station.settings.held_timeout_s + 60)
    assert station.db.get(photo_id) is None
    assert client.get("/api/state").json()["session"] is None


def test_sse_sends_state(client: TestClient, station: Station) -> None:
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


# --- Preview ----------------------------------------------------------------------------------


def test_snapshot(client: TestClient) -> None:
    r = client.get("/snapshot.jpg")
    assert r.status_code == 200 and r.content[:2] == b"\xff\xd8"


def test_mjpeg_encodes_only_while_watched(client: TestClient, station: Station) -> None:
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


def test_camera_health(client: TestClient, station: Station, camera: Any) -> None:
    assert client.get("/health").json()["camera"]["framesFlowing"] is True
    camera.stalled = True
    station.settings.frame_stale_s = 0.3
    wait_for(lambda: not station.camera_ok(), 5)
    assert client.get("/health").status_code == 503
    camera.stalled = False
    wait_for(station.camera_ok, 5)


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


def test_fix_number_before_upload_changes_it_on_the_booth(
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


def test_fix_number_after_upload_relays_and_revokes_the_qr(
    client: TestClient, station: Station, cloud: FakeCloud
) -> None:
    session = shoot_and_use(client)
    photo_id = session["take"]["photoId"]
    qr_url = session["link"]["qrUrl"]
    finish(client, photo_id)
    station.uploader.run_once(now=FAR_FUTURE)
    r = client.post(f"/api/photos/{photo_id}/fix-number", json={"number": "0412 345 679"})
    assert r.status_code == 200, r.text
    assert r.json()["result"] == "applied"
    assert r.json()["phoneMasked"] == "+61 4•• ••• 679"
    assert cloud.photos[photo_id].phone == "+61412345679"
    assert cloud.sms_sent[photo_id] == 2
    assert station.db.get(photo_id)["phone_e164"] == "+61412345679"
    # The Pi's token was revoked in the cloud, so its QR code is no longer shown.
    assert client.get(qr_url).status_code == 404
    assert client.get("/api/photos/recent").json()["photos"][0]["qrRevoked"] is True


def test_fix_number_refused_for_a_child_photo(client: TestClient, station: Station) -> None:
    session = shoot_and_use(client, adult=False)
    photo_id = session["take"]["photoId"]
    finish(client, photo_id, phone=None)
    r = client.post(f"/api/photos/{photo_id}/fix-number", json={"number": "0412345679"})
    assert r.status_code == 422


def test_resend_fails_visibly_when_offline(
    client: TestClient, station: Station, http: FlakyClient, cloud: FakeCloud
) -> None:
    session = shoot_and_use(client)
    photo_id = session["take"]["photoId"]
    finish(client, photo_id)
    station.uploader.run_once(now=FAR_FUTURE)
    http.network_down = True
    r = client.post(f"/api/photos/{photo_id}/resend")
    assert r.status_code == 503
    assert "Couldn't reach the cloud" in r.json()["error"]
    http.network_down = False
    r = client.post(f"/api/photos/{photo_id}/resend")
    assert r.status_code == 200 and r.json()["result"] == "applied"
    assert cloud.sms_sent[photo_id] == 2
    keys = [c["idempotencyKey"] for c in cloud.commands_seen.values()]
    assert len(keys) == len(set(keys)) == 1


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
    assert beat["oldestPendingAgeS"] is not None and beat["cameraOk"] is True
    assert client.get("/api/state").json()["paused"] is True
    assert client.post("/api/sessions", json={"adult": True}).status_code == 503

    # The same command id again is ignored; resume works.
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
    assert 'class="bad"' in text  # the unreachable station is red
    assert 'http-equiv="refresh"' in text
