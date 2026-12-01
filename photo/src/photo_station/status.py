"""The iPad's status list, and the booth status page at /status."""

from __future__ import annotations

import asyncio
import html
import sqlite3
import time
from dataclasses import dataclass
from typing import Any

import httpx

from .email_address import mask_email

RECENT_WINDOW_S = 3600

LABELS = {
    "saved": "Saved on booth",
    "uploading": "Uploading",
    "uploaded": "Uploaded",
    "queued": "Email queued",
    "email_sent": "Email sent",
    "delivered": "Email delivered",
    "bounced": "Email bounced — fix the address",
    "email_failed": "Email failed",
    "deleted": "Deleted by guest",
    "attention": "Needs attention",
}

#: The cloud's delivery state (DeliveryState in shared/src/device-api.ts) → iPad state.
DELIVERY_STATES = {
    "queued": "queued",
    "sent": "email_sent",
    "delivered": "delivered",
    "bounced": "bounced",
    "failed": "email_failed",
}
#: States in which the cloud has the photo, so Resend can go through it.
IN_CLOUD = frozenset({"uploaded", *DELIVERY_STATES.values()})


def photo_state(row: sqlite3.Row) -> str:
    state = row["state"]
    if state in ("held", "pending"):
        return "saved"
    if state in ("uploading", "attention"):
        return state
    if row["cloud_photo"] == "deleted":
        return "deleted"
    return DELIVERY_STATES.get(row["cloud_delivery"] or "", "uploaded")


def photo_item(row: sqlite3.Row) -> dict[str, Any]:
    state = photo_state(row)
    masked = row["cloud_email_masked"] or (mask_email(row["email"]) if row["email"] else None)
    purged = row["purged_at"] is not None
    return {
        "photoId": row["id"],
        "capturedAt": row["captured_at"],
        "emailMasked": masked,
        "state": state,
        "label": LABELS[state],
        "linkActive": None if row["cloud_link_active"] is None else bool(row["cloud_link_active"]),
        "error": row["last_error"] if state in ("attention", "saved", "uploading") else None,
        # Resend goes through the cloud, so only once the cloud has the photo.
        "canResend": state in IN_CLOUD and not purged,
        "canFixEmail": state not in ("deleted", "attention") and not purged,
        # Retry only a photo the cloud never confirmed: one it confirmed and then lost was
        # deleted there, and must not be uploaded again.
        "canRetry": state == "attention"
        and row["confirmed_at"] is None
        and not purged
        and row["email"] is not None,
    }


TOKEN_REJECTED = "The cloud rejected this booth's device token. Photos are kept. Call Rootech."


def banner(
    online: bool, waiting: int, attention: int, token_rejected: bool = False
) -> dict[str, Any] | None:
    if token_rejected:
        return {"level": "error", "text": TOKEN_REJECTED}
    if not online:
        text = (
            f"5G offline, {waiting} photo{'s' if waiting != 1 else ''} waiting. "
            "They will send automatically."
            if waiting
            else "5G offline. New photos wait on the booth and send automatically."
        )
        return {"level": "warning", "text": text}
    if attention:
        return {
            "level": "error",
            "text": f"{attention} photo{'s' if attention != 1 else ''} need attention. "
            "Call Rootech.",
        }
    if waiting:
        return {"level": "info", "text": f"Sending {waiting} photo{'s' if waiting != 1 else ''}."}
    return None


@dataclass
class LanCheck:
    name: str
    url: str
    ok: bool
    detail: str


async def check_lan(checks: list[tuple[str, str]], timeout_s: float) -> list[LanCheck]:
    async def one(client: httpx.AsyncClient, name: str, url: str) -> LanCheck:
        start = time.monotonic()
        try:
            response = await client.get(url)
        except httpx.HTTPError as exc:
            return LanCheck(name, url, False, type(exc).__name__)
        ms = int((time.monotonic() - start) * 1000)
        ok = response.status_code < 500
        return LanCheck(name, url, ok, f"HTTP {response.status_code}, {ms} ms")

    async with httpx.AsyncClient(timeout=timeout_s, follow_redirects=True) as client:
        return list(await asyncio.gather(*(one(client, n, u) for n, u in checks)))


def render_status_page(rows: list[tuple[str, bool, str]], generated_at: str) -> str:
    """Plain HTML that refreshes itself, so it works on any iPad with no internet and no JS."""
    items = "\n".join(
        f'<li class="{"ok" if ok else "bad"}"><span class="dot"></span>'
        f"<b>{html.escape(name)}</b><span>{html.escape(detail)}</span></li>"
        for name, ok, detail in rows
    )
    all_ok = all(ok for _, ok, _ in rows)
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="10">
<title>Booth status</title>
<style>
body {{ font: 20px/1.4 -apple-system, system-ui, sans-serif; margin: 0; padding: 24px;
  background: #f4f6f8; color: #111; }}
h1 {{ font-size: 28px; margin: 0 0 4px; }}
p {{ margin: 0 0 20px; color: #555; }}
ul {{ list-style: none; padding: 0; margin: 0; max-width: 720px; }}
li {{ display: flex; align-items: center; gap: 14px; background: #fff; border-radius: 12px;
  padding: 16px 18px; margin-bottom: 10px; }}
li span:last-child {{ margin-left: auto; color: #555; font-size: 16px; text-align: right; }}
.dot {{ width: 22px; height: 22px; border-radius: 50%; flex: none; }}
.ok .dot {{ background: #1a9e4b; }}
.bad .dot {{ background: #d62d20; }}
.summary {{ font-weight: 600; color: {"#1a9e4b" if all_ok else "#d62d20"}; }}
</style></head><body>
<h1>Booth status</h1>
<p><span class="summary">{"All green" if all_ok else "Something needs a look"}</span>
 · updated {html.escape(generated_at)} · refreshes every 10 s</p>
<ul>
{items}
</ul>
</body></html>"""
