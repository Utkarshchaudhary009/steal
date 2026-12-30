# Steal — Product Requirements Document

- **Status:** Active development (MVP foundation, CLI, async processor, and MCP server shipped)
- **Version:** 2.0
- **Product:** Web app with REST API, stateless MCP server, standalone CLI, and async processing worker

> Check the repository code, migrations, and workflows for the exact source of truth. This PRD reflects what is currently shipped on `main`, what operational follow-ups remain, and what is planned next.

## 1. Product vision

Steal is a personal inspiration library for things worth keeping: websites, interfaces, posts, videos, audio, images, documents, code, and quick thoughts.

Users capture things with minimal effort. Steal preserves the source, extracts useful content and metadata, and makes the collection searchable. Later, the user—or an authorised AI agent—can retrieve a reference and use it as context or inspiration while working.

**Core promise:** Save anything. Find it later. Use it anywhere.

The library is the product. AI helps process and retrieve it; AI summaries must never replace the original source.

## 2. Primary user and jobs to be done

The primary user is a curious person who frequently encounters useful or inspiring material while browsing, watching, reading, or working, and wants to reuse it later.

Key jobs:

- Capture something immediately without deciding where it belongs.
- Preserve enough of the original source to make it useful later.
- Find an item even when the user has forgotten its exact title or URL.
- Give an AI agent controlled access to saved references while coding, researching, or creating.

## 3. Core product principles and invariants

- **Capture first, organise later:** tags, collections, and notes are optional at capture time. Items default to the per-user `Unsorted` system collection.
- **Preserve provenance:** retain the original URL (`original_url`) and uploaded files in private Storage, separate from extracted content, transcripts, user annotations, and AI-generated lenses.
- **One canonical ID:** web app, REST API, MCP server, and CLI all reference the same UUIDs.
- **Save before processing:** references are persisted and visible before background processing finishes.
- **Async, retryable processing:** jobs run asynchronously, are safe to run more than once, recover from stale locks, and avoid duplicate active jobs per `(reference_id, job_type)`.
- **Make everything retrievable:** search returns canonical links and field-level evidence tags showing why an item matched.
- **Private by default:** Clerk authentication with Supabase Third-Party Auth enforces ownership via Row Level Security (`auth.jwt() ->> 'sub'`). API keys require explicit scopes.
- **User control:** agents can read and capture links/notes or request retries; destructive delete, bulk overwrite, and collection reorganization tools are not exposed via MCP.
- **Honest processing:** unavailable content, unsupported sources, and failed extraction are represented explicitly; never fabricate transcripts, timestamps, or metadata.

## 4. Shipped capabilities

### Web app and UX (`src/app/`, `src/components/steal/`)

- **Stack:** Next.js `16.5.3` (App Router), React `19.3.1`, TypeScript `^5`, Tailwind CSS `4.3.3`, Biome `2.4.2`, `lucide-react` `^1.96.0`.
- **Library and capture UI (`/`):** quick capture supporting `link`, `note`, `image`, `file`, `audio`, and `video` items; collections (including per-user `Unsorted`), inline editing of title/note/why/URL/quote, search with filters and evidence tags, and focus-trap, contrast, and accessible copy support.
- **Reference detail view ([item-detail-view.tsx](../src/components/steal/item-detail-view.tsx)):** displays original source metadata separately from `extracted_content` (`imageDescription`, `imageTags`, `ocrText`, `markdown`, extractor name, timestamp), `transcript`, `reference_lenses`, assets, and retry controls for retryable kinds (`link`, `image`, `audio`, `video`).
- **API keys UI (`/api-keys`):** manages Clerk personal API keys and shows a one-line setup pill pointing agents to [`/SKILL.md`](../public/SKILL.md). Unauthenticated requests return an uncached `404` via [`src/proxy.ts`](../src/proxy.ts) and [`src/app/api-keys/page.tsx`](../src/app/api-keys/page.tsx).
- **Branding and metadata:** manifest, icons, Open Graph, and Twitter images under `src/app/`.

### Authentication, security, and REST API (`src/app/api/`, `src/lib/supabase/`)

