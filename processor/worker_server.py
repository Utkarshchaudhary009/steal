#!/usr/bin/env python3
"""Minimal authenticated HTTP bridge around the native steal-processor binary.

- Public: GET /health (returns only version/status/fallback/stt modes, never secrets or URLs)
- Protected (Authorization: Bearer <PROCESSOR_SHARED_SECRET>):
  - GET  /capabilities
  - POST /process-url  {"url": "https://..."}
  - POST /read-image   {"image_base64": "...", "mime": "image/png"}
  - POST /transcribe   {"audio_base64": "...", "mime": "audio/wav", "language": "auto"}
- Never logs URLs, prompts, image/audio bytes, transcripts, tokens, or extracted user content.
"""

from __future__ import annotations

import base64
import binascii
import hmac
import http.server
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading

import job_worker

BIN_PATH = os.environ.get("STEAL_PROCESSOR_BIN", "/tmp/steal-processor")
PORT = int(os.environ.get("LOCAL_PORT", "8787"))
HOST = os.environ.get("LOCAL_HOST", "127.0.0.1")
SHARED_SECRET = os.environ.get("PROCESSOR_SHARED_SECRET", "")
MAX_SMALL_BODY_BYTES = 16 * 1024
MAX_IMAGE_BODY_BYTES = 24 * 1024 * 1024  # covers 15 MiB raw image base64
MAX_AUDIO_BYTES = 25 * 1024 * 1024
MAX_AUDIO_BODY_BYTES = 35 * 1024 * 1024  # covers 25 MiB raw audio/video base64 + JSON envelope
MAX_CONCURRENT_REQUESTS = 16
REQUEST_SLOTS = threading.BoundedSemaphore(MAX_CONCURRENT_REQUESTS)
TRANSCRIBE_SLOTS = threading.BoundedSemaphore(1)
SAFE_LANG_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,31}$")

ALLOWED_MIMES = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
    "image/gif": ".gif",
}

ALLOWED_MEDIA_MIMES = {
    "audio/webm": ".webm",
    "audio/mpeg": ".mp3",
    "audio/mp3": ".mp3",
    "audio/mp4": ".m4a",
    "audio/x-m4a": ".m4a",
    "audio/m4a": ".m4a",
    "audio/ogg": ".ogg",
    "audio/wav": ".wav",
    "audio/x-wav": ".wav",
    "audio/wave": ".wav",
    "audio/flac": ".flac",
    "audio/aac": ".aac",
    "audio/opus": ".opus",
    "video/mp4": ".mp4",
    "video/webm": ".webm",
    "video/quicktime": ".mov",
    "video/ogg": ".ogv",
}

TRANSCRIBE_ENV_ALLOWLIST = (
    "PATH",
    "HOME",
    "LANG",
    "LC_ALL",
    "XDG_CACHE_HOME",
    "LD_LIBRARY_PATH",
    "VIRTUAL_ENV",
    "STEAL_STT_CMD",
    "STEAL_STT_MODEL",
    "STEAL_STT_MODEL_DIR",
    "STEAL_STT_THREADS",
    "STEAL_STT_VAD_PATH",
    "STEAL_STT_URL",
    "STEAL_STT_API_KEY",
)


def strip_mime_params(raw: str) -> str:
    return raw.split(";", 1)[0].strip().lower()


def is_safe_language(raw: str) -> bool:
    return bool(SAFE_LANG_RE.match(raw))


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


def is_command_executable(cmd: str) -> bool:
    if not cmd:
        return False
    if os.path.sep in cmd:
        return os.path.isfile(cmd) and os.access(cmd, os.X_OK)
    return shutil.which(cmd) is not None


def stt_status_summary() -> tuple[str, str]:
    local_cmd = os.environ.get("STEAL_STT_CMD", "").strip()
    model = os.environ.get("STEAL_STT_MODEL", "").strip() or "cohere-transcribe-2.0-nano"
    if local_cmd:
        if is_command_executable(local_cmd):
            return "local-transcribe-cpp", model
        return "unavailable", model
    if os.environ.get("STEAL_STT_URL", "").strip():
        return "openai-compatible", os.environ.get("STEAL_STT_MODEL", "").strip() or "whisper-1"
    return "none", model


def build_transcribe_env(run_tmp: str) -> dict[str, str]:
    env: dict[str, str] = {"TMPDIR": run_tmp}
    for key in TRANSCRIBE_ENV_ALLOWLIST:
        val = os.environ.get(key)
        if val is not None:
            env[key] = val
    # Never leak cloud STT credentials into local transcription subprocesses (and vice versa).
    if env.get("STEAL_STT_CMD", "").strip() or not env.get("STEAL_STT_URL", "").strip():
        env.pop("STEAL_STT_API_KEY", None)
    if env.get("STEAL_STT_CMD", "").strip():
        env.pop("STEAL_STT_URL", None)
    return env


