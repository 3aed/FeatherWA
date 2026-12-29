"""Minimal Python 3 client and webhook verifier for FeatherWA (stdlib only)."""

import hashlib
import hmac
import json
import os
import time
import urllib.request

BASE_URL = os.environ.get("FEATHERWA_URL", "http://127.0.0.1:3000")
API_KEY = os.environ.get("FEATHERWA_API_KEY", "replace-with-strong-api-key")


def request(method: str, path: str, body: dict | None = None) -> dict:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        f"{BASE_URL}{path}",
        data=data,
        method=method,
        headers={
            "Content-Type": "application/json",
            "X-API-Key": API_KEY,
        },
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        return json.loads(resp.read().decode("utf-8"))


def verify_webhook_signature(
    raw_body: str,
    secret: str,
    signature_header: str,
    timestamp_header: str,
    max_skew_ms: int = 300_000,
) -> bool:
    try:
        ts_ms = int(timestamp_header)
    except ValueError:
        return False
    if abs(int(time.time() * 1000) - ts_ms) > max_skew_ms:
        return False
    provided = signature_header.removeprefix("sha256=")
    expected = hmac.new(
        secret.encode("utf-8"),
        f"{timestamp_header}.{raw_body}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    return hmac.compare_digest(expected, provided)


if __name__ == "__main__":
    print("Health:", request("GET", "/health"))
    print("Sessions:", request("GET", "/v1/sessions"))
