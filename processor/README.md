# Steal Processor (`steal-processor`)

Blood `0.0.24` native CLI processor for Steal's async processing layer (zero external Blood dependencies).

## Verified facts (2026-12-27)

- **OpenCode image reading (`opencode 1.19.6`):** `opencode models --verbose` confirms `input.image: true` and `attachment: true` on `opencode/deepseek-v4.1-flash-free`, `opencode/hy4-flash-free`, `opencode/mimo-v2.6-flash-free` (also `audio: true`, `video: true`), and `opencode/muse-ember-1.1-free` (also `video: true`, `pdf: true`). `nemotron-3.5-super-vl-free` reports `input.image: false` in the CLI catalog.
- **OpenCode attachment wire contract:** Verified against `opencode serve` OpenAPI (`FilePartInput`): `{"type":"file","mime":"image/png","filename":"...","url":"data:image/png;base64,..."}`. Raw input images are capped at **15 MiB** so base64 data URLs stay within OpenCode's **20 MiB** decoded/wire limit.
- **OpenCode free-tier caveat (observed live):** Text `opencode run -m opencode/deepseek-v4.1-flash-free "Reply PONG"` (from an empty dir, stdin closed) returned `PONG` in ~1.8s; subsequent calls from this runner's shared IP hit `AI_APICallError: Free usage limit reached`. Keep `OPENCODE_MODEL` / `OPENCODE_VISION_MODEL` configurable so you can switch to OpenCode Go/BYOK/Kilo without code changes.
- **T3 Code local open-source STT (`pingdotgg/t3code`):** Uses `transcribe-cpp` (`v0.6.0`, prebuilt `libtranscribe.so` in `transcribe-native-0.6.0-linux-x86_64-cpu-vulkan.tar.gz`, 22.6 MB) + `@handy-computer/models` v0.5.0 GGUF Q8_0 models + `silero-vad-v6.2-gguf` (1.24 MB), SHA-256 verified, with 16 kHz mono PCM16 normalization, hysteresis VAD (`prob > 0.3`, prefill `450ms`, onset `60ms`, tail `450ms`), and pause-midpoint chunking (`5s`/`30s`/`40s`).

## What is pure Blood vs external boundary

- **Pure Blood:** CLI, SSRF URL literal/host guard (canonical + octal/hex/int/shorthand IPv4, expanded IPv6, service-endpoint loopback-or-HTTPS check), full `std.json` parsing & encoding, OpenCode `FilePartInput` + binary-safe RFC 4648 base64 encoder, UTF-8-safe clipping, XML-escaped `<untrusted_source>` framing, 5-lens parser (`brief`, `steal_masterclass`, `receipts`, `angles`, `catch`), pinned STT model catalog, native SHA-256 model verification (`std.crypto.Sha256`, `lstat` size check before reading into RAM), RIFF chunk-walking WAV PCM16 parser, RMS energy + hysteresis VAD & pause-boundary chunk planner (`stt-plan`).
- **External boundaries:**
  - Browser fetch: `blood-browser` (primary) -> `agent-browser` (fallback, per-PID `--session` + post-redirect `url_guard` check).
  - LLM & vision (primary): `OPENCODE_URL` (strict loopback `http://` or public `https://`, `--max-redirs 0`, credentials staged in a `mktemp -d` private temp curl config, never in argv). Run `opencode serve` with deny-all permissions from an empty dir.
  - Vision fallback (when OpenCode fails, times out, or hits free-tier limits): zero-token local CPU model (`llama-server` from `ggml-org/llama.cpp b13728` serving public `ggml-org/SmolVLM-500M-Instruct-GGUF` — `436.8 MB` model + `108.8 MB` `mmproj` — on `http://127.0.0.1:8081/v1/chat/completions`). No Hugging Face token or credits required.
  - HTTP bridge: [worker_server.py](worker_server.py) (stdlib-only, requires `PROCESSOR_SHARED_SECRET` bearer token on every route except `/health`, suppresses request logging).
  - Audio decode (existing regular non-16kHz-mono-PCM16 files only): `ffmpeg -protocol_whitelist file` writing into a `mktemp -d` dir cleaned up unconditionally after transcription.
  - STT inference: `STEAL_STT_CMD` (local `transcribe.cpp` shim/binary) or optional `STEAL_STT_URL` (strict loopback `http://` or public `https://`, `--max-redirs 0`, `--form-string` for non-file fields, auth header in private temp curl config, parses both integer `start_ms`/`end_ms` and OpenAI `verbose_json` float-second `start`/`end`, never invents `0` timestamps). Honest `unavailable` otherwise.
  - HTTP client calls: `curl` (no redirects on API calls; HTTPS-only redirects + `--max-time`/`--max-filesize` on model downloads into PID-scoped `.part.<pid>` cleaned up on failure).

## Commands

```bash
cd processor && blood check && blood lint && blood test && blood build -o /tmp/steal-processor
/tmp/steal-processor capabilities
/tmp/steal-processor stt-models
/tmp/steal-processor stt-download silero-vad-v6.2
/tmp/steal-processor stt-verify silero-vad-v6.2
/tmp/steal-processor stt-plan /path/to/audio-16k-mono.wav
/tmp/steal-processor read-image /path/to/image.png [--mime image/png]
/tmp/steal-processor transcribe /path/to/audio.m4a [--language en]
/tmp/steal-processor process-url https://example.com
```
