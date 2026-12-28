-- Migrate Steal authentication from Supabase Auth (auth.users / UUID) to Clerk Third-Party Auth (text user_id / JWT sub).
-- Matches the live schema on rncgpetnzaoyyxkcytfh (confirmed 0 legacy rows and 0 auth.users before applying).
-- Blocks automatically if run against a database that still holds legacy UUID-owned rows.

begin;

-- 0. Refuse to silently orphan legacy Supabase Auth UUID rows without an explicit ownership transfer.
do $$
declare
    v_col_type text;
    v_legacy_rows bigint := 0;
begin
    select data_type into v_col_type
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'references'
      and column_name = 'user_id';

    if v_col_type = 'uuid' then
        select
            (select count(*) from public.collections)
            + (select count(*) from public.references)
            + (select count(*) from public.reference_assets)
            + (select count(*) from public.extracted_content)
            + (select count(*) from public.transcripts)
            + (select count(*) from public.reference_lenses)
            + (select count(*) from public.processing_jobs)
            + (select count(*) from public.user_preferences)
            + (select count(*) from storage.objects where bucket_id = 'steal-assets')
        into v_legacy_rows;

        if v_legacy_rows > 0 then
            raise exception 'Cannot apply 0003_clerk_auth.sql: % legacy Supabase Auth row(s)/object(s) exist. Map UUID user_ids to Clerk user_... IDs and migrate steal-assets paths before switching auth.', v_legacy_rows;
        end if;
    end if;
end $$;

-- 1. Drop RLS policies referencing auth.uid()
drop policy if exists "collections_owner_select" on public.collections;
drop policy if exists "collections_owner_insert" on public.collections;
drop policy if exists "collections_owner_update" on public.collections;
drop policy if exists "collections_owner_delete" on public.collections;
drop policy if exists "references_owner_all" on public.references;
drop policy if exists "reference_assets_owner_all" on public.reference_assets;
drop policy if exists "extracted_content_owner_all" on public.extracted_content;
drop policy if exists "transcripts_owner_all" on public.transcripts;
drop policy if exists "reference_lenses_owner_all" on public.reference_lenses;
drop policy if exists "processing_jobs_owner_select" on public.processing_jobs;
drop policy if exists "processing_jobs_owner_insert" on public.processing_jobs;
drop policy if exists "user_preferences_owner_all" on public.user_preferences;
drop policy if exists "steal_assets_owner_select" on storage.objects;
drop policy if exists "steal_assets_owner_insert" on storage.objects;
drop policy if exists "steal_assets_owner_delete" on storage.objects;

-- 2. Drop composite and auth.users foreign keys before changing user_id from uuid to text
alter table public.references drop constraint if exists references_collection_user_fk;
alter table public.reference_assets drop constraint if exists reference_assets_reference_user_fk;
alter table public.extracted_content drop constraint if exists extracted_content_reference_user_fk;
alter table public.transcripts drop constraint if exists transcripts_reference_user_fk;
alter table public.reference_lenses drop constraint if exists reference_lenses_reference_user_fk;
alter table public.processing_jobs drop constraint if exists processing_jobs_reference_user_fk;

do $$
declare
    rec record;
begin
    for rec in
        select conrelid::regclass as tbl, conname
        from pg_constraint
        where contype = 'f'
          and connamespace = 'public'::regnamespace
          and (
              confrelid = 'auth.users'::regclass
              or conname like '%_reference_id_user_id_fkey'
          )
    loop
        execute format('alter table %s drop constraint if exists %I', rec.tbl, rec.conname);
    end loop;
end $$;

-- 3. Convert user_id columns from uuid to text and require non-empty values
alter table public.collections alter column user_id type text using user_id::text;
alter table public.references alter column user_id type text using user_id::text;
alter table public.reference_assets alter column user_id type text using user_id::text;
alter table public.extracted_content alter column user_id type text using user_id::text;
alter table public.transcripts alter column user_id type text using user_id::text;
alter table public.reference_lenses alter column user_id type text using user_id::text;
alter table public.processing_jobs alter column user_id type text using user_id::text;
alter table public.user_preferences alter column user_id type text using user_id::text;

alter table public.collections drop constraint if exists collections_user_id_nonempty;
alter table public.collections add constraint collections_user_id_nonempty check (length(trim(user_id)) > 0);
alter table public.references drop constraint if exists references_user_id_nonempty;
alter table public.references add constraint references_user_id_nonempty check (length(trim(user_id)) > 0);
alter table public.reference_assets drop constraint if exists reference_assets_user_id_nonempty;
alter table public.reference_assets add constraint reference_assets_user_id_nonempty check (length(trim(user_id)) > 0);
alter table public.extracted_content drop constraint if exists extracted_content_user_id_nonempty;
alter table public.extracted_content add constraint extracted_content_user_id_nonempty check (length(trim(user_id)) > 0);
alter table public.transcripts drop constraint if exists transcripts_user_id_nonempty;
alter table public.transcripts add constraint transcripts_user_id_nonempty check (length(trim(user_id)) > 0);
alter table public.reference_lenses drop constraint if exists reference_lenses_user_id_nonempty;
alter table public.reference_lenses add constraint reference_lenses_user_id_nonempty check (length(trim(user_id)) > 0);
alter table public.processing_jobs drop constraint if exists processing_jobs_user_id_nonempty;
alter table public.processing_jobs add constraint processing_jobs_user_id_nonempty check (length(trim(user_id)) > 0);
alter table public.user_preferences drop constraint if exists user_preferences_user_id_nonempty;
alter table public.user_preferences add constraint user_preferences_user_id_nonempty check (length(trim(user_id)) > 0);

