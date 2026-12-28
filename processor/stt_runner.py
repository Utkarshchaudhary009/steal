#!/usr/bin/env python3
"""Local transcribe.cpp + Silero VAD runner shim for steal-processor.

Invoked via:
  STEAL_STT_CMD --model <model.gguf> --audio <16k-mono-pcm16.wav> [--language <code>]

Guarantees:
- Pure JSON on stdout (native backend logs are suppressed / redirected away from fd 1).
- Configurable peak-frame RMS silence pre-gate (defaults to -66 dBFS to preserve quiet speech).
- Silero VAD v6.2 speech gating with overlapping range merge (zero silence hallucinations).
- Auto mode (language=None) when --language is omitted or "auto".
- Never invents (0, 0) timestamps when a backend omits them.
- Never logs audio bytes, transcripts, or secrets.
- Requires numpy<3 and transcribe-cpp==0.6.0 in production (isolated runner venv).
"""

from __future__ import annotations

import argparse
import array
import contextlib
import json
import math
import os
import struct
import sys

SAMPLE_RATE = 16000
FRAME_SAMPLES = 512
MAX_CHUNK_SAMPLES = 30 * SAMPLE_RATE
MAX_WAV_DATA_BYTES = 200 * 1024 * 1024
DEFAULT_SILENCE_PEAK_RMS_THRESHOLD = 0.0005  # ~ -66 dBFS per 32 ms frame
SILENCE_PEAK_RMS_THRESHOLD = DEFAULT_SILENCE_PEAK_RMS_THRESHOLD
DEFAULT_VAD_FILENAME = "silero-vad-v6.2-F32.gguf"


def resolve_silence_threshold(raw: str | None = None) -> float:
    val = (raw if raw is not None else os.environ.get("STEAL_STT_SILENCE_THRESHOLD", "")).strip()
    if val:
        try:
            parsed = float(val)
            if math.isfinite(parsed) and 0.0 <= parsed <= 1.0:
                return parsed
        except ValueError:
            pass
    return DEFAULT_SILENCE_PEAK_RMS_THRESHOLD


def resolve_threads(raw: str | None = None, cpu_count: int | None = None) -> int:
    cpus = max(1, cpu_count if cpu_count is not None else (os.cpu_count() or 1))
    val = (raw if raw is not None else os.environ.get("STEAL_STT_THREADS", "")).strip()
    if val:
        try:
            parsed = int(val)
            return max(1, min(parsed, cpus))
        except ValueError:
            pass
    return max(1, min(4, cpus))


def read_wav_pcm16(path: str, max_data_bytes: int = MAX_WAV_DATA_BYTES) -> tuple[bytes, int]:
    """Read raw 16 kHz mono PCM16 frames from a RIFF/WAVE file, skipping JUNK/LIST/INFO chunks."""
    with open(path, "rb") as f:
        header = f.read(12)
        if len(header) < 12 or header[:4] != b"RIFF" or header[8:12] != b"WAVE":
            raise ValueError("invalid_wav_header")
        fmt_ok = False
        while True:
            chunk_hdr = f.read(8)
            if len(chunk_hdr) < 8:
                break
            chunk_id = chunk_hdr[:4]
            chunk_size = struct.unpack("<I", chunk_hdr[4:8])[0]
            if chunk_id == b"fmt ":
                if chunk_size < 16:
                    raise ValueError("invalid_wav_fmt")
                fmt_body = f.read(chunk_size)
                if len(fmt_body) < 16:
                    raise ValueError("invalid_wav_fmt")
                audio_fmt, channels, rate, _byte_rate, _align, bits = struct.unpack("<HHIIHH", fmt_body[:16])
                if audio_fmt != 1 or channels != 1 or rate != SAMPLE_RATE or bits != 16:
                    raise ValueError("unsupported_wav_format")
                fmt_ok = True
                if chunk_size % 2 == 1:
                    f.seek(1, os.SEEK_CUR)
            elif chunk_id == b"data":
                if not fmt_ok:
                    raise ValueError("wav_data_before_fmt")
                if chunk_size == 0:
                    return b"", SAMPLE_RATE
                if chunk_size > max_data_bytes or (chunk_size % 2) != 0:
                    raise ValueError("wav_data_invalid_size")
                data = f.read(chunk_size)
                if len(data) != chunk_size:
                    raise ValueError("wav_data_truncated")
                return data, SAMPLE_RATE
            else:
                skip = chunk_size + (chunk_size % 2)
                f.seek(skip, os.SEEK_CUR)
    raise ValueError("wav_missing_data_chunk")


