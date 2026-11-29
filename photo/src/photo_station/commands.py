"""Fix number and Resend. The cloud is the only writer of messages, so the Pi relays these
straight away with an idempotency key, and fails visibly when it can't reach the cloud. They are
never queued: an ambassador must know whether it worked.

The one exception: a photo the cloud has not seen yet has its number changed on the Pi, because
the number is sent with the first register call.
"""

from __future__ import annotations

from typing import Any

from .cloud import CloudClient, CloudError
from .db import Database
from .ids import new_uuid
from .models import FixNumberCommand, PhotoCommandRequest, ResendCommand, utcnow
from .phone import mask_phone
from .shoot import FlowError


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

    def _send(self, photo_id: str, command: PhotoCommandRequest) -> dict[str, Any]:
        try:
            response = self.cloud.command(photo_id, command, timeout=self.timeout_s)
        except CloudError as exc:
            if exc.offline:
                raise FlowError(
                    "Couldn't reach the cloud (5G offline?). Nothing was changed. "
                    "Try again when it's back.",
                    503,
                ) from exc
            if exc.status == 404:
                raise FlowError(
                    "The cloud doesn't have this photo yet. Try again once it shows Sent.", 409
                ) from exc
            raise FlowError(f"The cloud refused: {exc}", 502) from exc
        self.db.set_cloud_status(response.status)
        return {
            "result": response.result,
            "phoneMasked": response.status.phone_masked,
            "sms": response.status.sms,
        }

    def fix_number(self, photo_id: str, phone_e164: str) -> dict[str, Any]:
        row = self._row(photo_id)
        if not row["adult_confirmed"]:
            raise FlowError("This photo was taken without an adult's details. QR code only.", 422)
        if row["registered_at"] is None and self.db.set_phone_if_unsent(photo_id, phone_e164):
            return {"result": "applied_on_booth", "phoneMasked": mask_phone(phone_e164)}
        result = self._send(
            photo_id,
            FixNumberCommand(idempotency_key=new_uuid(), issued_at=utcnow(), phone_e164=phone_e164),
        )
        self.db.set_phone(photo_id, phone_e164)
        self.db.revoke_link(photo_id)
        return result

    def resend(self, photo_id: str) -> dict[str, Any]:
        self._row(photo_id)
        return self._send(photo_id, ResendCommand(idempotency_key=new_uuid(), issued_at=utcnow()))