- **Auth boundary:** Clerk (`@clerk/nextjs` `^7.15.3`) session tokens and user-scoped Clerk API keys (`references:read`, `references:write`, `references:delete`), plus `verifyWebhook`-verified (`@clerk/nextjs/webhooks`) Clerk `user.deleted` cleanup webhook at [`POST /api/webhooks/clerk`](../src/app/api/webhooks/clerk/route.ts).
- **API endpoints:**
  - `GET /api/health` — service health check.
  - `GET /api/bootstrap` — initial authenticated workspace payload (session-token auth).
  - `GET, POST /api/references` — list and create references (`references:read` / `references:write`).
  - `GET, PATCH, DELETE /api/references/[id]` — read, update, and delete a reference (`references:read` / `references:write` / `references:delete`).
  - `POST, DELETE /api/references/[id]/assets` — signed upload `prepare`/`complete` flow plus multipart fallback (25 MB cap, allowed MIME list) and asset deletion (`references:write` / `references:delete`).
  - `POST /api/references/[id]/retry` — enqueue a retry/reprocess job for `link`, `image`, `audio`, or `video` (`references:write`, returns `202` or `409` if already active).
  - `POST /api/references/batch` — batch delete (`references:delete`).
  - `GET, POST /api/collections` and `PATCH, DELETE /api/collections/[id]` — collection CRUD (`references:read` / `references:write` / `references:delete`; deleting a collection moves references to `Unsorted`).
  - `GET /api/search` — RLS-enforced full-text and metadata search (`references:read`).
  - `GET, PATCH /api/preferences` — user preferences (`references:read` / `references:write`).
  - `POST /api/mcp` — stateless Streamable HTTP MCP server (`GET` and `DELETE` return `405`; API keys require `references:read` or `references:write`).

### Database, storage, and search (`supabase/`)

Migrations `0001`–`0006` in [`supabase/migrations/`](../supabase/migrations/) (documented in [`supabase/README.md`](../supabase/README.md)):

- **`0001_initial_schema.sql`:** `references`, `reference_assets`, `extracted_content`, `transcripts`, `reference_lenses`, `processing_jobs`, service-role-only `processor_runtime`, and private `steal-assets` bucket.
- **`0002_collections_and_inline_editing.sql`:** `collections` (with system `Unsorted`), `references.collection_id` (`ON DELETE SET NULL`), `original_url`, `why`, `source_quote`, `references.search_tsv`, `reference_assets.display_name` / `duration_sec`, `user_preferences`, `ensure_unsorted_collection()`, and `search_references()`.
- **`0003_clerk_auth.sql`:** migrated `user_id` from `uuid` to `text` (Clerk JWT `sub`) across tables, RLS policies, storage policies, and RPCs.
- **`0004_auth_hardening.sql`:** scoped RLS policies `TO authenticated`, enforced 25 MB `file_size_limit`, restricted `allowed_mime_types` (excluding active markup), rejected path traversal segments, and bound `reference_assets.storage_path` to `<user_id>/<reference_id>/`.
- **`0005_search_and_perf.sql`:** indexed `processing_jobs(reference_id)`, added generated `reference_lenses.search_tsv` + GIN index, trimmed/capped `p_query` at 200 chars, and rewrote `search_references()` to use `plainto_tsquery` + prefix matching over GIN-indexed `tsvector` union (with lightweight substring matching for URLs/domains/collections/types) and field-level evidence tags (`Title`, `Link`, `Note`, `Why`, `Quote`, `Collection`, `Type`, `Extracted`, `Transcript`, `Lens`).
- **`0006_processing_jobs_active_unique.sql`:** marks duplicate active (`pending`/`running`) jobs per `(reference_id, job_type)` as `failed` with `last_error = 'superseded_duplicate'` and adds partial unique index `processing_jobs_active_ref_type_uidx`.

### Stateless MCP server (`src/app/api/mcp/`, `src/lib/mcp/`)

- **Transport:** Streamable HTTP JSON-RPC 2.0 at `POST /api/mcp` supporting protocol versions `2025-06-18` (default) and `2025-03-26`, `256 KiB` body cap, and browser `Origin` validation.
- **Auth:** `Authorization: Bearer <STEAL_API_KEY>` (Clerk API key) or authenticated browser session. Unauthenticated requests return `401`.
- **Tools (`references:read`):** `search_references`, `list_references`, `get_reference`, `list_collections`, `get_collection`.
- **Tools (`references:write`):** `add_reference` (`link` and `note`), `retry_reference`.
- **Safety:** destructive delete, bulk overwrite, and collection reorganization tools are intentionally omitted. Tool outputs keep `source`, `userAnnotations`, `extractedContent`, `transcript`, `referenceLenses`, and asset metadata separated.

### Standalone CLI (`cli/`)

- Blood `0.0.26` CLI (`cli/package.blood` version `0.1.0`, zero external Blood dependencies) communicating directly with the Steal API using canonical UUIDs and Clerk API keys.
- Commands include `auth status|login|logout`, `snapshot`/`diff`, `handles`, `list`, `search`, `show`, `get`, `add` (`--wait`, `--dry-run`), `edit`, `rm --yes`, `wait`, `collections`, `skills`, `completions`, `doctor`, and `batch`.
- Security controls: API keys accepted only via `STEAL_API_KEY` or stdin (`auth login`), SSRF URL guard, `--wrap-untrusted` XML-escaped framing, and secret redaction. See [`cli/README.md`](../cli/README.md).

### Async processing worker (`processor/`, `.github/workflows/steal-processor.yml`)