def peak_frame_rms_from_pcm16(pcm16_bytes: bytes, frame_samples: int = FRAME_SAMPLES) -> float:
    """Compute maximum RMS across 32 ms frames in bounded windows to avoid RAM spikes on long files."""
    total_samples = len(pcm16_bytes) // 2
    if total_samples == 0:
        return 0.0
    try:
        import numpy as np

        samples = np.frombuffer(pcm16_bytes, dtype=np.int16)
        step = max(1, frame_samples)
        # Process ~10 s per window (312 frames -> < 640 KiB float32 temp).
        window_samples = max(step, (160000 // step) * step)
        max_rms = 0.0
        for offset in range(0, len(samples), window_samples):
            chunk = samples[offset : offset + window_samples]
            usable = (len(chunk) // step) * step
            if usable > 0:
                frames = chunk[:usable].reshape(-1, step).astype(np.float32)
                frames *= frames
                win_max = float(np.sqrt(np.max(np.mean(frames, axis=1)))) / 32768.0
                if win_max > max_rms:
                    max_rms = win_max
            if usable < len(chunk):
                tail = chunk[usable:].astype(np.float32)
                tail *= tail
                tail_rms = float(np.sqrt(np.mean(tail))) / 32768.0
                if tail_rms > max_rms:
                    max_rms = tail_rms
        return max_rms
    except ImportError:
        # Pure-Python fallback (numpy<3 is required in production). Use C-backed array.array
        # min/max as a fast bound so quiet/silent frames skip the per-sample RMS sum.
        samples_arr = array.array("h")
        samples_arr.frombytes(pcm16_bytes[: total_samples * 2])
        if sys.byteorder != "little":
            samples_arr.byteswap()
        step = max(1, frame_samples)
        max_rms = 0.0
        for start in range(0, total_samples, step):
            frame = samples_arr[start : start + step]
            peak_abs = max(abs(max(frame)), abs(min(frame)))
            if peak_abs == 0 or (peak_abs / 32768.0) <= max_rms:
                continue
            sum_sq = sum(v * v for v in frame)
            rms = math.sqrt(sum_sq / len(frame)) / 32768.0
            if rms > max_rms:
                max_rms = rms
        return max_rms


def pcm16_to_f32_inplace(pcm16_bytes: bytes):
    """Convert PCM16 LE bytes into a normalized float32 numpy array with in-place scaling."""
    import numpy as np

    arr = np.frombuffer(pcm16_bytes, dtype=np.int16).astype(np.float32, copy=True)
    arr *= (1.0 / 32768.0)
    return arr


def merge_sample_ranges(
    ranges: list[tuple[int, int]],
    total_samples: int,
    pad_samples: int = 0,
    max_chunk_samples: int | None = MAX_CHUNK_SAMPLES,
) -> list[tuple[int, int]]:
    """Clamp, optionally pad, sort, and merge overlapping/adjacent ranges without exceeding max_chunk_samples."""
    if total_samples <= 0 or not ranges:
        return []
    normalized: list[tuple[int, int]] = []
    for raw_start, raw_end in ranges:
        s = max(0, int(raw_start) - pad_samples)
        e = min(total_samples, int(raw_end) + pad_samples)
        if e > s:
            normalized.append((s, e))
    if not normalized:
        return []
    normalized.sort(key=lambda item: (item[0], item[1]))
    merged: list[tuple[int, int]] = [normalized[0]]
    for s, e in normalized[1:]:
        prev_s, prev_e = merged[-1]
        if s <= prev_e and (max_chunk_samples is None or (max(prev_e, e) - prev_s) <= max_chunk_samples):
            merged[-1] = (prev_s, max(prev_e, e))
        else:
            merged.append((s, e))
    # Split any single range that still exceeds max_chunk_samples so decoder latency/memory stays bounded.
    if max_chunk_samples is None or max_chunk_samples <= 0:
        return merged
    bounded: list[tuple[int, int]] = []
    for s, e in merged:
        cur = s
        while (e - cur) > max_chunk_samples:
            bounded.append((cur, cur + max_chunk_samples))
            cur += max_chunk_samples
        if e > cur:
            bounded.append((cur, e))
    return bounded


def clamp_segment(text: str, t0_ms: int | None, t1_ms: int | None, offset_ms: int, duration_ms: int, timestamp_kind: str) -> dict | None:
    """Return a validated segment dict or None if backend did not provide real timestamps."""
    cleaned = (text or "").strip()
    if not cleaned:
        return None
    if timestamp_kind == "none":
        return None
    if t0_ms is None or t1_ms is None:
        return None
    start = int(t0_ms) + offset_ms
    end = int(t1_ms) + offset_ms
    if end <= start:
        return None
    start = max(0, min(duration_ms, start))
    end = max(0, min(duration_ms, end))
    if end <= start:
        return None
    return {"start_ms": start, "end_ms": end, "text": cleaned}


def find_vad_path(model_path: str) -> str | None:
    explicit = os.environ.get("STEAL_STT_VAD_PATH", "").strip()
    if explicit and os.path.isfile(explicit):
        return explicit
    model_dir = os.environ.get("STEAL_STT_MODEL_DIR", "").strip()
    if model_dir:
        candidate = os.path.join(model_dir, DEFAULT_VAD_FILENAME)
        if os.path.isfile(candidate):
            return candidate
    sibling = os.path.join(os.path.dirname(os.path.abspath(model_path)), DEFAULT_VAD_FILENAME)
    if os.path.isfile(sibling):
        return sibling
    return None


@contextlib.contextmanager
def suppress_stdout_fd():
    """Redirect OS-level fd 1 to /dev/null while native libraries run so stdout stays pure JSON."""
    sys.stdout.flush()
    devnull_fd = os.open(os.devnull, os.O_WRONLY)
    saved_fd = os.dup(1)
    try:
        os.dup2(devnull_fd, 1)
        yield
    finally:
        sys.stdout.flush()
        os.dup2(saved_fd, 1)
        os.close(saved_fd)
        os.close(devnull_fd)


def emit_json(payload: dict, exit_code: int = 0) -> int:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()
    return exit_code


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Steal local transcribe.cpp runner")
    parser.add_argument("--model", required=True, help="Path to pinned GGUF model file")
    parser.add_argument("--audio", required=True, help="Path to 16 kHz mono PCM16 WAV file")
    parser.add_argument("--language", default="", help="Optional language code (auto when empty)")
    args = parser.parse_args(argv)

    if not os.path.isfile(args.model):
        return emit_json({"text": "", "language": "", "segments": [], "error": "model_not_found"}, 1)
    if not os.path.isfile(args.audio):
        return emit_json({"text": "", "language": "", "segments": [], "error": "audio_not_found"}, 1)

    try:
        pcm16_bytes, _rate = read_wav_pcm16(args.audio)
    except (OSError, ValueError):
        return emit_json({"text": "", "language": "", "segments": [], "error": "invalid_wav"}, 1)

    total_samples = len(pcm16_bytes) // 2
    if total_samples == 0:
        return emit_json({"text": "", "language": "", "segments": [], "error": "no_speech_detected"}, 0)

    peak_rms = peak_frame_rms_from_pcm16(pcm16_bytes)
    silence_threshold = resolve_silence_threshold()
    if peak_rms == 0.0 or peak_rms < silence_threshold:
        return emit_json({"text": "", "language": "", "segments": [], "error": "no_speech_detected"}, 0)

    duration_ms = int(round((total_samples * 1000.0) / SAMPLE_RATE))
    lang_arg = args.language.strip()
    language: str | None = None if (not lang_arg or lang_arg == "auto") else lang_arg
    n_threads = resolve_threads()

    early_result: tuple[dict, int] | None = None
    text_parts: list[str] = []
    segments_out: list[dict] = []
    detected_lang = ""

    with suppress_stdout_fd():
        try:
            import transcribe_cpp

            transcribe_cpp.set_log_callback(lambda *_a: None)
        except Exception:
            early_result = ({"text": "", "language": "", "segments": [], "error": "transcribe_cpp_unavailable"}, 1)

        if early_result is None:
            pcm = pcm16_to_f32_inplace(pcm16_bytes)
            # Release raw PCM16 buffer immediately to avoid holding both 16-bit and float32 copies.
            del pcm16_bytes

            ranges: list[tuple[int, int]] = [(0, total_samples)]
            vad_path = find_vad_path(args.model)
            if vad_path:
                with transcribe_cpp.Model(vad_path, backend="cpu") as vad_model:
                    with vad_model.vad_session(n_threads=n_threads) as vad:
                        vad_res = vad.run(
                            pcm,
                            threshold=0.35,
                            neg_threshold=0.25,
                            min_speech_ms=250,
                            min_silence_ms=150,
                            speech_pad_ms=250,
                            max_speech_ms=30000,
                        )
                raw_ranges = [(int(s.start_sample), int(s.end_sample)) for s in (vad_res.segments or [])]
                ranges = merge_sample_ranges(raw_ranges, total_samples, max_chunk_samples=MAX_CHUNK_SAMPLES)
                if not ranges:
                    early_result = ({"text": "", "language": "", "segments": [], "error": "no_speech_detected"}, 0)

        if early_result is None:
            with transcribe_cpp.Model(args.model, backend="cpu") as model:
                with model.session(n_threads=n_threads) as session:
                    for start_sample, end_sample in ranges:
                        chunk = pcm[start_sample:end_sample]
                        if len(chunk) < 1600:  # < 100 ms
                            continue
                        offset_ms = int(round((start_sample * 1000.0) / SAMPLE_RATE))
                        res = session.run(chunk, language=language, timestamps="auto")
                        chunk_text = (res.text or "").strip()
                        if not chunk_text:
                            continue
                        text_parts.append(chunk_text)
                        if not detected_lang and getattr(res, "language", ""):
                            detected_lang = str(res.language).strip()
                        ts_kind = str(getattr(res, "timestamp_kind", "none") or "none")
                        raw_segs = getattr(res, "segments", None) or []
                        chunk_segs_added = 0
                        for seg in raw_segs:
                            clamped = clamp_segment(
                                getattr(seg, "text", ""),
                                getattr(seg, "t0_ms", None),
                                getattr(seg, "t1_ms", None),
                                offset_ms,
                                duration_ms,
                                ts_kind,
                            )
                            if clamped is not None:
                                segments_out.append(clamped)
                                chunk_segs_added += 1
                        # If backend returned word timestamps without segment wrappers, derive one
                        # real span from the actual first/last word timestamps.
                        if chunk_segs_added == 0 and ts_kind != "none":
                            raw_words = getattr(res, "words", None) or []
                            if raw_words:
                                clamped = clamp_segment(
                                    chunk_text,
                                    getattr(raw_words[0], "t0_ms", None),
                                    getattr(raw_words[-1], "t1_ms", None),
                                    offset_ms,
                                    duration_ms,
                                    ts_kind,
                                )
                                if clamped is not None:
                                    segments_out.append(clamped)

    if early_result is not None:
        return emit_json(early_result[0], early_result[1])

    full_text = " ".join(text_parts).strip()
    if not full_text and not segments_out:
        return emit_json({"text": "", "language": "", "segments": [], "error": "no_speech_detected"}, 0)

    return emit_json(
        {
            "text": full_text,
            "language": detected_lang or (language or ""),
            "segments": segments_out,
        },
        0,
    )


if __name__ == "__main__":
    raise SystemExit(main())
