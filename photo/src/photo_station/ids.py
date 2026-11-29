"""IDs made on the Pi: photo UUIDs, idempotency keys and the download link token."""

from __future__ import annotations

import re
import secrets
import uuid

BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
LINK_TOKEN_LENGTH = 16
LINK_TOKEN_RE = re.compile(r"^[0-9A-Za-z]{16}$")
UUID_RE = re.compile(
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[47][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$"
)


def new_uuid() -> str:
    return str(uuid.uuid4())


def new_link_token() -> str:
    """16 base62 characters from the OS random source, about 95 bits."""
    return "".join(secrets.choice(BASE62) for _ in range(LINK_TOKEN_LENGTH))


def is_link_token(value: str) -> bool:
    return bool(LINK_TOKEN_RE.fullmatch(value))


def is_uuid(value: str) -> bool:
    return bool(UUID_RE.fullmatch(value))
