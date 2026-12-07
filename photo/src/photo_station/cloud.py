"""HTTP client for the device → cloud API (`/api/v1/device/*`), using httpx."""

from __future__ import annotations

import logging
import threading
import time
from typing import Any

import httpx
from pydantic import BaseModel, ValidationError

from .models import (
    HEARTBEAT_PATH,
    PHOTO_STATUS_PATH,
    PHOTOS_PATH,
    ApiError,
    HeartbeatResponse,
    PhotoCommandRequest,
    PhotoCommandResponse,
    PhotoCompleteRequest,
    PhotoCompleteResponse,
    PhotoHeartbeat,
    PhotoRegisterRequest,
    PhotoRegisterResponse,
    PhotoStatusResponse,
    photo_commands_path,
    photo_complete_path,
)

log = logging.getLogger(__name__)


class CloudError(Exception):
    """A failed cloud call. `retryable` covers network errors, 5xx, 429 and auth failures (a
    token can be fixed without losing the queue). Other 4xx mean the request itself is wrong."""

    def __init__(
        self,
        message: str,
        *,
        status: int | None = None,
        code: str | None = None,
        retryable: bool,
        not_sent: bool = False,
    ) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.retryable = retryable
        #: True only when the request certainly never reached the cloud (connection refused,
        #: DNS failure, connect timeout). A read timeout may have been processed.
        self.not_sent = not_sent

    @property
    def offline(self) -> bool:
        return self.status is None

    @property
    def auth_rejected(self) -> bool:
        return self.status in (401, 403)


class Connectivity:
    """Whether the cloud answered recently. Any HTTP response counts as online."""

    def __init__(self, offline_after_s: float) -> None:
        self.offline_after_s = offline_after_s
        self._lock = threading.Lock()
        self.last_ok_at: float | None = None
        self.last_failure_at: float | None = None
        self.last_error: str | None = None
        self.auth_rejected_at: float | None = None

    def ok(self) -> None:
        with self._lock:
            self.last_ok_at = time.time()

    def answered(self, status: int) -> None:
        """The cloud answered. 401 or 403 means this Pi's device token was rejected."""
        with self._lock:
            self.last_ok_at = time.time()
            if status in (401, 403):
                self.auth_rejected_at = self.last_ok_at
            elif status < 400:
                self.auth_rejected_at = None

    def token_rejected(self) -> bool:
        with self._lock:
            return self.auth_rejected_at is not None

    def failed(self, error: str) -> None:
        with self._lock:
            self.last_failure_at = time.time()
            self.last_error = error

    def online(self, now: float | None = None) -> bool:
        now = time.time() if now is None else now
        with self._lock:
            if self.last_ok_at is None:
                return False
            if self.last_failure_at is not None and self.last_failure_at > self.last_ok_at:
                return False
            return now - self.last_ok_at < self.offline_after_s


UPLOAD_RESULTS = ("created", "exists", "already_uploaded")


def _upload_result(response: httpx.Response) -> str | None:
    """The `stored` field of a successful upload answer, or None if it is not one we know."""
    try:
        body = response.json()
    except ValueError:
        return None
    stored = body.get("stored") if isinstance(body, dict) else None
    return stored if stored in UPLOAD_RESULTS else None


def _retryable_status(status: int) -> bool:
    return status >= 500 or status in (401, 403, 408, 429)


