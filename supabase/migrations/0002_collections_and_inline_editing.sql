-- Steal schema extension: collections, inline editing fields, preferences, and evidence-tagged search.
-- Additive and reversible: preserves 0001_initial_schema.sql rows and core invariants.
--   - Original URL/file remains separate from extracted content, transcripts, user notes, and AI lenses.
--   - original_url preserves the captured URL verbatim; user edits update source_url and can Reset to original_url.
--   - Deleting a collection moves its references to Unsorted (collection_id = null); never cascades deletes.
--   - Private-by-default Row Level Security (RLS) on every user table.

-- 1. Collections (with optional system Unsorted inbox per user)
create table if not exists public.collections (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users (id) on delete cascade,
    name text not null check (length(trim(name)) between 1 and 80),
    color_id text not null default 'stone' check (color_id in ('stone', 'yellow', 'blue', 'orange', 'lavender', 'coral', 'mint')),
    custom_hex text check (custom_hex is null or custom_hex ~ '^#[0-9A-Fa-f]{6}$'),
    icon text not null default 'Inbox' check (length(trim(icon)) between 1 and 48),
    is_system boolean not null default false,
    system_key text check (system_key is null or system_key in ('unsorted')),
    sort_order integer not null default 0,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    constraint collections_id_user_unique unique (id, user_id),
    constraint collections_system_key_requires_flag check (
        (is_system = false and system_key is null)
        or (is_system = true and system_key is not null)
    )
);

create index if not exists collections_user_sort_idx
    on public.collections (user_id, is_system desc, sort_order asc, created_at asc);

create unique index if not exists collections_user_system_key_uidx
    on public.collections (user_id, system_key)
    where system_key is not null;

-- 2. Extend public.references for collections, inline annotations, 'file' captures, and FTS
alter table public.references
    add column if not exists collection_id uuid,
    add column if not exists original_url text,
    add column if not exists why text not null default '',
    add column if not exists source_quote text,
    add column if not exists original_source_quote text;

-- Backfill original_url for any existing rows created under 0001
update public.references
set original_url = source_url
where original_url is null and source_url is not null;

-- Allow 'file' source_type alongside existing values
alter table public.references drop constraint if exists references_source_type_check;
alter table public.references add constraint references_source_type_check
    check (source_type in ('link', 'image', 'audio', 'video', 'note', 'file'));

-- Allow 'file' captures and note captures (requiring text in user_note or title)
alter table public.references drop constraint if exists references_source_required;
alter table public.references add constraint references_source_required check (
    (source_type = 'note' and coalesce(length(trim(user_note)), 0) + coalesce(length(trim(title)), 0) > 0)
    or (source_type = 'link' and coalesce(length(trim(coalesce(nullif(trim(original_url), ''), source_url))), 0) > 0)
    or (source_type in ('image', 'audio', 'video', 'file'))
);

-- Tenant-safe FK: deleting a collection sets ONLY collection_id = null (treated as Unsorted)
do $$
begin
    if not exists (
        select 1 from pg_constraint where conname = 'references_collection_user_fk'
    ) then
        alter table public.references
            add constraint references_collection_user_fk
            foreign key (collection_id, user_id)
            references public.collections (id, user_id)
            on delete set null (collection_id);
    end if;
end $$;

create index if not exists references_user_collection_created_idx
    on public.references (user_id, collection_id, created_at desc);

-- Generated full-text search vector on core reference metadata + user annotations
alter table public.references
    add column if not exists search_tsv tsvector generated always as (
        to_tsvector(
            'english',
            coalesce(title, '') || ' ' ||
            coalesce(description, '') || ' ' ||
            coalesce(site_name, '') || ' ' ||
            coalesce(source_url, '') || ' ' ||
            coalesce(original_url, '') || ' ' ||
            coalesce(user_note, '') || ' ' ||
            coalesce(why, '') || ' ' ||
            coalesce(source_quote, '')
        )
    ) stored;

create index if not exists references_fts_idx
    on public.references using gin (search_tsv);

-- 3. Extend public.reference_assets for human-editable display filename, audio duration, and generic file attachments
alter table public.reference_assets
    add column if not exists display_name text,
    add column if not exists duration_sec integer check (duration_sec is null or duration_sec >= 0);

alter table public.reference_assets drop constraint if exists reference_assets_kind_check;
alter table public.reference_assets add constraint reference_assets_kind_check
    check (kind in ('original', 'preview_image', 'screenshot', 'audio_derived', 'attachment'));

