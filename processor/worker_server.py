#!/usr/bin/env python3
"""Minimal authenticated HTTP bridge around the native steal-processor binary.

- Public: GET /health (returns only version/status/fallback mode, never secrets or URLs)
- Protected (Authorization: Bearer <PROCESSOR_SHARED_SECRET>):
  - GET  /capabilities
  - POST /process-url  {"url": "https://..."}
  - POST /read-image   {"image_base64": "...", "mime": "image/png"}
- Never logs URLs, prompts, image bytes, tokens, or extracted user content.
"""

from __future__ import annotations

import base64
import binascii
import hmac
import http.server
import json
import os
import subprocess
import sys
import tempfile
import threading

BIN_PATH = os.environ.get("STEAL_PROCESSOR_BIN", "/tmp/steal-processor")
PORT = int(os.environ.get("LOCAL_PORT", "8787"))
HOST = os.environ.get("LOCAL_HOST", "127.0.0.1")
SHARED_SECRET = os.environ.get("PROCESSOR_SHARED_SECRET", "")
MAX_SMALL_BODY_BYTES = 16 * 1024
MAX_IMAGE_BODY_BYTES = 24 * 1024 * 1024  # covers 15 MiB raw image base64
MAX_CONCURRENT_REQUESTS = 16
REQUEST_SLOTS = threading.BoundedSemaphore(MAX_CONCURRENT_REQUESTS)
ALLOWED_MIMES = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
    "image/gif": ".gif",
}


def is_loopback_http(raw: str) -> bool:
    low = raw.strip().lower()
    for prefix in ("http://127.0.0.1", "http://localhost", "http://[::1]"):
        if low == prefix or low.startswith((prefix + ":", prefix + "/")):
            return True
    return False


def vision_fallback_mode() -> str:
    url = os.environ.get("VISION_FALLBACK_URL", "").strip()
    if url and is_loopback_http(url):
        return "local-smolvlm"
    return "none"


def run_processor(args: list[str], timeout: int = 150) -> tuple[int, dict]:
    # Isolate TMPDIR per invocation so even SIGKILL timeout leaves zero credential/payload files behind.
    with tempfile.TemporaryDirectory(prefix="steal-run-") as run_tmp:
        env = {**os.environ, "TMPDIR": run_tmp}
        try:
            proc = subprocess.run(
                [BIN_PATH, *args],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=timeout,
                env=env,
                check=False,
            )
        except subprocess.TimeoutExpired:
            return 504, {"ok": False, "error": "processor_timeout"}
        except OSError:
            return 500, {"ok": False, "error": "processor_launch_failed"}

    raw = (proc.stdout or "").strip()
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        return 502, {"ok": False, "error": "processor_invalid_json"}
    status = 200 if proc.returncode == 0 else 422
    return status, data


class Handler(http.server.BaseHTTPRequestHandler):
    timeout = 15

    def log_message(self, format: str, *args) -> None:
        # Suppress request logs to avoid leaking private URLs or payloads.
        return

    def send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def authorized(self) -> bool:
        if not SHARED_SECRET:
            return False
        header = self.headers.get("Authorization", "")
        expected = f"Bearer {SHARED_SECRET}"
        return hmac.compare_digest(header.encode("utf-8", errors="replace"), expected.encode("utf-8"))

    def read_json_body(self, max_bytes: int) -> tuple[int, dict | None]:
        if self.headers.get("Transfer-Encoding") is not None:
            return 400, None
        lengths = self.headers.get_all("Content-Length") or []
        if len(lengths) != 1:
            return 400, None
        raw_len = lengths[0].strip()
        if not raw_len.isascii() or not raw_len.isdigit():
            return 400, None
        length = int(raw_len)
        if length <= 0:
            return 400, None
        if length > max_bytes:
            return 413, None
        raw = self.rfile.read(length)
        if len(raw) != length:
            return 400, None
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return 400, None
        if not isinstance(data, dict):
            return 400, None
        return 200, data

    def do_GET(self) -> None:
        if self.path == "/health":
            self.send_json(200, {
                "ok": True,
                "service": "steal-processor",
                "vision_fallback": vision_fallback_mode(),
            })
            return
        if not self.authorized():
            self.send_json(401, {"ok": False, "error": "unauthorized"})
            return
        if not REQUEST_SLOTS.acquire(blocking=False):
            self.send_json(503, {"ok": False, "error": "busy"})
            return
        try:
            if self.path == "/capabilities":
                code, data = run_processor(["capabilities"], timeout=10)
                self.send_json(code, data)
                return
            self.send_json(404, {"ok": False, "error": "not_found"})
        finally:
            REQUEST_SLOTS.release()

    def do_POST(self) -> None:
        if not self.authorized():
            self.send_json(401, {"ok": False, "error": "unauthorized"})
            return
        if self.path not in ("/process-url", "/read-image"):
            self.send_json(404, {"ok": False, "error": "not_found"})
            return
        if not REQUEST_SLOTS.acquire(blocking=False):
            self.send_json(503, {"ok": False, "error": "busy"})
            return
        try:
            max_bytes = MAX_IMAGE_BODY_BYTES if self.path == "/read-image" else MAX_SMALL_BODY_BYTES
            status, body = self.read_json_body(max_bytes)
            if body is None:
                self.send_json(status, {"ok": False, "error": "invalid_request_body"})
                return
            if self.path == "/process-url":
                url = body.get("url")
                if not isinstance(url, str) or not url.strip():
                    self.send_json(400, {"ok": False, "error": "missing_url"})
                    return
                code, data = run_processor(["process-url", url.strip()], timeout=90)
                self.send_json(code, data)
                return
            b64 = body.get("image_base64")
            mime = body.get("mime", "image/png")
            if not isinstance(b64, str) or not isinstance(mime, str) or mime not in ALLOWED_MIMES:
                self.send_json(400, {"ok": False, "error": "invalid_image_input"})
                return
            try:
                raw_bytes = base64.b64decode(b64, validate=True)
            except (ValueError, binascii.Error):
                self.send_json(400, {"ok": False, "error": "invalid_base64"})
                return
            if not raw_bytes or len(raw_bytes) > 15 * 1024 * 1024:
                self.send_json(413, {"ok": False, "error": "image_size_out_of_bounds"})
                return
            suffix = ALLOWED_MIMES[mime]
            with tempfile.TemporaryDirectory(prefix="steal-img-") as td:
                img_path = os.path.join(td, f"input{suffix}")
                with open(img_path, "wb") as f:
                    f.write(raw_bytes)
                code, data = run_processor(["read-image", img_path, "--mime", mime], timeout=150)
            self.send_json(code, data)
        finally:
            REQUEST_SLOTS.release()


def main() -> int:
    if not SHARED_SECRET and os.environ.get("ALLOW_UNAUTH_LOCAL") != "1":
        print("steal-processor worker: PROCESSOR_SHARED_SECRET is required", file=sys.stderr)
        return 1
    server = http.server.ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"steal-processor worker listening on {HOST}:{PORT} (vision_fallback={vision_fallback_mode()})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
