"""A fake of the cloud's device API, for development and tests. Never use it in the booth.

    uv run photo-fake-cloud            # http://127.0.0.1:9000

It keeps everything in memory, behaves like the real contract (shared/src/device-api.ts),
including idempotent register, complete and commands, and serves a bare download page at
/p/{token} so the iPad's QR code can be tried with a phone on the same network. When the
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
from .ids import new_link_token
from .phone import mask_phone

SCHEMA_DIR = PACKAGE_DIR.parents[2] / "shared" / "json-schema" / "device-api"


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


@dataclass
class FakePhoto:
    photo_id: str
    link_token: str
    sha256: str
    bytes: int
    phone: str | None
    body: dict[str, Any]
    stored: bytes | None = None
    uploaded: bool = False
    sms: str = "none"
    link_active: bool = True
    updated_at: str = field(default_factory=_now)

    def status(self) -> dict[str, Any]:
        return {
            "photoId": self.photo_id,
            "photo": "uploaded" if self.uploaded else "registered",
            "sms": self.sms,
            "phoneMasked": mask_phone(self.phone) if self.phone else None,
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

        def pattern(validator: Any, value: str, instance: Any, schema: Any) -> Any:
            if validator.is_type(instance, "string") and not regex.search(value, instance):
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
        self.sms_sent: Counter[str] = Counter()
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
            if body.get("phoneE164") and not body["adultConfirmed"]:
                return _error(400, "bad_request", "A phone number can only be given by an adult")
            photo = cloud.photos.get(body["photoId"])
            if photo is None:
                photo = FakePhoto(
                    photo_id=body["photoId"],
                    link_token=body["linkToken"],
                    sha256=body["sha256"],
                    bytes=body["bytes"],
                    phone=body.get("phoneE164"),
                    body=body,
                )
                cloud.photos[photo.photo_id] = photo
            elif photo.sha256 != body["sha256"]:
                return _error(409, "conflict", "Photo already registered with a different sha256")
            upload = None
            if not photo.uploaded:
                upload = {
                    "signedUrl": f"{cloud.base_url}/storage/upload/{photo.photo_id}?token=t",
                    "token": "t",
                    "path": f"photos/{photo.photo_id}/web.jpg",
                    "expiresAt": (datetime.now(UTC) + timedelta(hours=2))
                    .isoformat(timespec="milliseconds")
                    .replace("+00:00", "Z"),
                }
            return respond("photo-register-response", {"status": photo.status(), "upload": upload})

        return run("register", request, handle)

    @app.put("/storage/upload/{photo_id}")
    async def put(photo_id: str, request: Request) -> Response:
        data = await request.body()

        def handle() -> Response:
            photo = cloud.photos.get(photo_id)
            if photo is None:
                return JSONResponse({"error": "not found"}, status_code=404)
            if photo.stored is not None:
                # What Supabase Storage answers for an existing object without upsert.
                return JSONResponse(
                    {
                        "statusCode": "409",
                        "error": "Duplicate",
                        "message": "The resource already exists",
                    },
                    status_code=400,
                )
            photo.stored = data
            return JSONResponse({"Key": f"photos/{photo_id}/web.jpg"})

        return run("put", request, handle)

    @app.post("/api/v1/device/photos/{photo_id}/complete")
    async def complete(photo_id: str, request: Request) -> Response:
        body = await request.json()

        def handle() -> Response:
            cloud._check("photo-complete-request", body)
            photo = cloud.photos.get(photo_id)
            if photo is None or photo.stored is None:
                return _error(404, "not_found", "No uploaded file")
            if (
                hashlib.sha256(photo.stored).hexdigest() != body["sha256"]
                or len(photo.stored) != body["bytes"]
            ):
                return _error(409, "conflict", "Stored file does not match")
            if not photo.uploaded:
                photo.uploaded = True
                if photo.phone:
                    photo.sms = "sent"
                    cloud.sms_sent[photo_id] += 1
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
                if body["type"] == "fix_number":
                    # Revoke the Pi's token and mint a replacement the Pi never learns.
                    photo.phone = body["phoneE164"]
                    cloud.revoked_tokens.add(photo.link_token)
                    photo.link_token = new_link_token()
                if photo.uploaded and photo.phone:
                    photo.sms = "sent"
                    cloud.sms_sent[photo_id] += 1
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
            return "<h1>This link was replaced. Check your SMS for the new one.</h1>"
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
            "photos": [p.status() for p in cloud.photos.values()],
            "calls": cloud.calls,
            "smsSent": cloud.sms_sent,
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
