from __future__ import annotations

import base64
import datetime as dt
import http.server
import io
import json
import os
import stat
import struct
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
import wave
from pathlib import Path
from unittest import mock

PROCESSOR_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROCESSOR_DIR))

import job_worker  # noqa: E402
import stt_runner  # noqa: E402
import worker_server  # noqa: E402


def make_wav_bytes(samples: list[int], sample_rate: int = 16000, add_junk: bool = False) -> bytes:
    pcm = struct.pack(f"<{len(samples)}h", *samples)
    if not add_junk:
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(sample_rate)
            wf.writeframes(pcm)
        return buf.getvalue()
    fmt_body = struct.pack("<HHIIHH", 1, 1, sample_rate, sample_rate * 2, 2, 16)
    junk_body = b"JUNK!"  # odd length tests RIFF padding skip
    total_size = 4 + (8 + len(fmt_body)) + (8 + len(junk_body) + 1) + (8 + len(pcm))
    return (
        b"RIFF"
        + struct.pack("<I", total_size)
        + b"WAVE"
        + b"fmt "
        + struct.pack("<I", len(fmt_body))
        + fmt_body
        + b"JUNK"
        + struct.pack("<I", len(junk_body))
        + junk_body
        + b"\x00"
        + b"data"
        + struct.pack("<I", len(pcm))
        + pcm
    )