-- 4. User preferences (micro-sounds, Winkfold avatar pack)
create table if not exists public.user_preferences (
    user_id uuid primary key references auth.users (id) on delete cascade,
    sound_enabled boolean not null default false,
    avatar_pack text not null default 'blots' check (avatar_pack in ('blots', 'bauhaus', 'blocks', 'stamps', 'doodles')),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

-- 5. Row Level Security (private by default)
alter table public.collections enable row level security;
alter table public.user_preferences enable row level security;

drop policy if exists "collections_owner_all" on public.collections;
drop policy if exists "collections_owner_select" on public.collections;
drop policy if exists "collections_owner_insert" on public.collections;
drop policy if exists "collections_owner_update" on public.collections;
drop policy if exists "collections_owner_delete" on public.collections;
create policy "collections_owner_select" on public.collections
    for select using (auth.uid() = user_id);
create policy "collections_owner_insert" on public.collections
    for insert with check (auth.uid() = user_id and is_system = false and system_key is null);
create policy "collections_owner_update" on public.collections
    for update using (auth.uid() = user_id and is_system = false) with check (auth.uid() = user_id and is_system = false);
create policy "collections_owner_delete" on public.collections
    for delete using (auth.uid() = user_id and is_system = false);

drop policy if exists "user_preferences_owner_all" on public.user_preferences;
create policy "user_preferences_owner_all" on public.user_preferences
    for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- 6. Updated-at triggers
drop trigger if exists set_collections_updated_at on public.collections;
create trigger set_collections_updated_at
    before update on public.collections
    for each row execute function public.set_updated_at();

drop trigger if exists set_user_preferences_updated_at on public.user_preferences;
create trigger set_user_preferences_updated_at
    before update on public.user_preferences
    for each row execute function public.set_updated_at();

-- 7. Helper to atomically ensure a user has an 'unsorted' system collection
create or replace function public.ensure_unsorted_collection()
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid uuid := auth.uid();
    v_id uuid;
begin
    if v_uid is null then
        raise exception 'Authentication required';
    end if;

    insert into public.collections (user_id, name, color_id, icon, is_system, system_key, sort_order)
    values (v_uid, 'Unsorted', 'stone', 'Inbox', true, 'unsorted', 0)
    on conflict (user_id, system_key) where system_key is not null do nothing;

    select id into v_id
    from public.collections
    where user_id = v_uid and system_key = 'unsorted'
    limit 1;

    return v_id;
end;
$$;

-- 8. Evidence-tagged library search (security invoker enforces RLS)
create or replace function public.search_references(
    p_query text default '',
    p_kind text default 'all',
    p_collection_id uuid default null,
    p_limit integer default 50
)
returns table (
    reference_id uuid,
    evidence text[],
    snippet text,
    rank real
)
language sql
stable
security invoker
set search_path = ''
as $$
    with params as (
        select
            nullif(trim(coalesce(p_query, '')), '') as q,
            case
                when trim(coalesce(p_query, '')) = '' then null::text
                else '%' || replace(replace(replace(trim(p_query), '\', '\\'), '%', '\%'), '_', '\_') || '%'
            end as like_q,
            case
                when trim(coalesce(p_query, '')) = '' then null::tsquery
                else websearch_to_tsquery('english', trim(p_query))
            end as tsq,
            lower(coalesce(nullif(trim(p_kind), ''), 'all')) as kind_filter,
            greatest(1, least(coalesce(p_limit, 50), 100)) as lim
    )
    select
        r.id as reference_id,
        case
            when p.like_q is null then '{}'::text[]
            else array_remove(array[
                case when coalesce(r.title, '') ilike p.like_q escape '\' or coalesce(r.description, '') ilike p.like_q escape '\' then 'Title' end,
                case when coalesce(r.site_name, '') ilike p.like_q escape '\' or coalesce(r.source_url, '') ilike p.like_q escape '\' or coalesce(r.original_url, '') ilike p.like_q escape '\' then 'Link' end,
                case when coalesce(r.user_note, '') ilike p.like_q escape '\' then 'Note' end,
                case when coalesce(r.why, '') ilike p.like_q escape '\' then 'Why' end,
                case when coalesce(r.source_quote, '') ilike p.like_q escape '\' or coalesce(r.original_source_quote, '') ilike p.like_q escape '\' then 'Quote' end,
                case when coalesce(c.name, 'Unsorted') ilike p.like_q escape '\' then 'Collection' end,
                case when r.source_type ilike p.like_q escape '\' then 'Type' end,
                case when ec.reference_id is not null and ((p.tsq is not null and ec.search_tsv @@ p.tsq) or ec.markdown ilike p.like_q escape '\' or ec.ocr_text ilike p.like_q escape '\' or ec.image_description ilike p.like_q escape '\') then 'Extracted' end,
                case when tr.reference_id is not null and ((p.tsq is not null and tr.search_tsv @@ p.tsq) or tr.text ilike p.like_q escape '\') then 'Transcript' end,
                case when rl.reference_id is not null and (
                    rl.brief ilike p.like_q escape '\'
                    or rl.steal_masterclass::text ilike p.like_q escape '\'
                    or rl.receipts::text ilike p.like_q escape '\'
                    or rl.angles::text ilike p.like_q escape '\'
                    or rl.catch_items::text ilike p.like_q escape '\'
                ) then 'Lens' end
            ], null)
        end as evidence,
        case
            when p.like_q is null then nullif(r.user_note, '')
            when coalesce(r.user_note, '') ilike p.like_q escape '\' then r.user_note
            when coalesce(r.why, '') ilike p.like_q escape '\' then r.why
            when coalesce(r.source_quote, '') ilike p.like_q escape '\' then r.source_quote
            when coalesce(tr.text, '') ilike p.like_q escape '\' then left(tr.text, 220)
            when coalesce(ec.markdown, '') ilike p.like_q escape '\' then left(ec.markdown, 220)
            when coalesce(rl.brief, '') ilike p.like_q escape '\' then rl.brief
            else nullif(r.user_note, '')
        end as snippet,
        case
            when p.tsq is null then 0::real
            else (
                coalesce(ts_rank_cd(r.search_tsv, p.tsq), 0) * 1.5
                + coalesce(ts_rank_cd(ec.search_tsv, p.tsq), 0)
                + coalesce(ts_rank_cd(tr.search_tsv, p.tsq), 0)
            )::real
        end as rank
    from public.references r
    cross join params p
    left join public.collections c on c.id = r.collection_id and c.user_id = r.user_id
    left join public.extracted_content ec on ec.reference_id = r.id and ec.user_id = r.user_id
    left join public.transcripts tr on tr.reference_id = r.id and tr.user_id = r.user_id
    left join public.reference_lenses rl on rl.reference_id = r.id and rl.user_id = r.user_id
    where r.user_id = auth.uid()
      and (p.kind_filter = 'all' or r.source_type = p.kind_filter)
      and (
          p_collection_id is null
          or r.collection_id = p_collection_id
          or (
              r.collection_id is null
              and exists (
                  select 1 from public.collections uc
                  where uc.id = p_collection_id
                    and uc.user_id = auth.uid()
                    and uc.system_key = 'unsorted'
              )
          )
      )
      and (
          p.like_q is null
          or (p.tsq is not null and (r.search_tsv @@ p.tsq or coalesce(ec.search_tsv, ''::tsvector) @@ p.tsq or coalesce(tr.search_tsv, ''::tsvector) @@ p.tsq))
          or coalesce(r.title, '') ilike p.like_q escape '\'
          or coalesce(r.site_name, '') ilike p.like_q escape '\'
          or coalesce(r.source_url, '') ilike p.like_q escape '\'
          or coalesce(r.original_url, '') ilike p.like_q escape '\'
          or coalesce(r.user_note, '') ilike p.like_q escape '\'
          or coalesce(r.why, '') ilike p.like_q escape '\'
          or coalesce(r.source_quote, '') ilike p.like_q escape '\'
          or coalesce(c.name, 'Unsorted') ilike p.like_q escape '\'
          or r.source_type ilike p.like_q escape '\'
          or coalesce(ec.markdown, '') ilike p.like_q escape '\'
          or coalesce(ec.ocr_text, '') ilike p.like_q escape '\'
          or coalesce(tr.text, '') ilike p.like_q escape '\'
          or coalesce(rl.brief, '') ilike p.like_q escape '\'
          or coalesce(rl.steal_masterclass::text, '') ilike p.like_q escape '\'
          or coalesce(rl.receipts::text, '') ilike p.like_q escape '\'
          or coalesce(rl.angles::text, '') ilike p.like_q escape '\'
          or coalesce(rl.catch_items::text, '') ilike p.like_q escape '\'
      )
    order by rank desc, r.created_at desc
    limit (select lim from params);
$$;

-- Down-migration reference (manual rollback notes; do not auto-run):
-- drop function if exists public.search_references(text, text, uuid, integer);
-- drop function if exists public.ensure_unsorted_collection();
-- drop table if exists public.user_preferences;
-- alter table public.references drop constraint if exists references_collection_user_fk;
-- alter table public.references drop column if exists search_tsv, drop column if exists source_quote, drop column if exists why, drop column if exists original_url, drop column if exists collection_id;
-- alter table public.reference_assets drop column if exists duration_sec, drop column if exists display_name;
-- drop table if exists public.collections;
