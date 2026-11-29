from __future__ import annotations

import time

import pytest
from fastapi.testclient import TestClient

from photo_station.app import Station
from photo_station.backoff import backoff_delay
from photo_station.fake_cloud import FakeCloud
from photo_station.uploader import Outcome

from .conftest import FAR_FUTURE, shoot_and_use


def test_no_delay_before_a_failure() -> None:
    assert backoff_delay(0) == 0


@pytest.mark.parametrize(
    ("failures", "low", "high"),
    [(1, 1, 2), (2, 2, 4), (3, 4, 8), (5, 16, 32), (8, 128, 256), (9, 150, 300), (50, 150, 300)],
)
def test_doubles_with_jitter_up_to_the_cap(failures: int, low: float, high: float) -> None:
    assert backoff_delay(failures, 2, 300, rand=lambda: 0.0) == low
    assert backoff_delay(failures, 2, 300, rand=lambda: 0.999999) == pytest.approx(high, rel=1e-5)


def test_never_exceeds_five_minutes() -> None:
    assert max(backoff_delay(n) for n in range(1, 200) for _ in range(5)) <= 300


def test_huge_failure_count_does_not_overflow() -> None:
    assert backoff_delay(10_000, rand=lambda: 1.0) == 300


def test_uploader_waits_and_resets(
    client: TestClient, station: Station, cloud: FakeCloud, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("photo_station.backoff.random.random", lambda: 0.0)
    session = shoot_and_use(client)
    photo_id = session["take"]["photoId"]
    client.post(f"/api/photos/{photo_id}/finish", json={"consent": True})
    cloud.fail_next("register", 503, times=3)
    up = station.uploader

    delays = []
    for _ in range(3):
        before = time.time()
        assert up.run_once(now=FAR_FUTURE) is Outcome.RETRY
        delays.append(round(up.blocked_until - before))
        row = station.db.get(photo_id)
        assert row["next_attempt_at"] == pytest.approx(up.blocked_until, abs=0.5)
    assert delays == [1, 2, 4]  # half of 2, 4, 8 s with zero jitter
    # Not due yet: the photo waits for its backoff.
    assert up.run_once() is Outcome.IDLE
    assert up.run_once(now=FAR_FUTURE) is Outcome.SENT
    assert up.failures == 0 and up.blocked_until == 0