class SttRunnerTests(unittest.TestCase):
    def test_read_wav_pcm16_skips_odd_junk_chunk(self) -> None:
        raw = make_wav_bytes([0, 1000, -1000, 500], add_junk=True)
        with tempfile.TemporaryDirectory() as td:
            p = os.path.join(td, "sample.wav")
            with open(p, "wb") as f:
                f.write(raw)
            pcm, rate = stt_runner.read_wav_pcm16(p)
        self.assertEqual(rate, 16000)
        self.assertEqual(struct.unpack("<4h", pcm), (0, 1000, -1000, 500))

    def test_peak_frame_rms_preserves_quiet_speech_in_long_silence(self) -> None:
        # 5 s silence + 0.1 s quiet tone (~0.01 amplitude) -> peak RMS > 0.002 threshold.
        silence = [0] * (16000 * 5)
        quiet = [int(400 * (1 if i % 2 == 0 else -1)) for i in range(1600)]
        pcm_quiet = struct.pack(f"<{len(silence) + len(quiet)}h", *(silence + quiet))
        self.assertGreater(stt_runner.peak_frame_rms_from_pcm16(pcm_quiet), stt_runner.SILENCE_PEAK_RMS_THRESHOLD)

        pcm_zero = struct.pack("<16000h", *([0] * 16000))
        self.assertEqual(stt_runner.peak_frame_rms_from_pcm16(pcm_zero), 0.0)

    def test_merge_sample_ranges_merges_overlapping_and_respects_cap(self) -> None:
        merged = stt_runner.merge_sample_ranges(
            [(1000, 3000), (2500, 5000), (5000, 7000), (9000, 12000)],
            10000,
            max_chunk_samples=None,
        )
        self.assertEqual(merged, [(1000, 7000), (9000, 10000)])
        self.assertEqual(stt_runner.merge_sample_ranges([(500, 500)], 10000), [])
        # Two adjacent 20 s ranges must NOT merge past 30 s cap.
        capped = stt_runner.merge_sample_ranges([(0, 320000), (319000, 640000)], 640000, max_chunk_samples=480000)
        self.assertEqual(capped, [(0, 320000), (319000, 640000)])
        # Single oversized 50 s range splits cleanly.
        split = stt_runner.merge_sample_ranges([(0, 800000)], 800000, max_chunk_samples=480000)
        self.assertEqual(split, [(0, 480000), (480000, 800000)])

    def test_main_emits_json_after_suppress_stdout_fd_on_empty_vad_and_import_error(self) -> None:
        import types

        # Build a tone WAV that passes the RMS pre-gate so execution reaches Silero VAD.
        tone = [int(4000 * (1 if i % 2 == 0 else -1)) for i in range(16000)]
        raw_wav = make_wav_bytes(tone)

        class FakeVadSession:
            def __enter__(self):
                return self

            def __exit__(self, *_a):
                return False

            def run(self, *_a, **_kw):
                os.write(1, b"noisy native stdout from vad\n")
                return types.SimpleNamespace(segments=[])

        class FakeVadModel:
            def __init__(self, *_a, **_kw):
                pass

            def __enter__(self):
                return self

            def __exit__(self, *_a):
                return False

            def vad_session(self, **_kw):
                return FakeVadSession()

        fake_mod = types.SimpleNamespace(Model=FakeVadModel, set_log_callback=lambda *_a: None)

        with tempfile.TemporaryDirectory() as td:
            model_path = os.path.join(td, "model.gguf")
            vad_path = os.path.join(td, stt_runner.DEFAULT_VAD_FILENAME)
            wav_path = os.path.join(td, "tone.wav")
            for p, content in ((model_path, b"m"), (vad_path, b"v"), (wav_path, raw_wav)):
                with open(p, "wb") as f:
                    f.write(content)

            out = io.StringIO()
            with mock.patch.dict(sys.modules, {"transcribe_cpp": fake_mod}):
                with mock.patch.object(stt_runner, "pcm16_to_f32_inplace", return_value=[0.0] * 16000):
                    with mock.patch("sys.stdout", out):
                        rc = stt_runner.main(["--model", model_path, "--audio", wav_path])
            self.assertEqual(rc, 0)
            payload = json.loads(out.getvalue())
            self.assertEqual(payload["error"], "no_speech_detected")

            # Also verify import failure still emits valid JSON on stdout.
            out_err = io.StringIO()
            with mock.patch.dict(sys.modules, {"transcribe_cpp": None}):
                with mock.patch("sys.stdout", out_err):
                    rc_err = stt_runner.main(["--model", model_path, "--audio", wav_path])
            self.assertEqual(rc_err, 1)
            err_payload = json.loads(out_err.getvalue())
            self.assertEqual(err_payload["error"], "transcribe_cpp_unavailable")

    def test_clamp_segment_never_invents_zero_timestamps(self) -> None:
        self.assertIsNone(stt_runner.clamp_segment("hi", 0, 0, 0, 5000, "none"))
        self.assertIsNone(stt_runner.clamp_segment("hi", None, 500, 0, 5000, "word"))
        self.assertIsNone(stt_runner.clamp_segment("hi", 500, 500, 0, 5000, "word"))
        self.assertEqual(
            stt_runner.clamp_segment("hello", 100, 4000, 2000, 5000, "word"),
            {"start_ms": 2100, "end_ms": 5000, "text": "hello"},
        )

    def test_resolve_threads_clamps_and_handles_invalid(self) -> None:
        self.assertEqual(stt_runner.resolve_threads("999", cpu_count=4), 4)
        self.assertEqual(stt_runner.resolve_threads("0", cpu_count=4), 1)
        self.assertEqual(stt_runner.resolve_threads("-5", cpu_count=4), 1)
        self.assertEqual(stt_runner.resolve_threads("abc", cpu_count=8), 4)
        self.assertEqual(stt_runner.resolve_threads("2", cpu_count=8), 2)

    def test_resolve_silence_threshold_validates_bounds(self) -> None:
        self.assertEqual(stt_runner.resolve_silence_threshold(""), stt_runner.DEFAULT_SILENCE_PEAK_RMS_THRESHOLD)
        self.assertEqual(stt_runner.resolve_silence_threshold("0.0"), 0.0)
        self.assertEqual(stt_runner.resolve_silence_threshold("0.001"), 0.001)
        self.assertEqual(stt_runner.resolve_silence_threshold("-0.1"), stt_runner.DEFAULT_SILENCE_PEAK_RMS_THRESHOLD)
        self.assertEqual(stt_runner.resolve_silence_threshold("nan"), stt_runner.DEFAULT_SILENCE_PEAK_RMS_THRESHOLD)
        self.assertEqual(stt_runner.resolve_silence_threshold("bad"), stt_runner.DEFAULT_SILENCE_PEAK_RMS_THRESHOLD)


