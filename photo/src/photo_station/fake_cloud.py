"""A fake of the cloud's device API, for development and tests. Never use it in the booth.

    uv run photo-fake-cloud            # http://127.0.0.1:9000

It keeps everything in memory, behaves like the real contract (shared/src/device-api.ts),
including idempotent register, upload, complete and commands (answering as cloud/src/lib/photos.ts
and cloud/src/lib/uploads.ts do), and serves a bare download page at /p/{token} for trying the
download link from a browser. It never sends an email: `emails_sent` counts what it would send.
When the
shared JSON Schemas are present (and `jsonschema` is installed) every request and response is
checked against them. Tests inject failures with `FakeCloud.fail_next`.
"""

from __future__ import annotations

import argparse
import hashlib
import html
import json
import threading
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, JSONResponse, Response

from .config import PACKAGE_DIR
from .email_address import mask_email
from .ids import new_link_token

SCHEMA_DIR = PACKAGE_DIR.parents[2] / "shared" / "json-schema" / "device-api"


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


@dataclass
class FakePhoto:
    photo_id: str
    link_token: str
    sha256: str
    bytes: int
    email: str | None
    body: dict[str, Any]
    stored: bytes | None = None
    uploaded: bool = False
    #: Deleted in the cloud (the guest's "Delete my photo", or retention).
    deleted: bool = False
    delivery: str = "none"
    link_active: bool = True
    updated_at: str = field(default_factory=_now)

    def status(self) -> dict[str, Any]:
        return {
            "photoId": self.photo_id,
            "photo": "deleted" if self.deleted else "uploaded" if self.uploaded else "registered",
            "delivery": self.delivery,
            "emailMasked": mask_email(self.email) if self.email else None,
            "linkActive": self.link_active,
            "updatedAt": self.updated_at,
        }


class SchemaChecker:
    """jsonschema with the `pattern` keyword run by the `regex` module, because the exported
    patterns use ECMA-262 syntax such as \\p{L} (as shared/scripts/validate_fixtures.py does)."""

    def __init__(self, schema_dir: Path) -> None:
        import regex
        from jsonschema import Draft202012Validator, validators
        from jsonschema.exceptions import ValidationError

        def matches(value: str, instance: str) -> bool:
            found = regex.search(value, instance)
            # In ECMA-262 `$` is the end of the input; in Python it also matches before a final
            # newline, so "kim@gmail.com\n" would pass. Require the match to reach the end.
            return found is not None and (
                not value.endswith("$") or value.endswith("\\$") or found.end() == len(instance)
            )

        def pattern(validator: Any, value: str, instance: Any, schema: Any) -> Any:
            if validator.is_type(instance, "string") and not matches(value, instance):
                yield ValidationError(f"{instance!r} does not match {value!r}")

        self._validator = validators.extend(Draft202012Validator, {"pattern": pattern})
        self.schemas = {
            p.stem: json.loads(p.read_text()) for p in sorted(schema_dir.glob("*.json"))
        }

    def errors(self, name: str, data: Any) -> list[str]:
        return [e.message for e in self._validator(self.schemas[name]).iter_errors(data)]

    def check(self, name: str, data: Any) -> None:
        errors = self.errors(name, data)
        if errors:
            raise AssertionError(f"{name} does not match the shared schema: {errors}")


