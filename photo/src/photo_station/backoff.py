"""Exponential backoff with jitter, capped at 5 minutes."""

from __future__ import annotations

import random
from collections.abc import Callable


def backoff_delay(
    failures: int,
    base_s: float = 2.0,
    cap_s: float = 300.0,
    rand: Callable[[], float] | None = None,
) -> float:
    """Delay before the next try after `failures` failures in a row (1 = the first failure).

    "Equal jitter": half the exponential delay is fixed and half is random, so retries never
    bunch at zero and never go past the cap. 2 s, 4 s, 8 s ... 300 s, each reduced by up to half.
    """
    if failures <= 0:
        return 0.0
    exp = min(cap_s, base_s * 2 ** min(failures - 1, 30))
    return exp / 2 + (rand or random.random)() * exp / 2
