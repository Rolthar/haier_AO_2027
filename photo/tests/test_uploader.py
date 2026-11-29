"""The uploader against the fake cloud: retries, idempotency, resume after a restart."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from photo_station.app import Station
from photo_station.cloud import CloudClient
from photo_station.db import Database
from photo_station.fake_cloud import FakeCloud
from photo_station.storage import PhotoFiles
from photo_station.uploader import Outcome, Uploader

from .conftest import FAR_FUTURE, FlakyClient, finish, shoot_and_use, wait_for


def queue_photo(client: TestClient, phone: str = "0412 345 678") -> str:
    session = shoot_and_use(client)
    photo_id = session["take"]["photoId"]
    finish(client, photo_id, phone)
    return photo_id


def drain(uploader: Uploader, limit: int = 20) -> list[Outcome]:
    """Runs the uploader until the queue is empty, ignoring backoff waits."""
    outcomes = []
    for _ in range(limit):
        outcome = uploader.run_once(now=FAR_FUTURE)
        if outcome is Outcome.IDLE:
            return outcomes
        outcomes.append(outcome)
    raise AssertionError(f"queue did not drain: {outcomes}")


def test_happy_path(client: TestClient, station: Station, cloud: FakeCloud) -> None:
    photo_id = queue_photo(client)
    assert drain(station.uploader) == [Outcome.SENT]
    row = station.db.get(photo_id)
    assert row["state"] == "sent" and row["step"] == "done"
    assert row["cloud_sms"] == "sent"
    assert cloud.calls == {"register": 1, "put": 1, "complete": 1}
    assert cloud.sms_sent[photo_id] == 1
    stored = cloud.photos[photo_id]
    assert stored.stored == station.files.web(photo_id).read_bytes()
    assert stored.body["phoneE164"] == "+61412345678"
    assert stored.body["linkToken"] == row["link_token"]

    # Nothing more is sent: no duplicate complete.
    assert drain(station.uploader) == []
    assert cloud.calls["complete"] == 1


def test_held_photo_is_not_uploaded(client: TestClient, station: Station) -> None:
    shoot_and_use(client)
    assert station.uploader.run_once(now=FAR_FUTURE) is Outcome.IDLE


def test_retries_every_step_and_sends_one_sms(
    client: TestClient, station: Station, cloud: FakeCloud
) -> None:
    photo_id = queue_photo(client)
    cloud.fail_next("register", 500)
    cloud.fail_next("register", 429)
    cloud.fail_next("put", 503)
    # The cloud completes but the reply is lost: the Pi must retry, the cloud must not resend.
    cloud.fail_next("complete", 502, after=True)
    outcomes = drain(station.uploader)
    assert outcomes == [Outcome.RETRY] * 4 + [Outcome.SENT]
    assert cloud.calls["complete"] == 2
    assert cloud.sms_sent[photo_id] == 1
    row = station.db.get(photo_id)
    assert row["state"] == "sent"
    assert row["attempts"] == 4
    assert station.uploader.failures == 0


def test_lost_put_reply_counts_as_uploaded(
    client: TestClient, station: Station, cloud: FakeCloud
) -> None:
    """Storage kept the file but the reply was lost. The repeat PUT gets "Duplicate"."""
    photo_id = queue_photo(client)
    cloud.fail_next("put", 500, after=True)
    assert drain(station.uploader) == [Outcome.RETRY, Outcome.SENT]
    assert cloud.calls["put"] == 2
    assert cloud.calls["register"] == 2
    assert cloud.sms_sent[photo_id] == 1


def test_network_down_retries_forever(
    client: TestClient, station: Station, http: FlakyClient, cloud: FakeCloud
) -> None:
    photo_id = queue_photo(client)
    http.network_down = True
    for _ in range(12):
        assert station.uploader.run_once(now=FAR_FUTURE) is Outcome.RETRY
    row = station.db.get(photo_id)
    assert row["state"] == "pending"
    assert row["attempts"] == 12
    assert "unreachable" in row["last_error"]
    assert station.connectivity.online() is False
    http.network_down = False
    assert drain(station.uploader) == [Outcome.SENT]
    assert station.connectivity.online() is True


def test_rejected_request_needs_attention(
    client: TestClient, station: Station, cloud: FakeCloud
) -> None:
    photo_id = queue_photo(client)
    cloud.fail_next("register", 400)
    assert drain(station.uploader) == [Outcome.ATTENTION]
    assert station.db.get(photo_id)["state"] == "attention"
    assert station.db.attention_count() == 1


def test_auth_failure_is_retried(client: TestClient, station: Station, cloud: FakeCloud) -> None:
    queue_photo(client)
    cloud.device_token = "rotated"
    assert station.uploader.run_once(now=FAR_FUTURE) is Outcome.RETRY
    cloud.device_token = "test-token"
    assert drain(station.uploader) == [Outcome.SENT]


def test_uploads_in_order(client: TestClient, station: Station, cloud: FakeCloud) -> None:
    first = queue_photo(client)
    second = queue_photo(client, phone="+64 21 123 4567")
    drain(station.uploader)
    assert list(cloud.photos) == [first, second]
    assert cloud.photos[second].body["phoneE164"] == "+64211234567"
    assert cloud.sms_sent[second] == 1


def restart(station: Station, settings_dir: Path, http: FlakyClient) -> tuple[Database, Uploader]:
    """A new process: a fresh database connection, reconcile, a fresh uploader."""
    db = Database(station.settings.db_path)
    files = PhotoFiles(station.settings.photos_dir)
    db.reconcile(files)
    cloud = CloudClient(http, "http://testserver", "test-token")
    return db, Uploader(db, files, cloud)


def test_resumes_after_restart_mid_upload(
    client: TestClient, station: Station, cloud: FakeCloud, http: FlakyClient, tmp_path: Path
) -> None:
    photo_id = queue_photo(client)
    # Register and PUT succeed, then the network goes before complete.
    real_complete = station.cloud.complete

    def die(*args: object, **kwargs: object) -> None:
        raise SystemExit("power cut")

    station.cloud.complete = die  # type: ignore[method-assign]
    with pytest.raises(SystemExit):
        station.uploader.run_once(now=FAR_FUTURE)
    station.cloud.complete = real_complete  # type: ignore[method-assign]
    assert station.db.get(photo_id)["state"] == "uploading"
    assert station.db.get(photo_id)["step"] == "complete"

    db, uploader = restart(station, tmp_path, http)
    assert db.get(photo_id)["state"] == "pending"
    assert drain(uploader) == [Outcome.SENT]
    # Resumed at complete: no second register or PUT.
    assert cloud.calls == {"register": 1, "put": 1, "complete": 1}
    assert cloud.sms_sent[photo_id] == 1


def test_resumes_after_restart_before_put(
    client: TestClient, station: Station, cloud: FakeCloud, http: FlakyClient, tmp_path: Path
) -> None:
    photo_id = queue_photo(client)
    real_upload = station.cloud.upload

    def die(*args: object, **kwargs: object) -> None:
        raise SystemExit("power cut")

    station.cloud.upload = die  # type: ignore[method-assign]
    with pytest.raises(SystemExit):
        station.uploader.run_once(now=FAR_FUTURE)
    station.cloud.upload = real_upload  # type: ignore[method-assign]
    assert station.db.get(photo_id)["step"] == "put"

    _db, uploader = restart(station, tmp_path, http)
    assert drain(uploader) == [Outcome.SENT]
    # The saved signed URL was still valid, so no second register.
    assert cloud.calls == {"register": 1, "put": 1, "complete": 1}


def test_photo_deleted_in_the_cloud_is_not_uploaded_again(
    client: TestClient, station: Station, cloud: FakeCloud
) -> None:
    photo_id = queue_photo(client)
    drain(station.uploader)
    del cloud.photos[photo_id]  # the guest deleted it, or cloud retention removed it
    station.sync.refresh_status()
    row = station.db.get(photo_id)
    assert row["state"] == "attention"
    assert "no longer has" in row["last_error"]
    assert drain(station.uploader) == []
    assert photo_id not in cloud.photos
    # And the docent can't retry it either.
    assert client.post(f"/api/photos/{photo_id}/retry").status_code == 409
    item = client.get("/api/photos/recent").json()["photos"][0]
    assert item["canRetry"] is False


def test_404_at_register_is_retried(client: TestClient, station: Station, cloud: FakeCloud) -> None:
    photo_id = queue_photo(client)
    cloud.fail_next("register", 404)
    assert drain(station.uploader) == [Outcome.RETRY, Outcome.SENT]
    assert station.db.get(photo_id)["state"] == "sent"


def test_retry_requeues_an_attention_photo(
    client: TestClient, station: Station, cloud: FakeCloud
) -> None:
    photo_id = queue_photo(client)
    cloud.fail_next("register", 400)
    assert drain(station.uploader) == [Outcome.ATTENTION]
    item = client.get("/api/photos/recent").json()["photos"][0]
    assert item["state"] == "attention" and item["canRetry"] is True
    r = client.post(f"/api/photos/{photo_id}/retry")
    assert r.status_code == 200, r.text
    assert drain(station.uploader) == [Outcome.SENT]
    assert cloud.sms_sent[photo_id] == 1


def test_register_attempt_is_recorded_before_the_request(
    client: TestClient, station: Station, http: FlakyClient
) -> None:
    """Even if register never got an answer, the Pi must assume the cloud has the number."""
    photo_id = queue_photo(client)
    http.network_down = True
    assert station.uploader.run_once(now=FAR_FUTURE) is Outcome.RETRY
    row = station.db.get(photo_id)
    assert row["register_attempted_at"] is not None and row["registered_at"] is None


def test_status_refresh_updates_sms_state(
    client: TestClient, station: Station, cloud: FakeCloud
) -> None:
    photo_id = queue_photo(client)
    drain(station.uploader)
    cloud.photos[photo_id].sms = "delivered"
    assert station.sync.refresh_status() == 1
    recent = client.get("/api/photos/recent").json()
    item = recent["photos"][0]
    assert item["state"] == "delivered"
    assert item["label"] == "SMS delivered"
    assert item["phoneMasked"] == "+61 4•• ••• 678"


def test_thread_survives_an_internal_error(
    client: TestClient, station: Station, cloud: FakeCloud, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The real background thread: an unexpected error must not leave a photo stuck."""
    photo_id = queue_photo(client)
    calls = {"n": 0}
    real = station.cloud.register

    def flaky(request: object) -> object:
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("bug")
        return real(request)  # type: ignore[arg-type]

    monkeypatch.setattr(station.cloud, "register", flaky)
    monkeypatch.setattr("photo_station.uploader.backoff_delay", lambda *a: 0.05)
    station.uploader.start()
    try:
        wait_for(lambda: station.db.get(photo_id)["state"] == "sent", 10)
    finally:
        station.uploader.stop()
    assert calls["n"] == 2
