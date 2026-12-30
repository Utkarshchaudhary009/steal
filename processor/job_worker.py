#!/usr/bin/env python3
"""Durable Supabase processing_jobs worker for Steal async processing.

- Claims pending `process_link`, `read_image`, and `transcribe_media` jobs atomically
  in FIFO order with conditional PATCH + lock-owner guards.
- Skips `read_image`/`transcribe_media` jobs whose Storage asset hasn't finished uploading
  yet without starving newer ready jobs.
- Downloads private Storage objects with strict path checks, size caps (15 MiB images,
  25 MiB media), and 90 s wall-clock deadline.
- Calls local authenticated worker_server `/process-url`, `/read-image`, and `/transcribe`.
- Persists extracted content, lenses, transcripts, and honest reference status without
  overwriting original URLs or user-supplied metadata.
- Never logs service-role keys, bearer tokens, signed URLs, file bytes, URLs, or content.
"""

from __future__ import annotations

import argparse
import base64
import datetime as dt
import json
import os
import re
import signal
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

MAX_ASSET_BYTES = 25 * 1024 * 1024
MAX_IMAGE_BYTES = 15 * 1024 * 1024
DOWNLOAD_DEADLINE_SECONDS = 90.0
DOWNLOAD_CHUNK_BYTES = 64 * 1024
DEFAULT_POLL_SECONDS = 5.0
DEFAULT_STALE_MINUTES = 15
DEFAULT_CANDIDATE_WINDOW = 20
STORAGE_BUCKET = "steal-assets"
SUPPORTED_JOB_TYPES = ("process_link", "read_image", "transcribe_media")
SUPPORTED_JOB_TYPES_FILTER = f"in.({','.join(SUPPORTED_JOB_TYPES)})"
ALLOWED_IMAGE_MIMES = frozenset({"image/png", "image/jpeg", "image/webp", "image/gif"})
IMAGE_KIND_PRIORITY = {"original": 0, "screenshot": 1, "preview_image": 2, "attachment": 3}
TERMINAL_URL_ERRORS = frozenset({
    "missing_url",
    "invalid_url",
    "url_empty",
    "url_too_long",
    "url_control_chars",
    "url_invalid_scheme",
    "url_has_credentials",
    "url_empty_host",
    "url_blocked_host",
    "url_blocked_ip",
    "url_insecure_remote",
})
TERMINAL_IMAGE_ERRORS = frozenset({
    "unsupported_image_mime",
    "image_empty",
    "image_size_out_of_bounds",
    "asset_empty",
    "asset_too_large",
    "vision_reply_empty",
})
TERMINAL_MEDIA_ERRORS = frozenset({
    "no_speech_detected",
    "unsupported_media_mime",
})
SAFE_FILENAME_RE = re.compile(r"^[a-zA-Z0-9._-]+$")
SAFE_ERROR_RE = re.compile(r"^[a-zA-Z0-9_.:-]{1,64}$")

STOP_EVENT = threading.Event()


def _install_signal_handlers() -> None:
    def _handle(_signum: int, _frame: object) -> None:
        STOP_EVENT.set()

    signal.signal(signal.SIGTERM, _handle)
    signal.signal(signal.SIGINT, _handle)


def utc_now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def iso_utc(ts: dt.datetime | None = None) -> str:
    return (ts or utc_now()).isoformat()


def sanitize_error_code(raw: str, fallback: str = "transcription_failed") -> str:
    val = (raw or "").strip().lower().replace(" ", "_")
    if SAFE_ERROR_RE.match(val):
        return val
    return fallback


def is_allowed_base_url(raw: str, allow_loopback: bool = False) -> bool:
    try:
        parsed = urllib.parse.urlparse(raw)
    except ValueError:
        return False
    if not parsed.hostname:
        return False
    if parsed.scheme == "https":
        return True
    if allow_loopback and parsed.scheme == "http" and parsed.hostname in ("127.0.0.1", "localhost", "::1"):
        return True
    return False


def is_safe_segment(seg: str) -> bool:
    if not seg or len(seg) > 200 or seg in (".", ".."):
        return False
    if "/" in seg or "\\" in seg:
        return False
    if any(c in seg for c in "?#%") or any(c.isspace() for c in seg):
        return False
    return all(0x20 <= ord(c) < 0x7F for c in seg)


def is_safe_storage_path(storage_path: str, user_id: str, reference_id: str) -> bool:
    if not is_safe_segment(user_id) or not is_safe_segment(reference_id):
        return False
    if not storage_path or storage_path.startswith("/"):
        return False
    if "\\" in storage_path or "//" in storage_path:
        return False
    if re.search(r"(^|/)\.\.?(/|$)", storage_path):
        return False
    prefix = f"{user_id}/{reference_id}/"
    if not storage_path.startswith(prefix):
        return False
    filename = storage_path[len(prefix):]
    if not is_safe_segment(filename) or ".." in filename:
        return False
    return bool(SAFE_FILENAME_RE.match(filename))


def strip_mime_params(raw: str) -> str:
    return (raw or "").split(";", 1)[0].strip().lower()


def is_valid_http_url(raw: str) -> bool:
    if not raw or len(raw) > 2048:
        return False
    if any(ord(c) < 0x21 or ord(c) == 0x7F for c in raw):
        return False
    try:
        parsed = urllib.parse.urlparse(raw)
    except ValueError:
        return False
    if parsed.scheme.lower() not in ("http", "https"):
        return False
    if not parsed.hostname or parsed.username is not None or parsed.password is not None:
        return False
    return True


