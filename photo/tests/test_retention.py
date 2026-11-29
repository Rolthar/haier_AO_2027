from __future__ import annotations

from datetime import datetime, time
from pathlib import Path
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient

from photo_station.app import Station
from photo_station.calibration import Calibration, load_calibration, lock_exposure, save_calibration
from photo_station.retention import Retention, last_close_of_day

from .conftest import FAR_FUTURE, finish, shoot_and_use, wait_for

MEL = ZoneInfo("Australia/Melbourne")


def send_photo(client: TestClient, station: Station) -> str:
    session = shoot_and_use(client)
    photo_id = session["take"]["photoId"]
    finish(client, photo_id)
    wait_for(lambda: station.files.original(photo_id).is_file())
    station.uploader.run_once(now=FAR_FUTURE)
    return photo_id


def test_purges_24_hours_after_cloud_confirms(client: TestClient, station: Station) -> None:
    photo_id = send_photo(client, station)
    confirmed = station.db.get(photo_id)["confirmed_at"]
    retention = Retention(station.db, station.files, 24, time(23, 0), "Australia/Melbourne")

    assert retention.run_once(now=confirmed + 23.9 * 3600)[0] == 0
    assert station.files.web(photo_id).is_file()
    assert station.db.get(photo_id)["phone_e164"] == "+61412345678"

    assert retention.run_once(now=confirmed + 24.1 * 3600)[0] == 1
    row = station.db.get(photo_id)
    assert row["phone_e164"] is None
    assert row["purged_at"] is not None
    assert not station.files.dir(photo_id).exists()
    assert row["link_token"] is None  # the download token is cleared too
    # A second sweep finds nothing.
    assert retention.run_once(now=confirmed + 48 * 3600) == (0, 0)


def test_unconfirmed_photos_are_purged_after_72_hours(client: TestClient, station: Station) -> None:
    session = shoot_and_use(client)
    photo_id = session["take"]["photoId"]
    finish(client, photo_id)  # queued, never uploaded (5G down for days)
    created = station.db.get(photo_id)["created_at"]
    retention = Retention(station.db, station.files, 24, time(23, 0), "Australia/Melbourne", 72)

    retention.run_once(now=created + 71 * 3600)
    assert station.files.web(photo_id).is_file()
    assert station.db.get(photo_id)["phone_e164"] == "+61412345678"

    assert retention.run_once(now=created + 73 * 3600)[0] == 1
    row = station.db.get(photo_id)
    assert row["phone_e164"] is None and row["link_token"] is None
    assert row["state"] == "attention" and row["purged_at"] is not None
    assert not station.files.dir(photo_id).exists()
    # Nothing is left to upload.
    assert station.uploader.run_once(now=FAR_FUTURE).value == "idle"


def test_original_deleted_at_close_of_day(client: TestClient, station: Station) -> None:
    photo_id = send_photo(client, station)
    created = station.db.get(photo_id)["created_at"]
    retention = Retention(station.db, station.files, 24, time(23, 0), "Australia/Melbourne")
    # Pick "now" as the first close of day after the photo, minus or plus a minute.
    close = last_close_of_day(datetime.fromtimestamp(created + 86400, MEL), time(23, 0), MEL)
    if close.timestamp() < created:
        close = last_close_of_day(
            datetime.fromtimestamp(created + 2 * 86400, MEL), time(23, 0), MEL
        )
    assert retention.run_once(now=close.timestamp() - 60)[1] == 0
    assert station.files.original(photo_id).is_file()
    assert retention.run_once(now=close.timestamp() + 60)[1] == 1
    assert not station.files.original(photo_id).exists()
    assert station.files.web(photo_id).is_file()  # the web copy waits for its own 24 h


def test_last_close_of_day() -> None:
    evening = datetime(2027, 1, 20, 22, 0, tzinfo=MEL)
    assert last_close_of_day(evening, time(23, 0), MEL) == datetime(2027, 1, 19, 23, 0, tzinfo=MEL)
    late = datetime(2027, 1, 20, 23, 30, tzinfo=MEL)
    assert last_close_of_day(late, time(23, 0), MEL) == datetime(2027, 1, 20, 23, 0, tzinfo=MEL)


def test_lock_exposure_rounds_to_flicker_free_steps() -> None:
    assert lock_exposure(10_000, 2.0) == (10_000, 2.0)
    assert lock_exposure(14_000, 2.0) == (10_000, 2.8)  # shorter exposure, more gain
    assert lock_exposure(16_000, 2.0) == (20_000, 1.6)
    assert lock_exposure(3_000, 4.0) == (10_000, 1.2)  # never shorter than one step
    assert lock_exposure(33_000, 1.0) == (30_000, 1.1)


def test_calibration_round_trip(tmp_path: Path) -> None:
    path = tmp_path / "calibration.json"
    assert load_calibration(path) is None
    save_calibration(path, Calibration(exposure_time_us=20_000, analogue_gain=1.5))
    loaded = load_calibration(path)
    assert loaded is not None and loaded.exposure_time_us == 20_000
    controls = loaded.controls()
    assert controls["AeEnable"] is False and controls["AwbEnable"] is False
    path.write_text("{not json")
    assert load_calibration(path) is None
