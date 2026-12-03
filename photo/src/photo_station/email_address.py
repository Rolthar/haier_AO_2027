"""Email address checks. Mirrors shared/src/email.ts exactly; both are tested against
shared/vectors/email.json, so keep the two in step.

The guest (or the adult responsible for a child in the photo) types an address on the iPad, the
Pi checks it here, and the cloud emails the photo to it.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass
from typing import Literal

#: Longest address accepted (RFC 5321 path limit), in UTF-16 code units as in JavaScript.
EMAIL_MAX_LENGTH = 254

#: A normalised (lower-case, trimmed) address. ASCII only, so `re` and ECMA-262 agree on it.
#: Always match it whole, with `re.fullmatch`.
EMAIL_PATTERN = re.compile(
    r"^(?=[^@]{1,64}@)(?!\.)(?!.*\.\.)[a-z0-9_'+.-]*[a-z0-9_+-]@"
    r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$"
)

EmailRejection = Literal["empty", "invalid", "too_long"]

#: Common mail domains in Australia, in order of preference for ties.
COMMON_EMAIL_DOMAINS: tuple[str, ...] = (
    "gmail.com",
    "hotmail.com",
    "outlook.com",
    "icloud.com",
    "yahoo.com",
    "yahoo.com.au",
    "live.com",
    "live.com.au",
    "hotmail.com.au",
    "outlook.com.au",
    "bigpond.com",
    "bigpond.net.au",
    "optusnet.com.au",
    "iinet.net.au",
    "tpg.com.au",
    "proton.me",
    "protonmail.com",
)

#: What JavaScript's String.prototype.trim removes: WhiteSpace and LineTerminator (ECMA-262).
#: Python's str.strip differs (it also strips \x1c-\x1f and \x85, and keeps ﻿).
_JS_TRIM = "\t\n\v\f\r                  　﻿"


@dataclass(frozen=True)
class EmailOk:
    email: str
    #: A likely intended address when the domain looks like a typo of a common one, else None.
    suggestion: str | None
    ok: Literal[True] = True


@dataclass(frozen=True)
class EmailError:
    reason: EmailRejection
    ok: Literal[False] = False


def js_length(text: str) -> int:
    """`text.length` in JavaScript: UTF-16 code units."""
    return len(text.encode("utf-16-le")) // 2


def is_email(text: str) -> bool:
    """True for an address as produced by `parse_email` (EmailSchema in shared/)."""
    return js_length(text) <= EMAIL_MAX_LENGTH and EMAIL_PATTERN.fullmatch(text) is not None


def edit_distance(a: str, b: str) -> int:
    """Optimal string alignment distance: insertions, deletions, substitutions and swaps of two
    neighbouring characters each cost 1."""
    rows, cols = len(a) + 1, len(b) + 1
    d = [[0] * cols for _ in range(rows)]
    for i in range(rows):
        d[i][0] = i
    for j in range(cols):
        d[0][j] = j
    for i in range(1, rows):
        for j in range(1, cols):
            cost = 0 if a[i - 1] == b[j - 1] else 1
            best = min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
            if i > 1 and j > 1 and a[i - 1] == b[j - 2] and a[i - 2] == b[j - 1]:
                best = min(best, d[i - 2][j - 2] + 1)
            d[i][j] = best
    return d[rows - 1][cols - 1]


def suggest_domain(domain: str) -> str | None:
    """The common domain a typed domain was probably meant to be, or None. One edit away always
    counts; two only for domains of 8 or more characters. The first closest domain wins a tie."""
    if domain in COMMON_EMAIL_DOMAINS:
        return None
    best: str | None = None
    best_distance = float("inf")
    for candidate in COMMON_EMAIL_DOMAINS:
        distance = edit_distance(domain, candidate)
        if distance < best_distance:
            best, best_distance = candidate, distance
    if best_distance == 1 or (best_distance == 2 and js_length(domain) >= 8):
        return best
    return None


def parse_email(text: str) -> EmailOk | EmailError:
    """Checks and normalises a typed address: Unicode NFC, surrounding spaces trimmed, lower
    case. Spaces inside, a display name or non-ASCII characters are refused, not guessed at."""
    email = unicodedata.normalize("NFC", text).strip(_JS_TRIM).lower()
    if not email:
        return EmailError("empty")
    if js_length(email) > EMAIL_MAX_LENGTH:
        return EmailError("too_long")
    if EMAIL_PATTERN.fullmatch(email) is None:
        return EmailError("invalid")
    at = email.rfind("@")
    fixed = suggest_domain(email[at + 1 :])
    return EmailOk(email=email, suggestion=f"{email[: at + 1]}{fixed}" if fixed else None)


def mask_email(email: str) -> str:
    """`k•••@gmail.com`: the first character of the local part, then the whole domain."""
    at = email.rfind("@")
    if at <= 0:
        return "•••"
    return f"{email[0]}•••@{email[at + 1 :]}"