def _derive_sibling_endpoint(base_endpoint: str, target_path: str) -> str:
    parsed = urllib.parse.urlparse(base_endpoint)
    path = parsed.path
    if path.endswith("/transcribe"):
        new_path = path[: -len("/transcribe")] + target_path
    else:
        new_path = target_path
    return urllib.parse.urlunparse(parsed._replace(path=new_path, params="", query="", fragment=""))


def clean_str_list(value: object, max_items: int = 50, max_item_len: int = 2000) -> list[str]:
    if not isinstance(value, list):
        return []
    out: list[str] = []
    for entry in value:
        if isinstance(entry, str):
            text = entry.strip()
            if text:
                out.append(text[:max_item_len])
                if len(out) >= max_items:
                    break
    return out


def build_reference_metadata_patch(existing_ref: dict, extracted: dict) -> dict:
    patch: dict[str, str] = {}
    for src_key, dest_key, is_url in (
        ("url", "canonical_url", True),
        ("title", "title", False),
        ("description", "description", False),
        ("site_name", "site_name", False),
        ("image_url", "preview_image_url", True),
    ):
        current = existing_ref.get(dest_key)
        if isinstance(current, str) and current.strip():
            continue
        candidate = extracted.get(src_key)
        if not isinstance(candidate, str):
            continue
        val = candidate.strip()
        if not val:
            continue
        if is_url and not is_valid_http_url(val):
            continue
        patch[dest_key] = val
    return patch


def is_transcribable_asset(asset: dict) -> bool:
    if asset.get("bucket") != STORAGE_BUCKET:
        return False
    mime = strip_mime_params(str(asset.get("mime_type") or ""))
    if mime.startswith("audio/") or mime.startswith("video/"):
        return True
    return asset.get("kind") == "audio_derived" and (not mime or mime == "application/octet-stream")


def select_media_asset(assets: list[dict], user_id: str, reference_id: str) -> dict | None:
    video_candidate: dict | None = None
    for asset in assets:
        if not is_transcribable_asset(asset):
            continue
        path = str(asset.get("storage_path") or "")
        if not is_safe_storage_path(path, user_id, reference_id):
            continue
        mime = strip_mime_params(str(asset.get("mime_type") or ""))
        if asset.get("kind") == "audio_derived" or mime.startswith("audio/"):
            return asset
        if video_candidate is None:
            video_candidate = asset
    return video_candidate


def select_image_asset(assets: list[dict], user_id: str, reference_id: str) -> dict | None:
    best_supported: tuple[int, dict] | None = None
    unsupported_fallback: tuple[int, dict] | None = None
    for asset in assets:
        if asset.get("bucket") != STORAGE_BUCKET:
            continue
        path = str(asset.get("storage_path") or "")
        if not is_safe_storage_path(path, user_id, reference_id):
            continue
        mime = strip_mime_params(str(asset.get("mime_type") or ""))
        kind = str(asset.get("kind") or "")
        if not mime.startswith("image/"):
            continue
        rank = IMAGE_KIND_PRIORITY.get(kind, 99)
        if mime in ALLOWED_IMAGE_MIMES:
            if best_supported is None or rank < best_supported[0]:
                best_supported = (rank, asset)
        elif unsupported_fallback is None or rank < unsupported_fallback[0]:
            unsupported_fallback = (rank, asset)
    if best_supported is not None:
        return best_supported[1]
    if unsupported_fallback is not None:
        return unsupported_fallback[1]
    return None


class NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise urllib.error.HTTPError(req.full_url, code, "redirects_disallowed", headers, fp)


def make_opener() -> urllib.request.OpenerDirector:
    return urllib.request.build_opener(NoRedirectHandler)


