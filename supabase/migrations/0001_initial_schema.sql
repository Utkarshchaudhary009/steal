-- Steal initial schema
-- Preserves core invariants:
-- - Original source URL/file kept separate from extracted text, transcripts, user notes, and derived lenses
-- - One canonical reference ID across web app, API, MCP, and CLI
-- - Save-before-processing with durable retryable processing_jobs queue
-- - Private-by-default Row Level Security (RLS) on every user table and Storage bucket
-- - Service-role-only processor_runtime slot for storing the active GitHub Actions tunnel URL

create extension if not exists pgcrypto;

-- 1. Canonical saved references
create table if not exists public.references (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users (id) on delete cascade,
    source_type text not null check (source_type in ('link', 'image', 'audio', 'video', 'note')),
    source_url text,
    canonical_url text,
    title text,
    description text,
    site_name text,
    preview_image_url text,
    user_note text,
    status text not null default 'pending' check (status in ('pending', 'processing', 'preview_ready', 'completed', 'partial', 'failed')),
    last_error text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    constraint references_id_user_unique unique (id, user_id),
    constraint references_source_required check (
        (source_type = 'note' and coalesce(length(trim(user_note)), 0) > 0)
        or (source_type = 'link' and coalesce(length(trim(source_url)), 0) > 0)
        or (source_type in ('image', 'audio', 'video'))
    )
);

create index if not exists references_user_created_idx
    on public.references (user_id, created_at desc);
create index if not exists references_user_status_idx
    on public.references (user_id, status);

-- 2. Private binary assets (stored in Supabase Storage, not PostgreSQL rows)
create table if not exists public.reference_assets (
    id uuid primary key default gen_random_uuid(),
    reference_id uuid not null,
    user_id uuid not null references auth.users (id) on delete cascade,
    kind text not null check (kind in ('original', 'preview_image', 'screenshot', 'audio_derived')),
    bucket text not null default 'steal-assets',
    storage_path text not null,
    mime_type text not null,
    size_bytes bigint not null check (size_bytes >= 0),
    sha256 text,
    created_at timestamptz not null default now(),
    unique (bucket, storage_path),
    foreign key (reference_id, user_id) references public.references (id, user_id) on delete cascade
);

create index if not exists reference_assets_ref_idx
    on public.reference_assets (reference_id);

-- 3. Deterministic extracted content (never overwrites original source)
create table if not exists public.extracted_content (
    reference_id uuid primary key,
    user_id uuid not null references auth.users (id) on delete cascade,
    extractor text not null,
    markdown text not null default '',
    ocr_text text not null default '',
    image_description text not null default '',
    image_tags text[] not null default '{}',
    search_tsv tsvector generated always as (
        to_tsvector('english', coalesce(markdown, '') || ' ' || coalesce(ocr_text, '') || ' ' || coalesce(image_description, ''))
    ) stored,
    extracted_at timestamptz not null default now(),
    foreign key (reference_id, user_id) references public.references (id, user_id) on delete cascade
);

create index if not exists extracted_content_fts_idx
    on public.extracted_content using gin (search_tsv);

-- 4. Timestamped transcripts (audio/video)
create table if not exists public.transcripts (
    reference_id uuid primary key,
    user_id uuid not null references auth.users (id) on delete cascade,
    provider text not null,
    model text not null,
    language text not null default '',
    text text not null default '',
    segments jsonb not null default '[]'::jsonb,
    search_tsv tsvector generated always as (
        to_tsvector('english', coalesce(text, ''))
    ) stored,
    created_at timestamptz not null default now(),
    foreign key (reference_id, user_id) references public.references (id, user_id) on delete cascade
);

create index if not exists transcripts_fts_idx
    on public.transcripts using gin (search_tsv);

-- 5. Derived Steal lenses (regenerable AI enrichment)
create table if not exists public.reference_lenses (
    reference_id uuid primary key,
    user_id uuid not null references auth.users (id) on delete cascade,
    model text not null,
    brief text not null default '',
    steal_masterclass jsonb not null default '[]'::jsonb,
    receipts jsonb not null default '[]'::jsonb,
    angles jsonb not null default '[]'::jsonb,
    catch_items jsonb not null default '[]'::jsonb,
    generated_at timestamptz not null default now(),
    foreign key (reference_id, user_id) references public.references (id, user_id) on delete cascade
);

