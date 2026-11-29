from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from photo_station.phone import PhoneOk, format_phone, mask_phone, parse_phone

from .conftest import finish, shoot_and_use


@pytest.mark.parametrize(
    ("typed", "e164"),
    [
        ("0412 345 678", "+61412345678"),
        ("0412345678", "+61412345678"),
        ("+61 412 345 678", "+61412345678"),
        ("61412345678", "+61412345678"),
        ("+64 21 123 4567", "+64211234567"),
        ("+44 7400 123456", "+447400123456"),
        ("+1 415 555 2671", "+14155552671"),  # US: fixed line or mobile
    ],
)
def test_valid_mobiles(typed: str, e164: str) -> None:
    result = parse_phone(typed)
    assert isinstance(result, PhoneOk)
    assert result.e164 == e164


def test_other_default_country() -> None:
    result = parse_phone("021 123 4567", "NZ")
    assert result.ok and result.e164 == "+64211234567"


@pytest.mark.parametrize(
    ("typed", "reason"),
    [
        ("", "empty"),
        ("   ", "empty"),
        ("0412 345", "invalid"),
        ("hello", "invalid"),
        ("O412 345 678", "invalid"),  # letter O, never silently reinterpreted
        ("0412 345 678 ext 9", "invalid"),
        ("03 9123 4567", "not_mobile"),  # Melbourne landline
        ("1300 123 456", "not_mobile"),
    ],
)
def test_rejected(typed: str, reason: str) -> None:
    result = parse_phone(typed)
    assert not result.ok and result.reason == reason


def test_mask_and_format() -> None:
    assert mask_phone("+61412345678") == "+61 4•• ••• 678"
    assert format_phone("+61412345678") == "+61 412 345 678"


def test_check_endpoint(client: TestClient) -> None:
    ok = client.post("/api/phone/check", json={"number": "0412345678"})
    assert ok.json() == {"e164": "+61412345678", "formatted": "+61 412 345 678", "country": "AU"}
    bad = client.post("/api/phone/check", json={"number": "03 9123 4567"})
    assert bad.status_code == 422
    assert "mobile" in bad.json()["error"]


def test_finish_stores_e164(client: TestClient) -> None:
    session = shoot_and_use(client)
    photo_id = session["take"]["photoId"]
    finish(client, photo_id, "0412 345 678")
    station = client.app.state.station  # type: ignore[attr-defined]
    assert station.db.get(photo_id)["phone_e164"] == "+61412345678"


def post_finish(client: TestClient, photo_id: str, **body: object) -> int:
    fields = {"phone": "0412345678", "numberConfirmed": True, "consent": True} | body
    return client.post(f"/api/photos/{photo_id}/finish", json=fields).status_code


def test_a_number_is_required(client: TestClient) -> None:
    photo_id = shoot_and_use(client)["take"]["photoId"]
    assert post_finish(client, photo_id, phone="") == 422
    missing = client.post(
        f"/api/photos/{photo_id}/finish", json={"numberConfirmed": True, "consent": True}
    )
    assert missing.status_code == 422
    assert post_finish(client, photo_id, phone="03 9123 4567") == 422  # landline


def test_read_back_must_be_confirmed(client: TestClient) -> None:
    photo_id = shoot_and_use(client)["take"]["photoId"]
    assert post_finish(client, photo_id, numberConfirmed=False) == 422
    assert post_finish(client, photo_id) == 200


def test_consent_is_required(client: TestClient) -> None:
    photo_id = shoot_and_use(client)["take"]["photoId"]
    assert post_finish(client, photo_id, consent=False) == 422


def test_child_in_photo_uses_the_responsible_adults_number(client: TestClient) -> None:
    session = shoot_and_use(client, minor=True)
    assert session["minorInPhoto"] is True
    photo_id = session["take"]["photoId"]
    finish(client, photo_id)
    row = client.app.state.station.db.get(photo_id)  # type: ignore[attr-defined]
    assert row["adult_confirmed"] == 1 and row["minor_in_photo"] == 1
