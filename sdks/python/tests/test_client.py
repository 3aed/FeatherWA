import hashlib
import hmac
import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from featherwa import AsyncFeatherWaClient, FeatherWaClient, FeatherWaError, verify_webhook_signature


class _MockHandler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:  # noqa: N802
        if self.headers.get("X-API-Key") != "test-key":
            self._send(401, {"error": {"code": "AUTHENTICATION_ERROR", "message": "Invalid key"}})
            return
        if self.path == "/v1/sessions":
            self._send(200, {"sessions": [{"id": "s1", "status": "connected"}]})
            return
        self._send(404, {"error": {"code": "NOT_FOUND", "message": "Not found"}})

    def do_POST(self) -> None:  # noqa: N802
        if self.headers.get("X-API-Key") != "test-key":
            self._send(401, {"error": {"code": "AUTHENTICATION_ERROR", "message": "Invalid key"}})
            return
        if self.path == "/v1/sessions/s1/messages":
            self._send(202, {"receipt": {"messageId": "m-py-1", "sessionId": "s1", "to": "1@s.whatsapp.net"}})
            return
        self._send(404, {"error": {"code": "NOT_FOUND", "message": "Not found"}})

    def _send(self, status: int, body: dict) -> None:
        raw = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        return


class TestFeatherWaPythonSdk(unittest.IsolatedAsyncioTestCase):
    server: ThreadingHTTPServer
    base_url: str

    @classmethod
    def setUpClass(cls) -> None:
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), _MockHandler)
        port = cls.server.server_address[1]
        cls.base_url = f"http://127.0.0.1:{port}"
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()

    def test_sync_client_and_error(self) -> None:
        client = FeatherWaClient(self.base_url, "test-key")
        sessions = client.list_sessions()
        self.assertEqual(sessions[0]["id"], "s1")

        receipt = client.send_text("s1", "15551234567", "hello")
        self.assertEqual(receipt["messageId"], "m-py-1")

        bad_client = FeatherWaClient(self.base_url, "wrong-key")
        with self.assertRaises(FeatherWaError) as ctx:
            bad_client.list_sessions()
        self.assertEqual(ctx.exception.status_code, 401)

    async def test_async_client(self) -> None:
        client = AsyncFeatherWaClient(self.base_url, "test-key")
        sessions = await client.list_sessions()
        self.assertEqual(sessions[0]["status"], "connected")

    def test_webhook_signature_verification(self) -> None:
        body = '{"id":"e1","version":"1.0"}'
        secret = "super-secret-key"
        now_ms = 1_700_000_000_000
        ts = str(now_ms - 5_000)
        sig = "sha256=" + hmac.new(secret.encode(), f"{ts}.{body}".encode(), hashlib.sha256).hexdigest()

        self.assertTrue(verify_webhook_signature(body, secret, sig, ts, now_ms=now_ms))
        self.assertFalse(verify_webhook_signature(body, secret, sig, str(now_ms - 500_000), now_ms=now_ms))


if __name__ == "__main__":
    unittest.main()