-- 6. Durable async processing queue (source of truth across ~5h runner handoffs)
create table if not exists public.processing_jobs (
    id uuid primary key default gen_random_uuid(),
    reference_id uuid not null,
    user_id uuid not null references auth.users (id) on delete cascade,
    job_type text not null check (job_type in ('process_link', 'read_image', 'transcribe_media', 'generate_lenses')),
    status text not null default 'pending' check (status in ('pending', 'running', 'completed', 'partial', 'failed')),
    attempts integer not null default 0 check (attempts >= 0),
    max_attempts integer not null default 3 check (max_attempts > 0),
    last_error text,
    locked_at timestamptz,
    locked_by text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    foreign key (reference_id, user_id) references public.references (id, user_id) on delete cascade
);

create index if not exists processing_jobs_pending_idx
    on public.processing_jobs (status, created_at)
    where status in ('pending', 'failed');

-- 7. Active processor runtime tunnel URL slot (server/workflow service-role only)
create table if not exists public.processor_runtime (
    slot text primary key,
    tunnel_url text not null check (tunnel_url ~ '^https://[^[:space:]]+$'),
    vision_fallback text not null default 'none',
    workflow_run_id text,
    updated_at timestamptz not null default now(),
    expires_at timestamptz not null
);

revoke all on public.processor_runtime from anon, authenticated;

-- Row Level Security (private by default)
alter table public.references enable row level security;
alter table public.reference_assets enable row level security;
alter table public.extracted_content enable row level security;
alter table public.transcripts enable row level security;
alter table public.reference_lenses enable row level security;
alter table public.processing_jobs enable row level security;
alter table public.processor_runtime enable row level security;

-- Owner policies for user data (service role bypasses RLS automatically)
create policy "references_owner_all" on public.references
    for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "reference_assets_owner_all" on public.reference_assets
    for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "extracted_content_owner_all" on public.extracted_content
    for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "transcripts_owner_all" on public.transcripts
    for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "reference_lenses_owner_all" on public.reference_lenses
    for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
-- Authenticated users may read and enqueue jobs; worker locking/status transitions are service-role only.
create policy "processing_jobs_owner_select" on public.processing_jobs
    for select using (auth.uid() = user_id);
create policy "processing_jobs_owner_insert" on public.processing_jobs
    for insert with check (
        auth.uid() = user_id
        and status = 'pending'
        and attempts = 0
        and locked_at is null
        and locked_by is null
    );

-- No client/anon policies on processor_runtime: only server/workflow service-role may read or write tunnel URLs.

-- Updated-at trigger helper
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
    new.updated_at = now();
    return new;
end;
$$;

drop trigger if exists set_references_updated_at on public.references;
create trigger set_references_updated_at
    before update on public.references
    for each row execute function public.set_updated_at();

drop trigger if exists set_processing_jobs_updated_at on public.processing_jobs;
create trigger set_processing_jobs_updated_at
    before update on public.processing_jobs
    for each row execute function public.set_updated_at();

drop trigger if exists set_processor_runtime_updated_at on public.processor_runtime;
create trigger set_processor_runtime_updated_at
    before update on public.processor_runtime
    for each row execute function public.set_updated_at();

-- Private Storage bucket + per-user folder RLS (<user_id>/<reference_id>/<filename>)
insert into storage.buckets (id, name, public)
values ('steal-assets', 'steal-assets', false)
on conflict (id) do nothing;

create policy "steal_assets_owner_select" on storage.objects
    for select using (
        bucket_id = 'steal-assets'
        and auth.uid()::text = (storage.foldername(name))[1]
    );
create policy "steal_assets_owner_insert" on storage.objects
    for insert with check (
        bucket_id = 'steal-assets'
        and auth.uid()::text = (storage.foldername(name))[1]
    );
create policy "steal_assets_owner_delete" on storage.objects
    for delete using (
        bucket_id = 'steal-assets'
        and auth.uid()::text = (storage.foldername(name))[1]
    );