class CloudClient:
    def __init__(
        self,
        http: httpx.Client,
        base_url: str,
        device_token: str,
        connectivity: Connectivity | None = None,
        timeout_s: float = 20.0,
    ) -> None:
        self.http = http
        self.base_url = base_url.rstrip("/")
        self.device_token = device_token
        self.connectivity = connectivity or Connectivity(90.0)
        self.timeout_s = timeout_s

    def _send(
        self,
        method: str,
        url: str,
        *,
        auth: bool = True,
        timeout: float | None = None,
        **kwargs: Any,
    ) -> httpx.Response:
        headers = dict(kwargs.pop("headers", {}))
        if auth:
            if not self.device_token:
                # Say what is wrong: an empty token otherwise fails inside httpx as
                # "Illegal header value b'Bearer '", which reads like a network fault.
                message = "No device token set (DEVICE_TOKEN in /etc/photo-station.env)"
                self.connectivity.failed(message)
                raise CloudError(message, retryable=True, not_sent=True)
            headers["Authorization"] = f"Bearer {self.device_token}"
        try:
            response = self.http.request(
                method, url, headers=headers, timeout=timeout or self.timeout_s, **kwargs
            )
        except httpx.HTTPError as exc:
            message = f"{type(exc).__name__}: {exc}" if str(exc) else type(exc).__name__
            self.connectivity.failed(message)
            raise CloudError(
                f"Cloud unreachable ({message})",
                retryable=True,
                not_sent=isinstance(exc, (httpx.ConnectError, httpx.ConnectTimeout)),
            ) from exc
        if auth:
            self.connectivity.answered(response.status_code)
        else:
            self.connectivity.ok()
        return response

    def _api(
        self,
        method: str,
        path: str,
        model: type[BaseModel] | None,
        *,
        json: dict[str, Any] | None = None,
        params: dict[str, str] | None = None,
        timeout: float | None = None,
    ) -> Any:
        response = self._send(
            method, self.base_url + path, json=json, params=params, timeout=timeout
        )
        if response.is_success:
            if model is None:
                return None
            try:
                return model.model_validate_json(response.content)
            except ValidationError as exc:
                # A malformed success body is a cloud bug; retry rather than lose the photo.
                raise CloudError(
                    f"Unexpected response from {path}: {exc.error_count()} errors",
                    status=response.status_code,
                    retryable=True,
                ) from exc
        raise self._error(path, response)

    @staticmethod
    def _error(path: str, response: httpx.Response) -> CloudError:
        code = None
        message = response.text[:200]
        try:
            body = ApiError.model_validate_json(response.content)
            code, message = body.error.code, body.error.message
        except ValidationError:
            pass
        return CloudError(
            f"{path} returned {response.status_code}: {message}",
            status=response.status_code,
            code=code,
            retryable=_retryable_status(response.status_code),
        )

    # --- Endpoints ---------------------------------------------------------------------------

    def register(self, request: PhotoRegisterRequest) -> PhotoRegisterResponse:
        return self._api("POST", PHOTOS_PATH, PhotoRegisterResponse, json=request.to_json())

    def upload(self, signed_url: str, data: bytes) -> str:
        """PUT the file to the signed upload URL that register returned
        (`/api/v1/device/photos/{id}/upload`). No device token is sent: the URL's signature is
        the only way in. Returns how the cloud stored it.

        - 200 `{"ok": true, "stored": "created" | "exists" | "already_uploaded"}`: done. `exists`
          and `already_uploaded` mean an earlier attempt got there (a lost reply).
        - 409: the photo was deleted in the cloud. Uploading is over; `complete` then reports
          the deletion, so this also counts as done (`"deleted"`).
        - Any other answer raises a retryable CloudError. With a status (an expired URL, or a
          size or hash mismatch) the uploader registers again for a fresh URL.
        """
        response = self._send(
            "PUT",
            signed_url,
            auth=False,
            content=data,
            headers={"Content-Type": "image/jpeg"},
        )
        if response.status_code == 409:
            log.info("Upload refused with 409: the photo was deleted in the cloud")
            return "deleted"
        if response.is_success:
            stored = _upload_result(response)
            if stored is not None:
                if stored != "created":
                    log.info("Upload already stored (%s)", stored)
                return stored
            raise CloudError(
                f"Unexpected upload response {response.status_code}: {response.text[:200]}",
                status=response.status_code,
                retryable=True,
            )
        raise CloudError(
            f"Upload returned {response.status_code}: {response.text[:200]}",
            status=response.status_code,
            # A rejected signed URL (expired, wrong size or hash) is fixed by registering again.
            retryable=True,
        )

    def complete(self, photo_id: str, request: PhotoCompleteRequest) -> PhotoCompleteResponse:
        return self._api(
            "POST", photo_complete_path(photo_id), PhotoCompleteResponse, json=request.to_json()
        )

    def command(
        self, photo_id: str, request: PhotoCommandRequest, timeout: float | None = None
    ) -> PhotoCommandResponse:
        return self._api(
            "POST",
            photo_commands_path(photo_id),
            PhotoCommandResponse,
            json=request.to_json(),
            timeout=timeout,
        )

    def status(self, ids: list[str]) -> PhotoStatusResponse:
        return self._api(
            "GET", PHOTO_STATUS_PATH, PhotoStatusResponse, params={"ids": ",".join(ids)}
        )

    def heartbeat(self, heartbeat: PhotoHeartbeat) -> HeartbeatResponse:
        return self._api("POST", HEARTBEAT_PATH, HeartbeatResponse, json=heartbeat.to_json())