class SupabaseRestClient:
    def __init__(self, base_url: str, service_role_key: str, allow_loopback: bool = False):
        cleaned = base_url.rstrip("/")
        if not is_allowed_base_url(cleaned, allow_loopback=allow_loopback):
            raise ValueError("SUPABASE_URL must use https:// (or loopback http when ALLOW_LOOPBACK_SUPABASE=1)")
        if not service_role_key.strip():
            raise ValueError("SUPABASE_SERVICE_ROLE_KEY is required")
        self.base_url = cleaned
        self._key = service_role_key.strip()
        self._opener = make_opener()

    def _headers(self, extra: dict[str, str] | None = None) -> dict[str, str]:
        headers = {
            "apikey": self._key,
            "Authorization": f"Bearer {self._key}",
            "Accept": "application/json",
        }
        if extra:
            headers.update(extra)
        return headers

    def request_json(
        self,
        method: str,
        path_and_query: str,
        body: dict | list | None = None,
        extra_headers: dict[str, str] | None = None,
        timeout: float = 30.0,
    ) -> tuple[int, object]:
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = self._headers(extra_headers)
        if data is not None:
            headers.setdefault("Content-Type", "application/json")
        req = urllib.request.Request(
            f"{self.base_url}{path_and_query}",
            data=data,
            headers=headers,
            method=method,
        )
        try:
            with self._opener.open(req, timeout=timeout) as resp:
                raw = resp.read(2 * 1024 * 1024)
                if not raw:
                    return resp.status, None
                return resp.status, json.loads(raw.decode("utf-8"))
        except urllib.error.HTTPError as exc:
            return exc.code, None
        except (urllib.error.URLError, TimeoutError, ValueError, OSError):
            return 0, None

    def download_object(
        self,
        bucket: str,
        storage_path: str,
        max_bytes: int = MAX_ASSET_BYTES,
        deadline_seconds: float = DOWNLOAD_DEADLINE_SECONDS,
    ) -> tuple[bytes | None, str]:
        encoded_path = urllib.parse.quote(storage_path, safe="/")
        url = f"{self.base_url}/storage/v1/object/authenticated/{urllib.parse.quote(bucket, safe='')}/{encoded_path}"
        req = urllib.request.Request(url, headers=self._headers(), method="GET")
        deadline = time.monotonic() + deadline_seconds
        chunks: list[bytes] = []
        total = 0
        try:
            with self._opener.open(req, timeout=min(30.0, deadline_seconds)) as resp:
                if resp.status != 200:
                    return None, f"storage_http_{resp.status}"
                raw_len = (resp.headers.get("Content-Length") or "").strip()
                if raw_len and raw_len.isascii() and raw_len.isdigit() and int(raw_len) > max_bytes:
                    return None, "asset_too_large"
                while True:
                    if STOP_EVENT.is_set():
                        return None, "worker_stopping"
                    if time.monotonic() >= deadline:
                        return None, "storage_download_timeout"
                    chunk = resp.read(DOWNLOAD_CHUNK_BYTES)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > max_bytes:
                        return None, "asset_too_large"
                    chunks.append(chunk)
        except urllib.error.HTTPError as exc:
            return None, f"storage_http_{exc.code}"
        except (urllib.error.URLError, TimeoutError, OSError):
            return None, "storage_download_failed"
        if total == 0:
            return None, "asset_empty"
        return b"".join(chunks), ""


