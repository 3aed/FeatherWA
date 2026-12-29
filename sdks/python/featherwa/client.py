"""Synchronous and asynchronous Python 3.11+ clients for FeatherWA."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Iterator


class FeatherWaError(Exception):
    """Typed error raised on FeatherWA API failures."""

    def __init__(self, message: str, status_code: int, code: str = "HTTP_ERROR") -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code


def verify_webhook_signature(
    raw_body: str | bytes,
    secret: str,
    signature_header: str,
    timestamp_header: str,
    max_skew_ms: int = 300_000,
    now_ms: int | None = None,
) -> bool:
    """Verify FeatherWA HMAC-SHA256 webhook signature with replay protection."""
    try:
        ts_ms = int(timestamp_header)
    except ValueError:
        return False
    current_ms = int(time.time() * 1000) if now_ms is None else now_ms
    if abs(current_ms - ts_ms) > max_skew_ms:
        return False
    provided = signature_header.removeprefix("sha256=")
    body_str = raw_body.decode("utf-8") if isinstance(raw_body, bytes) else raw_body
    expected = hmac.new(
        secret.encode("utf-8"),
        f"{timestamp_header}.{body_str}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    return hmac.compare_digest(expected, provided)


class FeatherWaClient:
    """Synchronous FeatherWA API client."""

    def __init__(self, base_url: str, api_key: str, timeout: float = 10.0) -> None:
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.timeout = timeout

    def _request(self, method: str, path: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {"X-API-Key": self.api_key}
        if data is not None:
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(
            f"{self.base_url}{path}",
            data=data,
            method=method,
            headers=headers,
        )
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                raw = resp.read().decode("utf-8")
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as exc:
            raw_err = exc.read().decode("utf-8")
            try:
                parsed = json.loads(raw_err)
                err_obj = parsed.get("error", {})
                raise FeatherWaError(
                    err_obj.get("message", f"HTTP {exc.code}"),
                    exc.code,
                    err_obj.get("code", "HTTP_ERROR"),
                ) from exc
            except json.JSONDecodeError:
                raise FeatherWaError(f"HTTP {exc.code}", exc.code) from exc

    def health(self) -> dict[str, Any]:
        return self._request("GET", "/health")

    def create_session(self, session_id: str, label: str | None = None) -> dict[str, Any]:
        payload: dict[str, Any] = {"id": session_id}
        if label is not None:
            payload["label"] = label
        return self._request("POST", "/v1/sessions", payload)["session"]

    def list_sessions(self) -> list[dict[str, Any]]:
        return self._request("GET", "/v1/sessions")["sessions"]

    def get_session(self, session_id: str) -> dict[str, Any]:
        sid = urllib.parse.quote(session_id, safe="")
        return self._request("GET", f"/v1/sessions/{sid}")["session"]

    def connect_session(self, session_id: str) -> dict[str, Any]:
        sid = urllib.parse.quote(session_id, safe="")
        return self._request("POST", f"/v1/sessions/{sid}/connect")["session"]

    def disconnect_session(self, session_id: str) -> dict[str, Any]:
        sid = urllib.parse.quote(session_id, safe="")
        return self._request("POST", f"/v1/sessions/{sid}/disconnect")["session"]

    def logout_session(self, session_id: str) -> dict[str, Any]:
        sid = urllib.parse.quote(session_id, safe="")
        return self._request("POST", f"/v1/sessions/{sid}/logout")["session"]

    def get_qr(self, session_id: str) -> dict[str, Any]:
        sid = urllib.parse.quote(session_id, safe="")
        return self._request("GET", f"/v1/sessions/{sid}/qr")

    def request_pairing_code(self, session_id: str, phone_number: str) -> str:
        sid = urllib.parse.quote(session_id, safe="")
        return self._request("POST", f"/v1/sessions/{sid}/pair", {"phoneNumber": phone_number})[
            "pairingCode"
        ]

    def send_text(
        self, session_id: str, to: str, text: str, idempotency_key: str | None = None
    ) -> dict[str, Any]:
        sid = urllib.parse.quote(session_id, safe="")
        payload: dict[str, Any] = {"type": "text", "to": to, "text": text}
        if idempotency_key is not None:
            payload["idempotencyKey"] = idempotency_key
        return self._request("POST", f"/v1/sessions/{sid}/messages", payload)["receipt"]

    def stream_events(self, session_id: str) -> Iterator[dict[str, Any]]:
        sid = urllib.parse.quote(session_id, safe="")
        req = urllib.request.Request(
            f"{self.base_url}/v1/sessions/{sid}/events",
            headers={"X-API-Key": self.api_key},
        )
        with urllib.request.urlopen(req, timeout=self.timeout) as resp:
            for raw_line in resp:
                line = raw_line.decode("utf-8").strip()
                if line.startswith("data:"):
                    payload = line[5:].strip()
                    if payload and payload != "{}":
                        yield json.loads(payload)


class AsyncFeatherWaClient:
    """Asynchronous FeatherWA API client built on asyncio."""

    def __init__(self, base_url: str, api_key: str, timeout: float = 10.0) -> None:
        self._sync = FeatherWaClient(base_url=base_url, api_key=api_key, timeout=timeout)

    async def health(self) -> dict[str, Any]:
        return await asyncio.to_thread(self._sync.health)

    async def create_session(self, session_id: str, label: str | None = None) -> dict[str, Any]:
        return await asyncio.to_thread(self._sync.create_session, session_id, label)

    async def list_sessions(self) -> list[dict[str, Any]]:
        return await asyncio.to_thread(self._sync.list_sessions)

    async def get_session(self, session_id: str) -> dict[str, Any]:
        return await asyncio.to_thread(self._sync.get_session, session_id)

    async def connect_session(self, session_id: str) -> dict[str, Any]:
        return await asyncio.to_thread(self._sync.connect_session, session_id)

    async def disconnect_session(self, session_id: str) -> dict[str, Any]:
        return await asyncio.to_thread(self._sync.disconnect_session, session_id)

    async def logout_session(self, session_id: str) -> dict[str, Any]:
        return await asyncio.to_thread(self._sync.logout_session, session_id)

    async def send_text(
        self, session_id: str, to: str, text: str, idempotency_key: str | None = None
    ) -> dict[str, Any]:
        return await asyncio.to_thread(self._sync.send_text, session_id, to, text, idempotency_key)
