-- Index extracted_content.image_tags inside extracted_content.search_tsv so
-- AI-extracted image tags contribute to search without cluttering the detail UI.

begin;

-- Immutable helper because pg_catalog.array_to_string() is marked STABLE in
-- PostgreSQL; joining text[] with a literal space separator is deterministic.
create or replace function public.steal_join_tags(p_tags text[])
returns text
language sql
immutable
parallel safe
set search_path = ''
as $$
    select coalesce(pg_catalog.array_to_string(p_tags, ' '), '');
$$;

revoke all on function public.steal_join_tags(text[]) from public, anon;
grant execute on function public.steal_join_tags(text[]) to authenticated, service_role;

drop index if exists public.extracted_content_fts_idx;

alter table public.extracted_content
    drop column if exists search_tsv;

alter table public.extracted_content
    add column search_tsv tsvector generated always as (
        to_tsvector(
            'english',
            coalesce(markdown, '')
            || ' ' || coalesce(ocr_text, '')
            || ' ' || coalesce(image_description, '')
            || ' ' || public.steal_join_tags(image_tags)
        )
    ) stored;

create index if not exists extracted_content_fts_idx
    on public.extracted_content using gin (search_tsv);

-- Keep search_references() snippet fallback honest when a query matches image_tags
-- directly (still preferring user fields, transcript, image_description, ocr_text).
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
    with raw_params as (
        select
            nullif(trim(coalesce((select auth.jwt() ->> 'sub'), '')), '') as uid,
            nullif(
                regexp_replace(
                    left(
                        regexp_replace(coalesce(p_query, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g'),
                        200
                    ),
                    '[[:space:]]+$',
                    '',
                    'g'
                ),
                ''
            ) as q,
            lower(coalesce(nullif(regexp_replace(coalesce(p_kind, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g'), ''), 'all')) as kind_filter,
            greatest(1, least(coalesce(p_limit, 50), 100)) as lim
    ),
    parsed_query as (
        select
            rp.*,
            case
                when rp.q is null then null::text
                else '%' || replace(replace(replace(rp.q, '\', '\\'), '%', '\%'), '_', '\_') || '%'
            end as like_q,
            case
                when rp.q is null then null::tsquery
                else plainto_tsquery('english', rp.q)
            end as base_tsq,
            case
                when rp.q is null then null::text
                else (
                    select string_agg(
                        case when length(tok) >= 2 then tok || ':*' else tok end,
                        ' & '
                    )
                    from unnest(
                        regexp_split_to_array(
                            trim(regexp_replace(lower(rp.q), '[^[:alnum:]]+', ' ', 'g')),
                            '\s+'
                        )
                    ) as tok
                    where length(tok) >= 1
                )
            end as prefix_expr
        from raw_params rp
    ),
    params as (
        select
            pq.uid,
            pq.q,
            pq.like_q,
            pq.kind_filter,
            pq.lim,
            case
                when pq.q is null then null::tsquery
                when pq.prefix_expr is not null and numnode(to_tsquery('simple', pq.prefix_expr)) > 0 then
                    case
                        when pq.base_tsq is not null and numnode(pq.base_tsq) > 0
                            then pq.base_tsq || to_tsquery('english', pq.prefix_expr)
                        else to_tsquery('english', pq.prefix_expr)
                    end
                when pq.base_tsq is not null and numnode(pq.base_tsq) > 0 then pq.base_tsq
                else null::tsquery
            end as raw_tsq
        from parsed_query pq
    ),
    final_params as (
        select
            p.uid,
            p.q,
            p.like_q,
            p.kind_filter,
            p.lim,
            case
                when p.raw_tsq is not null and numnode(p.raw_tsq) > 0 then p.raw_tsq
                else null::tsquery
            end as tsq
        from params p
    ),
    browse_ids as (
        select r.id as reference_id
        from public.references r
        cross join final_params p
        where p.uid is not null
          and p.q is null
          and r.user_id = p.uid
          and (p.kind_filter = 'all' or r.source_type = p.kind_filter)
          and (
              p_collection_id is null
              or r.collection_id = p_collection_id
              or (
                  r.collection_id is null
                  and exists (
                      select 1 from public.collections uc
                      where uc.id = p_collection_id
                        and uc.user_id = p.uid
                        and uc.system_key = 'unsorted'
                  )
              )
          )
        order by r.created_at desc
        limit (select lim from final_params)
    ),
    search_ids as (
        select r.id as reference_id
        from public.references r
        cross join final_params p
        where p.uid is not null
          and p.q is not null
          and p.tsq is not null
          and r.user_id = p.uid
          and r.search_tsv @@ p.tsq
        union
        select ec.reference_id
        from public.extracted_content ec
        cross join final_params p
        where p.uid is not null
          and p.q is not null
          and p.tsq is not null
          and ec.user_id = p.uid
          and ec.search_tsv @@ p.tsq
        union
        select tr.reference_id
        from public.transcripts tr
        cross join final_params p
        where p.uid is not null
          and p.q is not null
          and p.tsq is not null
          and tr.user_id = p.uid
          and tr.search_tsv @@ p.tsq
        union
        select rl.reference_id
        from public.reference_lenses rl
        cross join final_params p
        where p.uid is not null
          and p.q is not null
          and p.tsq is not null
          and rl.user_id = p.uid
          and rl.search_tsv @@ p.tsq
        union
        select r.id as reference_id
        from public.references r
        cross join final_params p
        left join public.collections c on c.id = r.collection_id and c.user_id = r.user_id
        where p.uid is not null
          and p.q is not null
          and p.like_q is not null
          and r.user_id = p.uid
          and (
              coalesce(r.title, '') ilike p.like_q escape '\'
              or coalesce(r.description, '') ilike p.like_q escape '\'
              or coalesce(r.site_name, '') ilike p.like_q escape '\'
              or coalesce(r.source_url, '') ilike p.like_q escape '\'
              or coalesce(r.original_url, '') ilike p.like_q escape '\'
              or coalesce(r.user_note, '') ilike p.like_q escape '\'
              or coalesce(r.why, '') ilike p.like_q escape '\'
              or coalesce(r.source_quote, '') ilike p.like_q escape '\'
              or coalesce(r.original_source_quote, '') ilike p.like_q escape '\'
              or coalesce(c.name, 'Unsorted') ilike p.like_q escape '\'
              or r.source_type ilike p.like_q escape '\'
          )
    ),
    candidate_ids as (
        select reference_id from browse_ids
        union all
        select reference_id from search_ids
    )
    select
        r.id as reference_id,
        case
            when p.like_q is null then '{}'::text[]
            else array_remove(array[
                case when coalesce(r.title, '') ilike p.like_q escape '\' or coalesce(r.description, '') ilike p.like_q escape '\'
                    or (p.tsq is not null and to_tsvector('english', coalesce(r.title, '') || ' ' || coalesce(r.description, '')) @@ p.tsq)
                    then 'Title' end,
                case when coalesce(r.site_name, '') ilike p.like_q escape '\' or coalesce(r.source_url, '') ilike p.like_q escape '\' or coalesce(r.original_url, '') ilike p.like_q escape '\'
                    or (p.tsq is not null and to_tsvector('english', coalesce(r.site_name, '') || ' ' || coalesce(r.source_url, '') || ' ' || coalesce(r.original_url, '')) @@ p.tsq)
                    then 'Link' end,
                case when coalesce(r.user_note, '') ilike p.like_q escape '\'
                    or (p.tsq is not null and to_tsvector('english', coalesce(r.user_note, '')) @@ p.tsq)
                    then 'Note' end,
                case when coalesce(r.why, '') ilike p.like_q escape '\'
                    or (p.tsq is not null and to_tsvector('english', coalesce(r.why, '')) @@ p.tsq)
                    then 'Why' end,
                case when coalesce(r.source_quote, '') ilike p.like_q escape '\' or coalesce(r.original_source_quote, '') ilike p.like_q escape '\'
                    or (p.tsq is not null and to_tsvector('english', coalesce(r.source_quote, '')) @@ p.tsq)
                    then 'Quote' end,
                case when coalesce(c.name, 'Unsorted') ilike p.like_q escape '\' then 'Collection' end,
                case when r.source_type ilike p.like_q escape '\' then 'Type' end,
                case when ec.reference_id is not null and p.tsq is not null and ec.search_tsv @@ p.tsq then 'Extracted' end,
                case when tr.reference_id is not null and p.tsq is not null and tr.search_tsv @@ p.tsq then 'Transcript' end,
                case when rl.reference_id is not null and p.tsq is not null and rl.search_tsv @@ p.tsq then 'Lens' end
            ], null)
        end as evidence,
        case
            when p.like_q is null then nullif(r.user_note, '')
            when coalesce(r.user_note, '') ilike p.like_q escape '\'
                or (p.tsq is not null and to_tsvector('english', coalesce(r.user_note, '')) @@ p.tsq)
                then nullif(r.user_note, '')
            when coalesce(r.why, '') ilike p.like_q escape '\'
                or (p.tsq is not null and to_tsvector('english', coalesce(r.why, '')) @@ p.tsq)
                then nullif(r.why, '')
            when coalesce(r.source_quote, '') ilike p.like_q escape '\'
                or (p.tsq is not null and to_tsvector('english', coalesce(r.source_quote, '')) @@ p.tsq)
                then nullif(r.source_quote, '')
            when tr.reference_id is not null and p.tsq is not null and tr.search_tsv @@ p.tsq then left(tr.text, 220)
            when ec.reference_id is not null and p.tsq is not null and ec.search_tsv @@ p.tsq then
                case
                    when to_tsvector('english', coalesce(ec.image_description, '')) @@ p.tsq then left(ec.image_description, 220)
                    when to_tsvector('english', coalesce(ec.ocr_text, '')) @@ p.tsq then left(ec.ocr_text, 220)
                    when to_tsvector('english', coalesce(ec.markdown, '')) @@ p.tsq then left(ec.markdown, 220)
                    when to_tsvector('english', public.steal_join_tags(ec.image_tags)) @@ p.tsq then left(public.steal_join_tags(ec.image_tags), 220)
                    else left(coalesce(nullif(ec.markdown, ''), nullif(ec.image_description, ''), nullif(ec.ocr_text, ''), nullif(public.steal_join_tags(ec.image_tags), '')), 220)
                end
            when rl.reference_id is not null and p.tsq is not null and rl.search_tsv @@ p.tsq
                then coalesce(nullif(rl.brief, ''), nullif(r.user_note, ''))
            else nullif(r.user_note, '')
        end as snippet,
        case
            when p.tsq is null then 0::real
            else (
                coalesce(ts_rank_cd(r.search_tsv, p.tsq), 0) * 1.5
                + coalesce(ts_rank_cd(ec.search_tsv, p.tsq), 0)
                + coalesce(ts_rank_cd(tr.search_tsv, p.tsq), 0)
                + coalesce(ts_rank_cd(rl.search_tsv, p.tsq), 0) * 0.8
            )::real
        end as rank
    from candidate_ids cid
    join public.references r on r.id = cid.reference_id
    cross join final_params p
    left join public.collections c on c.id = r.collection_id and c.user_id = r.user_id
    left join public.extracted_content ec on ec.reference_id = r.id and ec.user_id = r.user_id
    left join public.transcripts tr on tr.reference_id = r.id and tr.user_id = r.user_id
    left join public.reference_lenses rl on rl.reference_id = r.id and rl.user_id = r.user_id
    where r.user_id = p.uid
      and (p.kind_filter = 'all' or r.source_type = p.kind_filter)
      and (
          p_collection_id is null
          or r.collection_id = p_collection_id
          or (
              r.collection_id is null
              and exists (
                  select 1 from public.collections uc
                  where uc.id = p_collection_id
                    and uc.user_id = p.uid
                    and uc.system_key = 'unsorted'
              )
          )
      )
    order by rank desc, r.created_at desc
    limit (select lim from final_params);
$$;

revoke all on function public.search_references(text, text, uuid, integer) from public, anon;
grant execute on function public.search_references(text, text, uuid, integer) to authenticated, service_role;

commit;
