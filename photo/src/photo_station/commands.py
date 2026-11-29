"""Fix number and Resend. The cloud is the only writer of messages, so the Pi relays these
straight away and fails visibly when it can't be sure they worked. They are never queued: the
docent must know whether it worked.

One idempotency key per intent: the key for (photo, action, number) is stored before the first
try and reused on every retry until the cloud gives a definite answer. A retry after a lost
reply therefore can never send a second SMS.

The one local case: a photo for which no register call was ever attempted has its number
changed on the Pi, because the cloud cannot have seen the old one.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from .cloud import CloudClient, CloudError
from .db import Database
from .ids import new_uuid
from .models import FixNumberCommand, ResendCommand, iso, utcnow
from .phone import mask_phone
from .shoot import FlowError

NOT_SENT = "Couldn't reach the cloud (5G offline?). Nothing was changed. Try again when it's back."
UNSURE = (
    "Not sure it went through: the cloud didn't answer in time. Check the status before "
    "retrying. A retry is safe and won't send a second SMS."
)
TOKEN_REJECTED = "The cloud rejected this booth's device token. Call Rootech."


def _definite(exc: CloudError) -> bool:
    """The cloud answered and refused for good, so this intent is finished."""
    return exc.status is not None and 400 <= exc.status < 500 and not exc.retryable


class CommandRelay:
    def __init__(self, db: Database, cloud: CloudClient, timeout_s: float) -> None:
        self.db = db
        self.cloud = cloud
        self.timeout_s = timeout_s

    def _row(self, photo_id: str) -> Any:
        row = self.db.get(photo_id)
        if row is None:
            raise FlowError("Photo not found on this booth.", 404)
        if row["purged_at"] is not None:
            raise FlowError("This photo has already been deleted from the booth.", 410)
        return row

    def _send(self, photo_id: str, action: str, phone_e164: str | None) -> dict[str, Any]:
        pending = self.db.pending_command(
            photo_id, action, phone_e164, new_key=new_uuid(), issued_at=iso(utcnow())
        )
        issued_at = datetime.fromisoformat(pending.issued_at)
        command = (
            FixNumberCommand(
                idempotency_key=pending.idempotency_key,
                issued_at=issued_at,
                phone_e164=phone_e164,
            )
            if action == "fix_number" and phone_e164 is not None
            else ResendCommand(idempotency_key=pending.idempotency_key, issued_at=issued_at)
        )
        try:
            response = self.cloud.command(photo_id, command, timeout=self.timeout_s)
        except CloudError as exc:
            if _definite(exc):
                self.db.clear_pending_command(photo_id, action, pending.idempotency_key)
            if exc.not_sent:
                raise FlowError(NOT_SENT, 503) from exc
            if exc.offline:
                raise FlowError(UNSURE, 504) from exc
            if exc.auth_rejected:
                raise FlowError(TOKEN_REJECTED, 502) from exc
            if exc.status == 404:
                raise FlowError(
                    "The cloud doesn't have this photo yet. Try again once it shows Sent.", 409
                ) from exc
            if exc.status is not None and exc.status >= 500:
                raise FlowError(f"{UNSURE} ({exc})", 502) from exc
            raise FlowError(f"The cloud refused: {exc}", 502) from exc
        self.db.clear_pending_command(photo_id, action, pending.idempotency_key)
        self.db.set_cloud_status(response.status)
        return {
            "result": response.result,
            "phoneMasked": response.status.phone_masked,
            "sms": response.status.sms,
        }

    def fix_number(self, photo_id: str, phone_e164: str) -> dict[str, Any]:
        self._row(photo_id)
        if self.db.set_phone_if_never_registered(photo_id, phone_e164):
            return {"result": "applied_on_booth", "phoneMasked": mask_phone(phone_e164)}
        result = self._send(photo_id, "fix_number", phone_e164)
        self.db.set_phone(photo_id, phone_e164)
        return result

    def resend(self, photo_id: str) -> dict[str, Any]:
        self._row(photo_id)
        result = self._send(photo_id, "resend", None)
        return result