class WorkerServerTests(unittest.TestCase):
    def setUp(self) -> None:
        self._orig_secret = worker_server.SHARED_SECRET
        worker_server.SHARED_SECRET = "test-secret"
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), worker_server.Handler)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)
        worker_server.SHARED_SECRET = self._orig_secret

    def _req(self, method: str, path: str, body: dict | None = None, auth: str | None = "Bearer test-secret") -> tuple[int, dict]:
        headers: dict[str, str] = {}
        if auth is not None:
            headers["Authorization"] = auth
        data = None
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read().decode("utf-8"))

    def test_health_checks_stt_command_executability(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            non_exec = os.path.join(td, "runner")
            with open(non_exec, "w", encoding="utf-8") as f:
                f.write("#!/bin/sh\n")
            with mock.patch.dict(os.environ, {"STEAL_STT_CMD": non_exec, "STEAL_STT_MODEL": "cohere-transcribe-2.0-nano"}, clear=False):
                code, data = self._req("GET", "/health", auth=None)
                self.assertEqual(code, 200)
                self.assertEqual(data["stt_mode"], "unavailable")
            os.chmod(non_exec, os.stat(non_exec).st_mode | stat.S_IXUSR)
            with mock.patch.dict(os.environ, {"STEAL_STT_CMD": non_exec, "STEAL_STT_MODEL": "cohere-transcribe-2.0-nano"}, clear=False):
                code, data = self._req("GET", "/health", auth=None)
                self.assertEqual(code, 200)
                self.assertEqual(data["stt_mode"], "local-transcribe-cpp")
                self.assertEqual(data["stt_model"], "cohere-transcribe-2.0-nano")

    def test_transcribe_auth_and_validation(self) -> None:
        code, _ = self._req("POST", "/transcribe", {"audio_base64": "AA==", "mime": "audio/wav"}, auth=None)
        self.assertEqual(code, 401)

        code, data = self._req("POST", "/transcribe", {"audio_base64": "AA==", "mime": "text/html"})
        self.assertEqual(code, 400)
        self.assertEqual(data["error"], "unsupported_media_mime")

        code, data = self._req("POST", "/transcribe", {"audio_base64": "not!valid!b64", "mime": "audio/wav"})
        self.assertEqual(code, 400)
        self.assertEqual(data["error"], "invalid_base64")

        code, data = self._req("POST", "/transcribe", {"audio_base64": base64.b64encode(b"123").decode(), "mime": "audio/wav", "language": "-en"})
        self.assertEqual(code, 400)
        self.assertEqual(data["error"], "invalid_language")

    def test_transcribe_accepts_mime_params_and_strips_secrets_from_env(self) -> None:
        captured: dict = {}

        def fake_run(args, timeout=150, env_override=None):
            captured["args"] = args
            captured["env"] = env_override or {}
            return 200, {"status": "completed", "provider": "transcribe-cpp", "model": "cohere-transcribe-2.0-nano", "language": "en", "text": "hello", "segments": []}

        with mock.patch.dict(
            os.environ,
            {
                "PROCESSOR_SHARED_SECRET": "top-secret",
                "SUPABASE_SERVICE_ROLE_KEY": "sb-secret",
                "STEAL_STT_API_KEY": "cloud-secret",
                "STEAL_STT_URL": "https://api.example.com/v1/audio/transcriptions",
                "STEAL_STT_CMD": "/bin/true",
            },
            clear=False,
        ):
            with mock.patch.object(worker_server, "run_processor", side_effect=fake_run):
                code, data = self._req(
                    "POST",
                    "/transcribe",
                    {"audio_base64": base64.b64encode(b"RIFFdata").decode(), "mime": "audio/webm;codecs=opus", "language": "auto"},
                )
        self.assertEqual(code, 200)
        self.assertEqual(data["status"], "completed")
        self.assertEqual(captured["args"][0], "transcribe")
        self.assertNotIn("PROCESSOR_SHARED_SECRET", captured["env"])
        self.assertNotIn("SUPABASE_SERVICE_ROLE_KEY", captured["env"])
        self.assertNotIn("STEAL_STT_API_KEY", captured["env"])
        self.assertNotIn("STEAL_STT_URL", captured["env"])

    def test_transcribe_returns_503_when_slot_busy(self) -> None:
        self.assertTrue(worker_server.TRANSCRIBE_SLOTS.acquire(blocking=False))
        try:
            code, data = self._req("POST", "/transcribe", {"audio_base64": base64.b64encode(b"x").decode(), "mime": "audio/wav"})
            self.assertEqual(code, 503)
            self.assertEqual(data["error"], "transcribe_busy")
        finally:
            worker_server.TRANSCRIBE_SLOTS.release()

    def test_run_processor_kills_process_group_on_timeout(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            marker = os.path.join(td, "child-alive")
            script = os.path.join(td, "hang.sh")
            with open(script, "w", encoding="utf-8") as f:
                f.write(f"#!/bin/sh\n(sleep 30 && touch {marker}) &\nsleep 30\n")
            os.chmod(script, 0o755)
            with mock.patch.object(worker_server, "BIN_PATH", script):
                code, data = worker_server.run_processor([], timeout=1)
            self.assertEqual(code, 504)
            self.assertEqual(data["error"], "processor_timeout")
            self.assertFalse(os.path.exists(marker))


class MockSupabaseState:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.jobs: list[dict] = []
        self.assets: list[dict] = []
        self.references: dict[str, dict] = {}
        self.transcripts: dict[str, dict] = {}
        self.objects: dict[str, bytes] = {}


def make_mock_supabase_handler(state: MockSupabaseState):
    class MockHandler(http.server.BaseHTTPRequestHandler):
        def log_message(self, format: str, *args) -> None:
            return

        def _send(self, code: int, payload=None, raw_bytes: bytes | None = None, content_type: str = "application/json") -> None:
            if raw_bytes is not None:
                body = raw_bytes
            elif payload is None:
                body = b""
            else:
                body = json.dumps(payload).encode("utf-8")
            self.send_response(code)
            if body:
                self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if body:
                self.wfile.write(body)

        def _parse_filters(self, query: dict[str, list[str]]) -> list[tuple[str, str, str]]:
            filters = []
            for key, vals in query.items():
                if key in ("select", "order", "limit", "offset", "on_conflict"):
                    continue
                for v in vals:
                    if "." in v:
                        op, target = v.split(".", 1)
                        filters.append((key, op, target))
            return filters

        def _match(self, row: dict, filters: list[tuple[str, str, str]]) -> bool:
            for key, op, target in filters:
                val = row.get(key)
                if op == "eq" and str(val) != target:
                    return False
                if op == "lt":
                    if val is None or str(val) >= target:
                        return False
            return True

        def do_GET(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            if parsed.path.startswith("/storage/v1/object/authenticated/steal-assets/"):
                rel = urllib.parse.unquote(parsed.path[len("/storage/v1/object/authenticated/steal-assets/"):])
                with state.lock:
                    data = state.objects.get(rel)
                if data is None:
                    self._send(404, {"error": "not_found"})
                    return
                self._send(200, raw_bytes=data, content_type="application/octet-stream")
                return
            qs = urllib.parse.parse_qs(parsed.query)
            filters = self._parse_filters(qs)
            with state.lock:
                if parsed.path == "/rest/v1/processing_jobs":
                    rows = [dict(r) for r in state.jobs if self._match(r, filters)]
                    order = (qs.get("order") or [""])[0]
                    if order.startswith("created_at.asc"):
                        rows.sort(key=lambda r: (r.get("created_at", ""), r.get("id", "")))
                    elif order.startswith("created_at.desc"):
                        rows.sort(key=lambda r: (r.get("created_at", ""), r.get("id", "")), reverse=True)
                    if "offset" in qs:
                        rows = rows[int(qs["offset"][0]) :]
                    if "limit" in qs:
                        rows = rows[: int(qs["limit"][0])]
                    self._send(200, rows)
                    return
                if parsed.path == "/rest/v1/reference_assets":
                    rows = [dict(r) for r in state.assets if self._match(r, filters)]
                    self._send(200, rows)
                    return
            self._send(404, {"error": "not_found"})

        def do_PATCH(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            qs = urllib.parse.parse_qs(parsed.query)
            filters = self._parse_filters(qs)
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
            prefer = self.headers.get("Prefer", "")
            with state.lock:
                if parsed.path == "/rest/v1/processing_jobs":
                    updated = []
                    for r in state.jobs:
                        if self._match(r, filters):
                            r.update(body)
                            updated.append(dict(r))
                    if "return=representation" in prefer:
                        self._send(200, updated)
                    else:
                        self._send(204)
                    return
                if parsed.path == "/rest/v1/references":
                    updated = []
                    for r in state.references.values():
                        if self._match(r, filters):
                            r.update(body)
                            updated.append(dict(r))
                    if "return=representation" in prefer:
                        self._send(200, updated)
                    else:
                        self._send(204)
                    return
            self._send(404, {"error": "not_found"})

        def do_POST(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
            with state.lock:
                if parsed.path == "/rest/v1/transcripts":
                    state.transcripts[body["reference_id"]] = dict(body)
                    self._send(201)
                    return
            self._send(404, {"error": "not_found"})

    return MockHandler


class JobWorkerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.state = MockSupabaseState()
        self.mock_sb = http.server.ThreadingHTTPServer(("127.0.0.1", 0), make_mock_supabase_handler(self.state))
        self.sb_port = self.mock_sb.server_address[1]
        self.sb_thread = threading.Thread(target=self.mock_sb.serve_forever, daemon=True)
        self.sb_thread.start()
        self.db = job_worker.SupabaseRestClient(f"http://127.0.0.1:{self.sb_port}", "service-key", allow_loopback=True)

    def tearDown(self) -> None:
        self.mock_sb.shutdown()
        self.mock_sb.server_close()
        self.sb_thread.join(timeout=2)

    def test_is_safe_storage_path_checks_all_segments(self) -> None:
        self.assertTrue(job_worker.is_safe_storage_path("user_123/ref-1/clip.wav", "user_123", "ref-1"))
        self.assertFalse(job_worker.is_safe_storage_path("user_123/ref-1/../secret.wav", "user_123", "ref-1"))
        self.assertFalse(job_worker.is_safe_storage_path("user_123/ref-1/sub/clip.wav", "user_123", "ref-1"))
        self.assertFalse(job_worker.is_safe_storage_path("user_123/ref-1/clip..wav", "user_123", "ref-1"))
        self.assertFalse(job_worker.is_safe_storage_path("other/ref-1/clip.wav", "user_123", "ref-1"))
        self.assertFalse(job_worker.is_safe_storage_path("user_123/ref-1/clip.wav", "bad/user", "ref-1"))
        self.assertFalse(job_worker.is_safe_storage_path("user_123/ref-1/clip.wav?x=1", "user_123", "ref-1"))

    def test_happy_path_video_and_no_starvation(self) -> None:
        # Older job has no asset yet (upload still in flight).
        self.state.references["ref-waiting"] = {"id": "ref-waiting", "user_id": "user_1", "status": "pending", "last_error": None}
        self.state.jobs.append({"id": "job-waiting", "reference_id": "ref-waiting", "user_id": "user_1", "job_type": "transcribe_media", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": "2026-12-28T00:00:01+00:00"})

        # Newer video job IS ready and must NOT be starved by ref-waiting.
        self.state.references["ref-video"] = {"id": "ref-video", "user_id": "user_1", "status": "pending", "last_error": None}
        self.state.jobs.append({"id": "job-video", "reference_id": "ref-video", "user_id": "user_1", "job_type": "transcribe_media", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": "2026-12-28T00:00:02+00:00"})
        self.state.assets.append({"id": "asset-1", "reference_id": "ref-video", "user_id": "user_1", "kind": "attachment", "bucket": "steal-assets", "storage_path": "user_1/ref-video/demo.mp4", "mime_type": "video/mp4", "size_bytes": 16})
        self.state.objects["user_1/ref-video/demo.mp4"] = b"fake-mp4-bytes"

        worker = job_worker.TranscriptionJobWorker(self.db, "http://127.0.0.1:1/transcribe", "secret", worker_id="w1")
        with mock.patch.object(
            job_worker,
            "call_transcribe_endpoint",
            return_value=(200, {"status": "completed", "provider": "transcribe-cpp", "model": "cohere-transcribe-2.0-nano", "language": "en", "text": "hello video", "segments": [{"start_ms": 100, "end_ms": 900, "text": "hello video"}]}),
        ):
            outcome = worker.process_one()

        self.assertEqual(outcome, "completed")
        self.assertEqual(self.state.jobs[0]["status"], "pending")
        self.assertEqual(self.state.jobs[1]["status"], "completed")
        self.assertIsNone(self.state.jobs[1]["locked_by"])
        self.assertEqual(self.state.references["ref-video"]["status"], "completed")
        self.assertEqual(self.state.transcripts["ref-video"]["text"], "hello video")

    def test_no_speech_detected_marks_terminal_failed(self) -> None:
        self.state.references["ref-sil"] = {"id": "ref-sil", "user_id": "user_1", "status": "pending", "last_error": None}
        self.state.jobs.append({"id": "job-sil", "reference_id": "ref-sil", "user_id": "user_1", "job_type": "transcribe_media", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": "2026-12-28T00:00:01+00:00"})
        self.state.assets.append({"id": "a-sil", "reference_id": "ref-sil", "user_id": "user_1", "kind": "audio_derived", "bucket": "steal-assets", "storage_path": "user_1/ref-sil/s.wav", "mime_type": "audio/wav", "size_bytes": 8})
        self.state.objects["user_1/ref-sil/s.wav"] = b"wavbytes"

        worker = job_worker.TranscriptionJobWorker(self.db, "http://127.0.0.1:1/transcribe", "secret", worker_id="w1")
        with mock.patch.object(
            job_worker,
            "call_transcribe_endpoint",
            return_value=(422, {"status": "failed", "error": "no_speech_detected", "text": "", "segments": []}),
        ):
            outcome = worker.process_one()

        self.assertEqual(outcome, "no_speech_detected")
        self.assertEqual(self.state.jobs[0]["status"], "failed")
        self.assertEqual(self.state.jobs[0]["last_error"], "no_speech_detected")
        self.assertEqual(self.state.references["ref-sil"]["status"], "failed")
        self.assertNotIn("ref-sil", self.state.transcripts)

    def test_retry_then_exhaust_and_busy_no_penalty(self) -> None:
        self.state.references["ref-r"] = {"id": "ref-r", "user_id": "user_1", "status": "pending", "last_error": None}
        self.state.jobs.append({"id": "job-r", "reference_id": "ref-r", "user_id": "user_1", "job_type": "transcribe_media", "status": "pending", "attempts": 0, "max_attempts": 2, "created_at": "2026-12-28T00:00:01+00:00"})
        self.state.assets.append({"id": "a-r", "reference_id": "ref-r", "user_id": "user_1", "kind": "audio_derived", "bucket": "steal-assets", "storage_path": "user_1/ref-r/r.wav", "mime_type": "audio/wav", "size_bytes": 8})
        self.state.objects["user_1/ref-r/r.wav"] = b"wavbytes"

        worker = job_worker.TranscriptionJobWorker(self.db, "http://127.0.0.1:1/transcribe", "secret", worker_id="w1")
        with mock.patch.object(job_worker, "call_transcribe_endpoint", return_value=(503, {"error": "transcribe_busy"})):
            self.assertEqual(worker.process_one(), "busy")
        self.assertEqual(self.state.jobs[0]["attempts"], 0)
        self.assertEqual(self.state.jobs[0]["status"], "pending")

        with mock.patch.object(job_worker, "call_transcribe_endpoint", return_value=(504, {"error": "processor_timeout"})):
            self.assertEqual(worker.process_one(), "requeued")
            self.assertEqual(self.state.jobs[0]["attempts"], 1)
            self.assertEqual(self.state.jobs[0]["status"], "pending")
            self.assertEqual(worker.process_one(), "failed")
            self.assertEqual(self.state.jobs[0]["attempts"], 2)
            self.assertEqual(self.state.jobs[0]["status"], "failed")
            self.assertEqual(self.state.references["ref-r"]["status"], "failed")

    def test_stale_lock_recovery_updates_reference_when_exhausted(self) -> None:
        old_ts = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=30)).isoformat()
        self.state.references["ref-1"] = {"id": "ref-1", "user_id": "u1", "status": "processing", "last_error": None}
        self.state.references["ref-2"] = {"id": "ref-2", "user_id": "u1", "status": "processing", "last_error": None}
        self.state.jobs.extend([
            {"id": "j-retry", "reference_id": "ref-1", "user_id": "u1", "job_type": "transcribe_media", "status": "running", "attempts": 1, "max_attempts": 3, "locked_by": "dead-1", "locked_at": old_ts},
            {"id": "j-dead", "reference_id": "ref-2", "user_id": "u1", "job_type": "transcribe_media", "status": "running", "attempts": 3, "max_attempts": 3, "locked_by": "dead-2", "locked_at": old_ts},
        ])
        worker = job_worker.TranscriptionJobWorker(self.db, "http://127.0.0.1:1/transcribe", "secret", worker_id="w-new")
        self.assertEqual(worker.recover_stale_locks(), 2)
        self.assertEqual(self.state.jobs[0]["status"], "pending")
        self.assertIsNone(self.state.jobs[0]["locked_by"])
        self.assertEqual(self.state.jobs[1]["status"], "failed")
        self.assertEqual(self.state.references["ref-2"]["status"], "failed")
        self.assertEqual(self.state.references["ref-2"]["last_error"], "stale_lock_exhausted")

    def test_lock_owner_guard_prevents_clobbering_other_worker(self) -> None:
        self.state.references["ref-g"] = {"id": "ref-g", "user_id": "u1", "status": "processing", "last_error": None}
        self.state.jobs.append({"id": "j-g", "reference_id": "ref-g", "user_id": "u1", "job_type": "transcribe_media", "status": "running", "attempts": 1, "max_attempts": 3, "locked_by": "other-worker", "locked_at": job_worker.iso_utc()})
        worker = job_worker.TranscriptionJobWorker(self.db, "http://127.0.0.1:1/transcribe", "secret", worker_id="stale-worker")
        self.assertFalse(worker._update_job_guarded("j-g", "stale-worker", {"status": "failed"}))
        self.assertEqual(self.state.jobs[0]["status"], "running")
        self.assertEqual(self.state.jobs[0]["locked_by"], "other-worker")

    def test_claim_guard_rejects_stale_attempts_and_pagination_skips_stalled(self) -> None:
        # Claim guard must include attempts=eq so concurrent runners can never rewind attempts.
        self.state.jobs.append({"id": "j-att", "reference_id": "r-att", "user_id": "u1", "job_type": "transcribe_media", "status": "pending", "attempts": 2, "max_attempts": 3})
        worker = job_worker.TranscriptionJobWorker(self.db, "http://127.0.0.1:1/transcribe", "secret", worker_id="w1", candidate_window=2)
        self.assertIsNone(worker._claim_job({"id": "j-att", "attempts": 0, "max_attempts": 3}))
        self.assertEqual(self.state.jobs[0]["status"], "pending")
        self.assertEqual(self.state.jobs[0]["attempts"], 2)

        # More than candidate_window stalled uploads must not starve ready job on page 2.
        self.state.jobs.clear()
        for i in range(3):
            rid = f"r-stall-{i}"
            self.state.references[rid] = {"id": rid, "user_id": "u1", "status": "pending", "last_error": None}
            self.state.jobs.append({"id": f"j-stall-{i}", "reference_id": rid, "user_id": "u1", "job_type": "transcribe_media", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": f"2026-12-28T00:00:0{i}+00:00"})
        self.state.references["r-ok"] = {"id": "r-ok", "user_id": "u1", "status": "pending", "last_error": None}
        self.state.jobs.append({"id": "j-ok", "reference_id": "r-ok", "user_id": "u1", "job_type": "transcribe_media", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": "2026-12-28T00:00:09+00:00"})
        self.state.assets.append({"id": "a-ok", "reference_id": "r-ok", "user_id": "u1", "kind": "audio_derived", "bucket": "steal-assets", "storage_path": "u1/r-ok/ok.wav", "mime_type": "audio/wav", "size_bytes": 4})
        self.state.objects["u1/r-ok/ok.wav"] = b"wav!"

        with mock.patch.object(
            job_worker,
            "call_transcribe_endpoint",
            return_value=(200, {"status": "completed", "provider": "transcribe-cpp", "model": "cohere-transcribe-2.0-nano", "language": "en", "text": "page two", "segments": []}),
        ):
            self.assertEqual(worker.process_one(), "completed")
        self.assertEqual(self.state.transcripts["r-ok"]["text"], "page two")

    def test_newest_first_fallback_prevents_starvation_past_page_cap(self) -> None:
        # 55 stalled older jobs > 25*2=50 FIFO scan cap must NOT starve a newer ready job.
        worker = job_worker.TranscriptionJobWorker(self.db, "http://127.0.0.1:1/transcribe", "secret", worker_id="w1", candidate_window=2)
        for i in range(55):
            rid = f"r-old-{i:03d}"
            self.state.references[rid] = {"id": rid, "user_id": "u1", "status": "pending", "last_error": None}
            self.state.jobs.append({"id": f"j-old-{i:03d}", "reference_id": rid, "user_id": "u1", "job_type": "transcribe_media", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": f"2026-12-28T00:{i:02d}:00+00:00"})
        self.state.references["r-newest"] = {"id": "r-newest", "user_id": "u1", "status": "pending", "last_error": None}
        self.state.jobs.append({"id": "j-newest", "reference_id": "r-newest", "user_id": "u1", "job_type": "transcribe_media", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": "2026-12-28T02:00:00+00:00"})
        self.state.assets.append({"id": "a-newest", "reference_id": "r-newest", "user_id": "u1", "kind": "audio_derived", "bucket": "steal-assets", "storage_path": "u1/r-newest/n.wav", "mime_type": "audio/wav", "size_bytes": 4})
        self.state.objects["u1/r-newest/n.wav"] = b"wav!"

        with mock.patch.object(
            job_worker,
            "call_transcribe_endpoint",
            return_value=(200, {"status": "completed", "provider": "transcribe-cpp", "model": "cohere-transcribe-2.0-nano", "language": "en", "text": "rescued", "segments": []}),
        ):
            self.assertEqual(worker.process_one(), "completed")
        self.assertEqual(self.state.transcripts["r-newest"]["text"], "rescued")

    def test_unsupported_mime_terminal_and_reference_not_failed_after_transcript(self) -> None:
        self.state.references["r-mime"] = {"id": "r-mime", "user_id": "u1", "status": "pending", "last_error": None}
        self.state.jobs.append({"id": "j-mime", "reference_id": "r-mime", "user_id": "u1", "job_type": "transcribe_media", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": "2026-12-28T00:00:01+00:00"})
        self.state.assets.append({"id": "a-mime", "reference_id": "r-mime", "user_id": "u1", "kind": "audio_derived", "bucket": "steal-assets", "storage_path": "u1/r-mime/x.bin", "mime_type": "application/octet-stream", "size_bytes": 4})
        self.state.objects["u1/r-mime/x.bin"] = b"abcd"

        worker = job_worker.TranscriptionJobWorker(self.db, "http://127.0.0.1:1/transcribe", "secret", worker_id="w1")
        with mock.patch.object(job_worker, "call_transcribe_endpoint", return_value=(400, {"error": "unsupported_media_mime"})):
            self.assertEqual(worker.process_one(), "unsupported_media_mime")
        self.assertEqual(self.state.jobs[0]["status"], "failed")
        self.assertEqual(self.state.jobs[0]["attempts"], 1)
        self.assertEqual(self.state.references["r-mime"]["status"], "failed")

        # When transcript upsert succeeded but reference update fails on final attempt,
        # keep reference out of "failed" status.
        self.state.jobs.clear()
        self.state.assets.clear()
        self.state.references["r-t"] = {"id": "r-t", "user_id": "u1", "status": "pending", "last_error": None}
        self.state.jobs.append({"id": "j-t", "reference_id": "r-t", "user_id": "u1", "job_type": "transcribe_media", "status": "pending", "attempts": 2, "max_attempts": 3, "created_at": "2026-12-28T00:00:02+00:00"})
        self.state.assets.append({"id": "a-t", "reference_id": "r-t", "user_id": "u1", "kind": "audio_derived", "bucket": "steal-assets", "storage_path": "u1/r-t/t.wav", "mime_type": "audio/wav", "size_bytes": 4})
        self.state.objects["u1/r-t/t.wav"] = b"wav!"

        orig_update_ref = worker._update_reference
        def fail_completed_only(ref_id, user_id, status, last_error):
            if status == "completed":
                return False
            return orig_update_ref(ref_id, user_id, status, last_error)

        with mock.patch.object(worker, "_update_reference", side_effect=fail_completed_only):
            with mock.patch.object(
                job_worker,
                "call_transcribe_endpoint",
                return_value=(200, {"status": "completed", "provider": "transcribe-cpp", "model": "cohere-transcribe-2.0-nano", "language": "en", "text": "saved", "segments": []}),
            ):
                self.assertEqual(worker.process_one(), "failed")
        self.assertIn("r-t", self.state.transcripts)
        self.assertEqual(self.state.references["r-t"]["status"], "processing")

    def test_is_transcribable_asset_and_run_forever_survives_exception(self) -> None:
        self.assertFalse(job_worker.is_transcribable_asset({"bucket": "steal-assets", "kind": "audio_derived", "mime_type": "text/html"}))
        self.assertTrue(job_worker.is_transcribable_asset({"bucket": "steal-assets", "kind": "attachment", "mime_type": "video/mp4"}))
        self.assertTrue(job_worker.is_transcribable_asset({"bucket": "steal-assets", "kind": "audio_derived", "mime_type": "application/octet-stream"}))

        worker = job_worker.TranscriptionJobWorker(self.db, "http://127.0.0.1:1/transcribe", "secret", worker_id="w1")
        calls = 0

        def flaky():
            nonlocal calls
            calls += 1
            if calls == 1:
                raise RuntimeError("boom")
            job_worker.STOP_EVENT.set()
            return "idle"

        job_worker.STOP_EVENT.clear()
        try:
            with mock.patch.object(worker, "process_one", side_effect=flaky):
                self.assertEqual(worker.run_forever(poll_seconds=0.01), 0)
            self.assertEqual(calls, 2)
        finally:
            job_worker.STOP_EVENT.clear()


if __name__ == "__main__":
    unittest.main()