-- 4. Recreate tenant-safe composite foreign keys
alter table public.references
    add constraint references_collection_user_fk
    foreign key (collection_id, user_id)
    references public.collections (id, user_id)
    on delete set null (collection_id);

alter table public.reference_assets
    add constraint reference_assets_reference_user_fk
    foreign key (reference_id, user_id)
    references public.references (id, user_id)
    on delete cascade;

alter table public.extracted_content
    add constraint extracted_content_reference_user_fk
    foreign key (reference_id, user_id)
    references public.references (id, user_id)
    on delete cascade;

alter table public.transcripts
    add constraint transcripts_reference_user_fk
    foreign key (reference_id, user_id)
    references public.references (id, user_id)
    on delete cascade;

alter table public.reference_lenses
    add constraint reference_lenses_reference_user_fk
    foreign key (reference_id, user_id)
    references public.references (id, user_id)
    on delete cascade;

alter table public.processing_jobs
    add constraint processing_jobs_reference_user_fk
    foreign key (reference_id, user_id)
    references public.references (id, user_id)
    on delete cascade;

-- 5. Recreate owner RLS policies using Clerk JWT sub claim (InitPlan-wrapped)
create policy "collections_owner_select" on public.collections
    for select using ((select auth.jwt() ->> 'sub') = user_id);
create policy "collections_owner_insert" on public.collections
    for insert with check ((select auth.jwt() ->> 'sub') = user_id and is_system = false and system_key is null);
create policy "collections_owner_update" on public.collections
    for update using ((select auth.jwt() ->> 'sub') = user_id and is_system = false)
    with check ((select auth.jwt() ->> 'sub') = user_id and is_system = false);
create policy "collections_owner_delete" on public.collections
    for delete using ((select auth.jwt() ->> 'sub') = user_id and is_system = false);

create policy "references_owner_all" on public.references
    for all using ((select auth.jwt() ->> 'sub') = user_id)
    with check ((select auth.jwt() ->> 'sub') = user_id);
create policy "reference_assets_owner_all" on public.reference_assets
    for all using ((select auth.jwt() ->> 'sub') = user_id)
    with check ((select auth.jwt() ->> 'sub') = user_id);
create policy "extracted_content_owner_all" on public.extracted_content
    for all using ((select auth.jwt() ->> 'sub') = user_id)
    with check ((select auth.jwt() ->> 'sub') = user_id);
create policy "transcripts_owner_all" on public.transcripts
    for all using ((select auth.jwt() ->> 'sub') = user_id)
    with check ((select auth.jwt() ->> 'sub') = user_id);
create policy "reference_lenses_owner_all" on public.reference_lenses
    for all using ((select auth.jwt() ->> 'sub') = user_id)
    with check ((select auth.jwt() ->> 'sub') = user_id);

create policy "processing_jobs_owner_select" on public.processing_jobs
    for select using ((select auth.jwt() ->> 'sub') = user_id);
create policy "processing_jobs_owner_insert" on public.processing_jobs
    for insert with check (
        (select auth.jwt() ->> 'sub') = user_id
        and status = 'pending'
        and attempts = 0
        and locked_at is null
        and locked_by is null
    );

create policy "user_preferences_owner_all" on public.user_preferences
    for all using ((select auth.jwt() ->> 'sub') = user_id)
    with check ((select auth.jwt() ->> 'sub') = user_id);

create policy "steal_assets_owner_select" on storage.objects
    for select using (
        bucket_id = 'steal-assets'
        and (select auth.jwt() ->> 'sub') = (storage.foldername(name))[1]
    );
create policy "steal_assets_owner_insert" on storage.objects
    for insert with check (
        bucket_id = 'steal-assets'
        and (select auth.jwt() ->> 'sub') = (storage.foldername(name))[1]
    );
create policy "steal_assets_owner_delete" on storage.objects
    for delete using (
        bucket_id = 'steal-assets'
        and (select auth.jwt() ->> 'sub') = (storage.foldername(name))[1]
    );

-- 6. Update RPC helpers for Clerk JWT sub claim and restrict execute away from public/anon
create or replace function public.ensure_unsorted_collection()
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid text := nullif(trim(coalesce((select auth.jwt() ->> 'sub'), '')), '');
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

revoke all on function public.ensure_unsorted_collection() from public, anon;
grant execute on function public.ensure_unsorted_collection() to authenticated, service_role;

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
    where r.user_id = (select auth.jwt() ->> 'sub')
      and (p.kind_filter = 'all' or r.source_type = p.kind_filter)
      and (
          p_collection_id is null
          or r.collection_id = p_collection_id
          or (
              r.collection_id is null
              and exists (
                  select 1 from public.collections uc
                  where uc.id = p_collection_id
                    and uc.user_id = (select auth.jwt() ->> 'sub')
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

revoke all on function public.search_references(text, text, uuid, integer) from public, anon;
grant execute on function public.search_references(text, text, uuid, integer) to authenticated, service_role;

commit;
