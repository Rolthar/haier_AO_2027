"""One background thread, one upload at a time: register → PUT → complete, each safe to repeat.

The step reached is saved after each call, so a restart resumes where it stopped. Network
errors, 5xx and 429 are retried forever with backoff; only a request the cloud rejects as wrong
(another 4xx) stops a photo, and it then shows as "needs attention" on the iPad.
"""

from __future__ import annotations

import hashlib
import logging
import threading
import time
from datetime import datetime
from enum import StrEnum

from .backoff import backoff_delay
from .cloud import CloudClient, CloudError
from .db import Database
from .models import PhotoCompleteRequest, PhotoRegisterRequest
from .storage import PhotoFiles

log = logging.getLogger(__name__)

#: Register again rather than PUT to a signed URL this close to expiry.
URL_EXPIRY_MARGIN_S = 60.0
IDLE_POLL_S = 5.0


class Outcome(StrEnum):
    IDLE = "idle"
    SENT = "sent"
    RETRY = "retry"
    ATTENTION = "attention"


class Uploader:
    def __init__(
        self,
        db: Database,
        files: PhotoFiles,
        cloud: CloudClient,
        backoff_base_s: float = 2.0,
        backoff_cap_s: float = 300.0,
    ) -> None:
        self.db = db
        self.files = files
        self.cloud = cloud
        self.backoff_base_s = backoff_base_s
        self.backoff_cap_s = backoff_cap_s
        self.failures = 0
        self.blocked_until = 0.0
        self.last_error: str | None = None
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    # --- Thread ------------------------------------------------------------------------------

    def start(self) -> None:
        self._thread = threading.Thread(target=self._run, name="uploader", daemon=True)
        self._thread.start()

    def stop(self, timeout: float = 5.0) -> None:
        self._stop.set()
        self._wake.set()
        if self._thread:
            self._thread.join(timeout)

    def wake(self) -> None:
        """A photo was queued. Ignored while backing off, so an outage is not hammered."""
        self._wake.set()

    def _run(self) -> None:
        while not self._stop.is_set():
            wait = self.blocked_until - time.time()
            if wait > 0:
                self._stop.wait(wait)
                continue
            try:
                outcome = self.run_once()
            except Exception:
                log.exception("Uploader error")
                outcome = Outcome.RETRY
                # Don't leave the photo stuck in "uploading" until the next restart.
                self.db.reset_uploading()
                self._note_failure("Internal error, see the log", time.time())
            if outcome is Outcome.IDLE:
                next_at = self.db.next_wake_at()
                timeout = (
                    IDLE_POLL_S
                    if next_at is None
                    else min(IDLE_POLL_S, max(0.0, next_at - time.time()))
                )
                self._wake.wait(timeout)
                self._wake.clear()

    # --- One job -----------------------------------------------------------------------------

    def _note_failure(self, error: str, now: float) -> float:
        self.failures += 1
        self.last_error = error
        delay = backoff_delay(self.failures, self.backoff_base_s, self.backoff_cap_s)
        self.blocked_until = now + delay
        return delay

    def run_once(self, now: float | None = None) -> Outcome:
        """Takes the next due photo through its remaining steps."""
        now = time.time() if now is None else now
        row = self.db.next_due(now)
        if row is None:
            return Outcome.IDLE
        photo_id: str = row["id"]
        self.db.mark_uploading(photo_id)
        row = self.db.get(photo_id)  # re-read: a fix email may have landed in between
        assert row is not None
        step: str = row["step"]
        try:
            data = self.files.web(photo_id).read_bytes()
        except FileNotFoundError:
            self.db.mark_attention(photo_id, "Photo file missing on the booth")
            return Outcome.ATTENTION
        if hashlib.sha256(data).hexdigest() != row["sha256"] or len(data) != row["bytes"]:
            self.db.mark_attention(photo_id, "Photo file damaged on the booth")
            return Outcome.ATTENTION

        url: str | None = row["upload_url"]
        expires: float | None = row["upload_expires_at"]
        try:
            if step == "put" and (
                url is None or expires is None or expires - time.time() < URL_EXPIRY_MARGIN_S
            ):
                step = "register"
            if step == "register":
                if not row["email"] or not row["link_token"]:
                    self.db.mark_attention(photo_id, "No email address on the booth for this photo")
                    return Outcome.ATTENTION
                request = PhotoRegisterRequest(
                    photo_id=photo_id,
                    link_token=row["link_token"],
                    captured_at=datetime.fromisoformat(row["captured_at"]),
                    email=row["email"],
                    minor_in_photo=bool(row["minor_in_photo"]),
                    consent_version=row["consent_version"],
                    sha256=row["sha256"],
                    bytes=row["bytes"],
                    frame_version=row["frame_version"],
                )
                # Committed before the request leaves, so from now on an address change must go
                # through the cloud: it may already have the old one. Undone only when the
                # request certainly never reached the cloud, so a docent can still fix the
                # address on the booth while 5G is down.
                first_attempt = self.db.mark_register_attempted(photo_id)
                try:
                    response = self.cloud.register(request)
                except CloudError as exc:
                    if first_attempt and exc.not_sent:
                        self.db.clear_register_attempted(photo_id)
                    raise
                self.db.set_cloud_status(response.status)
                if response.upload is None:
                    step = "complete"
                    self.db.set_step(photo_id, "complete")
                else:
                    step = "put"
                    url = response.upload.signed_url
                    self.db.set_step(photo_id, "put", url, response.upload.expires_at.timestamp())
            if step == "put":
                assert url is not None
                try:
                    self.cloud.upload(url, data)
                except CloudError as exc:
                    if exc.status is not None:
                        # The cloud refused the upload (expired URL, size or hash mismatch):
                        # register again for a fresh URL and the current hash.
                        self.db.set_step(photo_id, "register")
                    raise
                step = "complete"
                self.db.set_step(photo_id, "complete")
            if step == "complete":
                done = self.cloud.complete(
                    photo_id, PhotoCompleteRequest(sha256=row["sha256"], bytes=row["bytes"])
                )
                self.db.mark_sent(photo_id, done.status)
        except CloudError as exc:
            return self._failed(photo_id, step, exc)

        self.failures = 0
        self.blocked_until = 0.0
        self.last_error = None
        log.info("Photo %s sent", photo_id)
        return Outcome.SENT

    def _failed(self, photo_id: str, step: str, exc: CloudError) -> Outcome:
        now = time.time()
        # A 404 at register is retried too: during a cloud deploy or misrouting the route can
        # briefly 404, and parking the photo for good would lose a guest's email.
        retryable = exc.retryable or (step == "register" and exc.status == 404)
        if step == "complete" and exc.status in (404, 409):
            # 404: the cloud has lost the registration. 409: it has no file yet, or the stored
            # file or registered hash differs. Either way, start the three steps again: a
            # repeat register takes the current hash and gives a fresh upload URL.
            log.warning(
                "Photo %s not complete in the cloud (%s), registering again", photo_id, exc.status
            )
            self.db.set_step(photo_id, "register")
        elif not retryable:
            log.error("Photo %s rejected by the cloud: %s", photo_id, exc)
            self.db.mark_attention(photo_id, str(exc))
            return Outcome.ATTENTION
        delay = self._note_failure(str(exc), now)
        log.warning("Photo %s %s failed, retrying in %.0f s: %s", photo_id, step, delay, exc)
        self.db.mark_retry(photo_id, str(exc), now + delay)
        return Outcome.RETRY
