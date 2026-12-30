from __future__ import annotations

import base64
import datetime as dt
import http.server
import json
import os
import shutil
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.parse
from pathlib import Path
from unittest import mock

PROCESSOR_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROCESSOR_DIR))

import job_worker  # noqa: E402
import worker_server  # noqa: E402


class MockSupabaseState:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.jobs: list[dict] = []
        self.assets: list[dict] = []
        self.references: dict[str, dict] = {}
        self.extracted_content: dict[str, dict] = {}
        self.reference_lenses: dict[str, dict] = {}
        self.transcripts: dict[str, dict] = {}
        self.objects: dict[str, bytes] = {}
        self.object_headers: dict[str, dict[str, str]] = {}
        self.last_job_queries: list[str] = []


def make_mock_supabase_handler(state: MockSupabaseState):
    class MockHandler(http.server.BaseHTTPRequestHandler):
        def log_message(self, format: str, *args) -> None:
            return

        def _send(
            self,
            code: int,
            payload=None,
            raw_bytes: bytes | None = None,
            content_type: str = "application/json",
            extra_headers: dict[str, str] | None = None,
        ) -> None:
            if raw_bytes is not None:
                body = raw_bytes
            elif payload is None:
                body = b""
            else:
                body = json.dumps(payload).encode("utf-8")
            self.send_response(code)
            if body:
                self.send_header("Content-Type", content_type)
            if extra_headers:
                for k, v in extra_headers.items():
                    self.send_header(k, v)
            if not extra_headers or "Content-Length" not in extra_headers:
                self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if body:
                self.wfile.write(body)

        def _parse_filters(self, query: dict[str, list[str]]) -> list[tuple[str, str, str]]:
            filters = []
            for key, vals in query.items():
                if key in ("select", "order", "limit", "offset", "on_conflict"):
                    continue
                if key == "or":
                    for v in vals:
                        filters.append(("__or__", "or", v))
                    continue
                for v in vals:
                    if "." in v:
                        op, target = v.split(".", 1)
                        filters.append((key, op, target))
            return filters

        def _match_atom(self, row: dict, key: str, op: str, target: str) -> bool:
            val = row.get(key)
            if op == "eq":
                clean_target = target[1:-1] if len(target) >= 2 and target[0] == '"' and target[-1] == '"' else target
                return val is not None and str(val) == clean_target
            if op == "is":
                if target == "null":
                    return val is None
                return False
            if op == "lt":
                return val is not None and str(val) < target
            if op == "in":
                if not (target.startswith("(") and target.endswith(")")):
                    return False
                allowed = {part.strip() for part in target[1:-1].split(",") if part.strip()}
                return str(val) in allowed
            return True

        def _match(self, row: dict, filters: list[tuple[str, str, str]]) -> bool:
            for key, op, target in filters:
                if key == "__or__":
                    if not (target.startswith("(") and target.endswith(")")):
                        return False
                    clauses = [part.strip() for part in target[1:-1].split(",") if part.strip()]
                    matched_any = False
                    for clause in clauses:
                        c_key, rest = clause.split(".", 1)
                        c_op, c_target = rest.split(".", 1)
                        if self._match_atom(row, c_key, c_op, c_target):
                            matched_any = True
                            break
                    if not matched_any:
                        return False
                    continue
                if not self._match_atom(row, key, op, target):
                    return False
            return True

        def do_GET(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            if parsed.path.startswith("/storage/v1/object/authenticated/steal-assets/"):
                rel = urllib.parse.unquote(parsed.path[len("/storage/v1/object/authenticated/steal-assets/"):])
                with state.lock:
                    data = state.objects.get(rel)
                    headers = dict(state.object_headers.get(rel, {}))
                if data is None:
                    self._send(404, {"error": "not_found"})
                    return
                self._send(200, raw_bytes=data, content_type="application/octet-stream", extra_headers=headers)
                return

            qs = urllib.parse.parse_qs(parsed.query)
            filters = self._parse_filters(qs)
            with state.lock:
                if parsed.path == "/rest/v1/processing_jobs":
                    state.last_job_queries.append(self.path)
                    rows = [dict(r) for r in state.jobs if self._match(r, filters)]
                    order = (qs.get("order") or [""])[0]
                    if order.startswith("created_at.asc"):
                        rows.sort(key=lambda r: (r.get("created_at", ""), r.get("id", "")))
                    elif order.startswith("created_at.desc"):
                        rows.sort(key=lambda r: (r.get("created_at", ""), r.get("id", "")), reverse=True)
                    elif order.startswith("updated_at.asc"):
                        rows.sort(key=lambda r: (r.get("updated_at", ""), r.get("id", "")))
                    if "offset" in qs:
                        rows = rows[int(qs["offset"][0]):]
                    if "limit" in qs:
                        rows = rows[:int(qs["limit"][0])]
                    self._send(200, rows)
                    return
                if parsed.path == "/rest/v1/reference_assets":
                    rows = [dict(r) for r in state.assets if self._match(r, filters)]
                    self._send(200, rows)
                    return
                if parsed.path == "/rest/v1/references":
                    rows = [dict(r) for r in state.references.values() if self._match(r, filters)]
                    if "limit" in qs:
                        rows = rows[:int(qs["limit"][0])]
                    self._send(200, rows)
                    return
                if parsed.path == "/rest/v1/extracted_content":
                    rows = [dict(r) for r in state.extracted_content.values() if self._match(r, filters)]
                    self._send(200, rows)
                    return
                if parsed.path == "/rest/v1/reference_lenses":
                    rows = [dict(r) for r in state.reference_lenses.values() if self._match(r, filters)]
                    self._send(200, rows)
                    return
                if parsed.path == "/rest/v1/transcripts":
                    rows = [dict(r) for r in state.transcripts.values() if self._match(r, filters)]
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
            qs = urllib.parse.parse_qs(parsed.query)
            prefer = self.headers.get("Prefer", "")
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8")) if length else {}
            if parsed.path in ("/rest/v1/extracted_content", "/rest/v1/reference_lenses", "/rest/v1/transcripts"):
                if qs.get("on_conflict") != ["reference_id"] or "resolution=merge-duplicates" not in prefer:
                    self._send(400, {"error": "missing_upsert_contract"})
                    return
            allowed_columns = {
                "/rest/v1/extracted_content": {"reference_id", "user_id", "extractor", "markdown", "ocr_text", "image_description", "image_tags"},
                "/rest/v1/reference_lenses": {"reference_id", "user_id", "model", "brief", "steal_masterclass", "receipts", "angles", "catch_items"},
                "/rest/v1/transcripts": {"reference_id", "user_id", "provider", "model", "language", "text", "segments"},
            }
            if parsed.path in allowed_columns and not set(body.keys()).issubset(allowed_columns[parsed.path]):
                self._send(400, {"error": "unexpected_column"})
                return
            with state.lock:
                if parsed.path == "/rest/v1/extracted_content":
                    ref_id = body["reference_id"]
                    existing = dict(state.extracted_content.get(ref_id, {}))
                    existing.update(body)
                    state.extracted_content[ref_id] = existing
                    self._send(201)
                    return
                if parsed.path == "/rest/v1/reference_lenses":
                    state.reference_lenses[body["reference_id"]] = dict(body)
                    self._send(201)
                    return
                if parsed.path == "/rest/v1/transcripts":
                    state.transcripts[body["reference_id"]] = dict(body)
                    self._send(201)
                    return
            self._send(404, {"error": "not_found"})

    return MockHandler


class LinkImageHelperTests(unittest.TestCase):
    def test_is_valid_http_url(self) -> None:
        self.assertTrue(job_worker.is_valid_http_url("https://example.com/post?a=1"))
        self.assertTrue(job_worker.is_valid_http_url("http://example.com"))
        self.assertFalse(job_worker.is_valid_http_url(""))
        self.assertFalse(job_worker.is_valid_http_url("ftp://example.com/file"))
        self.assertFalse(job_worker.is_valid_http_url("javascript:alert(1)"))
        self.assertFalse(job_worker.is_valid_http_url("https://user:pass@example.com"))
        self.assertFalse(job_worker.is_valid_http_url("https://example.com/\nheader"))
        self.assertFalse(job_worker.is_valid_http_url("https://example.com/" + "a" * 2048))
        self.assertFalse(job_worker.is_valid_http_url("http://example.com:99999/"))
        self.assertFalse(job_worker.is_valid_http_url("http://example.com:abc/"))
        self.assertFalse(job_worker.is_valid_http_url("http://example.com:0/"))
        self.assertFalse(job_worker.is_valid_http_url("http://[fe80::1%25eth0]/"))
        self.assertFalse(job_worker.is_valid_http_url("http://127.0.0.1\\@example.com/"))
        self.assertFalse(job_worker.is_valid_http_url("http://example.com\\.evil.com/"))

    def test_derive_sibling_endpoint(self) -> None:
        self.assertEqual(
            job_worker._derive_sibling_endpoint("http://127.0.0.1:8787/transcribe", "/process-url"),
            "http://127.0.0.1:8787/process-url",
        )
        self.assertEqual(
            job_worker._derive_sibling_endpoint("http://127.0.0.1:9000/api/transcribe", "/read-image"),
            "http://127.0.0.1:9000/api/read-image",
        )
        self.assertEqual(
            job_worker._derive_sibling_endpoint("http://127.0.0.1:8787/custom", "/read-image"),
            "http://127.0.0.1:8787/read-image",
        )

    def test_select_image_asset_priority_safety_and_fallback(self) -> None:
        assets = [
            {"bucket": "steal-assets", "kind": "preview_image", "mime_type": "image/jpeg", "storage_path": "u1/r1/preview.jpg"},
            {"bucket": "steal-assets", "kind": "original", "mime_type": "image/png", "storage_path": "u1/r1/../bad.png"},
            {"bucket": "steal-assets", "kind": "screenshot", "mime_type": "image/webp", "storage_path": "u1/r1/shot.webp"},
            {"bucket": "steal-assets", "kind": "attachment", "mime_type": "application/pdf", "storage_path": "u1/r1/doc.pdf"},
        ]
        chosen = job_worker.select_image_asset(assets, "u1", "r1")
        self.assertIsNotNone(chosen)
        self.assertEqual(chosen["storage_path"], "u1/r1/shot.webp")

        unsupported_only = [
            {"bucket": "steal-assets", "kind": "preview_image", "mime_type": "image/avif", "storage_path": "u1/r1/pic.avif"},
        ]
        chosen_unsup = job_worker.select_image_asset(unsupported_only, "u1", "r1")
        self.assertIsNotNone(chosen_unsup)
        self.assertEqual(chosen_unsup["mime_type"], "image/avif")

        self.assertIsNone(
            job_worker.select_image_asset(
                [{"bucket": "steal-assets", "kind": "attachment", "mime_type": "text/plain", "storage_path": "u1/r1/a.txt"}],
                "u1",
                "r1",
            )
        )
        self.assertIsNone(
            job_worker.select_image_asset(
                [{"bucket": "other", "kind": "preview_image", "mime_type": "image/png", "storage_path": "u1/r1/a.png"}],
                "u1",
                "r1",
            )
        )

    def test_build_reference_metadata_patch_preserves_user_fields(self) -> None:
        existing = {
            "source_url": "https://user-edited.example.com",
            "original_url": "https://orig.example.com",
            "title": "User Title",
            "description": "   ",
            "site_name": None,
            "canonical_url": None,
            "preview_image_url": "",
            "user_note": "My note",
            "why": "My reason",
        }
        extracted = {
            "url": "https://canonical.example.com/article",
            "title": "Extracted Title",
            "description": "Extracted Description",
            "site_name": "Example Site",
            "image_url": "javascript:alert(1)",
        }
        patch = job_worker.build_reference_metadata_patch(existing, extracted)
        self.assertEqual(
            patch,
            {
                "canonical_url": "https://canonical.example.com/article",
                "description": "Extracted Description",
                "site_name": "Example Site",
            },
        )
        for forbidden in ("source_url", "original_url", "user_note", "why", "title", "preview_image_url"):
            self.assertNotIn(forbidden, patch)

    def test_resolve_and_validate_public_url(self) -> None:
        self.assertEqual(job_worker.resolve_and_validate_public_url("http://127.0.0.1/admin"), (False, "url_blocked_ip"))
        self.assertEqual(job_worker.resolve_and_validate_public_url("http://169.254.169.254/latest"), (False, "url_blocked_ip"))
        self.assertEqual(job_worker.resolve_and_validate_public_url("http://[::ffff:127.0.0.1]/"), (False, "url_blocked_ip"))
        self.assertEqual(job_worker.resolve_and_validate_public_url("http://224.0.0.1/"), (False, "url_blocked_ip"))
        self.assertEqual(job_worker.resolve_and_validate_public_url("http://[ff02::1]/"), (False, "url_blocked_ip"))
        self.assertEqual(job_worker.resolve_and_validate_public_url("http://[64:ff9b::7f00:1]/"), (False, "url_blocked_ip"))
        self.assertEqual(job_worker.resolve_and_validate_public_url("http://[64:ff9b::a9fe:a9fe]/"), (False, "url_blocked_ip"))
        self.assertEqual(job_worker.resolve_and_validate_public_url("http://example.com:99999/"), (False, "invalid_url"))
        self.assertEqual(job_worker.resolve_and_validate_public_url("http://[fe80::1%25eth0]/"), (False, "invalid_url"))
        self.assertEqual(job_worker.resolve_and_validate_public_url("https://localhost/x"), (False, "url_blocked_host"))
        self.assertEqual(job_worker.resolve_and_validate_public_url("https://printer.local/"), (False, "url_blocked_host"))
        self.assertEqual(job_worker.resolve_and_validate_public_url("http://metadata.google.internal/computeMetadata/v1/"), (False, "url_blocked_host"))
        self.assertEqual(job_worker.resolve_and_validate_public_url("http://api.internal/secret"), (False, "url_blocked_host"))
        self.assertEqual(job_worker.resolve_and_validate_public_url("ftp://example.com/"), (False, "invalid_url"))
        with mock.patch.object(
            job_worker.socket,
            "getaddrinfo",
            return_value=[(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))],
        ):
            self.assertEqual(job_worker.resolve_and_validate_public_url("https://example.com/post"), (True, ""))
        with mock.patch.object(
            job_worker.socket,
            "getaddrinfo",
            return_value=[
                (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443)),
                (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("10.0.0.5", 443)),
            ],
        ):
            self.assertEqual(job_worker.resolve_and_validate_public_url("https://rebind.example.com/"), (False, "url_blocked_ip"))
        with mock.patch.object(job_worker.socket, "getaddrinfo", side_effect=socket.gaierror("offline")):
            self.assertEqual(job_worker.resolve_and_validate_public_url("https://missing.example.com/"), (False, "dns_lookup_failed"))

    def test_sanitize_error_code_blocks_urls_and_secrets(self) -> None:
        self.assertEqual(
            job_worker.sanitize_error_code("OPENCODE_URL is not configured", fallback="lens_generation_failed"),
            "opencode_url_is_not_configured",
        )
        self.assertEqual(
            job_worker.sanitize_error_code("https://private.example.com/secret?token=123", fallback="process_url_failed"),
            "process_url_failed",
        )


class LinkImageJobWorkerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.state = MockSupabaseState()
        self.mock_sb = http.server.ThreadingHTTPServer(("127.0.0.1", 0), make_mock_supabase_handler(self.state))
        self.sb_port = self.mock_sb.server_address[1]
        self.sb_thread = threading.Thread(target=self.mock_sb.serve_forever, daemon=True)
        self.sb_thread.start()
        self.db = job_worker.SupabaseRestClient(f"http://127.0.0.1:{self.sb_port}", "service-key", allow_loopback=True)
        self.worker = job_worker.TranscriptionJobWorker(
            self.db,
            "http://127.0.0.1:1/transcribe",
            "secret",
            worker_id="w-test",
            process_url_endpoint="http://127.0.0.1:1/process-url",
            read_image_endpoint="http://127.0.0.1:1/read-image",
            retry_backoff_base_seconds=5.0,
        )
        self._orig_getaddrinfo = socket.getaddrinfo

        def _fake_getaddrinfo(host, port, *args, **kwargs):
            if host in ("127.0.0.1", "localhost", "::1"):
                return self._orig_getaddrinfo(host, port, *args, **kwargs)
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port or 443))]

        self._dns_patcher = mock.patch.object(socket, "getaddrinfo", side_effect=_fake_getaddrinfo)
        self._dns_patcher.start()
        self._hop_patcher = mock.patch.object(
            job_worker,
            "_single_hop_request",
            return_value=(200, [], None, ""),
        )
        self._hop_patcher.start()

    def tearDown(self) -> None:
        self._hop_patcher.stop()
        self._dns_patcher.stop()
        self.mock_sb.shutdown()
        self.mock_sb.server_close()
        self.sb_thread.join(timeout=2)

    def test_process_link_completed_persists_without_clobbering_user_fields(self) -> None:
        self.state.references["ref-link"] = {
            "id": "ref-link",
            "user_id": "u1",
            "source_url": "https://edited.example.com/post",
            "original_url": "https://original.example.com/post",
            "canonical_url": None,
            "title": "My Custom Title",
            "description": None,
            "site_name": "",
            "preview_image_url": None,
            "user_note": "Keep this note",
            "why": "Keep this why",
            "status": "pending",
            "last_error": None,
        }
        self.state.jobs.append({
            "id": "job-link",
            "reference_id": "ref-link",
            "user_id": "u1",
            "job_type": "process_link",
            "status": "pending",
            "attempts": 0,
            "max_attempts": 3,
            "created_at": "2026-12-30T00:00:01+00:00",
        })

        envelope = {
            "schema_version": 1,
            "ok": True,
            "status": "completed",
            "url": "https://edited.example.com/post",
            "extracted": {
                "extractor": "blood-browser",
                "url": "https://canonical.example.com/post",
                "title": "Fetched Title Should Not Overwrite",
                "description": "Concise extracted summary",
                "site_name": "Example Blog",
                "image_url": "https://cdn.example.com/og.png",
                "markdown": "# Hello\n\nBody text.",
            },
            "lenses": {
                "model": "opencode/deepseek-v4.1-flash-free",
                "brief": "A crisp launch post.",
                "steal_masterclass": ["Tight opener", "Clear proof"],
                "receipts": ["2x faster"],
                "angles": ["Lead with numbers"],
                "catch": ["No 3p benchmarks"],
            },
            "transcript": None,
            "warnings": [],
            "error": "",
        }
        with mock.patch.object(job_worker, "call_process_url_endpoint", return_value=(200, envelope)) as mocked:
            outcome = self.worker.process_one()

        self.assertEqual(outcome, "completed")
        mocked.assert_called_once_with("http://127.0.0.1:1/process-url", "secret", "https://edited.example.com/post")

        ec = self.state.extracted_content["ref-link"]
        self.assertEqual(ec["extractor"], "blood-browser")
        self.assertEqual(ec["markdown"], "# Hello\n\nBody text.")

        lens = self.state.reference_lenses["ref-link"]
        self.assertEqual(lens["model"], "opencode/deepseek-v4.1-flash-free")
        self.assertEqual(lens["brief"], "A crisp launch post.")
        self.assertEqual(lens["steal_masterclass"], ["Tight opener", "Clear proof"])
        self.assertEqual(lens["receipts"], ["2x faster"])
        self.assertEqual(lens["angles"], ["Lead with numbers"])
        self.assertEqual(lens["catch_items"], ["No 3p benchmarks"])

        ref = self.state.references["ref-link"]
        self.assertEqual(ref["status"], "completed")
        self.assertIsNone(ref["last_error"])
        self.assertEqual(ref["source_url"], "https://edited.example.com/post")
        self.assertEqual(ref["original_url"], "https://original.example.com/post")
        self.assertEqual(ref["title"], "My Custom Title")
        self.assertEqual(ref["user_note"], "Keep this note")
        self.assertEqual(ref["why"], "Keep this why")
        self.assertEqual(ref["canonical_url"], "https://canonical.example.com/post")
        self.assertEqual(ref["description"], "Concise extracted summary")
        self.assertEqual(ref["site_name"], "Example Blog")
        self.assertEqual(ref["preview_image_url"], "https://cdn.example.com/og.png")

        self.assertEqual(self.state.jobs[0]["status"], "completed")
        self.assertIsNone(self.state.jobs[0]["locked_by"])

    def test_process_link_falls_back_to_original_url_and_handles_partial(self) -> None:
        self.state.references["ref-part"] = {
            "id": "ref-part",
            "user_id": "u1",
            "source_url": "   ",
            "original_url": "https://orig.example.com/doc",
            "canonical_url": None,
            "title": None,
            "description": None,
            "site_name": None,
            "preview_image_url": None,
            "status": "pending",
            "last_error": None,
        }
        self.state.jobs.append({
            "id": "job-part",
            "reference_id": "ref-part",
            "user_id": "u1",
            "job_type": "process_link",
            "status": "pending",
            "attempts": 0,
            "max_attempts": 3,
            "created_at": "2026-12-30T00:00:01+00:00",
        })

        envelope = {
            "schema_version": 1,
            "ok": True,
            "status": "partial",
            "url": "https://orig.example.com/doc",
            "extracted": {
                "extractor": "agent-browser",
                "url": "https://orig.example.com/doc",
                "title": "Backfilled Title",
                "description": "",
                "site_name": "",
                "image_url": "",
                "markdown": "Extracted body text.",
            },
            "lenses": None,
            "transcript": None,
            "warnings": ["OPENCODE_URL is not configured"],
            "error": "OPENCODE_URL is not configured",
        }
        with mock.patch.object(job_worker, "call_process_url_endpoint", return_value=(200, envelope)) as mocked:
            outcome = self.worker.process_one()

        self.assertEqual(outcome, "partial")
        mocked.assert_called_once_with("http://127.0.0.1:1/process-url", "secret", "https://orig.example.com/doc")
        self.assertEqual(self.state.extracted_content["ref-part"]["extractor"], "agent-browser")
        self.assertNotIn("ref-part", self.state.reference_lenses)
        self.assertEqual(self.state.references["ref-part"]["status"], "partial")
        self.assertEqual(self.state.references["ref-part"]["last_error"], "opencode_url_is_not_configured")
        self.assertEqual(self.state.references["ref-part"]["title"], "Backfilled Title")
        self.assertEqual(self.state.jobs[0]["status"], "partial")
        self.assertEqual(self.state.jobs[0]["last_error"], "opencode_url_is_not_configured")
        self.assertIsNone(self.state.jobs[0]["locked_by"])

    def test_process_link_completed_without_lenses_becomes_partial_and_missing_extracted_fails(self) -> None:
        self.state.references["ref-nl"] = {
            "id": "ref-nl",
            "user_id": "u1",
            "source_url": "https://example.com/nl",
            "original_url": "https://example.com/nl",
            "status": "pending",
            "last_error": None,
        }
        self.state.jobs.append({
            "id": "job-nl",
            "reference_id": "ref-nl",
            "user_id": "u1",
            "job_type": "process_link",
            "status": "pending",
            "attempts": 0,
            "max_attempts": 3,
            "created_at": "2026-12-30T00:00:01+00:00",
        })
        with mock.patch.object(
            job_worker,
            "call_process_url_endpoint",
            return_value=(200, {"ok": True, "status": "completed", "extracted": {"extractor": "blood-browser", "markdown": "hi"}, "lenses": None, "error": ""}),
        ):
            self.assertEqual(self.worker.process_one(), "partial")
        self.assertEqual(self.state.references["ref-nl"]["status"], "partial")
        self.assertEqual(self.state.references["ref-nl"]["last_error"], "lenses_missing")

        self.state.jobs.clear()
        self.state.references["ref-bad"] = {
            "id": "ref-bad",
            "user_id": "u1",
            "source_url": "https://example.com/bad",
            "original_url": "https://example.com/bad",
            "status": "pending",
            "last_error": None,
        }
        self.state.jobs.append({
            "id": "job-bad",
            "reference_id": "ref-bad",
            "user_id": "u1",
            "job_type": "process_link",
            "status": "pending",
            "attempts": 0,
            "max_attempts": 1,
            "created_at": "2026-12-30T00:00:02+00:00",
        })
        with mock.patch.object(
            job_worker,
            "call_process_url_endpoint",
            return_value=(200, {"ok": True, "status": "completed", "extracted": None, "lenses": None, "error": ""}),
        ):
            self.assertEqual(self.worker.process_one(), "failed")
        self.assertNotIn("ref-bad", self.state.extracted_content)
        self.assertEqual(self.state.references["ref-bad"]["last_error"], "invalid_processor_response")

    def test_process_link_invalid_url_ssrf_and_busy_handling(self) -> None:
        self.state.references["ref-inv"] = {"id": "ref-inv", "user_id": "u1", "source_url": "javascript:alert(1)", "original_url": "javascript:alert(1)", "status": "pending", "last_error": None}
        self.state.jobs.append({"id": "job-inv", "reference_id": "ref-inv", "user_id": "u1", "job_type": "process_link", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": "2026-12-30T00:00:01+00:00"})
        with mock.patch.object(job_worker, "call_process_url_endpoint") as mocked:
            self.assertEqual(self.worker.process_one(), "invalid_url")
            mocked.assert_not_called()
        self.assertEqual(self.state.jobs[0]["status"], "failed")
        self.assertEqual(self.state.jobs[0]["attempts"], 1)
        self.assertEqual(self.state.references["ref-inv"]["status"], "failed")

        self.state.jobs.clear()
        self.state.references["ref-ssrf"] = {"id": "ref-ssrf", "user_id": "u1", "source_url": "http://169.254.169.254/latest/meta-data", "original_url": "http://169.254.169.254/latest/meta-data", "status": "pending", "last_error": None}
        self.state.jobs.append({"id": "job-ssrf", "reference_id": "ref-ssrf", "user_id": "u1", "job_type": "process_link", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": "2026-12-30T00:00:02+00:00"})
        with mock.patch.object(job_worker, "call_process_url_endpoint", return_value=(422, {"ok": False, "status": "failed", "error": "url_blocked_ip"})):
            self.assertEqual(self.worker.process_one(), "url_blocked_ip")
        self.assertEqual(self.state.jobs[0]["status"], "failed")
        self.assertEqual(self.state.jobs[0]["attempts"], 1)
        self.assertEqual(self.state.references["ref-ssrf"]["status"], "failed")

        self.state.jobs.clear()
        self.state.references["ref-busy"] = {"id": "ref-busy", "user_id": "u1", "source_url": "https://example.com", "original_url": "https://example.com", "status": "pending", "last_error": None}
        self.state.jobs.append({"id": "job-busy", "reference_id": "ref-busy", "user_id": "u1", "job_type": "process_link", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": "2026-12-30T00:00:03+00:00"})
        with mock.patch.object(job_worker, "call_process_url_endpoint", return_value=(503, {"ok": False, "error": "busy"})):
            self.assertEqual(self.worker.process_one(), "busy")
        self.assertEqual(self.state.jobs[0]["attempts"], 0)
        self.assertEqual(self.state.jobs[0]["status"], "pending")
        self.assertEqual(self.state.references["ref-busy"]["status"], "pending")

    def test_process_link_refetches_reference_and_rejects_bad_ok_or_empty_lens_model(self) -> None:
        self.state.references["ref-race"] = {
            "id": "ref-race",
            "user_id": "u1",
            "source_url": "https://example.com/race",
            "original_url": "https://example.com/race",
            "title": None,
            "description": None,
            "site_name": None,
            "canonical_url": None,
            "preview_image_url": None,
            "status": "pending",
            "last_error": None,
        }
        self.state.jobs.append({
            "id": "job-race",
            "reference_id": "ref-race",
            "user_id": "u1",
            "job_type": "process_link",
            "status": "pending",
            "attempts": 0,
            "max_attempts": 3,
            "created_at": "2026-12-30T00:00:01+00:00",
        })

        def user_edits_midflight(*_args, **_kwargs):
            self.state.references["ref-race"]["title"] = "User Added While Processing"
            return (200, {
                "ok": True,
                "status": "completed",
                "extracted": {
                    "extractor": "blood-browser",
                    "url": "https://canonical.example.com/race",
                    "title": "Extracted Title Should Lose",
                    "description": "Extracted desc",
                },
                "lenses": {
                    "model": "   ",
                    "brief": "should not save without model",
                    "steal_masterclass": [],
                    "receipts": [],
                    "angles": [],
                    "catch": [],
                },
                "error": "",
            })

        with mock.patch.object(job_worker, "call_process_url_endpoint", side_effect=user_edits_midflight):
            self.assertEqual(self.worker.process_one(), "partial")
        self.assertEqual(self.state.references["ref-race"]["title"], "User Added While Processing")
        self.assertEqual(self.state.references["ref-race"]["description"], "Extracted desc")
        self.assertEqual(self.state.references["ref-race"]["last_error"], "lenses_invalid")
        self.assertNotIn("ref-race", self.state.reference_lenses)

        self.state.jobs.clear()
        self.state.references["ref-notok"] = {
            "id": "ref-notok",
            "user_id": "u1",
            "source_url": "https://example.com/notok",
            "original_url": "https://example.com/notok",
            "status": "pending",
            "last_error": None,
        }
        self.state.jobs.append({
            "id": "job-notok",
            "reference_id": "ref-notok",
            "user_id": "u1",
            "job_type": "process_link",
            "status": "pending",
            "attempts": 0,
            "max_attempts": 1,
            "created_at": "2026-12-30T00:00:02+00:00",
        })
        with mock.patch.object(
            job_worker,
            "call_process_url_endpoint",
            return_value=(200, {"ok": False, "status": "completed", "extracted": {"extractor": "blood-browser", "markdown": "bad"}, "error": "weird"}),
        ):
            self.assertEqual(self.worker.process_one(), "failed")
        self.assertNotIn("ref-notok", self.state.extracted_content)

        self.state.jobs.clear()
        self.state.references["ref-rf"] = {
            "id": "ref-rf",
            "user_id": "u1",
            "source_url": "https://example.com/rf",
            "original_url": "https://example.com/rf",
            "title": None,
            "status": "pending",
            "last_error": None,
        }
        self.state.jobs.append({
            "id": "job-rf",
            "reference_id": "ref-rf",
            "user_id": "u1",
            "job_type": "process_link",
            "status": "pending",
            "attempts": 0,
            "max_attempts": 3,
            "created_at": "2026-12-30T00:00:03+00:00",
        })
        orig_get_ref = self.worker._get_reference
        calls = 0

        def fail_second_get(rid, uid):
            nonlocal calls
            calls += 1
            if calls == 2:
                return None, "reference_fetch_failed"
            return orig_get_ref(rid, uid)

        with mock.patch.object(self.worker, "_get_reference", side_effect=fail_second_get):
            with mock.patch.object(
                job_worker,
                "call_process_url_endpoint",
                return_value=(200, {"ok": True, "status": "partial", "extracted": {"extractor": "blood-browser", "title": "Should Skip"}, "lenses": None, "error": "lens_err"}),
            ):
                self.assertEqual(self.worker.process_one(), "partial")
        self.assertIsNone(self.state.references["ref-rf"]["title"])

    def test_process_link_lenses_upsert_failure_keeps_partial_and_stale_lock_recovery(self) -> None:
        self.state.references["ref-lf"] = {"id": "ref-lf", "user_id": "u1", "source_url": "https://example.com/lf", "original_url": "https://example.com/lf", "status": "pending", "last_error": None}
        self.state.jobs.append({"id": "job-lf", "reference_id": "ref-lf", "user_id": "u1", "job_type": "process_link", "status": "pending", "attempts": 2, "max_attempts": 3, "created_at": "2026-12-30T00:00:01+00:00"})

        envelope = {
            "ok": True,
            "status": "completed",
            "extracted": {"extractor": "blood-browser", "markdown": "saved body"},
            "lenses": {"model": "opencode/m", "brief": "b", "steal_masterclass": [], "receipts": [], "angles": [], "catch": []},
            "error": "",
        }
        with mock.patch.object(job_worker, "call_process_url_endpoint", return_value=(200, envelope)):
            with mock.patch.object(self.worker, "_upsert_lenses", return_value=False):
                self.assertEqual(self.worker.process_one(), "failed")
        self.assertIn("ref-lf", self.state.extracted_content)
        self.assertEqual(self.state.references["ref-lf"]["status"], "partial")
        self.assertEqual(self.state.references["ref-lf"]["last_error"], "lenses_upsert_failed")

        old_ts = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=30)).isoformat()
        self.state.jobs.clear()
        self.state.references["ref-sl"] = {"id": "ref-sl", "user_id": "u1", "status": "processing", "last_error": None}
        self.state.references["ref-si"] = {"id": "ref-si", "user_id": "u1", "status": "processing", "last_error": None}
        self.state.jobs.extend([
            {"id": "j-sl", "reference_id": "ref-sl", "user_id": "u1", "job_type": "process_link", "status": "running", "attempts": 1, "max_attempts": 3, "locked_by": "dead-1", "locked_at": old_ts},
            {"id": "j-si", "reference_id": "ref-si", "user_id": "u1", "job_type": "read_image", "status": "running", "attempts": 3, "max_attempts": 3, "locked_by": "dead-2", "locked_at": old_ts},
        ])
        self.assertEqual(self.worker.recover_stale_locks(), 2)
        self.assertEqual(self.state.jobs[0]["status"], "pending")
        self.assertEqual(self.state.jobs[1]["status"], "failed")
        self.assertEqual(self.state.references["ref-si"]["status"], "failed")
        self.assertEqual(self.state.references["ref-si"]["last_error"], "stale_lock_exhausted")

    def test_process_link_lock_lost_prevents_writes(self) -> None:
        self.state.references["ref-ll"] = {"id": "ref-ll", "user_id": "u1", "source_url": "https://example.com/ll", "original_url": "https://example.com/ll", "status": "pending", "last_error": None}
        self.state.jobs.append({"id": "job-ll", "reference_id": "ref-ll", "user_id": "u1", "job_type": "process_link", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": "2026-12-30T00:00:01+00:00"})

        def steal_lock(*_args, **_kwargs):
            self.state.jobs[0]["locked_by"] = "other-worker"
            return (200, {"ok": True, "status": "completed", "extracted": {"extractor": "blood-browser", "markdown": "secret"}, "lenses": {"model": "m", "brief": "b", "steal_masterclass": [], "receipts": [], "angles": [], "catch": []}, "error": ""})

        with mock.patch.object(job_worker, "call_process_url_endpoint", side_effect=steal_lock):
            self.assertEqual(self.worker.process_one(), "lock_lost")
        self.assertNotIn("ref-ll", self.state.extracted_content)
        self.assertNotIn("ref-ll", self.state.reference_lenses)

    def test_read_image_completed_strips_mime_and_preserves_user_fields(self) -> None:
        self.state.references["ref-img"] = {
            "id": "ref-img",
            "user_id": "u1",
            "title": "My Screenshot",
            "user_note": "Button inspiration",
            "why": "Clean contrast",
            "status": "pending",
            "last_error": None,
        }
        self.state.jobs.append({
            "id": "job-img",
            "reference_id": "ref-img",
            "user_id": "u1",
            "job_type": "read_image",
            "status": "pending",
            "attempts": 0,
            "max_attempts": 3,
            "created_at": "2026-12-30T00:00:01+00:00",
        })
        self.state.assets.append({
            "id": "a-img",
            "reference_id": "ref-img",
            "user_id": "u1",
            "kind": "preview_image",
            "bucket": "steal-assets",
            "storage_path": "u1/ref-img/shot.png",
            "mime_type": "image/png; charset=binary",
            "size_bytes": 12,
        })
        self.state.objects["u1/ref-img/shot.png"] = b"\x89PNG\r\n\x1a\nfake"

        vision_resp = {
            "provider": "local-smolvlm",
            "model": "SmolVLM-500M-Instruct-Q8_0",
            "path": "/tmp/steal-img-xyz/input.png",
            "mime": "image/png",
            "text": "SIGN UP",
            "description": "A minimal pricing card with a dark CTA button.",
            "tags": ["ui", " pricing ", ""],
            "error": "",
        }
        with mock.patch.object(job_worker, "call_read_image_endpoint", return_value=(200, vision_resp)) as mocked:
            outcome = self.worker.process_one()

        self.assertEqual(outcome, "completed")
        mocked.assert_called_once_with(
            "http://127.0.0.1:1/read-image",
            "secret",
            b"\x89PNG\r\n\x1a\nfake",
            "image/png",
        )
        ec = self.state.extracted_content["ref-img"]
        self.assertEqual(ec["extractor"], "local-smolvlm")
        self.assertEqual(ec["ocr_text"], "SIGN UP")
        self.assertEqual(ec["image_description"], "A minimal pricing card with a dark CTA button.")
        self.assertEqual(ec["image_tags"], ["ui", "pricing"])
        self.assertNotIn("path", ec)

        ref = self.state.references["ref-img"]
        self.assertEqual(ref["status"], "completed")
        self.assertEqual(ref["title"], "My Screenshot")
        self.assertEqual(ref["user_note"], "Button inspiration")
        self.assertEqual(ref["why"], "Clean contrast")
        self.assertEqual(self.state.jobs[0]["status"], "completed")
        self.assertIsNone(self.state.jobs[0]["locked_by"])

    def test_read_image_unsupported_mime_oversize_and_empty_vision_reply(self) -> None:
        self.state.references["ref-avif"] = {"id": "ref-avif", "user_id": "u1", "status": "pending", "last_error": None}
        self.state.jobs.append({"id": "job-avif", "reference_id": "ref-avif", "user_id": "u1", "job_type": "read_image", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": "2026-12-30T00:00:01+00:00"})
        self.state.assets.append({"id": "a-avif", "reference_id": "ref-avif", "user_id": "u1", "kind": "preview_image", "bucket": "steal-assets", "storage_path": "u1/ref-avif/pic.avif", "mime_type": "image/avif", "size_bytes": 100})
        self.assertEqual(self.worker.process_one(), "unsupported_image_mime")
        self.assertEqual(self.state.jobs[0]["status"], "failed")
        self.assertEqual(self.state.references["ref-avif"]["status"], "failed")

        self.state.jobs.clear()
        self.state.assets.clear()
        self.state.references["ref-big"] = {"id": "ref-big", "user_id": "u1", "status": "pending", "last_error": None}
        self.state.jobs.append({"id": "job-big", "reference_id": "ref-big", "user_id": "u1", "job_type": "read_image", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": "2026-12-30T00:00:02+00:00"})
        self.state.assets.append({"id": "a-big", "reference_id": "ref-big", "user_id": "u1", "kind": "preview_image", "bucket": "steal-assets", "storage_path": "u1/ref-big/big.png", "mime_type": "image/png", "size_bytes": job_worker.MAX_IMAGE_BYTES + 1})
        self.state.objects["u1/ref-big/big.png"] = b"x"
        self.state.object_headers["u1/ref-big/big.png"] = {"Content-Length": str(job_worker.MAX_IMAGE_BYTES + 1)}
        with mock.patch.object(job_worker, "call_read_image_endpoint") as mocked:
            self.assertEqual(self.worker.process_one(), "asset_too_large")
            mocked.assert_not_called()
        self.assertEqual(self.state.jobs[0]["status"], "failed")
        self.assertEqual(self.state.references["ref-big"]["last_error"], "asset_too_large")

        self.state.jobs.clear()
        self.state.assets.clear()
        self.state.references["ref-emp"] = {"id": "ref-emp", "user_id": "u1", "status": "pending", "last_error": None}
        self.state.jobs.append({"id": "job-emp", "reference_id": "ref-emp", "user_id": "u1", "job_type": "read_image", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": "2026-12-30T00:00:03+00:00"})
        self.state.assets.append({"id": "a-emp", "reference_id": "ref-emp", "user_id": "u1", "kind": "preview_image", "bucket": "steal-assets", "storage_path": "u1/ref-emp/e.png", "mime_type": "image/png", "size_bytes": 4})
        self.state.objects["u1/ref-emp/e.png"] = b"png!"
        with mock.patch.object(
            job_worker,
            "call_read_image_endpoint",
            return_value=(200, {"provider": "opencode-vision", "text": "", "description": "  ", "tags": [], "error": ""}),
        ):
            self.assertEqual(self.worker.process_one(), "vision_reply_empty")
        self.assertNotIn("ref-emp", self.state.extracted_content)
        self.assertEqual(self.state.references["ref-emp"]["status"], "failed")

    def test_read_image_busy_lock_lost_streaming_cap_and_reference_update_failure(self) -> None:
        self.state.references["ref-ib"] = {"id": "ref-ib", "user_id": "u1", "status": "pending", "last_error": None}
        self.state.jobs.append({"id": "job-ib", "reference_id": "ref-ib", "user_id": "u1", "job_type": "read_image", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": "2026-12-30T00:00:01+00:00"})
        self.state.assets.append({"id": "a-ib", "reference_id": "ref-ib", "user_id": "u1", "kind": "preview_image", "bucket": "steal-assets", "storage_path": "u1/ref-ib/i.png", "mime_type": "image/png", "size_bytes": 4})
        self.state.objects["u1/ref-ib/i.png"] = b"png!"

        with mock.patch.object(job_worker, "call_read_image_endpoint", return_value=(503, {"error": "busy"})):
            self.assertEqual(self.worker.process_one(), "busy")
        self.assertEqual(self.state.jobs[0]["attempts"], 0)
        self.assertEqual(self.state.references["ref-ib"]["status"], "pending")

        def steal_lock(*_args, **_kwargs):
            self.state.jobs[0]["locked_by"] = "other-worker"
            return (200, {"provider": "opencode-vision", "text": "STOLEN", "description": "d", "tags": ["t"], "error": ""})

        with mock.patch.object(job_worker, "call_read_image_endpoint", side_effect=steal_lock):
            self.assertEqual(self.worker.process_one(), "lock_lost")
        self.assertNotIn("ref-ib", self.state.extracted_content)

        self.state.jobs[0]["locked_by"] = None
        self.state.jobs[0]["status"] = "pending"
        self.state.jobs[0]["attempts"] = 2
        orig_update_ref = self.worker._update_reference

        def fail_completed(ref_id, user_id, status, last_error, extra_fields=None):
            if status == "completed":
                return False
            return orig_update_ref(ref_id, user_id, status, last_error, extra_fields=extra_fields)

        with mock.patch.object(self.worker, "_update_reference", side_effect=fail_completed):
            with mock.patch.object(
                job_worker,
                "call_read_image_endpoint",
                return_value=(200, {"provider": "opencode-vision", "text": "HI", "description": "Greeting", "tags": ["text"], "error": ""}),
            ):
                self.assertEqual(self.worker.process_one(), "failed")
        self.assertIn("ref-ib", self.state.extracted_content)
        self.assertEqual(self.state.references["ref-ib"]["status"], "processing")
        self.assertEqual(self.state.jobs[0]["last_error"], "reference_update_failed")

        self.assertEqual(self.worker.process_one(), "idle")
        self.assertEqual(self.state.references["ref-ib"]["status"], "completed")
        self.assertEqual(self.state.jobs[0]["status"], "completed")

        self.state.jobs.clear()
        self.state.assets.clear()
        self.state.references["ref-stream"] = {"id": "ref-stream", "user_id": "u1", "status": "pending", "last_error": None}
        self.state.jobs.append({"id": "job-stream", "reference_id": "ref-stream", "user_id": "u1", "job_type": "read_image", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": "2026-12-30T00:00:02+00:00"})
        self.state.assets.append({"id": "a-stream", "reference_id": "ref-stream", "user_id": "u1", "kind": "preview_image", "bucket": "steal-assets", "storage_path": "u1/ref-stream/s.png", "mime_type": "image/png", "size_bytes": 10})
        self.state.objects["u1/ref-stream/s.png"] = b"0" * 1024
        with mock.patch.object(job_worker, "MAX_IMAGE_BYTES", 256):
            with mock.patch.object(job_worker, "call_read_image_endpoint") as mocked:
                self.assertEqual(self.worker.process_one(), "asset_too_large")
                mocked.assert_not_called()
        self.assertEqual(self.state.references["ref-stream"]["last_error"], "asset_too_large")

    def test_mixed_fifo_skips_unready_image_and_ignores_generate_lenses(self) -> None:
        self.state.references["r-img-wait"] = {"id": "r-img-wait", "user_id": "u1", "status": "pending", "last_error": None}
        self.state.references["r-lens-skip"] = {"id": "r-lens-skip", "user_id": "u1", "status": "pending", "last_error": None}
        self.state.references["r-link-ready"] = {
            "id": "r-link-ready",
            "user_id": "u1",
            "source_url": "https://example.com/ready",
            "original_url": "https://example.com/ready",
            "status": "pending",
            "last_error": None,
        }
        self.state.jobs.extend([
            {"id": "j-img-wait", "reference_id": "r-img-wait", "user_id": "u1", "job_type": "read_image", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": "2026-12-30T00:00:01+00:00"},
            {"id": "j-lens-skip", "reference_id": "r-lens-skip", "user_id": "u1", "job_type": "generate_lenses", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": "2026-12-30T00:00:02+00:00"},
            {"id": "j-link-ready", "reference_id": "r-link-ready", "user_id": "u1", "job_type": "process_link", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": "2026-12-30T00:00:03+00:00"},
        ])
        with mock.patch.object(
            job_worker,
            "call_process_url_endpoint",
            return_value=(200, {"ok": True, "status": "completed", "extracted": {"extractor": "blood-browser", "markdown": "ok"}, "lenses": {"model": "m", "brief": "ok", "steal_masterclass": [], "receipts": [], "angles": [], "catch": []}, "error": ""}),
        ):
            self.assertEqual(self.worker.process_one(), "completed")

        self.assertEqual(self.state.jobs[0]["status"], "pending")
        self.assertEqual(self.state.jobs[1]["status"], "pending")
        self.assertEqual(self.state.jobs[2]["status"], "completed")
        self.assertTrue(any("job_type=in.(process_link,read_image,transcribe_media)" in q for q in self.state.last_job_queries))

    def test_persistent_scan_cursor_reaches_middle_and_backoff_delays_retries(self) -> None:
        worker = job_worker.TranscriptionJobWorker(
            self.db,
            "http://127.0.0.1:1/transcribe",
            "secret",
            worker_id="w-cur",
            candidate_window=2,
            retry_backoff_base_seconds=30.0,
        )
        for i in range(52):
            rid = f"r-pre-{i:03d}"
            self.state.references[rid] = {"id": rid, "user_id": "u1", "status": "pending", "last_error": None}
            self.state.jobs.append({"id": f"j-pre-{i:03d}", "reference_id": rid, "user_id": "u1", "job_type": "read_image", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": f"2026-12-30T00:{i:02d}:00+00:00"})

        self.state.references["r-mid"] = {
            "id": "r-mid",
            "user_id": "u1",
            "source_url": "https://example.com/mid",
            "original_url": "https://example.com/mid",
            "status": "pending",
            "last_error": None,
        }
        self.state.jobs.append({"id": "j-mid", "reference_id": "r-mid", "user_id": "u1", "job_type": "process_link", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": "2026-12-30T01:00:00+00:00"})

        for i in range(25):
            rid = f"r-post-{i:03d}"
            self.state.references[rid] = {"id": rid, "user_id": "u1", "status": "pending", "last_error": None}
            self.state.jobs.append({"id": f"j-post-{i:03d}", "reference_id": rid, "user_id": "u1", "job_type": "read_image", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": f"2026-12-30T02:{i:02d}:00+00:00"})

        with mock.patch.object(
            job_worker,
            "call_process_url_endpoint",
            return_value=(200, {"ok": True, "status": "completed", "extracted": {"extractor": "blood-browser", "markdown": "middle"}, "lenses": {"model": "m", "brief": "ok", "steal_masterclass": [], "receipts": [], "angles": [], "catch": []}, "error": ""}),
        ):
            self.assertEqual(worker.process_one(), "waiting_for_assets")
            self.assertEqual(worker._scan_offset, 50)
            self.assertEqual(worker.process_one(), "completed")
        self.assertEqual(self.state.extracted_content["r-mid"]["markdown"], "middle")
        self.assertEqual(worker._scan_offset, 50)
        self.assertEqual(worker.process_one(), "waiting_for_assets")
        self.assertEqual(worker._scan_offset, 0)

        worker._schedule_retry_backoff("huge-attempts", 2000)
        self.assertIn("huge-attempts", worker._retry_not_before)
        for i in range(job_worker.MAX_BACKOFF_ENTRIES + 50):
            worker._schedule_retry_backoff(f"bo-{i}", 1)
        self.assertLessEqual(len(worker._retry_not_before), job_worker.MAX_BACKOFF_ENTRIES)

        self.state.jobs.clear()
        self.state.references["r-bo"] = {
            "id": "r-bo",
            "user_id": "u1",
            "source_url": "https://example.com/bo",
            "original_url": "https://example.com/bo",
            "status": "pending",
            "last_error": None,
        }
        self.state.jobs.append({"id": "j-bo", "reference_id": "r-bo", "user_id": "u1", "job_type": "process_link", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": "2026-12-30T03:00:00+00:00"})
        with mock.patch.object(job_worker, "call_process_url_endpoint", return_value=(504, {"error": "processor_timeout"})):
            self.assertEqual(worker.process_one(), "requeued")
            self.assertEqual(self.state.jobs[0]["attempts"], 1)
            self.assertEqual(worker.process_one(), "waiting_for_assets")
            self.assertEqual(self.state.jobs[0]["attempts"], 1)

        orig_backfill = self.worker._backfill_reference_field_if_empty
        self.state.jobs.clear()
        self.state.references["r-cond"] = {
            "id": "r-cond",
            "user_id": "u1",
            "source_url": "https://example.com/cond",
            "original_url": "https://example.com/cond",
            "title": None,
            "description": None,
            "status": "pending",
            "last_error": None,
        }
        self.state.jobs.append({"id": "j-cond", "reference_id": "r-cond", "user_id": "u1", "job_type": "process_link", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": "2026-12-30T04:00:00+00:00"})

        def race_on_patch(ref_id, user_id, field_name, value):
            if field_name == "title":
                self.state.references[ref_id]["title"] = "Saved Right Before Patch"
            return orig_backfill(ref_id, user_id, field_name, value)

        with mock.patch.object(self.worker, "_backfill_reference_field_if_empty", side_effect=race_on_patch):
            with mock.patch.object(
                job_worker,
                "call_process_url_endpoint",
                return_value=(200, {"ok": True, "status": "partial", "extracted": {"extractor": "blood-browser", "title": "Must Not Win", "description": "Safe fill"}, "lenses": None, "error": "lens_err"}),
            ):
                self.assertEqual(self.worker.process_one(), "partial")
        self.assertEqual(self.state.references["r-cond"]["title"], "Saved Right Before Patch")
        self.assertEqual(self.state.references["r-cond"]["description"], "Safe fill")
        self.assertEqual(self.state.references["r-cond"]["status"], "partial")

    def test_update_reference_guarded_requires_single_returned_row(self) -> None:
        calls: list[tuple[str, str, dict | None, dict[str, str] | None]] = []
        responses = iter([
            (204, None),
            (200, []),
            (200, [{"id": "r1"}, {"id": "r2"}]),
            (200, [{"id": "r1"}]),
            (204, None),
            (200, None),
            (500, None),
        ])

        def fake_request(method, path_and_query, body=None, extra_headers=None, timeout=30.0):
            calls.append((method, path_and_query, body, extra_headers))
            return next(responses)

        with mock.patch.object(self.worker.db, "request_json", side_effect=fake_request):
            self.assertFalse(self.worker._update_reference("r1", "u1", "completed", None, only_if_status="processing"))
            self.assertFalse(self.worker._update_reference("r1", "u1", "completed", None, only_if_status="processing"))
            self.assertFalse(self.worker._update_reference("r1", "u1", "completed", None, only_if_status="processing"))
            self.assertTrue(self.worker._update_reference("r1", "u1", "completed", None, only_if_status="processing"))
            self.assertTrue(self.worker._update_reference("r1", "u1", "completed", None))
            self.assertTrue(self.worker._update_reference("r1", "u1", "completed", None))
            self.assertFalse(self.worker._update_reference("r1", "u1", "completed", None))

        for method, path, _body, headers in calls[:4]:
            self.assertEqual(method, "PATCH")
            self.assertIn("status=eq.processing", path)
            self.assertIn("select=id", path)
            self.assertEqual(headers, {"Prefer": "return=representation"})
        for method, path, _body, headers in calls[4:]:
            self.assertEqual(method, "PATCH")
            self.assertNotIn("status=eq.", path)
            self.assertNotIn("select=id", path)
            self.assertEqual(headers, {"Prefer": "return=minimal"})

    def test_reconcile_stranded_references_guards_status_and_upgrades_lenses(self) -> None:
        self.state.references["r-done"] = {"id": "r-done", "user_id": "u1", "status": "completed", "last_error": None}
        self.state.extracted_content["r-done"] = {"reference_id": "r-done", "user_id": "u1", "extractor": "blood-browser", "markdown": "ok"}
        self.state.jobs.append({
            "id": "j-done",
            "reference_id": "r-done",
            "user_id": "u1",
            "job_type": "process_link",
            "status": "failed",
            "last_error": "lenses_upsert_failed",
        })
        self.state.references["r-upg"] = {"id": "r-upg", "user_id": "u1", "status": "processing", "last_error": None}
        self.state.extracted_content["r-upg"] = {"reference_id": "r-upg", "user_id": "u1", "extractor": "blood-browser", "markdown": "ok"}
        self.state.reference_lenses["r-upg"] = {"reference_id": "r-upg", "user_id": "u1", "model": "m", "brief": "b"}
        self.state.jobs.append({
            "id": "j-upg",
            "reference_id": "r-upg",
            "user_id": "u1",
            "job_type": "process_link",
            "status": "failed",
            "last_error": "lenses_upsert_failed",
        })
        self.state.references["r-tr"] = {"id": "r-tr", "user_id": "u1", "status": "processing", "last_error": None}
        self.state.transcripts["r-tr"] = {"reference_id": "r-tr", "user_id": "u1", "text": "hello"}
        self.state.jobs.append({
            "id": "j-tr",
            "reference_id": "r-tr",
            "user_id": "u1",
            "job_type": "transcribe_media",
            "status": "failed",
            "last_error": "reference_update_failed",
        })
        self.assertEqual(self.worker.reconcile_stranded_references(), 2)
        self.assertEqual(self.state.references["r-done"]["status"], "completed")
        self.assertIsNone(self.state.references["r-done"]["last_error"])
        self.assertEqual(self.state.jobs[0]["status"], "failed")
        self.assertEqual(self.state.jobs[0]["last_error"], "lenses_upsert_failed")
        self.assertIsNone(self.state.jobs[0]["locked_by"])
        self.assertIsNone(self.state.jobs[0]["locked_at"])
        self.assertEqual(self.state.references["r-upg"]["status"], "completed")
        self.assertEqual(self.state.jobs[1]["status"], "completed")
        self.assertEqual(self.state.references["r-tr"]["status"], "completed")
        self.assertEqual(self.state.jobs[2]["status"], "completed")

        old_ts = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=30)).isoformat()
        self.state.references["r-stale-rec"] = {"id": "r-stale-rec", "user_id": "u1", "status": "processing", "last_error": None}
        self.state.extracted_content["r-stale-rec"] = {"reference_id": "r-stale-rec", "user_id": "u1", "extractor": "opencode-vision", "ocr_text": "saved"}
        self.state.jobs.append({
            "id": "j-stale-rec",
            "reference_id": "r-stale-rec",
            "user_id": "u1",
            "job_type": "read_image",
            "status": "running",
            "attempts": 3,
            "max_attempts": 3,
            "locked_by": "crashed-worker",
            "locked_at": old_ts,
            "last_error": "reference_update_failed",
        })
        self.assertEqual(self.worker.recover_stale_locks(), 1)
        self.assertEqual(self.state.jobs[-1]["status"], "failed")
        self.assertEqual(self.state.jobs[-1]["last_error"], "reference_update_failed")
        self.assertEqual(self.state.references["r-stale-rec"]["status"], "processing")
        self.assertEqual(self.worker.reconcile_stranded_references(), 1)
        self.assertEqual(self.state.references["r-stale-rec"]["status"], "completed")
        self.assertEqual(self.state.jobs[-1]["status"], "completed")

    def test_reconcile_recovers_after_committed_update_loses_response(self) -> None:
        self.state.references["r-lost"] = {"id": "r-lost", "user_id": "u1", "status": "processing", "last_error": None}
        self.state.transcripts["r-lost"] = {"reference_id": "r-lost", "user_id": "u1", "text": "hello"}
        self.state.jobs.append({
            "id": "j-lost",
            "reference_id": "r-lost",
            "user_id": "u1",
            "job_type": "transcribe_media",
            "status": "failed",
            "last_error": "reference_update_failed",
        })
        orig_request = self.worker.db.request_json
        dropped_patch = False
        dropped_verify = False

        def flaky_request(method, path_and_query, body=None, extra_headers=None, timeout=30.0):
            nonlocal dropped_patch, dropped_verify
            if (
                not dropped_patch
                and method == "PATCH"
                and path_and_query.startswith("/rest/v1/references?")
                and "id=eq.r-lost" in path_and_query
                and "status=eq.processing" in path_and_query
            ):
                dropped_patch = True
                orig_request(method, path_and_query, body=body, extra_headers=extra_headers, timeout=timeout)
                return 0, None
            if (
                dropped_patch
                and not dropped_verify
                and method == "GET"
                and path_and_query.startswith("/rest/v1/references?select=status,last_error")
                and "id=eq.r-lost" in path_and_query
            ):
                dropped_verify = True
                return 0, None
            return orig_request(method, path_and_query, body=body, extra_headers=extra_headers, timeout=timeout)

        with mock.patch.object(self.worker.db, "request_json", side_effect=flaky_request):
            self.assertEqual(self.worker.reconcile_stranded_references(), 0)
            self.assertEqual(self.state.references["r-lost"]["status"], "completed")
            self.assertEqual(self.state.jobs[0]["status"], "failed")
            self.assertEqual(self.state.jobs[0]["last_error"], "reference_update_failed")
            self.assertEqual(self.worker.reconcile_stranded_references(), 1)
            self.assertEqual(self.state.jobs[0]["status"], "completed")
            self.assertIsNone(self.state.jobs[0]["last_error"])
            self.assertIsNone(self.state.jobs[0]["locked_by"])
            self.assertIsNone(self.state.jobs[0]["locked_at"])
            self.assertEqual(self.worker.reconcile_stranded_references(), 0)

        # A matching status with a different last_error must NOT be treated as already applied.
        self.state.references["r-err-mismatch"] = {"id": "r-err-mismatch", "user_id": "u1", "status": "completed", "last_error": "other_error"}
        self.state.transcripts["r-err-mismatch"] = {"reference_id": "r-err-mismatch", "user_id": "u1", "text": "hello"}
        self.state.jobs.append({
            "id": "j-err-mismatch",
            "reference_id": "r-err-mismatch",
            "user_id": "u1",
            "job_type": "transcribe_media",
            "status": "failed",
            "last_error": "reference_update_failed",
        })
        self.assertEqual(self.worker.reconcile_stranded_references(), 0)
        self.assertEqual(self.state.references["r-err-mismatch"]["last_error"], "other_error")
        self.assertEqual(self.state.jobs[-1]["status"], "failed")
        self.assertEqual(self.state.jobs[-1]["last_error"], "reference_update_failed")

    def test_empty_200_response_body_reports_processor_invalid_json(self) -> None:
        class EmptyHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, format: str, *args) -> None:
                return

            def do_POST(self) -> None:
                self.send_response(200)
                self.send_header("Content-Length", "0")
                self.end_headers()

        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), EmptyHandler)
        port = srv.server_address[1]
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            code, data = job_worker.call_process_url_endpoint(f"http://127.0.0.1:{port}/process-url", "sec", "https://example.com")
            self.assertEqual(code, 200)
            self.assertEqual(data["error"], "processor_invalid_json")
        finally:
            srv.shutdown()
            srv.server_close()
            t.join(timeout=2)

    def test_end_to_end_with_worker_server_handler(self) -> None:
        orig_secret = worker_server.SHARED_SECRET
        orig_bin = worker_server.BIN_PATH
        with tempfile.TemporaryDirectory() as td:
            fake_bin = os.path.join(td, "fake-processor")
            with open(fake_bin, "w", encoding="utf-8") as f:
                f.write(
                    "#!/usr/bin/env python3\n"
                    "import json, sys\n"
                    "cmd = sys.argv[1]\n"
                    "if cmd == 'process-url':\n"
                    "    if '169.254.169.254' in sys.argv[2]:\n"
                    "        print(json.dumps({'schema_version':1,'ok':False,'status':'failed','url':sys.argv[2],'extracted':None,'lenses':None,'transcript':None,'warnings':[],'error':'url_blocked_ip'}))\n"
                    "        sys.exit(1)\n"
                    "    print(json.dumps({'schema_version':1,'ok':True,'status':'completed','url':sys.argv[2],'extracted':{'extractor':'blood-browser','url':sys.argv[2],'title':'E2E Title','description':'E2E Desc','site_name':'example.com','image_url':'','markdown':'# E2E'},'lenses':{'model':'opencode/test','brief':'E2E brief','steal_masterclass':['m1'],'receipts':['r1'],'angles':['a1'],'catch':['c1']},'transcript':None,'warnings':[],'error':''}))\n"
                    "    sys.exit(0)\n"
                    "if cmd == 'read-image':\n"
                    "    if sys.argv[-1] != 'image/png':\n"
                    "        print(json.dumps({'provider':'opencode-vision','model':'opencode/vis','path':sys.argv[2],'mime':sys.argv[-1],'text':'','description':'','tags':[],'error':'unsupported_image_mime'}))\n"
                    "        sys.exit(1)\n"
                    "    print(json.dumps({'provider':'opencode-vision','model':'opencode/vis','path':sys.argv[2],'mime':'image/png','text':'E2E OCR','description':'E2E image','tags':['e2e'],'error':''}))\n"
                    "    sys.exit(0)\n"
                    "sys.exit(2)\n"
                )
            os.chmod(fake_bin, 0o755)

            worker_server.SHARED_SECRET = "e2e-bearer-secret"
            worker_server.BIN_PATH = fake_bin
            srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), worker_server.Handler)
            port = srv.server_address[1]
            t = threading.Thread(target=srv.serve_forever, daemon=True)
            t.start()
            try:
                worker = job_worker.TranscriptionJobWorker(
                    self.db,
                    f"http://127.0.0.1:{port}/transcribe",
                    "e2e-bearer-secret",
                    worker_id="w-e2e",
                )
                self.state.references["r-e2e-link"] = {
                    "id": "r-e2e-link",
                    "user_id": "u1",
                    "source_url": "https://example.com/e2e",
                    "original_url": "https://example.com/e2e",
                    "title": None,
                    "description": None,
                    "site_name": None,
                    "canonical_url": None,
                    "preview_image_url": None,
                    "status": "pending",
                    "last_error": None,
                }
                self.state.references["r-e2e-img"] = {
                    "id": "r-e2e-img",
                    "user_id": "u1",
                    "status": "pending",
                    "last_error": None,
                }
                self.state.assets.append({
                    "id": "a-e2e",
                    "reference_id": "r-e2e-img",
                    "user_id": "u1",
                    "kind": "preview_image",
                    "bucket": "steal-assets",
                    "storage_path": "u1/r-e2e-img/e2e.png",
                    "mime_type": "image/png; charset=binary",
                    "size_bytes": 8,
                })
                self.state.objects["u1/r-e2e-img/e2e.png"] = base64.b64decode("iVBORw0KGgo=")
                self.state.references["r-e2e-ssrf"] = {
                    "id": "r-e2e-ssrf",
                    "user_id": "u1",
                    "source_url": "http://169.254.169.254/latest/meta-data",
                    "original_url": "http://169.254.169.254/latest/meta-data",
                    "status": "pending",
                    "last_error": None,
                }
                self.state.jobs.extend([
                    {"id": "j-e2e-link", "reference_id": "r-e2e-link", "user_id": "u1", "job_type": "process_link", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": "2026-12-30T00:00:01+00:00"},
                    {"id": "j-e2e-img", "reference_id": "r-e2e-img", "user_id": "u1", "job_type": "read_image", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": "2026-12-30T00:00:02+00:00"},
                    {"id": "j-e2e-ssrf", "reference_id": "r-e2e-ssrf", "user_id": "u1", "job_type": "process_link", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": "2026-12-30T00:00:03+00:00"},
                ])

                self.assertEqual(worker.process_one(), "completed")
                self.assertEqual(worker.process_one(), "completed")
                self.assertEqual(worker.process_one(), "url_blocked_ip")

                self.assertEqual(self.state.extracted_content["r-e2e-link"]["markdown"], "# E2E")
                self.assertEqual(self.state.reference_lenses["r-e2e-link"]["catch_items"], ["c1"])
                self.assertEqual(self.state.references["r-e2e-link"]["title"], "E2E Title")

                self.assertEqual(self.state.extracted_content["r-e2e-img"]["ocr_text"], "E2E OCR")
                self.assertEqual(self.state.extracted_content["r-e2e-img"]["image_tags"], ["e2e"])
                self.assertEqual(self.state.references["r-e2e-img"]["status"], "completed")

                self.assertEqual(self.state.references["r-e2e-ssrf"]["status"], "failed")
                self.assertEqual(self.state.references["r-e2e-ssrf"]["last_error"], "url_blocked_ip")

                code_direct, data_direct = job_worker.call_read_image_endpoint(
                    f"http://127.0.0.1:{port}/read-image",
                    "e2e-bearer-secret",
                    base64.b64decode("iVBORw0KGgo="),
                    "image/png; charset=binary",
                )
                self.assertEqual(code_direct, 200)
                self.assertEqual(data_direct["text"], "E2E OCR")

                code_422, data_422 = job_worker.call_read_image_endpoint(
                    f"http://127.0.0.1:{port}/read-image",
                    "e2e-bearer-secret",
                    b"x",
                    "image/jpeg",
                )
                self.assertEqual(code_422, 422)
                self.assertEqual(data_422["error"], "unsupported_image_mime")

                self.assertTrue(worker_server.REQUEST_SLOTS._value > 0)
                acquired = []
                while worker_server.REQUEST_SLOTS.acquire(blocking=False):
                    acquired.append(True)
                try:
                    code_busy, data_busy = job_worker.call_process_url_endpoint(
                        f"http://127.0.0.1:{port}/process-url",
                        "e2e-bearer-secret",
                        "https://example.com",
                    )
                    self.assertEqual(code_busy, 503)
                    self.assertEqual(data_busy["error"], "busy")
                finally:
                    for _ in acquired:
                        worker_server.REQUEST_SLOTS.release()

                self.state.jobs.append({"id": "j-missing", "reference_id": "missing-ref", "user_id": "u1", "job_type": "process_link", "status": "pending", "attempts": 0, "max_attempts": 3, "created_at": "2026-12-30T00:00:04+00:00"})
                calls = 0
                orig_process_one = worker.process_one

                def run_once_then_stop():
                    nonlocal calls
                    calls += 1
                    if calls == 1:
                        return orig_process_one()
                    job_worker.STOP_EVENT.set()
                    return "completed"

                job_worker.STOP_EVENT.clear()
                try:
                    with mock.patch.object(worker, "process_one", side_effect=run_once_then_stop):
                        with mock.patch.object(job_worker.STOP_EVENT, "wait") as wait_mock:
                            self.assertEqual(worker.run_forever(poll_seconds=5.0), 0)
                            wait_mock.assert_not_called()
                finally:
                    job_worker.STOP_EVENT.clear()
            finally:
                srv.shutdown()
                srv.server_close()
                t.join(timeout=2)
                worker_server.SHARED_SECRET = orig_secret
                worker_server.BIN_PATH = orig_bin


class RedirectGuardTests(unittest.TestCase):
    PUBLIC_TEST_IP = "93.184.216.34"

    def setUp(self) -> None:
        self.hits: list[tuple[str, str, str]] = []
        self.secret_hits = 0
        self.huge_body_bytes_sent = 0
        outer = self

        class RedirectHandler(http.server.BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, format: str, *args) -> None:
                return

            def _send(self, status: int, headers: list[tuple[str, str]] | None = None, body: bytes = b"") -> None:
                self.send_response(status)
                for k, v in headers or []:
                    self.send_header(k, v)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Connection", "close")
                self.end_headers()
                if self.command != "HEAD" and body:
                    self.wfile.write(body)

            def _handle(self) -> None:
                host = (self.headers.get("Host") or "").split(":", 1)[0].lower()
                outer.hits.append((self.command, host, self.path))

                if self.path == "/secret":
                    outer.secret_hits += 1
                    self._send(200, body=b"internal-secret")
                    return
                if self.path == "/ok":
                    self._send(200, body=b"ok")
                    return
                if self.path == "/to-public":
                    self._send(301, [("Location", f"http://www.example.com:{outer.port}/ok")])
                    return
                if self.path == "/rel-start":
                    self._send(302, [("Location", "/nested/mid")])
                    return
                if self.path == "/nested/mid":
                    self._send(303, [("Location", "../ok?from=rel")])
                    return
                if self.path == "/ok?from=rel":
                    self._send(200, body=b"ok-rel")
                    return
                if self.path == "/proto-rel":
                    self._send(307, [("Location", f"//cdn.example.com:{outer.port}/ok")])
                    return
                if self.path == "/url?q=target":
                    self._send(302, [("Location", f"http://target.example.com:{outer.port}/article")])
                    return
                if self.path == "/article":
                    self._send(200, body=b"article")
                    return
                if self.path == "/head-200-get-302":
                    if self.command == "HEAD":
                        self._send(200, body=b"ok")
                    else:
                        self._send(302, [("Location", f"http://127.0.0.1:{outer.port}/secret")])
                    return
                if self.path == "/caf%C3%A9":
                    self._send(200, body=b"cafe")
                    return
                if self.path == "/head-405-redirect":
                    if self.command == "HEAD":
                        self._send(405)
                    else:
                        self._send(308, [("Location", f"http://www.example.com:{outer.port}/ok")])
                    return
                if self.path == "/head-403-ssrf":
                    if self.command == "HEAD":
                        self._send(403)
                    else:
                        self._send(302, [("Location", f"http://127.0.0.1:{outer.port}/secret")])
                    return
                if self.path == "/large-get":
                    big_chunk = b"x" * 65536
                    chunks = 1024  # 64 MiB total — far above typical TCP send buffers
                    self.send_response(200)
                    self.send_header("Content-Type", "application/octet-stream")
                    self.send_header("Content-Length", str(len(big_chunk) * chunks))
                    self.send_header("Connection", "close")
                    self.end_headers()
                    for _ in range(chunks):
                        try:
                            self.wfile.write(big_chunk)
                            self.wfile.flush()
                            outer.huge_body_bytes_sent += len(big_chunk)
                        except OSError:
                            break
                    return
                if self.path == "/head-drop":
                    if self.command == "HEAD":
                        self.connection.close()
                        return
                    self._send(302, [("Location", f"http://www.example.com:{outer.port}/ok")])
                    return
                if self.path == "/to-loopback":
                    self._send(302, [("Location", f"http://127.0.0.1:{outer.port}/secret")])
                    return
                if self.path == "/to-private-dns":
                    self._send(302, [("Location", f"http://private.example.com:{outer.port}/secret")])
                    return
                if self.path == "/to-mixed-dns":
                    self._send(302, [("Location", f"http://mixed.example.com:{outer.port}/secret")])
                    return
                if self.path == "/to-metadata-ip":
                    self._send(302, [("Location", "http://169.254.169.254/latest/meta-data/")])
                    return
                if self.path == "/to-metadata-host":
                    self._send(302, [("Location", "http://metadata.google.internal/computeMetadata/v1/")])
                    return
                if self.path == "/to-internal-host":
                    self._send(302, [("Location", "http://service.internal/admin")])
                    return
                if self.path == "/to-nat64":
                    self._send(302, [("Location", "http://[64:ff9b::a9fe:a9fe]/")])
                    return
                if self.path == "/to-v4mapped":
                    self._send(302, [("Location", "http://[::ffff:127.0.0.1]/")])
                    return
                if self.path == "/to-js-scheme":
                    self._send(302, [("Location", "javascript:alert(1)")])
                    return
                if self.path == "/to-file-scheme":
                    self._send(302, [("Location", "file:///etc/passwd")])
                    return
                if self.path == "/to-creds":
                    self._send(302, [("Location", f"http://user:pass@www.example.com:{outer.port}/ok")])
                    return
                if self.path == "/to-crlf":
                    # Inject a raw header value containing control byte via raw write.
                    self.wfile.write(
                        b"HTTP/1.1 302 Found\r\nLocation: http://www.example.com/\x07bad\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    )
                    self.wfile.flush()
                    return
                if self.path == "/to-empty-loc":
                    self._send(302, [("Location", "   ")])
                    return
                if self.path == "/to-missing-loc":
                    self._send(302)
                    return
                if self.path == "/to-multi-loc":
                    self._send(302, [
                        ("Location", f"http://www.example.com:{outer.port}/ok"),
                        ("Location", f"http://127.0.0.1:{outer.port}/secret"),
                    ])
                    return
                if self.path == "/loop-a":
                    self._send(302, [("Location", "/loop-b")])
                    return
                if self.path == "/loop-b":
                    self._send(302, [("Location", "/loop-a")])
                    return
                if self.path == "/loop-frag":
                    self._send(302, [("Location", "/loop-frag#anchor")])
                    return
                if self.path.startswith("/hop/"):
                    n = int(self.path.split("/")[2])
                    if n <= 0:
                        self._send(200, body=b"done")
                    else:
                        self._send(302, [("Location", f"/hop/{n - 1}")])
                    return
                if self.path == "/to-dns-fail":
                    self._send(302, [("Location", "http://missing-dns.example.com/x")])
                    return
                if self.path == "/to-raw-utf8":
                    self.wfile.write(
                        b"HTTP/1.1 302 Found\r\nLocation: /caf\xc3\xa9\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    )
                    self.wfile.flush()
                    return
                if self.path == "/caf%C3%A9":
                    self._send(200, body=b"cafe")
                    return
                if self.path == "/cookie-gate":
                    cookie_hdr = self.headers.get("Cookie") or ""
                    if "gate=ok" in cookie_hdr:
                        self._send(200, body=b"welcome")
                    else:
                        self._send(
                            302,
                            [("Location", "/cookie-gate"), ("Set-Cookie", "gate=ok; Path=/")],
                        )
                    return
                if self.path == "/cookie-ignore-loop":
                    self._send(
                        302,
                        [("Location", "/cookie-ignore-loop"), ("Set-Cookie", "gate=ok; Path=/")],
                    )
                    return
                if self.path == "/cookie-nonce-loop":
                    nonce = len(outer.hits)
                    self._send(
                        302,
                        [("Location", "/cookie-nonce-loop"), ("Set-Cookie", f"nonce={nonce}; Path=/")],
                    )
                    return
                if self.path == "/slow-drip":
                    self.wfile.write(b"HTTP/1.1 200 OK\r\n")
                    self.wfile.flush()
                    for i in range(40):
                        time.sleep(0.04)
                        try:
                            self.wfile.write(f"X-Drip-{i}: v\r\n".encode("ascii"))
                            self.wfile.flush()
                        except OSError:
                            break
                    return
                if self.path == "/slow-404":
                    self._send(404, body=b"not found")
                    return
                self._send(404, body=b"missing")

            def do_HEAD(self) -> None:
                self._handle()

            def do_GET(self) -> None:
                self._handle()

        self.srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), RedirectHandler)
        self.port = self.srv.server_address[1]
        self.thread = threading.Thread(target=self.srv.serve_forever, daemon=True)
        self.thread.start()

        self._orig_getaddrinfo = socket.getaddrinfo
        self._orig_create_connection = socket.create_connection
        self.connect_targets: list[tuple[str, int]] = []

        def fake_getaddrinfo(host, port, *args, **kwargs):
            h = str(host).lower().rstrip(".")
            if h in ("127.0.0.1", "localhost", "::1"):
                return self._orig_getaddrinfo(host, port, *args, **kwargs)
            if h == "private.example.com":
                return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("10.0.0.5", port or 80))]
            if h == "mixed.example.com":
                return [
                    (socket.AF_INET, socket.SOCK_STREAM, 6, "", (self.PUBLIC_TEST_IP, port or 80)),
                    (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("10.0.0.5", port or 80)),
                ]
            if h == "missing-dns.example.com":
                raise socket.gaierror("nxdomain")
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (self.PUBLIC_TEST_IP, port or 80))]

        def fake_create_connection(address, *args, **kwargs):
            host, port = address[0], address[1]
            self.connect_targets.append((str(host), int(port)))
            if host == self.PUBLIC_TEST_IP:
                return self._orig_create_connection(("127.0.0.1", self.port), *args, **kwargs)
            return self._orig_create_connection(address, *args, **kwargs)

        self._dns_patcher = mock.patch.object(socket, "getaddrinfo", side_effect=fake_getaddrinfo)
        self._conn_patcher = mock.patch.object(socket, "create_connection", side_effect=fake_create_connection)
        self._dns_patcher.start()
        self._conn_patcher.start()

    def tearDown(self) -> None:
        self._conn_patcher.stop()
        self._dns_patcher.stop()
        self.srv.shutdown()
        self.srv.server_close()
        self.thread.join(timeout=2)

    def test_public_relative_proto_and_google_style_redirects_allowed(self) -> None:
        self.assertEqual(
            job_worker.resolve_and_validate_redirect_chain(f"http://short.example.com:{self.port}/to-public"),
            (True, f"http://www.example.com:{self.port}/ok", ""),
        )
        self.assertEqual(
            job_worker.resolve_and_validate_redirect_chain(f"http://example.com:{self.port}/rel-start"),
            (True, f"http://example.com:{self.port}/ok?from=rel", ""),
        )
        self.assertEqual(
            job_worker.resolve_and_validate_redirect_chain(f"http://example.com:{self.port}/proto-rel"),
            (True, f"http://cdn.example.com:{self.port}/ok", ""),
        )
        self.assertEqual(
            job_worker.resolve_and_validate_redirect_chain(f"http://www.google.example.com:{self.port}/url?q=target"),
            (True, f"http://target.example.com:{self.port}/article", ""),
        )
        self.assertEqual(
            job_worker.resolve_and_validate_redirect_chain(f"http://example.com:{self.port}/slow-404"),
            (True, f"http://example.com:{self.port}/slow-404", ""),
        )

    def test_streaming_get_catches_head_200_get_302_and_skips_body(self) -> None:
        self.hits.clear()
        self.huge_body_bytes_sent = 0
        self.assertEqual(
            job_worker.resolve_and_validate_redirect_chain(f"http://example.com:{self.port}/head-200-get-302"),
            (False, "", "url_blocked_ip"),
        )
        self.assertEqual(self.hits, [("GET", "example.com", "/head-200-get-302")])
        self.assertEqual(
            job_worker.resolve_and_validate_redirect_chain(f"http://example.com:{self.port}/head-405-redirect"),
            (True, f"http://www.example.com:{self.port}/ok", ""),
        )
        self.assertEqual(
            job_worker.resolve_and_validate_redirect_chain(f"http://example.com:{self.port}/head-403-ssrf"),
            (False, "", "url_blocked_ip"),
        )
        self.assertEqual(
            job_worker.resolve_and_validate_redirect_chain(f"http://example.com:{self.port}/head-drop"),
            (True, f"http://www.example.com:{self.port}/ok", ""),
        )
        self.assertEqual(
            job_worker.resolve_and_validate_redirect_chain(f"http://example.com:{self.port}/large-get"),
            (True, f"http://example.com:{self.port}/large-get", ""),
        )
        self.assertLess(self.huge_body_bytes_sent, 64 * 1024 * 1024)
        self.assertEqual(self.secret_hits, 0)

    def test_unicode_path_and_invalid_idna_hosts(self) -> None:
        self.assertEqual(
            job_worker.resolve_and_validate_redirect_chain(f"http://example.com:{self.port}/caf\u00e9"),
            (True, f"http://example.com:{self.port}/caf\u00e9", ""),
        )
        self.assertEqual(
            job_worker.resolve_and_validate_redirect_chain("http://\u200b.example/"),
            (False, "", "invalid_url"),
        )
        self.assertEqual(
            job_worker.resolve_and_validate_redirect_chain(f"http://{'a' * 64}.com/"),
            (False, "", "invalid_url"),
        )

    def test_ssrf_redirects_loops_max_hops_and_invalid_locations_blocked(self) -> None:
        cases = [
            ("/to-loopback", "url_blocked_ip"),
            ("/to-private-dns", "url_blocked_ip"),
            ("/to-mixed-dns", "url_blocked_ip"),
            ("/to-metadata-ip", "url_blocked_ip"),
            ("/to-metadata-host", "url_blocked_host"),
            ("/to-internal-host", "url_blocked_host"),
            ("/to-nat64", "url_blocked_ip"),
            ("/to-v4mapped", "url_blocked_ip"),
            ("/to-js-scheme", "invalid_url"),
            ("/to-file-scheme", "invalid_url"),
            ("/to-creds", "invalid_url"),
            ("/to-crlf", "url_control_chars"),
            ("/to-empty-loc", "url_invalid_redirect"),
            ("/to-missing-loc", "url_invalid_redirect"),
            ("/to-multi-loc", "url_invalid_redirect"),
            ("/loop-a", "url_redirect_loop"),
            ("/loop-frag", "url_redirect_loop"),
            ("/hop/9", "url_too_many_redirects"),
            ("/to-dns-fail", "dns_lookup_failed"),
        ]
        for path, expected_err in cases:
            with self.subTest(path=path):
                ok, final_url, err = job_worker.resolve_and_validate_redirect_chain(
                    f"http://example.com:{self.port}{path}"
                )
                self.assertFalse(ok)
                self.assertEqual(final_url, "")
                self.assertEqual(err, expected_err)
        self.assertEqual(self.secret_hits, 0)
        # Exactly 8 hops should succeed.
        self.assertEqual(
            job_worker.resolve_and_validate_redirect_chain(f"http://example.com:{self.port}/hop/8"),
            (True, f"http://example.com:{self.port}/hop/0", ""),
        )

    def test_dns_rebinding_uses_single_lookup_and_pinned_ip(self) -> None:
        calls = 0

        def rebinding_getaddrinfo(host, port, *args, **kwargs):
            nonlocal calls
            if str(host).lower() == "rebind.example.com":
                calls += 1
                if calls == 1:
                    return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (self.PUBLIC_TEST_IP, port or 80))]
                return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", port or 80))]
            return self._orig_getaddrinfo(host, port, *args, **kwargs)

        self.connect_targets.clear()
        with mock.patch.object(socket, "getaddrinfo", side_effect=rebinding_getaddrinfo):
            ok, final_url, err = job_worker.resolve_and_validate_redirect_chain(
                f"http://rebind.example.com:{self.port}/ok"
            )
        self.assertTrue(ok)
        self.assertEqual(final_url, f"http://rebind.example.com:{self.port}/ok")
        self.assertEqual(err, "")
        self.assertEqual(calls, 1)
        self.assertEqual(self.connect_targets, [(self.PUBLIC_TEST_IP, self.port)])

    def test_https_pinned_connection_preserves_sni_hostname(self) -> None:
        fake_raw = mock.MagicMock()
        fake_tls = mock.MagicMock()
        fake_ctx = mock.MagicMock()
        fake_ctx.wrap_socket.return_value = fake_tls
        with mock.patch.object(socket, "create_connection", return_value=fake_raw) as conn_mock:
            conn = job_worker._PinnedHTTPSConnection(
                "example.com", 443, [self.PUBLIC_TEST_IP], timeout=5.0, context=fake_ctx
            )
            conn.connect()
        conn_mock.assert_called_once_with((self.PUBLIC_TEST_IP, 443), timeout=5.0)
        fake_ctx.wrap_socket.assert_called_once_with(fake_raw, server_hostname="example.com")
        self.assertIs(conn.sock, fake_tls)

    def test_job_worker_and_worker_server_enforce_redirect_guard(self) -> None:
        state = MockSupabaseState()
        sb = http.server.ThreadingHTTPServer(("127.0.0.1", 0), make_mock_supabase_handler(state))
        sb_port = sb.server_address[1]
        sb_thread = threading.Thread(target=sb.serve_forever, daemon=True)
        sb_thread.start()

        orig_secret = worker_server.SHARED_SECRET
        orig_bin = worker_server.BIN_PATH
        with tempfile.TemporaryDirectory() as td:
            log_path = os.path.join(td, "calls.log")
            fake_bin = os.path.join(td, "fake-processor")
            with open(fake_bin, "w", encoding="utf-8") as f:
                f.write(
                    "#!/usr/bin/env python3\n"
                    "import json, sys\n"
                    f"with open({log_path!r}, 'a', encoding='utf-8') as lf:\n"
                    "    lf.write(json.dumps(sys.argv[1:]) + '\\n')\n"
                    "url = sys.argv[2]\n"
                    "print(json.dumps({'schema_version':1,'ok':True,'status':'completed','url':url,'extracted':{'extractor':'blood-browser','url':url,'title':'T','description':'','site_name':'','image_url':'','markdown':'body'},'lenses':{'model':'m','brief':'b','steal_masterclass':[],'receipts':[],'angles':[],'catch':[]},'transcript':None,'warnings':[],'error':''}))\n"
                )
            os.chmod(fake_bin, 0o755)
            worker_server.SHARED_SECRET = "redir-secret"
            worker_server.BIN_PATH = fake_bin
            ws = http.server.ThreadingHTTPServer(("127.0.0.1", 0), worker_server.Handler)
            ws_port = ws.server_address[1]
            ws_thread = threading.Thread(target=ws.serve_forever, daemon=True)
            ws_thread.start()
            try:
                db = job_worker.SupabaseRestClient(f"http://127.0.0.1:{sb_port}", "service-key", allow_loopback=True)
                worker = job_worker.TranscriptionJobWorker(
                    db,
                    f"http://127.0.0.1:{ws_port}/transcribe",
                    "redir-secret",
                    worker_id="w-redir",
                )

                # 1. Public -> public redirect succeeds and forwards final_url, preserving original URLs.
                orig_url = f"http://short.example.com:{self.port}/to-public"
                expected_final = f"http://www.example.com:{self.port}/ok"
                state.references["r-ok"] = {
                    "id": "r-ok",
                    "user_id": "u1",
                    "source_url": orig_url,
                    "original_url": orig_url,
                    "status": "pending",
                    "last_error": None,
                }
                state.jobs.append({
                    "id": "j-ok", "reference_id": "r-ok", "user_id": "u1",
                    "job_type": "process_link", "status": "pending", "attempts": 0, "max_attempts": 3,
                    "created_at": "2026-12-30T00:00:01+00:00",
                })
                self.assertEqual(worker.process_one(), "completed")
                self.assertEqual(state.references["r-ok"]["source_url"], orig_url)
                self.assertEqual(state.references["r-ok"]["original_url"], orig_url)
                with open(log_path, "r", encoding="utf-8") as lf:
                    invocations = [json.loads(line) for line in lf if line.strip()]
                self.assertEqual(invocations, [["process-url", expected_final]])

                # 2. Public -> loopback redirect fails terminally without calling processor.
                state.references["r-ssrf"] = {
                    "id": "r-ssrf",
                    "user_id": "u1",
                    "source_url": f"http://short.example.com:{self.port}/to-loopback",
                    "original_url": f"http://short.example.com:{self.port}/to-loopback",
                    "status": "pending",
                    "last_error": None,
                }
                state.jobs.append({
                    "id": "j-ssrf", "reference_id": "r-ssrf", "user_id": "u1",
                    "job_type": "process_link", "status": "pending", "attempts": 0, "max_attempts": 3,
                    "created_at": "2026-12-30T00:00:02+00:00",
                })
                self.assertEqual(worker.process_one(), "url_blocked_ip")
                self.assertEqual(state.references["r-ssrf"]["status"], "failed")
                self.assertEqual(state.references["r-ssrf"]["last_error"], "url_blocked_ip")

                # 3. DNS lookup failure is retryable (not terminal failed).
                state.references["r-dns"] = {
                    "id": "r-dns",
                    "user_id": "u1",
                    "source_url": "http://missing-dns.example.com/page",
                    "original_url": "http://missing-dns.example.com/page",
                    "status": "pending",
                    "last_error": None,
                }
                state.jobs.append({
                    "id": "j-dns", "reference_id": "r-dns", "user_id": "u1",
                    "job_type": "process_link", "status": "pending", "attempts": 0, "max_attempts": 3,
                    "created_at": "2026-12-30T00:00:03+00:00",
                })
                self.assertEqual(worker.process_one(), "requeued")
                dns_job = next(j for j in state.jobs if j["id"] == "j-dns")
                self.assertEqual(dns_job["status"], "pending")
                self.assertEqual(dns_job["attempts"], 1)
                self.assertEqual(dns_job["last_error"], "dns_lookup_failed")
                self.assertEqual(state.references["r-dns"]["status"], "processing")
                self.assertIsNone(state.references["r-dns"]["last_error"])

                # 4. Direct worker_server /process-url calls enforce redirect guard too.
                code_pub, data_pub = job_worker.call_process_url_endpoint(
                    f"http://127.0.0.1:{ws_port}/process-url", "redir-secret", orig_url
                )
                self.assertEqual(code_pub, 200)
                self.assertEqual(data_pub["url"], expected_final)

                code_loop, data_loop = job_worker.call_process_url_endpoint(
                    f"http://127.0.0.1:{ws_port}/process-url",
                    "redir-secret",
                    f"http://short.example.com:{self.port}/to-loopback",
                )
                self.assertEqual(code_loop, 422)
                self.assertEqual(data_loop["error"], "url_blocked_ip")

                code_cyc, data_cyc = job_worker.call_process_url_endpoint(
                    f"http://127.0.0.1:{ws_port}/process-url",
                    "redir-secret",
                    f"http://short.example.com:{self.port}/loop-a",
                )
                self.assertEqual(code_cyc, 422)
                self.assertEqual(data_cyc["error"], "url_redirect_loop")

                code_dns, data_dns = job_worker.call_process_url_endpoint(
                    f"http://127.0.0.1:{ws_port}/process-url",
                    "redir-secret",
                    "http://missing-dns.example.com/page",
                )
                self.assertEqual(code_dns, 502)
                self.assertEqual(data_dns["error"], "dns_lookup_failed")

                with open(log_path, "r", encoding="utf-8") as lf:
                    invocations = [json.loads(line) for line in lf if line.strip()]
                # Only the two allowed public redirects ever reached fake-processor.
                self.assertEqual(invocations, [["process-url", expected_final], ["process-url", expected_final]])
                self.assertEqual(self.secret_hits, 0)
            finally:
                ws.shutdown()
                ws.server_close()
                ws_thread.join(timeout=2)
                worker_server.SHARED_SECRET = orig_secret
                worker_server.BIN_PATH = orig_bin
                sb.shutdown()
                sb.server_close()
                sb_thread.join(timeout=2)

    def test_raw_non_ascii_location_bytes_preserved_as_percent_encoded_utf8(self) -> None:
        ok, final_url, err = job_worker.resolve_and_validate_redirect_chain(
            f"http://short.example.com:{self.port}/to-raw-utf8"
        )
        self.assertTrue(ok)
        self.assertEqual(final_url, f"http://short.example.com:{self.port}/caf%C3%A9")
        self.assertEqual(err, "")
        hit_paths = [path for _method, _host, path in self.hits]
        self.assertIn("/caf%C3%A9", hit_paths)

    def test_cookie_gated_self_redirect_succeeds_and_loops_still_bounded(self) -> None:
        ok, final_url, err = job_worker.resolve_and_validate_redirect_chain(
            f"http://short.example.com:{self.port}/cookie-gate"
        )
        self.assertTrue(ok)
        self.assertEqual(final_url, f"http://short.example.com:{self.port}/cookie-gate")
        self.assertEqual(err, "")
        self.assertEqual(len([p for _m, _h, p in self.hits if p == "/cookie-gate"]), 2)

        ok_loop, _, err_loop = job_worker.resolve_and_validate_redirect_chain(
            f"http://short.example.com:{self.port}/cookie-ignore-loop"
        )
        self.assertFalse(ok_loop)
        self.assertEqual(err_loop, "url_redirect_loop")

        ok_nonce, _, err_nonce = job_worker.resolve_and_validate_redirect_chain(
            f"http://short.example.com:{self.port}/cookie-nonce-loop",
            max_hops=4,
        )
        self.assertFalse(ok_nonce)
        self.assertEqual(err_nonce, "url_too_many_redirects")

    def test_absolute_deadline_interrupts_slow_drip_headers_and_caps_multi_ip_connects(self) -> None:
        start = time.monotonic()
        ok, final_url, err = job_worker.resolve_and_validate_redirect_chain(
            f"http://short.example.com:{self.port}/slow-drip",
            timeout=0.08,
            deadline_seconds=0.18,
        )
        elapsed = time.monotonic() - start
        self.assertFalse(ok)
        self.assertEqual(final_url, "")
        self.assertEqual(err, "redirect_check_failed")
        self.assertNotIn(err, job_worker.TERMINAL_URL_ERRORS)
        self.assertLess(elapsed, 0.5)

        seen_timeouts: list[float] = []

        def slow_connect(address, timeout=None, *args, **kwargs):
            seen_timeouts.append(float(timeout))
            time.sleep(0.06)
            raise OSError("connect refused")

        guard = job_worker._PreflightDeadlineGuard(time.monotonic() + 0.1)
        self.assertTrue(guard.start())
        try:
            with mock.patch.object(socket, "create_connection", side_effect=slow_connect):
                with self.assertRaises(TimeoutError):
                    job_worker._connect_pinned_ips(
                        ["93.184.216.34", "93.184.216.35", "93.184.216.36"],
                        443,
                        timeout=0.5,
                        guard=guard,
                    )
        finally:
            guard.cancel()
        self.assertLessEqual(len(seen_timeouts), 2)
        self.assertLessEqual(seen_timeouts[0], 0.11)
        if len(seen_timeouts) > 1:
            self.assertLess(seen_timeouts[1], seen_timeouts[0])

    def test_https_deadline_interrupts_stalled_tls_handshake_after_partial_budget(self) -> None:
        # Local TCP server accepts the connection and stalls forever without sending ServerHello.
        stop_event = threading.Event()
        stalled_srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        stalled_srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        stalled_srv.bind(("127.0.0.1", 0))
        stalled_srv.listen(1)
        stalled_port = stalled_srv.getsockname()[1]
        accepted: list[socket.socket] = []

        def accept_and_stall() -> None:
            stalled_srv.settimeout(0.5)
            try:
                client_sock, _addr = stalled_srv.accept()
                accepted.append(client_sock)
                stop_event.wait(2.0)
            except OSError:
                pass

        srv_thread = threading.Thread(target=accept_and_stall, daemon=True)
        srv_thread.start()

        def connect_after_delay(address, timeout=None, *args, **kwargs):
            # Simulate an earlier failed/slow connect consuming part of the deadline.
            time.sleep(0.08)
            return self._orig_create_connection(("127.0.0.1", stalled_port), timeout=timeout)

        # Deadline is 0.18s total; socket timeout is 1.0s. With 0.08s already consumed,
        # the stalled TLS handshake must abort near 0.18s (well under the 1.0s socket timeout).
        ctx = ssl.create_default_context()
        guard = job_worker._PreflightDeadlineGuard(time.monotonic() + 0.18)
        self.assertTrue(guard.start())
        start = time.monotonic()
        try:
            with mock.patch.object(socket, "create_connection", side_effect=connect_after_delay):
                conn = job_worker._PinnedHTTPSConnection(
                    "example.com",
                    443,
                    [self.PUBLIC_TEST_IP],
                    timeout=1.0,
                    context=ctx,
                    guard=guard,
                )
                with self.assertRaises((OSError, ssl.SSLError, TimeoutError)):
                    conn.connect()
            elapsed = time.monotonic() - start
            self.assertLess(elapsed, 0.5)
        finally:
            guard.cancel()
            stop_event.set()
            for s in accepted:
                try:
                    s.close()
                except OSError:
                    pass
            stalled_srv.close()
            srv_thread.join(timeout=2)


@unittest.skipUnless(shutil.which("blood"), "blood compiler not installed")
class BrowserGuardTests(unittest.TestCase):
    _tmpdir: tempfile.TemporaryDirectory[str]
    _bin_path: str

    @classmethod
    def setUpClass(cls) -> None:
        cls._tmpdir = tempfile.TemporaryDirectory(prefix="steal-browser-guard-")
        cls._bin_path = os.path.join(cls._tmpdir.name, "steal-processor")
        res = subprocess.run(
            ["blood", "build", "-o", cls._bin_path],
            cwd=str(PROCESSOR_DIR),
            capture_output=True,
            text=True,
            timeout=120,
        )
        if res.returncode != 0:
            raise RuntimeError(f"blood build failed: {res.stderr or res.stdout}")

    @classmethod
    def tearDownClass(cls) -> None:
        cls._tmpdir.cleanup()

    def _run_with_fake_browsers(self, final_url_output: str) -> tuple[int, dict, list[list[str]]]:
        with tempfile.TemporaryDirectory(prefix="steal-fake-browser-") as td:
            log_path = os.path.join(td, "ab.log")
            blood_browser = os.path.join(td, "blood-browser")
            with open(blood_browser, "w", encoding="utf-8") as f:
                f.write("#!/bin/sh\nexit 1\n")
            os.chmod(blood_browser, 0o755)

            agent_browser = os.path.join(td, "agent-browser")
            with open(agent_browser, "w", encoding="utf-8") as f:
                f.write(
                    "#!/usr/bin/env python3\n"
                    "import json, sys\n"
                    f"with open({log_path!r}, 'a', encoding='utf-8') as lf:\n"
                    "    lf.write(json.dumps(sys.argv[1:]) + '\\n')\n"
                    "args = sys.argv[1:]\n"
                    "if 'open' in args:\n"
                    "    sys.exit(0)\n"
                    "if 'get' in args and 'url' in args:\n"
                    f"    print({final_url_output!r})\n"
                    "    sys.exit(0)\n"
                    "if 'get' in args and 'title' in args:\n"
                    "    print('Example Title')\n"
                    "    sys.exit(0)\n"
                    "if 'get' in args and 'text' in args:\n"
                    "    print('Example Body')\n"
                    "    sys.exit(0)\n"
                    "if 'close' in args:\n"
                    "    sys.exit(0)\n"
                    "sys.exit(1)\n"
                )
            os.chmod(agent_browser, 0o755)

            env = os.environ.copy()
            env["PATH"] = f"{td}:{env.get('PATH', '')}"
            env["OPENCODE_URL"] = "http://127.0.0.1:1"
            proc = subprocess.run(
                [self._bin_path, "process-url", "https://example.com/start"],
                env=env,
                capture_output=True,
                text=True,
                timeout=30,
            )
            payload = json.loads(proc.stdout.strip().splitlines()[-1])
            with open(log_path, "r", encoding="utf-8") as lf:
                calls = [json.loads(line) for line in lf if line.strip()]
            return proc.returncode, payload, calls

    def test_empty_final_url_fails_retryably_and_closes_session(self) -> None:
        rc, payload, calls = self._run_with_fake_browsers("")
        self.assertEqual(rc, 1)
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["status"], "failed")
        self.assertEqual(payload["error"], "redirect_check_failed")
        self.assertNotIn(payload["error"], job_worker.TERMINAL_URL_ERRORS)
        self.assertTrue(any("close" in c for c in calls))
        self.assertFalse(any("title" in c or "text" in c for c in calls))

    def test_blocked_final_url_fails_terminally_and_closes_session(self) -> None:
        rc, payload, calls = self._run_with_fake_browsers("http://127.0.0.1:8080/internal")
        self.assertEqual(rc, 1)
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["status"], "failed")
        self.assertEqual(payload["error"], "url_blocked_ip")
        self.assertIn(payload["error"], job_worker.TERMINAL_URL_ERRORS)
        self.assertTrue(any("close" in c for c in calls))
        self.assertFalse(any("title" in c or "text" in c for c in calls))

    def test_valid_final_url_succeeds_and_closes_session(self) -> None:
        rc, payload, calls = self._run_with_fake_browsers("https://example.com/final")
        self.assertEqual(rc, 0)
        self.assertTrue(payload["ok"])
        self.assertIn(payload["status"], ("completed", "partial"))
        self.assertEqual(payload["extracted"]["extractor"], "agent-browser")
        self.assertEqual(payload["extracted"]["url"], "https://example.com/final")
        self.assertTrue(any("close" in c for c in calls))


if __name__ == "__main__":
    unittest.main()
