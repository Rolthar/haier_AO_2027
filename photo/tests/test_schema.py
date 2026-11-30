"""The JSON the Pi sends must match shared/json-schema/device-api, and the Pi must parse every
shared fixture. Patterns are checked with the `regex` module, as in
shared/scripts/validate_fixtures.py."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path

import pytest
from pydantic import BaseModel, ValidationError

from photo_station import models
from photo_station.fake_cloud import SchemaChecker
from photo_station.ids import new_link_token, new_uuid

from .conftest import FIXTURES_DIR, SCHEMA_DIR

SHA = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
NOW = datetime(2027, 1, 20, 3, 15, 10, 500000, tzinfo=UTC)


@pytest.fixture(scope="module")
def checker() -> SchemaChecker:
    return SchemaChecker(SCHEMA_DIR)


def register(**overrides: object) -> models.PhotoRegisterRequest:
    fields: dict[str, object] = {
        "photo_id": new_uuid(),
        "link_token": new_link_token(),
        "captured_at": NOW,
        "email": "kim@gmail.com",
        "minor_in_photo": False,
        "consent_version": "photo-delivery-v1",
        "sha256": SHA,
        "bytes": 512345,
        "frame_version": "placeholder-1",
    }
    fields.update(overrides)
    return models.PhotoRegisterRequest(**fields)  # type: ignore[arg-type]


REQUESTS = {
    "register": ("photo-register-request", lambda: register()),
    "register, child in the photo": (
        "photo-register-request",
        lambda: register(minor_in_photo=True, email="parent@outlook.com.au"),
    ),
    "complete": (
        "photo-complete-request",
        lambda: models.PhotoCompleteRequest(sha256=SHA, bytes=1),
    ),
    "fix email": (
        "photo-command-request",
        lambda: models.FixEmailCommand(
            idempotency_key=new_uuid(), issued_at=NOW, email="kim.nguyen@gmail.com"
        ),
    ),
    "resend": (
        "photo-command-request",
        lambda: models.ResendCommand(idempotency_key=new_uuid(), issued_at=NOW),
    ),
    "heartbeat, busy": (
        "heartbeat-request",
        lambda: models.PhotoHeartbeat(
            sent_at=NOW,
            app_version="0.1.0",
            uptime_s=3600,
            disk_free_mb=21000.5,
            cpu_temp_c=58.5,
            last_error="register failed",
            camera_ok=True,
            last_capture_at=NOW,
            queue_depth=2,
            oldest_pending_age_s=45,
        ),
    ),
    "heartbeat, empty": (
        "heartbeat-request",
        lambda: models.PhotoHeartbeat(
            sent_at=NOW,
            app_version="0.1.0",
            uptime_s=0,
            camera_ok=False,
            last_capture_at=None,
            queue_depth=0,
            oldest_pending_age_s=None,
        ),
    ),
}


@pytest.mark.parametrize("case", list(REQUESTS))
def test_requests_match_the_shared_schema(checker: SchemaChecker, case: str) -> None:
    schema, build = REQUESTS[case]
    data = build().to_json()
    assert checker.errors(schema, data) == []


def test_register_json_shape() -> None:
    data = register().to_json()
    assert data["email"] == "kim@gmail.com" and data["adultConfirmed"] is True
    assert data["capturedAt"] == "2027-01-20T03:15:10.500Z"


def test_heartbeat_sends_nulls_but_omits_optional_fields() -> None:
    data = REQUESTS["heartbeat, empty"][1]().to_json()
    assert data["lastCaptureAt"] is None and data["oldestPendingAgeS"] is None
    assert "diskFreeMb" not in data and "lastError" not in data
    assert data["kind"] == "photo"


def test_fix_email_carries_adult_confirmed() -> None:
    data = REQUESTS["fix email"][1]().to_json()
    assert data["adultConfirmed"] is True


def test_register_needs_an_adults_email(checker: SchemaChecker) -> None:
    with pytest.raises(ValidationError):
        register(email=None)
    with pytest.raises(ValidationError):
        register(adult_confirmed=False)
    # And the shared schema agrees.
    no_email = {k: v for k, v in register().to_json().items() if k != "email"}
    assert checker.errors("photo-register-request", no_email)
    child = register().to_json() | {"adultConfirmed": False}
    assert checker.errors("photo-register-request", child)


def test_schema_catches_a_wrong_message(checker: SchemaChecker) -> None:
    bad = register().to_json() | {"linkToken": "short"}
    assert checker.errors("photo-register-request", bad)


FIXTURE_MODELS: dict[str, type[BaseModel] | object] = {
    "api-error": models.ApiError,
    "heartbeat-request--photo": models.PhotoHeartbeat,
    "heartbeat-response": models.HeartbeatResponse,
    "photo-register-request": models.PhotoRegisterRequest,
    "photo-register-response": models.PhotoRegisterResponse,
    "photo-complete-request": models.PhotoCompleteRequest,
    "photo-complete-response": models.PhotoCompleteResponse,
    "photo-command-request--fix-email": models.FixEmailCommand,
    "photo-command-request--resend": models.ResendCommand,
    "photo-command-response": models.PhotoCommandResponse,
    "photo-status-response": models.PhotoStatusResponse,
}


@pytest.mark.parametrize("name", sorted(FIXTURE_MODELS))
def test_parses_shared_fixtures(name: str) -> None:
    model = FIXTURE_MODELS[name]
    path: Path = FIXTURES_DIR / f"{name}.json"
    parsed = model.model_validate_json(path.read_bytes())  # type: ignore[attr-defined]
    assert parsed is not None


@pytest.mark.parametrize("name", sorted(FIXTURE_MODELS))
def test_fixtures_match_their_schema(checker: SchemaChecker, name: str) -> None:
    data = json.loads((FIXTURES_DIR / f"{name}.json").read_text())
    assert checker.errors(name.split("--")[0], data) == []


def test_every_photo_fixture_is_covered() -> None:
    photo = {
        p.stem
        for p in FIXTURES_DIR.glob("*.json")
        if p.stem.startswith(("photo-", "api-error", "heartbeat-response"))
        or p.stem == "heartbeat-request--photo"
    }
    assert photo == set(FIXTURE_MODELS)


def test_responses_ignore_unknown_fields_and_lowercase_ids() -> None:
    data = {
        "photoId": "019AD3C4-0A11-7D42-8B3E-5C6D7E8F9A0B",
        "photo": "uploaded",
        "delivery": "bounced",
        "emailMasked": None,
        "linkActive": True,
        "updatedAt": "2027-01-20T03:16:05.120Z",
        "somethingNew": 1,
    }
    status = models.PhotoStatus.model_validate(data)
    assert status.photo_id == "019ad3c4-0a11-7d42-8b3e-5c6d7e8f9a0b"


def test_round_trip_keeps_register_fixture() -> None:
    path = FIXTURES_DIR / "photo-register-request.json"
    parsed = models.PhotoRegisterRequest.model_validate_json(path.read_bytes())
    original = json.loads(path.read_text())
    out = parsed.to_json()
    # The Pi sends UTC; the instant is the same as the fixture's +11:00 time.
    assert out.pop("capturedAt") == "2027-01-20T03:15:10.500Z"
    original.pop("capturedAt")
    assert out == original


@pytest.mark.parametrize(
    "email",
    ["Kim@gmail.com", " kim@gmail.com", "kim@gmail.com\n", "kim@gmail", "kïm@gmail.com", ""],
)
def test_email_must_be_normalised_like_the_shared_schema(
    checker: SchemaChecker, email: str
) -> None:
    with pytest.raises(ValidationError):
        register(email=email)
    bad = register().to_json() | {"email": email}
    assert checker.errors("photo-register-request", bad)