class FakeCloud:
    def __init__(
        self,
        base_url: str = "http://127.0.0.1:9000",
        device_token: str | None = None,
        schema_dir: Path | None = SCHEMA_DIR,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.device_token = device_token
        self.lock = threading.Lock()
        self.photos: dict[str, FakePhoto] = {}
        self.calls: Counter[str] = Counter()
        self.emails_sent: Counter[str] = Counter()
        self.heartbeats: list[dict[str, Any]] = []
        self.pending_device_commands: list[dict[str, Any]] = []
        self.commands_seen: dict[str, dict[str, Any]] = {}
        self.revoked_tokens: set[str] = set()
        self._faults: dict[str, list[tuple[int, bool]]] = defaultdict(list)
        self.checker: SchemaChecker | None = None
        if schema_dir is not None and schema_dir.is_dir():
            try:
                self.checker = SchemaChecker(schema_dir)
            except ImportError:
                self.checker = None

    def fail_next(self, route: str, status: int = 500, after: bool = False, times: int = 1) -> None:
        """The next `times` calls to `route` (register, put, complete, command, status,
        heartbeat) return `status`. With `after=True` the call takes effect first and only the
        response is lost, as when a reply times out."""
        self._faults[route].extend([(status, after)] * times)

    def _fault(self, route: str) -> tuple[int, bool] | None:
        faults = self._faults.get(route)
        return faults.pop(0) if faults else None

    def _check(self, name: str, data: Any) -> None:
        if self.checker is not None:
            self.checker.check(name, data)


def _error(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse({"error": {"code": code, "message": message}}, status_code=status)


def create_fake_cloud_app(cloud: FakeCloud) -> FastAPI:
    app = FastAPI(title="Fake cloud")
    app.state.cloud = cloud

    def authorised(request: Request) -> bool:
        header = request.headers.get("authorization", "")
        if not header.startswith("Bearer ") or len(header) <= 7:
            return False
        return cloud.device_token is None or header[7:] == cloud.device_token

    def respond(name: str, body: dict[str, Any], status: int = 200) -> JSONResponse:
        cloud._check(name, body)
        return JSONResponse(body, status_code=status)

    def run(route: str, request: Request, handler: Any) -> Response:
        """Counts the call, applies an injected failure, checks auth."""
        with cloud.lock:
            cloud.calls[route] += 1
            fault = cloud._fault(route)
            if route != "put" and not authorised(request):
                return _error(401, "unauthorized", "Bad device token")
            if fault and not fault[1]:
                return _error(fault[0], "internal", f"Injected {fault[0]}")
            response = handler()
            if fault and fault[1]:
                return _error(fault[0], "internal", f"Injected {fault[0]} after the change")
            return response

    @app.post("/api/v1/device/photos")
    async def register(request: Request) -> Response:
        body = await request.json()

        def handle() -> Response:
            cloud._check("photo-register-request", body)
            if not body.get("email") or not body["adultConfirmed"]:
                return _error(400, "bad_request", "email: an address from an adult is required")
            photo = cloud.photos.get(body["photoId"])
            if photo is None:
                photo = FakePhoto(
                    photo_id=body["photoId"],
                    link_token=body["linkToken"],
                    sha256=body["sha256"],
                    bytes=body["bytes"],
                    email=body["email"],
                    body=body,
                )
                cloud.photos[photo.photo_id] = photo
            elif not photo.uploaded and not photo.deleted:
                # A repeat before upload: the Pi may have re-framed the file, so take the new
                # hash and size. The address and token are not changed by a repeat.
                photo.sha256, photo.bytes = body["sha256"], body["bytes"]
            upload = None
            if not photo.uploaded and not photo.deleted:
                upload = {
                    "signedUrl": f"{cloud.base_url}/api/v1/device/photos/{photo.photo_id}"
                    "/upload?exp=9999999999&sig=t",
                    "token": "t",
                    "path": f"photos/{photo.photo_id}/web.jpg",
                    "expiresAt": (datetime.now(UTC) + timedelta(hours=2))
                    .isoformat(timespec="milliseconds")
                    .replace("+00:00", "Z"),
                }
            return respond("photo-register-response", {"status": photo.status(), "upload": upload})

        return run("register", request, handle)

    @app.put("/api/v1/device/photos/{photo_id}/upload")
    async def put(photo_id: str, request: Request) -> Response:
        """As cloud/src/lib/uploads.ts: only the registered file (size and hash) is stored."""
        data = await request.body()

        def handle() -> Response:
            photo = cloud.photos.get(photo_id)
            if photo is None:
                return _error(404, "not_found", "No such photo")
            if photo.deleted:
                return _error(409, "conflict", "The photo has been deleted")
            if photo.uploaded:
                return JSONResponse({"ok": True, "stored": "already_uploaded"})
            if len(data) != photo.bytes or hashlib.sha256(data).hexdigest() != photo.sha256:
                return _error(400, "bad_request", "The file does not match the registered photo")
            stored = "exists" if photo.stored == data else "created"
            photo.stored = data
            return JSONResponse({"ok": True, "stored": stored})

        return run("put", request, handle)

    @app.post("/api/v1/device/photos/{photo_id}/complete")
    async def complete(photo_id: str, request: Request) -> Response:
        body = await request.json()

        def handle() -> Response:
            cloud._check("photo-complete-request", body)
            photo = cloud.photos.get(photo_id)
            if photo is None:
                return _error(404, "not_found", "No such photo")
            if photo.uploaded or photo.deleted:
                return respond("photo-complete-response", {"status": photo.status()})
            if photo.sha256 != body["sha256"] or photo.bytes != body["bytes"]:
                return _error(409, "conflict", "Size or hash differs from the registered photo")
            if photo.stored is None:
                return _error(409, "conflict", "The file has not been uploaded")
            photo.uploaded = True
            if photo.email:
                photo.delivery = "sent"
                cloud.emails_sent[photo_id] += 1
            photo.updated_at = _now()
            return respond("photo-complete-response", {"status": photo.status()})

        return run("complete", request, handle)

    @app.post("/api/v1/device/photos/{photo_id}/commands")
    async def command(photo_id: str, request: Request) -> Response:
        body = await request.json()

        def handle() -> Response:
            cloud._check("photo-command-request", body)
            photo = cloud.photos.get(photo_id)
            if photo is None:
                return _error(404, "not_found", "Unknown photo")
            key = body["idempotencyKey"]
            result = "duplicate" if key in cloud.commands_seen else "applied"
            if result == "applied":
                cloud.commands_seen[key] = body
                if body["type"] == "fix_email":
                    # Revoke the Pi's token and mint a replacement the Pi never learns.
                    photo.email = body["email"]
                    cloud.revoked_tokens.add(photo.link_token)
                    photo.link_token = new_link_token()
                if photo.uploaded and photo.email:
                    photo.delivery = "sent"
                    cloud.emails_sent[photo_id] += 1
                photo.updated_at = _now()
            return respond(
                "photo-command-response",
                {"idempotencyKey": key, "result": result, "status": photo.status()},
            )

        return run("command", request, handle)

    @app.get("/api/v1/device/photos/status")
    async def status(request: Request, ids: str = "") -> Response:
        def handle() -> Response:
            wanted = [i for i in ids.split(",") if i]
            known = [cloud.photos[i].status() for i in wanted if i in cloud.photos]
            unknown = [i for i in wanted if i not in cloud.photos]
            return respond("photo-status-response", {"photos": known, "unknownIds": unknown})

        return run("status", request, handle)

    @app.post("/api/v1/device/heartbeat")
    async def heartbeat(request: Request) -> Response:
        body = await request.json()

        def handle() -> Response:
            cloud._check("heartbeat-request", body)
            cloud.heartbeats.append(body)
            commands, cloud.pending_device_commands = cloud.pending_device_commands, []
            return respond(
                "heartbeat-response", {"ok": True, "serverTime": _now(), "commands": commands}
            )

        return run("heartbeat", request, handle)

    @app.get("/p/{token}", response_class=HTMLResponse)
    def download_page(token: str) -> str:
        if token in cloud.revoked_tokens:
            return "<h1>This link was replaced. Check your email for the new one.</h1>"
        photo = next((p for p in cloud.photos.values() if p.link_token == token), None)
        if photo is None or photo.stored is None:
            return "<h1>Uploading, check back in a minute</h1>"
        return (
            f"<h1>Your photo (fake cloud)</h1><img src='/p/{html.escape(token)}/photo.jpg' "
            "style='max-width:100%'>"
        )

    @app.get("/p/{token}/photo.jpg")
    def download_photo(token: str) -> Response:
        photo = next((p for p in cloud.photos.values() if p.link_token == token), None)
        if photo is None or photo.stored is None:
            return Response(status_code=404)
        return Response(photo.stored, media_type="image/jpeg")

    @app.get("/")
    def index() -> dict[str, Any]:
        return {
            # Development only: the full address, to check what the Pi sent.
            "photos": [p.status() | {"email": p.email} for p in cloud.photos.values()],
            "calls": cloud.calls,
            "emailsSent": cloud.emails_sent,
            "heartbeats": len(cloud.heartbeats),
        }

    return app


def main() -> None:
    import uvicorn

    parser = argparse.ArgumentParser(description="Fake cloud device API for development")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=9000)
    parser.add_argument(
        "--public-url",
        default="http://127.0.0.1:9000",
        help="the URL the Pi uses to reach this server (for signed upload URLs)",
    )
    parser.add_argument("--token", default=None, help="require this device token")
    args = parser.parse_args()
    cloud = FakeCloud(base_url=args.public_url, device_token=args.token)
    uvicorn.run(create_fake_cloud_app(cloud), host=args.host, port=args.port)


if __name__ == "__main__":
    main()