def _post_json_endpoint(
    endpoint: str,
    shared_secret: str,
    payload: dict,
    timeout: float,
    invalid_endpoint_error: str,
    request_failed_error: str,
) -> tuple[int, dict]:
    if not is_allowed_base_url(endpoint, allow_loopback=True):
        return 0, {"status": "failed", "error": invalid_endpoint_error}
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
    }
    if shared_secret:
        headers["Authorization"] = f"Bearer {shared_secret}"
    req = urllib.request.Request(
        endpoint,
        data=json.dumps(payload).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    opener = make_opener()
    try:
        with opener.open(req, timeout=timeout) as resp:
            raw = resp.read(4 * 1024 * 1024)
            parsed = json.loads(raw.decode("utf-8"))
            if not isinstance(parsed, dict):
                return resp.status, {"status": "failed", "error": "processor_invalid_json"}
            return resp.status, parsed
    except urllib.error.HTTPError as exc:
        try:
            body = exc.read(1 * 1024 * 1024)
            data = json.loads(body.decode("utf-8")) if body else {}
            if not isinstance(data, dict):
                data = {}
        except (ValueError, OSError):
            data = {}
        return exc.code, data
    except (urllib.error.URLError, TimeoutError, ValueError, OSError):
        return 0, {"status": "failed", "error": request_failed_error}


def call_process_url_endpoint(
    endpoint: str,
    shared_secret: str,
    url: str,
    timeout: float = 110.0,
) -> tuple[int, dict]:
    return _post_json_endpoint(
        endpoint,
        shared_secret,
        {"url": url},
        timeout=timeout,
        invalid_endpoint_error="invalid_process_url_endpoint",
        request_failed_error="process_url_request_failed",
    )


def call_read_image_endpoint(
    endpoint: str,
    shared_secret: str,
    image_bytes: bytes,
    mime_type: str,
    timeout: float = 170.0,
) -> tuple[int, dict]:
    return _post_json_endpoint(
        endpoint,
        shared_secret,
        {
            "image_base64": base64.b64encode(image_bytes).decode("ascii"),
            "mime": strip_mime_params(mime_type),
        },
        timeout=timeout,
        invalid_endpoint_error="invalid_read_image_endpoint",
        request_failed_error="read_image_request_failed",
    )


def call_transcribe_endpoint(
    endpoint: str,
    shared_secret: str,
    audio_bytes: bytes,
    mime_type: str,
    language: str = "auto",
    timeout: float = 260.0,
) -> tuple[int, dict]:
    return _post_json_endpoint(
        endpoint,
        shared_secret,
        {
            "audio_base64": base64.b64encode(audio_bytes).decode("ascii"),
            "mime": strip_mime_params(mime_type) or "audio/wav",
            "language": language,
        },
        timeout=timeout,
        invalid_endpoint_error="invalid_transcribe_endpoint",
        request_failed_error="transcribe_request_failed",
    )


def _q(val: str) -> str:
    return urllib.parse.quote(val, safe="")


class TranscriptionJobWorker:
    def __init__(
        self,
        db: SupabaseRestClient,
        transcribe_url: str,
        shared_secret: str,
        worker_id: str | None = None,
        stale_minutes: int = DEFAULT_STALE_MINUTES,
        candidate_window: int = DEFAULT_CANDIDATE_WINDOW,
        process_url_endpoint: str | None = None,
        read_image_endpoint: str | None = None,
    ):
        self.db = db
        self.transcribe_url = transcribe_url
        self.process_url_endpoint = process_url_endpoint or _derive_sibling_endpoint(transcribe_url, "/process-url")
        self.read_image_endpoint = read_image_endpoint or _derive_sibling_endpoint(transcribe_url, "/read-image")
        self.shared_secret = shared_secret
        self.worker_id = worker_id or f"steal-worker-{uuid.uuid4().hex[:12]}"
        self.stale_minutes = max(1, stale_minutes)
        self.candidate_window = max(1, min(100, candidate_window))

    def _update_job_guarded(
        self,
        job_id: str,
        expected_lock: str,
        fields: dict,
        locked_before: str | None = None,
    ) -> bool:
        q = (
            f"/rest/v1/processing_jobs?id=eq.{_q(job_id)}"
            f"&status=eq.running&locked_by=eq.{_q(expected_lock)}"
        )
        if locked_before:
            q += f"&locked_at=lt.{_q(locked_before)}"
        code, rows = self.db.request_json(
            "PATCH",
            q,
            body=fields,
            extra_headers={"Prefer": "return=representation"},
        )
        return code == 200 and isinstance(rows, list) and len(rows) == 1

    def _update_reference(
        self,
        reference_id: str,
        user_id: str,
        status: str,
        last_error: str | None,
        extra_fields: dict | None = None,
    ) -> bool:
        body: dict = {"status": status, "last_error": last_error}
        if extra_fields:
            body.update(extra_fields)
        q = f"/rest/v1/references?id=eq.{_q(reference_id)}&user_id=eq.{_q(user_id)}"
        code, _ = self.db.request_json(
            "PATCH",
            q,
            body=body,
            extra_headers={"Prefer": "return=minimal"},
        )
        return code in (200, 204)

    def _get_reference(self, reference_id: str, user_id: str) -> tuple[dict | None, str]:
        q = (
            "/rest/v1/references?select=id,user_id,source_url,original_url,canonical_url,title,description,site_name,preview_image_url"
            f"&id=eq.{_q(reference_id)}"
            f"&user_id=eq.{_q(user_id)}"
            "&limit=1"
        )
        code, rows = self.db.request_json("GET", q)
        if code != 200 or not isinstance(rows, list):
            return None, "reference_fetch_failed"
        if not rows or not isinstance(rows[0], dict):
            return None, "reference_not_found"
        return rows[0], ""

    def _upsert_extracted_content(self, reference_id: str, user_id: str, fields: dict) -> bool:
        payload = {"reference_id": reference_id, "user_id": user_id, **fields}
        code, _ = self.db.request_json(
            "POST",
            "/rest/v1/extracted_content?on_conflict=reference_id",
            body=payload,
            extra_headers={"Prefer": "resolution=merge-duplicates,return=minimal"},
        )
        return code in (200, 201, 204)

    def _upsert_lenses(self, reference_id: str, user_id: str, lenses: dict) -> bool:
        model = lenses.get("model")
        if not isinstance(model, str) or not model.strip():
            return False
        payload = {
            "reference_id": reference_id,
            "user_id": user_id,
            "model": model.strip()[:128],
            "brief": str(lenses.get("brief") or "").strip(),
            "steal_masterclass": clean_str_list(lenses.get("steal_masterclass")),
            "receipts": clean_str_list(lenses.get("receipts")),
            "angles": clean_str_list(lenses.get("angles")),
            "catch_items": clean_str_list(lenses.get("catch")),
        }
        code, _ = self.db.request_json(
            "POST",
            "/rest/v1/reference_lenses?on_conflict=reference_id",
            body=payload,
            extra_headers={"Prefer": "resolution=merge-duplicates,return=minimal"},
        )
        return code in (200, 201, 204)

    def _upsert_transcript(self, reference_id: str, user_id: str, result: dict) -> bool:
        payload = {
            "reference_id": reference_id,
            "user_id": user_id,
            "provider": str(result.get("provider") or "transcribe-cpp")[:64],
            "model": str(result.get("model") or "cohere-transcribe-2.0-nano")[:128],
            "language": str(result.get("language") or "")[:32],
            "text": str(result.get("text") or ""),
            "segments": result.get("segments") if isinstance(result.get("segments"), list) else [],
        }
        code, _ = self.db.request_json(
            "POST",
            "/rest/v1/transcripts?on_conflict=reference_id",
            body=payload,
            extra_headers={"Prefer": "resolution=merge-duplicates,return=minimal"},
        )
        return code in (200, 201, 204)

    def recover_stale_locks(self) -> int:
        cutoff = iso_utc(utc_now() - dt.timedelta(minutes=self.stale_minutes))
        q = (
            "/rest/v1/processing_jobs?select=id,reference_id,user_id,job_type,attempts,max_attempts,locked_by"
            f"&job_type={SUPPORTED_JOB_TYPES_FILTER}"
            "&status=eq.running"
            f"&locked_at=lt.{_q(cutoff)}"
            f"&limit={self.candidate_window}"
        )
        code, rows = self.db.request_json("GET", q)
        if code != 200 or not isinstance(rows, list):
            return 0
        recovered = 0
        for row in rows:
            if not isinstance(row, dict):
                continue
            job_id = str(row.get("id") or "")
            ref_id = str(row.get("reference_id") or "")
            user_id = str(row.get("user_id") or "")
            old_lock = str(row.get("locked_by") or "")
            attempts = int(row.get("attempts") or 0)
            max_attempts = int(row.get("max_attempts") or 3)
            if not (job_id and ref_id and user_id and old_lock):
                continue
            if attempts >= max_attempts:
                ok = self._update_job_guarded(
                    job_id,
                    old_lock,
                    {
                        "status": "failed",
                        "last_error": "stale_lock_exhausted",
                        "locked_at": None,
                        "locked_by": None,
                    },
                    locked_before=cutoff,
                )
                if ok:
                    self._update_reference(ref_id, user_id, "failed", "stale_lock_exhausted")
                    recovered += 1
            else:
                ok = self._update_job_guarded(
                    job_id,
                    old_lock,
                    {
                        "status": "pending",
                        "last_error": "stale_lock_recovered",
                        "locked_at": None,
                        "locked_by": None,
                    },
                    locked_before=cutoff,
                )
                if ok:
                    recovered += 1
        return recovered

    def _list_assets(self, reference_id: str, user_id: str) -> list[dict]:
        q = (
            "/rest/v1/reference_assets?select=id,reference_id,user_id,kind,bucket,storage_path,mime_type,size_bytes"
            f"&reference_id=eq.{_q(reference_id)}"
            f"&user_id=eq.{_q(user_id)}"
        )
        code, rows = self.db.request_json("GET", q)
        if code != 200 or not isinstance(rows, list):
            return []
        return [r for r in rows if isinstance(r, dict)]

    def _claim_job(self, job: dict) -> dict | None:
        job_id = str(job.get("id") or "")
        attempts = int(job.get("attempts") or 0)
        max_attempts = int(job.get("max_attempts") or 3)
        if attempts >= max_attempts:
            return None
        # Guard on attempts=eq.{attempts} so overlapping runners can never rewind the counter.
        q = f"/rest/v1/processing_jobs?id=eq.{_q(job_id)}&status=eq.pending&attempts=eq.{attempts}"
        code, rows = self.db.request_json(
            "PATCH",
            q,
            body={
                "status": "running",
                "locked_by": self.worker_id,
                "locked_at": iso_utc(),
                "attempts": attempts + 1,
            },
            extra_headers={"Prefer": "return=representation"},
        )
        if code == 200 and isinstance(rows, list) and len(rows) == 1:
            claimed = rows[0]
            if isinstance(claimed, dict) and claimed.get("locked_by") == self.worker_id:
                return claimed
        return None

    def _release_without_penalty(self, job_id: str, previous_attempts: int) -> bool:
        return self._update_job_guarded(
            job_id,
            self.worker_id,
            {
                "status": "pending",
                "attempts": max(0, previous_attempts),
                "locked_at": None,
                "locked_by": None,
            },
        )

    def _fail_terminal(
        self,
        job_id: str,
        ref_id: str,
        user_id: str,
        err: str,
        mark_reference_failed: bool = True,
        fallback: str = "processing_failed",
    ) -> str:
        safe_err = sanitize_error_code(err, fallback=fallback)
        updated = self._update_job_guarded(
            job_id,
            self.worker_id,
            {
                "status": "failed",
                "last_error": safe_err,
                "locked_at": None,
                "locked_by": None,
            },
        )
        if updated and mark_reference_failed:
            self._update_reference(ref_id, user_id, "failed", safe_err)
        return safe_err if updated else "lock_lost"

    def _fail_or_retry(
        self,
        job_id: str,
        ref_id: str,
        user_id: str,
        attempts: int,
        max_attempts: int,
        err: str,
        mark_reference_failed: bool = True,
        fallback: str = "transcription_failed",
    ) -> str:
        safe_err = sanitize_error_code(err, fallback=fallback)
        terminal = attempts >= max_attempts
        if terminal:
            updated = self._update_job_guarded(
                job_id,
                self.worker_id,
                {
                    "status": "failed",
                    "last_error": safe_err,
                    "locked_at": None,
                    "locked_by": None,
                },
            )
            if updated and mark_reference_failed:
                self._update_reference(ref_id, user_id, "failed", safe_err)
            return "failed" if updated else "lock_lost"
        updated = self._update_job_guarded(
            job_id,
            self.worker_id,
            {
                "status": "pending",
                "last_error": safe_err,
                "locked_at": None,
                "locked_by": None,
            },
        )
        return "requeued" if updated else "lock_lost"

    def _iter_pending_jobs(self, max_pages: int = 25):
        seen_ids: set[str] = set()
        hit_page_cap = False
        for page in range(max_pages):
            offset = page * self.candidate_window
            q = (
                "/rest/v1/processing_jobs?select=id,reference_id,user_id,job_type,status,attempts,max_attempts,created_at"
                f"&job_type={SUPPORTED_JOB_TYPES_FILTER}"
                "&status=eq.pending"
                "&order=created_at.asc"
                f"&limit={self.candidate_window}"
                f"&offset={offset}"
            )
            code, jobs = self.db.request_json("GET", q)
            if code != 200 or not isinstance(jobs, list) or not jobs:
                break
            for job in jobs:
                if isinstance(job, dict):
                    jid = str(job.get("id") or "")
                    if jid:
                        seen_ids.add(jid)
                yield job
            if len(jobs) < self.candidate_window:
                break
            if page == max_pages - 1:
                hit_page_cap = True
        if hit_page_cap:
            q = (
                "/rest/v1/processing_jobs?select=id,reference_id,user_id,job_type,status,attempts,max_attempts,created_at"
                f"&job_type={SUPPORTED_JOB_TYPES_FILTER}"
                "&status=eq.pending"
                "&order=created_at.desc"
                f"&limit={self.candidate_window}"
            )
            code, jobs = self.db.request_json("GET", q)
            if code == 200 and isinstance(jobs, list):
                for job in jobs:
                    if isinstance(job, dict) and str(job.get("id") or "") in seen_ids:
                        continue
                    yield job

    def _handle_process_link(self, job_id: str, ref_id: str, user_id: str, previous_attempts: int, attempts: int, max_attempts: int) -> str:
        ref, ref_err = self._get_reference(ref_id, user_id)
        if ref is None:
            if ref_err == "reference_not_found":
                return self._fail_terminal(job_id, ref_id, user_id, ref_err, mark_reference_failed=False)
            return self._fail_or_retry(job_id, ref_id, user_id, attempts, max_attempts, ref_err, fallback="process_url_failed")

        raw_source = str(ref.get("source_url") or "").strip()
        raw_original = str(ref.get("original_url") or "").strip()
        target_url = raw_source or raw_original
        if not target_url:
            return self._fail_terminal(job_id, ref_id, user_id, "missing_url", fallback="process_url_failed")
        if not is_valid_http_url(target_url):
            return self._fail_terminal(job_id, ref_id, user_id, "invalid_url", fallback="process_url_failed")

        http_code, res = call_process_url_endpoint(self.process_url_endpoint, self.shared_secret, target_url)
        if http_code == 503 and res.get("error") == "busy":
            if self._release_without_penalty(job_id, previous_attempts):
                self._update_reference(ref_id, user_id, "pending", None)
                return "busy"
            return "lock_lost"

        status = str(res.get("status") or "")
        err_code = str(res.get("error") or "")

        if http_code == 200 and res.get("ok") is True and status in ("completed", "partial"):
            extracted = res.get("extracted")
            if not isinstance(extracted, dict):
                return self._fail_or_retry(job_id, ref_id, user_id, attempts, max_attempts, "invalid_processor_response", fallback="process_url_failed")
            extractor = str(extracted.get("extractor") or "").strip()[:64]
            if not extractor:
                return self._fail_or_retry(job_id, ref_id, user_id, attempts, max_attempts, "invalid_processor_response", fallback="process_url_failed")
            markdown = extracted.get("markdown")
            markdown_text = markdown if isinstance(markdown, str) else ""

            if not self._update_job_guarded(job_id, self.worker_id, {"status": "running", "last_error": None}):
                return "lock_lost"

            if not self._upsert_extracted_content(
                ref_id,
                user_id,
                {"extractor": extractor, "markdown": markdown_text},
            ):
                return self._fail_or_retry(job_id, ref_id, user_id, attempts, max_attempts, "extracted_content_upsert_failed", fallback="process_url_failed")

            lenses = res.get("lenses")
            final_status = "completed"
            final_error: str | None = None

            if status == "partial":
                final_status = "partial"
                final_error = sanitize_error_code(err_code, fallback="lens_generation_failed")
            elif isinstance(lenses, dict):
                model = lenses.get("model")
                if not isinstance(model, str) or not model.strip():
                    final_status = "partial"
                    final_error = "lenses_invalid"
                else:
                    if not self._update_job_guarded(job_id, self.worker_id, {"status": "running", "last_error": None}):
                        return "lock_lost"
                    if not self._upsert_lenses(ref_id, user_id, lenses):
                        outcome = self._fail_or_retry(
                            job_id,
                            ref_id,
                            user_id,
                            attempts,
                            max_attempts,
                            "lenses_upsert_failed",
                            mark_reference_failed=False,
                            fallback="process_url_failed",
                        )
                        if outcome == "failed":
                            fresh_ref, _ = self._get_reference(ref_id, user_id)
                            meta_patch = build_reference_metadata_patch(fresh_ref, extracted) if fresh_ref is not None else {}
                            self._update_reference(ref_id, user_id, "partial", "lenses_upsert_failed", extra_fields=meta_patch)
                        return outcome
            else:
                final_status = "partial"
                final_error = "lenses_missing"

            if not self._update_job_guarded(job_id, self.worker_id, {"status": "running", "last_error": None}):
                return "lock_lost"

            fresh_ref, _ = self._get_reference(ref_id, user_id)
            meta_patch = build_reference_metadata_patch(fresh_ref, extracted) if fresh_ref is not None else {}
            if not self._update_reference(ref_id, user_id, final_status, final_error, extra_fields=meta_patch):
                return self._fail_or_retry(
                    job_id,
                    ref_id,
                    user_id,
                    attempts,
                    max_attempts,
                    "reference_update_failed",
                    mark_reference_failed=False,
                    fallback="process_url_failed",
                )
            ok = self._update_job_guarded(
                job_id,
                self.worker_id,
                {
                    "status": final_status,
                    "last_error": final_error,
                    "locked_at": None,
                    "locked_by": None,
                },
            )
            return final_status if ok else "lock_lost"

        if err_code in TERMINAL_URL_ERRORS:
            return self._fail_terminal(job_id, ref_id, user_id, err_code, fallback="process_url_failed")

        raw_err = err_code or (f"process_url_http_{http_code}" if http_code else "process_url_failed")
        return self._fail_or_retry(job_id, ref_id, user_id, attempts, max_attempts, raw_err, fallback="process_url_failed")

    def _handle_read_image(
        self,
        job_id: str,
        ref_id: str,
        user_id: str,
        asset: dict,
        previous_attempts: int,
        attempts: int,
        max_attempts: int,
    ) -> str:
        mime_type = strip_mime_params(str(asset.get("mime_type") or ""))
        if mime_type not in ALLOWED_IMAGE_MIMES:
            return self._fail_terminal(job_id, ref_id, user_id, "unsupported_image_mime", fallback="read_image_failed")

        bucket = str(asset.get("bucket") or STORAGE_BUCKET)
        storage_path = str(asset.get("storage_path") or "")
        image_bytes, dl_err = self.db.download_object(bucket, storage_path, max_bytes=MAX_IMAGE_BYTES)
        if image_bytes is None:
            if dl_err in TERMINAL_IMAGE_ERRORS:
                return self._fail_terminal(job_id, ref_id, user_id, dl_err, fallback="read_image_failed")
            return self._fail_or_retry(job_id, ref_id, user_id, attempts, max_attempts, dl_err, fallback="read_image_failed")

        http_code, res = call_read_image_endpoint(self.read_image_endpoint, self.shared_secret, image_bytes, mime_type)
        if http_code == 503 and res.get("error") == "busy":
            if self._release_without_penalty(job_id, previous_attempts):
                self._update_reference(ref_id, user_id, "pending", None)
                return "busy"
            return "lock_lost"

        err_code = str(res.get("error") or "")
        if http_code == 200 and not err_code:
            raw_text = res.get("text")
            raw_desc = res.get("description")
            ocr_text = raw_text if isinstance(raw_text, str) else ""
            image_description = raw_desc if isinstance(raw_desc, str) else ""
            image_tags = clean_str_list(res.get("tags"), max_items=32, max_item_len=64)
            if not ocr_text.strip() and not image_description.strip() and not image_tags:
                return self._fail_terminal(job_id, ref_id, user_id, "vision_reply_empty", fallback="read_image_failed")

            if not self._update_job_guarded(job_id, self.worker_id, {"status": "running", "last_error": None}):
                return "lock_lost"

            extractor = str(res.get("provider") or "opencode-vision").strip()[:64] or "opencode-vision"
            if not self._upsert_extracted_content(
                ref_id,
                user_id,
                {
                    "extractor": extractor,
                    "ocr_text": ocr_text,
                    "image_description": image_description,
                    "image_tags": image_tags,
                },
            ):
                return self._fail_or_retry(job_id, ref_id, user_id, attempts, max_attempts, "extracted_content_upsert_failed", fallback="read_image_failed")

            if not self._update_job_guarded(job_id, self.worker_id, {"status": "running", "last_error": None}):
                return "lock_lost"

            if not self._update_reference(ref_id, user_id, "completed", None):
                return self._fail_or_retry(
                    job_id,
                    ref_id,
                    user_id,
                    attempts,
                    max_attempts,
                    "reference_update_failed",
                    mark_reference_failed=False,
                    fallback="read_image_failed",
                )
            ok = self._update_job_guarded(
                job_id,
                self.worker_id,
                {
                    "status": "completed",
                    "last_error": None,
                    "locked_at": None,
                    "locked_by": None,
                },
            )
            return "completed" if ok else "lock_lost"

        if err_code in TERMINAL_IMAGE_ERRORS:
            return self._fail_terminal(job_id, ref_id, user_id, err_code, fallback="read_image_failed")

        raw_err = err_code or (f"read_image_http_{http_code}" if http_code else "read_image_failed")
        return self._fail_or_retry(job_id, ref_id, user_id, attempts, max_attempts, raw_err, fallback="read_image_failed")

    def _handle_transcribe_media(
        self,
        job_id: str,
        ref_id: str,
        user_id: str,
        asset: dict,
        previous_attempts: int,
        attempts: int,
        max_attempts: int,
    ) -> str:
        bucket = str(asset.get("bucket") or STORAGE_BUCKET)
        storage_path = str(asset.get("storage_path") or "")
        mime_type = str(asset.get("mime_type") or "audio/wav")

        media_bytes, dl_err = self.db.download_object(bucket, storage_path)
        if media_bytes is None:
            return self._fail_or_retry(job_id, ref_id, user_id, attempts, max_attempts, dl_err)

        http_code, res = call_transcribe_endpoint(
            self.transcribe_url,
            self.shared_secret,
            media_bytes,
            mime_type,
        )
        if http_code == 503 and res.get("error") == "transcribe_busy":
            if self._release_without_penalty(job_id, previous_attempts):
                self._update_reference(ref_id, user_id, "pending", None)
                return "busy"
            return "lock_lost"

        err_code = str(res.get("error") or "")
        status = str(res.get("status") or "")

        if http_code == 200 and status == "completed":
            if not self._update_job_guarded(
                job_id,
                self.worker_id,
                {"status": "running", "last_error": None},
            ):
                return "lock_lost"
            if not self._upsert_transcript(ref_id, user_id, res):
                return self._fail_or_retry(job_id, ref_id, user_id, attempts, max_attempts, "transcript_upsert_failed")
            if not self._update_reference(ref_id, user_id, "completed", None):
                return self._fail_or_retry(
                    job_id,
                    ref_id,
                    user_id,
                    attempts,
                    max_attempts,
                    "reference_update_failed",
                    mark_reference_failed=False,
                )
            ok = self._update_job_guarded(
                job_id,
                self.worker_id,
                {
                    "status": "completed",
                    "last_error": None,
                    "locked_at": None,
                    "locked_by": None,
                },
            )
            return "completed" if ok else "lock_lost"

        if err_code in TERMINAL_MEDIA_ERRORS:
            return self._fail_terminal(job_id, ref_id, user_id, err_code)

        raw_err = err_code or (f"transcribe_http_{http_code}" if http_code else "transcribe_failed")
        return self._fail_or_retry(job_id, ref_id, user_id, attempts, max_attempts, raw_err)

    def process_one(self) -> str:
        self.recover_stale_locks()
        saw_any = False

        for job in self._iter_pending_jobs():
            saw_any = True
            if STOP_EVENT.is_set():
                return "stopping"
            if not isinstance(job, dict):
                continue
            job_type = str(job.get("job_type") or "")
            ref_id = str(job.get("reference_id") or "")
            user_id = str(job.get("user_id") or "")
            if job_type not in SUPPORTED_JOB_TYPES or not (ref_id and user_id):
                continue

            asset: dict | None = None
            if job_type == "transcribe_media":
                asset = select_media_asset(self._list_assets(ref_id, user_id), user_id, ref_id)
                if asset is None:
                    continue
            elif job_type == "read_image":
                asset = select_image_asset(self._list_assets(ref_id, user_id), user_id, ref_id)
                if asset is None:
                    continue

            previous_attempts = int(job.get("attempts") or 0)
            claimed = self._claim_job(job)
            if claimed is None:
                continue

            job_id = str(claimed.get("id") or job.get("id") or "")
            attempts = int(claimed.get("attempts") or (previous_attempts + 1))
            max_attempts = int(claimed.get("max_attempts") or 3)
            self._update_reference(ref_id, user_id, "processing", None)

            if job_type == "process_link":
                return self._handle_process_link(job_id, ref_id, user_id, previous_attempts, attempts, max_attempts)
            if job_type == "read_image":
                assert asset is not None
                return self._handle_read_image(job_id, ref_id, user_id, asset, previous_attempts, attempts, max_attempts)
            assert asset is not None
            return self._handle_transcribe_media(job_id, ref_id, user_id, asset, previous_attempts, attempts, max_attempts)

        return "waiting_for_assets" if saw_any else "idle"

    def run_forever(self, poll_seconds: float = DEFAULT_POLL_SECONDS) -> int:
        continue_outcomes = (
            {"completed", "partial", "requeued", "failed", "reference_not_found"}
            | TERMINAL_URL_ERRORS
            | TERMINAL_IMAGE_ERRORS
            | TERMINAL_MEDIA_ERRORS
        )
        while not STOP_EVENT.is_set():
            try:
                outcome = self.process_one()
            except Exception:
                outcome = "error"
            if outcome in continue_outcomes:
                continue
            STOP_EVENT.wait(timeout=poll_seconds)
        return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Steal async processing_jobs queue worker")
    parser.add_argument("--once", action="store_true", help="Process at most one ready job and exit")
    parser.add_argument("--poll-seconds", type=float, default=float(os.environ.get("JOB_POLL_SECONDS", str(DEFAULT_POLL_SECONDS))))
    args = parser.parse_args(argv)

    _install_signal_handlers()

    supabase_url = os.environ.get("SUPABASE_URL", "").strip()
    service_role_key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    shared_secret = os.environ.get("PROCESSOR_SHARED_SECRET", "").strip()
    local_port = os.environ.get("LOCAL_PORT", "8787").strip()
    transcribe_url = os.environ.get("TRANSCRIBE_ENDPOINT", f"http://127.0.0.1:{local_port}/transcribe").strip()
    process_url_endpoint = os.environ.get("PROCESS_URL_ENDPOINT", "").strip() or _derive_sibling_endpoint(transcribe_url, "/process-url")
    read_image_endpoint = os.environ.get("READ_IMAGE_ENDPOINT", "").strip() or _derive_sibling_endpoint(transcribe_url, "/read-image")
    allow_loopback = os.environ.get("ALLOW_LOOPBACK_SUPABASE", "") == "1"

    if not supabase_url or not service_role_key:
        print("steal-job-worker: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required", file=sys.stderr)
        return 1
    if not shared_secret and os.environ.get("ALLOW_UNAUTH_LOCAL") != "1":
        print("steal-job-worker: PROCESSOR_SHARED_SECRET is required", file=sys.stderr)
        return 1

    try:
        db = SupabaseRestClient(supabase_url, service_role_key, allow_loopback=allow_loopback)
    except ValueError as exc:
        print(f"steal-job-worker: {exc}", file=sys.stderr)
        return 1

    worker = TranscriptionJobWorker(
        db,
        transcribe_url,
        shared_secret,
        process_url_endpoint=process_url_endpoint,
        read_image_endpoint=read_image_endpoint,
    )
    print(f"steal-job-worker started (id={worker.worker_id})", flush=True)
    if args.once:
        outcome = worker.process_one()
        print(f"steal-job-worker once outcome={outcome}", flush=True)
        return 0
    return worker.run_forever(poll_seconds=max(0.5, args.poll_seconds))


if __name__ == "__main__":
    raise SystemExit(main())
