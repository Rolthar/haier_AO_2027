"""The Pi's email rules must match shared/src/email.ts: both run shared/vectors/email.json."""

from __future__ import annotations

import json
from typing import Any

import pytest

from photo_station.email_address import (
    COMMON_EMAIL_DOMAINS,
    EmailOk,
    edit_distance,
    is_email,
    js_length,
    mask_email,
    parse_email,
    suggest_domain,
)

from .conftest import SHARED

VECTORS: list[dict[str, Any]] = json.loads((SHARED / "vectors" / "email.json").read_text())


def as_json(result: Any) -> dict[str, Any]:
    if isinstance(result, EmailOk):
        return {"ok": True, "email": result.email, "suggestion": result.suggestion}
    return {"ok": False, "reason": result.reason}


@pytest.mark.parametrize("vector", VECTORS, ids=[json.dumps(v["input"])[:60] for v in VECTORS])
def test_shared_vectors(vector: dict[str, Any]) -> None:
    result = parse_email(vector["input"])
    assert as_json(result) == vector["result"]
    if isinstance(result, EmailOk):
        assert mask_email(result.email) == vector["masked"]
        assert is_email(result.email)
        if result.suggestion:
            assert is_email(result.suggestion)


def test_vectors_cover_every_outcome() -> None:
    results = [v["result"] for v in VECTORS]
    assert any(r["ok"] and r["suggestion"] is None for r in results)
    assert any(r["ok"] and r["suggestion"] for r in results)
    for reason in ("empty", "invalid", "too_long"):
        assert any(not r["ok"] and r["reason"] == reason for r in results), reason


def test_only_normalised_addresses_are_valid() -> None:
    assert is_email("kim@gmail.com")
    assert not is_email("Kim@gmail.com")
    assert not is_email(" kim@gmail.com")
    assert not is_email("kim@gmail.com\n")


def test_edit_distance_counts_a_swap_as_one() -> None:
    assert edit_distance("gmial", "gmail") == 1
    assert edit_distance("", "abc") == 3
    assert edit_distance("same", "same") == 0


def test_suggest_domain() -> None:
    assert suggest_domain("gmail.com") is None
    assert suggest_domain("haier.com.au") is None
    assert suggest_domain("gmal.cm") is None
    assert suggest_domain("hotmal.cm") == "hotmail.com"
    assert COMMON_EMAIL_DOMAINS[0] == "gmail.com"


def test_mask_email() -> None:
    assert mask_email("kim@gmail.com") == "k•••@gmail.com"
    assert mask_email("k@gmail.com") == "k•••@gmail.com"
    assert mask_email("not-an-address") == "•••"


def test_trim_and_length_follow_javascript() -> None:
    # JavaScript's trim removes U+FEFF but not U+0085; Python's strip does the opposite.
    assert as_json(parse_email("﻿kim@gmail.com　")) == {
        "ok": True,
        "email": "kim@gmail.com",
        "suggestion": None,
    }
    assert parse_email("\x85kim@gmail.com").ok is False
    assert js_length("😀") == 2
