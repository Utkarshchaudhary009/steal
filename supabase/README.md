# Supabase setup

Migrations define Steal's database schema, private `steal-assets` Storage bucket, Row Level Security (RLS), FTS indexes, and the legacy service-role-only `public.processor_runtime` table:

- [0001_initial_schema.sql](migrations/0001_initial_schema.sql) — `references`, `reference_assets`, `extracted_content`, `transcripts`, `reference_lenses`, `processing_jobs`, `processor_runtime`, and private `steal-assets` bucket.
- [0002_collections_and_inline_editing.sql](migrations/0002_collections_and_inline_editing.sql) — `collections` (with per-user `Unsorted` system collection), `references.collection_id` (`ON DELETE SET NULL`), `original_url`, `why`, `source_quote`, `references.search_tsv`, `reference_assets.display_name` / `duration_sec`, `user_preferences`, `ensure_unsorted_collection()`, and RLS-enforced `search_references()` RPC.
- [0003_clerk_auth.sql](migrations/0003_clerk_auth.sql) — switches `user_id` columns from `uuid` (`auth.users`) to `text` (Clerk `user_...`), replaces `auth.uid()` RLS policies and `steal-assets` storage policies with `(select auth.jwt() ->> 'sub')`, updates `ensure_unsorted_collection()` and `search_references()`, and restricts RPC execute away from `public`/`anon`.
- [0004_auth_hardening.sql](migrations/0004_auth_hardening.sql) — scopes all 15 user/storage RLS policies `TO authenticated`, sets `steal-assets` `file_size_limit` (25 MB) and `allowed_mime_types` (excluding active markup), rejects path traversal segments, and binds `reference_assets.storage_path` to `(select auth.jwt() ->> 'sub') || '/'`.
- [0005_search_and_perf.sql](migrations/0005_search_and_perf.sql) — adds `processing_jobs(reference_id)` index, generated `reference_lenses.search_tsv` + GIN index, server-side whitespace trim + 200-char `p_query` cap, and rewrites `search_references()` to match heavy body tables (`extracted_content` incl. `image_description`, `transcripts`, `reference_lenses`) via GIN-indexed `tsvector` union with `plainto_tsquery` + prefix matching (keeping lightweight `references`/`collections` substring lookup for domains/URLs/collections/types) and empty-browse pushdown limit.
- [0006_processing_jobs_active_unique.sql](migrations/0006_processing_jobs_active_unique.sql) — marks any duplicate active (`pending`/`running`) rows per `(reference_id, job_type)` as `superseded_duplicate`, then enforces a partial unique index `processing_jobs_active_ref_type_uidx` so concurrent retry requests cannot enqueue duplicate active jobs.
- [0007_storage_rls_and_search_fallback.sql](migrations/0007_storage_rls_and_search_fallback.sql) — enables RLS on `storage.objects` when not already enabled (avoiding ownership errors on hosted Supabase where `supabase_storage_admin` owns the table with RLS already active), and expands `search_references()` metadata `like_q` fallback to include `title`, `description`, `user_note`, `why`, `source_quote`, and `original_source_quote` for stopword/punctuation queries while keeping heavy body tables FTS-only.
- [0008_index_image_tags.sql](migrations/0008_index_image_tags.sql) — adds `public.steal_join_tags(text[])`, rebuilds `extracted_content.search_tsv` and its GIN index to include `image_tags`, and updates `search_references()` snippet fallback for tag matches.

## Apply migrations

Run against your Steal Supabase project (e.g., via Supabase SQL Editor or Supabase CLI once linked):

```bash
supabase db push
```

`public.processor_runtime` remains in the schema for backward compatibility with `0001_initial_schema.sql`; the external GitHub Actions processor workflow has been removed and replaced by the in-app Next.js processing layer (`src/lib/ai/`).
