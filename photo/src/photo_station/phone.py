"""Mobile number checks. Mirrors shared/src/phone.ts: AU by default, mobile only, E.164."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal

import phonenumbers
from phonenumbers import PhoneNumberFormat, PhoneNumberType

PhoneRejection = Literal["empty", "invalid", "not_mobile"]

#: +44 mobiles in the Crown Dependencies share the UK plan, so they are reported as GB.
_UK_PLAN = {"GG": "GB", "JE": "GB", "IM": "GB"}
_MOBILE_TYPES = {PhoneNumberType.MOBILE, PhoneNumberType.FIXED_LINE_OR_MOBILE}


@dataclass(frozen=True)
class PhoneOk:
    e164: str
    formatted: str
    country: str | None
    ok: Literal[True] = True


@dataclass(frozen=True)
class PhoneError:
    reason: PhoneRejection
    ok: Literal[False] = False


def parse_phone(text: str, default_country: str = "AU") -> PhoneOk | PhoneError:
    """Parses a typed number. A number starting with `+` is read with its own country code."""
    if not text.strip():
        return PhoneError("empty")
    # Letters are refused before parsing, so "O412…" or "ext 9" is never reinterpreted.
    if any(ch.isalpha() for ch in text):
        return PhoneError("invalid")
    try:
        number = phonenumbers.parse(text, default_country.upper())
    except phonenumbers.NumberParseException:
        return PhoneError("invalid")
    if not phonenumbers.is_valid_number(number):
        return PhoneError("invalid")
    if phonenumbers.number_type(number) not in _MOBILE_TYPES:
        return PhoneError("not_mobile")
    return PhoneOk(
        e164=phonenumbers.format_number(number, PhoneNumberFormat.E164),
        formatted=phonenumbers.format_number(number, PhoneNumberFormat.INTERNATIONAL),
        country=_UK_PLAN.get(region, region)
        if (region := phonenumbers.region_code_for_number(number))
        else None,
    )


def format_phone(e164: str) -> str:
    try:
        number = phonenumbers.parse(e164, None)
    except phonenumbers.NumberParseException:
        return e164
    return phonenumbers.format_number(number, PhoneNumberFormat.INTERNATIONAL)


def mask_phone(e164: str) -> str:
    """`+61412345678` becomes `+61 4•• ••• 678`: country code, first digit and the last three."""
    try:
        number = phonenumbers.parse(e164, None)
    except phonenumbers.NumberParseException:
        return _mask_digits(e164, 0)
    prefix = f"+{number.country_code} "
    formatted = phonenumbers.format_number(number, PhoneNumberFormat.INTERNATIONAL)
    national = (
        formatted[len(prefix) :] if formatted.startswith(prefix) else str(number.national_number)
    )
    return prefix + _mask_digits(national, 1)


def _mask_digits(text: str, keep_start: int) -> str:
    total = len(re.sub(r"\D", "", text))
    seen = 0

    def repl(match: re.Match[str]) -> str:
        nonlocal seen
        seen += 1
        return match.group(0) if seen <= keep_start or seen > total - 3 else "•"

    return re.sub(r"\d", repl, text)
