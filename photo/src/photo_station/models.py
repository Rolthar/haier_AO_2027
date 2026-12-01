"""Pydantic models for the device → cloud API (shared/src/device-api.ts).

Requests forbid unknown fields, so they match the JSON Schema export exactly. Responses ignore
unknown fields, so the cloud can add fields without breaking a Pi in the booth.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Any, ClassVar, Literal

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    PlainSerializer,
    StringConstraints,
)
from pydantic.alias_generators import to_camel

from .email_address import is_email
from .ids import UUID_RE

API_BASE = "/api/v1/device"
PHOTO_MAX_BYTES = 15_000_000
PHOTO_STATUS_MAX_IDS = 100


def iso(dt: datetime) -> str:
    """ISO 8601 in UTC with milliseconds and `Z`, the form the shared fixtures use."""
    return dt.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def utcnow() -> datetime:
    return datetime.now(UTC)


IsoDateTime = Annotated[AwareDatetime, PlainSerializer(iso, return_type=str)]
#: Lowercased after the check, so case variants are one key (as in shared/src/common.ts).
Uuid = Annotated[str, StringConstraints(pattern=UUID_RE.pattern), AfterValidator(str.lower)]
LinkToken = Annotated[str, StringConstraints(pattern=r"^[0-9A-Za-z]{16}$")]
Sha256Hex = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]


def _email(value: str) -> str:
    """EmailSchema in shared/src/email.ts: matched whole (a trailing newline is refused)."""
    if not is_email(value):
        raise ValueError("Expected a normalised email address")
    return value


#: A normalised address, as `email_address.parse_email` produces.
Email = Annotated[str, AfterValidator(_email)]
ConsentVersion = Annotated[str, StringConstraints(min_length=1, max_length=64)]
PhotoBytes = Annotated[int, Field(gt=0, le=PHOTO_MAX_BYTES)]
NonNegInt = Annotated[int, Field(ge=0)]


class _Request(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, validate_by_name=True, extra="forbid")

    #: Fields left out of the JSON when they are None. Every other None is sent as `null`.
    omit_if_none: ClassVar[frozenset[str]] = frozenset()

    def to_json(self) -> dict[str, Any]:
        data = self.model_dump(mode="json", by_alias=True)
        omit = {to_camel(name) for name in self.omit_if_none}
        return {k: v for k, v in data.items() if not (k in omit and v is None)}


class _Response(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, validate_by_name=True, extra="ignore")


# --- Errors -----------------------------------------------------------------------------------


class ApiErrorBody(_Response):
    code: Literal[
        "bad_request",
        "unauthorized",
        "forbidden",
        "not_found",
        "conflict",
        "rate_limited",
        "internal",
    ]
    message: str


class ApiError(_Response):
    error: ApiErrorBody


# --- Heartbeat --------------------------------------------------------------------------------


class PhotoHeartbeat(_Request):
    omit_if_none = frozenset({"disk_free_mb", "cpu_temp_c", "wifi_rssi_dbm", "last_error"})

    kind: Literal["photo"] = "photo"
    sent_at: IsoDateTime
    app_version: Annotated[str, StringConstraints(min_length=1, max_length=64)]
    uptime_s: NonNegInt
    disk_free_mb: Annotated[float, Field(ge=0)] | None = None
    cpu_temp_c: float | None = None
    wifi_rssi_dbm: float | None = None
    last_error: Annotated[str, StringConstraints(max_length=500)] | None = None
    camera_ok: bool
    last_capture_at: IsoDateTime | None
    queue_depth: NonNegInt
    oldest_pending_age_s: NonNegInt | None


class ReloadCommand(_Response):
    id: Uuid
    type: Literal["reload"]


class PauseCommand(_Response):
    id: Uuid
    type: Literal["pause"]
    message: str | None = None


class ResumeCommand(_Response):
    id: Uuid
    type: Literal["resume"]


DeviceCommand = Annotated[ReloadCommand | PauseCommand | ResumeCommand, Field(discriminator="type")]


class HeartbeatResponse(_Response):
    ok: Literal[True]
    server_time: AwareDatetime
    commands: list[DeviceCommand]


# --- Photos -----------------------------------------------------------------------------------

PhotoState = Literal["registered", "uploaded", "deleted"]
#: The photo email's state in the cloud. `bounced`: the address needs fixing.
DeliveryState = Literal["none", "queued", "sent", "delivered", "bounced", "failed"]


class PhotoRegisterRequest(_Request):
    """Photos go by email only, so every photo has an address, given by an adult: the guest, or
    the responsible adult when a child is in the photo."""

    photo_id: Uuid
    #: Made by the Pi at capture; the cloud stores it hashed as the first download link.
    link_token: LinkToken
    captured_at: IsoDateTime
    email: Email
    adult_confirmed: Literal[True] = True
    minor_in_photo: bool
    consent_version: ConsentVersion
    sha256: Sha256Hex
    bytes: PhotoBytes
    frame_version: Annotated[str, StringConstraints(min_length=1, max_length=64)]


class PhotoStatus(_Response):
    photo_id: Uuid
    photo: PhotoState
    delivery: DeliveryState
    email_masked: str | None
    link_active: bool
    updated_at: AwareDatetime


class SignedUpload(_Response):
    signed_url: str
    token: str
    path: str
    expires_at: AwareDatetime


class PhotoRegisterResponse(_Response):
    status: PhotoStatus
    upload: SignedUpload | None


class PhotoCompleteRequest(_Request):
    sha256: Sha256Hex
    bytes: PhotoBytes


class PhotoCompleteResponse(_Response):
    status: PhotoStatus


class FixEmailCommand(_Request):
    type: Literal["fix_email"] = "fix_email"
    idempotency_key: Uuid
    issued_at: IsoDateTime
    email: Email
    #: Only an adult can give an address. The Pi checks the photo's answer before relaying.
    adult_confirmed: Literal[True] = True


class ResendCommand(_Request):
    type: Literal["resend"] = "resend"
    idempotency_key: Uuid
    issued_at: IsoDateTime


PhotoCommandRequest = FixEmailCommand | ResendCommand


class PhotoCommandResponse(_Response):
    idempotency_key: Uuid
    result: Literal["applied", "duplicate"]
    status: PhotoStatus


class PhotoStatusResponse(_Response):
    photos: list[PhotoStatus]
    unknown_ids: list[Uuid]


def photo_complete_path(photo_id: str) -> str:
    return f"{API_BASE}/photos/{photo_id}/complete"


def photo_commands_path(photo_id: str) -> str:
    return f"{API_BASE}/photos/{photo_id}/commands"


HEARTBEAT_PATH = f"{API_BASE}/heartbeat"
PHOTOS_PATH = f"{API_BASE}/photos"
PHOTO_STATUS_PATH = f"{API_BASE}/photos/status"