def run_processor(args: list[str], timeout: int = 150, env_override: dict[str, str] | None = None) -> tuple[int, dict]:
    # Isolate TMPDIR per invocation and run in a dedicated process group so timeout kills
    # the entire tree (including ffmpeg and local STT workers) with zero orphan processes.
    with tempfile.TemporaryDirectory(prefix="steal-run-") as run_tmp:
        if env_override is not None:
            env = {**env_override, "TMPDIR": run_tmp}
        else:
            env = {**os.environ, "TMPDIR": run_tmp}
        try:
            proc = subprocess.Popen(
                [BIN_PATH, *args],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                env=env,
                start_new_session=True,
            )
            try:
                stdout, _stderr = proc.communicate(timeout=timeout)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                try:
                    proc.communicate(timeout=5)
                except (subprocess.TimeoutExpired, OSError):
                    pass
                return 504, {"ok": False, "error": "processor_timeout"}
        except OSError:
            return 500, {"ok": False, "error": "processor_launch_failed"}

    raw = (stdout or "").strip()
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        return 502, {"ok": False, "error": "processor_invalid_json"}
    status = 200 if proc.returncode == 0 else 422
    return status, data


class Handler(http.server.BaseHTTPRequestHandler):
    timeout = 30

    def log_message(self, format: str, *args) -> None:
        # Suppress request logs to avoid leaking private URLs, audio, or transcripts.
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

    def handle_transcribe(self) -> None:
        # Enforce a 1-slot semaphore for CPU-heavy STT so concurrent requests never OOM the runner.
        if not TRANSCRIBE_SLOTS.acquire(blocking=False):
            self.send_json(503, {"ok": False, "error": "transcribe_busy"})
            return
        try:
            status, body = self.read_json_body(MAX_AUDIO_BODY_BYTES)
            if body is None:
                self.send_json(status, {"ok": False, "error": "invalid_request_body"})
                return
            b64 = body.get("audio_base64")
            raw_mime = body.get("mime", "audio/wav")
            raw_lang = body.get("language", "auto")
            if not isinstance(b64, str) or not isinstance(raw_mime, str):
                self.send_json(400, {"ok": False, "error": "invalid_audio_input"})
                return
            mime = strip_mime_params(raw_mime)
            if mime not in ALLOWED_MEDIA_MIMES:
                self.send_json(400, {"ok": False, "error": "unsupported_media_mime"})
                return
            lang = "auto"
            if raw_lang is not None:
                if not isinstance(raw_lang, str):
                    self.send_json(400, {"ok": False, "error": "invalid_language"})
                    return
                candidate = raw_lang.strip()
                if candidate:
                    if not is_safe_language(candidate):
                        self.send_json(400, {"ok": False, "error": "invalid_language"})
                        return
                    lang = candidate
            try:
                raw_bytes = base64.b64decode(b64, validate=True)
            except (ValueError, binascii.Error):
                self.send_json(400, {"ok": False, "error": "invalid_base64"})
                return
            if not raw_bytes or len(raw_bytes) > MAX_AUDIO_BYTES:
                self.send_json(413, {"ok": False, "error": "audio_size_out_of_bounds"})
                return
            suffix = ALLOWED_MEDIA_MIMES[mime]
            with tempfile.TemporaryDirectory(prefix="steal-stt-") as td:
                media_path = os.path.join(td, f"input{suffix}")
                with open(media_path, "wb") as f:
                    f.write(raw_bytes)
                args = ["transcribe", media_path]
                if lang and lang != "auto":
                    args.extend(["--language", lang])
                code, data = run_processor(args, timeout=240, env_override=build_transcribe_env(td))
            self.send_json(code, data)
        finally:
            TRANSCRIBE_SLOTS.release()

    def do_GET(self) -> None:
        if self.path == "/health":
            stt_mode, stt_model = stt_status_summary()
            self.send_json(200, {
                "ok": True,
                "service": "steal-processor",
                "vision_fallback": vision_fallback_mode(),
                "stt_mode": stt_mode,
                "stt_model": stt_model,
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
        if self.path not in ("/process-url", "/read-image", "/transcribe"):
            self.send_json(404, {"ok": False, "error": "not_found"})
            return
        if self.path == "/transcribe":
            self.handle_transcribe()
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
                url_ok, final_url, url_err = job_worker.resolve_and_validate_redirect_chain(url.strip())
                if not url_ok:
                    status_code = 422 if url_err in job_worker.TERMINAL_URL_ERRORS else 502
                    self.send_json(status_code, {"ok": False, "status": "failed", "error": url_err})
                    return
                code, data = run_processor(["process-url", final_url], timeout=90)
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
    stt_mode, stt_model = stt_status_summary()
    print(
        f"steal-processor worker listening on {HOST}:{PORT} "
        f"(vision_fallback={vision_fallback_mode()}, stt_mode={stt_mode}, stt_model={stt_model})",
        flush=True,
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