- Native Blood `0.0.24` binary (`processor/package.blood` version `0.2.0`, zero external Blood dependencies) behind stdlib Python HTTP bridge [`processor/worker_server.py`](../processor/worker_server.py) requiring `PROCESSOR_SHARED_SECRET` on all routes except `/health`.
- Bridge endpoints: `GET /health`, `GET /capabilities`, `POST /process-url`, `POST /read-image`, `POST /transcribe`.
- Processing backends:
  - **Links:** `blood-browser` (primary) and `agent-browser` (fallback) with per-PID session isolation and post-redirect SSRF validation.
  - **Vision / LLM:** locked-down local OpenCode server (`OPENCODE_URL`) with optional local CPU fallback (`llama-server` serving `SmolVLM-500M-Instruct-GGUF`).
  - **Audio STT:** local `transcribe-cpp` (`0.6.0`) with SHA-256-verified `silero-vad-v6.2` and `cohere-transcribe-2.0-nano` models (or optional `STEAL_STT_URL`).
- Durable queue worker [`processor/job_worker.py`](../processor/job_worker.py) claims and executes `process_link`, `read_image`, and `transcribe_media` jobs with stale-lock recovery and retry backoff for `process_link`/`read_image`.
- Hosted via a rotating 30-minute GitHub Actions workflow ([`steal-processor.yml`](../.github/workflows/steal-processor.yml)) that publishes its `cloudflared` quick-tunnel URL to `public.processor_runtime`. See [`processor/README.md`](../processor/README.md).

### CI and verification (`.github/workflows/`, `tests/`)

- **CI workflow ([`ci.yml`](../.github/workflows/ci.yml)):**
  - `web`: `npm ci`, `npm run lint` (Biome), `npm run typecheck`, `npm test`, `npm run build` on Node `24`.
  - `cli`: Blood `v0.0.26` (SHA-256 verified) `blood check`, `blood lint`, `blood test`, `blood build`.
  - `processor-tests`: Python `3.14` `py_compile` and `python3 -m unittest discover -s processor/tests -v`.
- **Automated review ([`coderabbit-autoreview.yml`](../.github/workflows/coderabbit-autoreview.yml)):** triggers on `pull_request` (`opened`, `ready_for_review`).
- **Test suites:**
  - Web/API/MCP (`node --test tests/*.test.ts`): `clerk-auth`, `core`, `extracted-and-retry`, `hardening`, `mcp`, `search-perf`.
  - Processor Python: `test_link_image_worker.py`, `test_stt_pipeline.py`.
  - Blood inline tests in `cli/` and `processor/` (`blood test`).

## 5. Operational and pending follow-ups

- **Apply migration `0006` to live Supabase:** verify whether [`0006_processing_jobs_active_unique.sql`](../supabase/migrations/0006_processing_jobs_active_unique.sql) has been applied to the production database and run `supabase db push` (or equivalent SQL Editor migration) if still pending.
- **End-to-end live verification of `process_link` and `read_image`:** validate the newly wired `job_worker.py` handlers against live Supabase, external browser binaries (`blood-browser` / `agent-browser`), and configured vision backends (including fallback behavior when OpenCode free-tier limits hit).
- **CI / processor alignment:** [`ci.yml`](../.github/workflows/ci.yml) pins Blood `v0.0.26` for the CLI while [`steal-processor.yml`](../.github/workflows/steal-processor.yml) pins Blood `v0.0.24`; `processor/` Blood `check`/`lint`/`test` currently runs in `steal-processor.yml` rather than `ci.yml`.
- **Unwired job types:** `generate_lenses` is allowed in the `processing_jobs.job_type` check constraint (`0001_initial_schema.sql`), while lens generation currently runs inline inside `process-url` via `steal_processor.opencode.generate_lenses`; `file` references can be uploaded, but `processor/job_worker.py` currently supports only `process_link`, `read_image`, and `transcribe_media`.

## 6. Planned / next

- **Semantic search (`pgvector`):** add derived, regenerable `search_chunks`/embeddings on top of PostgreSQL full-text search once an embedding provider decision is made.
- **Document (`file`) extraction & reprocessing:** extract text, headings, and page references from uploaded documents while keeping original files in Storage.
- **Background `generate_lenses` orchestration:** wire durable lens-generation jobs into `job_worker.py` as optional, regenerable enrichment.
- **Additional capture surfaces:** browser extension, mobile share sheet / native mobile app, and dedicated voice capture flows.

## 7. Design and UI exploration workflow

For new or materially changed user-facing flows, continue using UI Lab (`https://github.com/Utkarshchaudhary009/ui-lab`) for rapid disposable previews across mobile (`390px`), tablet (`768px`), and desktop (`1280px`) viewports before building production components. Keep reference screenshots and notes under [`docs/design-references/`](./design-references/README.md).

## 8. Definition of done for each task

- Scope and expected behaviour are clear and aligned with core invariants.
- Material UI changes are prototyped in UI Lab and reviewed at desktop and mobile sizes.
- Tests cover changed behaviour.
- Relevant lint, typecheck, test, and build checks pass (and skipped checks are stated plainly).
- Diff is reviewed for safety, data access boundaries, leaked secrets, and regressions.
- No secrets, private user content, or unverified claims are committed.
