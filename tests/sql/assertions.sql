-- Behavioral assertions run against a real PostgreSQL instance after applying
-- tests/sql/supabase_bootstrap.sql and all supabase/migrations/*.sql in order.

\set ON_ERROR_STOP on

-- 1. Verify RLS is enabled on storage.objects and every public.* table (S4)
do $$
declare
    v_tbl text;
    v_rls boolean;
    v_expected text[] := array[
        'storage.objects',
        'public.collections',
        'public.references',
        'public.reference_assets',
        'public.extracted_content',
        'public.transcripts',
        'public.reference_lenses',
        'public.processing_jobs',
        'public.user_preferences',
        'public.processor_runtime'
    ];
begin
    foreach v_tbl in array v_expected loop
        select c.relrowsecurity into v_rls
        from pg_catalog.pg_class c
        join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname || '.' || c.relname = v_tbl;

        if v_rls is distinct from true then
            raise exception 'RLS is NOT enabled on % (relrowsecurity=%)', v_tbl, v_rls;
        end if;
    end loop;
    raise notice 'PASS: RLS enabled on storage.objects and all 9 public tables';
end $$;

-- 2. Verify indexes, SECURITY INVOKER, empty search_path, and RPC/table privileges
do $$
declare
    v_idx text;
    v_expected_idx text[] := array[
        'processing_jobs_ref_idx',
        'reference_lenses_fts_idx'
    ];
    v_secdef boolean;
    v_config text[];
begin
    foreach v_idx in array v_expected_idx loop
        if not exists (
            select 1 from pg_catalog.pg_indexes
            where schemaname = 'public' and indexname = v_idx
        ) then
            raise exception 'Expected index public.% is missing', v_idx;
        end if;
    end loop;

    select p.prosecdef, p.proconfig into v_secdef, v_config
    from pg_catalog.pg_proc p
    where p.oid = 'public.search_references(text,text,uuid,integer)'::regprocedure;

    if v_secdef is distinct from false then
        raise exception 'search_references must be SECURITY INVOKER (prosecdef=%)', v_secdef;
    end if;
    if v_config is null or not ('search_path=""' = any(v_config)) then
        raise exception 'search_references must set search_path = '''' (proconfig=%)', v_config;
    end if;

    if has_function_privilege('anon', 'public.search_references(text,text,uuid,integer)', 'EXECUTE') then
        raise exception 'anon must not have EXECUTE on public.search_references';
    end if;
    if has_function_privilege('anon', 'public.ensure_unsorted_collection()', 'EXECUTE') then
        raise exception 'anon must not have EXECUTE on public.ensure_unsorted_collection';
    end if;
    if has_table_privilege('authenticated', 'public.processor_runtime', 'SELECT') then
        raise exception 'authenticated must not have SELECT on public.processor_runtime';
    end if;
    if not has_function_privilege('authenticated', 'public.search_references(text,text,uuid,integer)', 'EXECUTE') then
        raise exception 'authenticated must have EXECUTE on public.search_references';
    end if;
    raise notice 'PASS: indexes, SECURITY INVOKER, search_path, and privileges verified';
end $$;

-- 3. Verify search_references() keeps heavy body tables FTS-only (no regression)
do $$
declare
    v_def text := pg_get_functiondef('public.search_references(text,text,uuid,integer)'::regprocedure);
begin
    if v_def ~* 'websearch_to_tsquery' then
        raise exception 'search_references must not use websearch_to_tsquery';
    end if;
    if v_def ~* '(ec\.(markdown|ocr_text|image_description)|coalesce\(ec\.(markdown|ocr_text|image_description)[^)]*\))\s+i?like' then
        raise exception 'search_references must not run ILIKE on extracted_content body columns';
    end if;
    if v_def ~* '(tr\.text|coalesce\(tr\.text[^)]*\))\s+i?like' then
        raise exception 'search_references must not run ILIKE on transcripts.text';
    end if;
    if v_def ~* 'rl\.[a-z_]+::text' then
        raise exception 'search_references must not cast reference_lenses jsonb columns to text';
    end if;
    raise notice 'PASS: search_references() definition keeps heavy body tables FTS-only';
end $$;

-- 4. Seed fixture rows as superuser
insert into storage.objects (bucket_id, name) values
    ('steal-assets', 'user_b/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/secret.png');

insert into public.collections (id, user_id, name, color_id, icon, is_system, system_key, sort_order) values
    ('c0000000-0000-4000-8000-000000000001', 'user_a', 'Unsorted', 'stone', 'Inbox', true, 'unsorted', 0),
    ('c0000000-0000-4000-8000-000000000002', 'user_a', 'Architecture', 'blue', 'Folder', false, null, 1),
    ('c0000000-0000-4000-8000-000000000003', 'user_b', 'Secret Collection', 'stone', 'Folder', false, null, 1);

insert into public.references (
    id, user_id, collection_id, source_type, source_url, original_url,
    title, description, site_name, user_note, why, source_quote, original_source_quote, status, created_at
) values
    -- Matches stopword 'the' in title
    ('10000000-0000-4000-8000-000000000001', 'user_a', 'c0000000-0000-4000-8000-000000000002', 'link',
     'https://design.example/guide', 'https://design.example/guide',
     'The Design System', 'Spacing rules', 'design.example', null, '', null, null, 'completed', '2026-01-01T10:00:00Z'),
    -- Does NOT contain 'the' anywhere (negative control)
    ('10000000-0000-4000-8000-000000000002', 'user_a', null, 'note',
     null, null,
     'Grid Notes', 'Column ratios', null, 'Use 12 columns', '', null, null, 'completed', '2026-01-02T10:00:00Z'),
    -- Stopword in description only
    ('10000000-0000-4000-8000-000000000003', 'user_a', null, 'note',
     null, null,
     'Typography', 'All about spacing', null, 'Keep rhythm', '', null, null, 'completed', '2026-01-03T10:00:00Z'),
    -- Punctuation in user_note only
    ('10000000-0000-4000-8000-000000000004', 'user_a', null, 'note',
     null, null,
     'Margin Check', 'Layout note', null, 'Verify gutters @#42', '', null, null, 'completed', '2026-01-04T10:00:00Z'),
    -- Stopword in why only
    ('10000000-0000-4000-8000-000000000005', 'user_a', null, 'note',
     null, null,
     'Motion', 'Spring curve', null, 'Fast snap', 'Of course we need spring physics', null, null, 'completed', '2026-01-05T10:00:00Z'),
    -- Stopword in source_quote only
    ('10000000-0000-4000-8000-000000000006', 'user_a', null, 'note',
     null, null,
     'Hamlet', 'Play', null, 'Stage note', '', 'To be or not to be', null, 'completed', '2026-01-06T10:00:00Z'),
    -- Stopword in original_source_quote only (source_quote edited away)
    ('10000000-0000-4000-8000-000000000007', 'user_a', null, 'note',
     null, null,
     'Archive', 'Clip', null, 'Review later', '', 'Edited excerpt', 'For the record', 'completed', '2026-01-07T10:00:00Z'),
    -- Wildcard escaping test: literal %, _, \
    ('10000000-0000-4000-8000-000000000008', 'user_a', null, 'note',
     null, null,
     '100% real_path\v1', 'Escaping check', null, 'Exact literal', '', null, null, 'completed', '2026-01-08T10:00:00Z'),
    -- Wildcard decoy: must NOT match '%', '_', '\', 'real_path', or 'path\v1'
    ('10000000-0000-4000-8000-000000000009', 'user_a', null, 'note',
     null, null,
     '1000 realXpath/v1', 'Decoy check', null, 'Not literal', '', null, null, 'completed', '2026-01-09T10:00:00Z'),
    -- Heavy body tables FTS test (plus punctuation-only tokens that must NOT match via ILIKE)
    ('10000000-0000-4000-8000-000000000010', 'user_a', null, 'link',
     'https://media.example/talk', 'https://media.example/talk',
     'Studio Talk', 'Video ref', 'media.example', null, '', null, null, 'completed', '2026-01-10T10:00:00Z'),
    -- User B row (must stay completely isolated from user A)
    ('20000000-0000-4000-8000-000000000001', 'user_b', 'c0000000-0000-4000-8000-000000000003', 'link',
     'https://secret.example/doc', 'https://secret.example/doc',
     'The Secret Plan', 'Private', 'secret.example', 'Top secret', '', 'For the eyes only', null, 'completed', '2026-01-11T10:00:00Z');

insert into public.extracted_content (reference_id, user_id, extractor, markdown, ocr_text, image_description, image_tags) values
    ('10000000-0000-4000-8000-000000000010', 'user_a', 'test', 'Kerning heuristics @@@', 'OCRBANNER ###', 'Minimalist brutalist poster %%%', array['tagcobalt', 'bauhaus']),
    ('20000000-0000-4000-8000-000000000001', 'user_b', 'test', 'userb_only_extracted', '', '', array['userb_only_tag']);

insert into public.transcripts (reference_id, user_id, provider, model, text) values
    ('10000000-0000-4000-8000-000000000010', 'user_a', 'test', 'whisper', 'Always prototype typography on real hardware ^^^'),
    ('20000000-0000-4000-8000-000000000001', 'user_b', 'test', 'whisper', 'userb_only_transcript');

insert into public.reference_lenses (
    reference_id, user_id, model, brief, steal_masterclass, receipts, angles, catch_items
) values
    ('10000000-0000-4000-8000-000000000010', 'user_a', 'test',
     'Briefcadence &&&',
     '["Lead with contrast"]'::jsonb,
     '["Receiptproof"]'::jsonb,
     '["Anglecraft"]'::jsonb,
     '["Catchcaveat"]'::jsonb),
    ('20000000-0000-4000-8000-000000000001', 'user_b', 'test',
     'userb_only_lens', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb);

-- 5. Verify anon cannot read public.references or storage.objects
begin;
set local role anon;
do $$
declare
    v_cnt integer;
begin
    select count(*) into v_cnt from public.references;
    if v_cnt is distinct from 0 then
        raise exception 'FAIL: anon read % rows from public.references', v_cnt;
    end if;
    select count(*) into v_cnt from storage.objects;
    if v_cnt is distinct from 0 then
        raise exception 'FAIL: anon read % rows from storage.objects', v_cnt;
    end if;
    raise notice 'PASS: anon sees 0 rows in public.references and storage.objects';
end $$;
rollback;

-- 6. Enforce storage.objects, references, and reference_assets RLS as authenticated user_a (S4)
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"user_a"}', true);

do $$
declare
    v_cnt integer;
    v_affected integer;
begin
    -- Cross-user INSERT on storage.objects must fail with RLS error
    begin
        insert into storage.objects (bucket_id, name)
        values ('steal-assets', 'user_b/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/evil.png');
        raise exception 'FAIL: authenticated user_a inserted into user_b storage prefix!';
    exception when insufficient_privilege then
        null;
    end;

    -- Path traversal INSERT on storage.objects must fail with RLS error
    begin
        insert into storage.objects (bucket_id, name)
        values ('steal-assets', 'user_a/../user_b/evil.png');
        raise exception 'FAIL: authenticated user_a inserted traversal storage path!';
    exception when insufficient_privilege then
        null;
    end;

    -- Wrong folder depth (1 folder and 3 folders) must fail with RLS error
    begin
        insert into storage.objects (bucket_id, name)
        values ('steal-assets', 'user_a/evil.png');
        raise exception 'FAIL: authenticated user_a inserted 1-folder storage path!';
    exception when insufficient_privilege then
        null;
    end;

    begin
        insert into storage.objects (bucket_id, name)
        values ('steal-assets', 'user_a/10000000-0000-4000-8000-000000000001/sub/evil.png');
        raise exception 'FAIL: authenticated user_a inserted 3-folder storage path!';
    exception when insufficient_privilege then
        null;
    end;

    -- Valid own-prefix INSERT must succeed
    insert into storage.objects (bucket_id, name)
    values ('steal-assets', 'user_a/10000000-0000-4000-8000-000000000001/ok.png');

    -- SELECT must return only user_a's row
    select count(*) into v_cnt from storage.objects;
    if v_cnt is distinct from 1 then
        raise exception 'FAIL: expected 1 visible storage.objects row for user_a, got %', v_cnt;
    end if;

    -- UPDATE of user_b's row must affect 0 rows (no update policy)
    update storage.objects
    set name = 'user_a/10000000-0000-4000-8000-000000000001/hijacked.png'
    where name = 'user_b/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/secret.png';
    get diagnostics v_affected = row_count;
    if v_affected is distinct from 0 then
        raise exception 'FAIL: user_a updated user_b storage object!';
    end if;

    -- DELETE of user_b's row must affect 0 rows
    delete from storage.objects
    where name = 'user_b/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/secret.png';
    get diagnostics v_affected = row_count;
    if v_affected is distinct from 0 then
        raise exception 'FAIL: user_a deleted user_b storage object!';
    end if;

    -- DELETE of user_a's own row must succeed
    delete from storage.objects
    where name = 'user_a/10000000-0000-4000-8000-000000000001/ok.png';
    get diagnostics v_affected = row_count;
    if v_affected is distinct from 1 then
        raise exception 'FAIL: user_a could not delete own storage object';
    end if;

    -- public.references isolation
    select count(*) into v_cnt from public.references;
    if v_cnt is distinct from 10 then
        raise exception 'FAIL: expected 10 references visible to user_a, got %', v_cnt;
    end if;

    begin
        insert into public.references (user_id, source_type, user_note)
        values ('user_b', 'note', 'spoofed');
        raise exception 'FAIL: user_a inserted reference for user_b!';
    exception when insufficient_privilege then
        null;
    end;

    -- reference_assets cross-user path rejected
    begin
        insert into public.reference_assets (reference_id, user_id, kind, bucket, storage_path, mime_type, size_bytes)
        values ('10000000-0000-4000-8000-000000000001', 'user_a', 'original', 'steal-assets', 'user_b/x/y.png', 'image/png', 10);
        raise exception 'FAIL: user_a inserted reference_assets with user_b path!';
    exception when insufficient_privilege then
        null;
    end;

    raise notice 'PASS: storage.objects, references, and reference_assets RLS verified for authenticated user_a';
end $$;

-- 7. Search behavior assertions as authenticated user_a (S5 + existing behavior)
do $$
declare
    v_ids uuid[];
    v_ev text[];
    v_snip text;
    v_cnt integer;
begin
    -- Stopword 'the' matches title 'The Design System' with evidence 'Title'
    select array_agg(reference_id) into v_ids
    from public.search_references('the');
    if v_ids is null or not ('10000000-0000-4000-8000-000000000001'::uuid = any(v_ids)) then
        raise exception 'FAIL: search_references(''the'') did not match The Design System (got %)', v_ids;
    end if;
    if coalesce('10000000-0000-4000-8000-000000000002'::uuid = any(v_ids), false) then
        raise exception 'FAIL: search_references(''the'') matched unrelated Grid Notes';
    end if;
    if coalesce('20000000-0000-4000-8000-000000000001'::uuid = any(v_ids), false) then
        raise exception 'FAIL: search_references(''the'') leaked user_b row';
    end if;

    select evidence into v_ev
    from public.search_references('the')
    where reference_id = '10000000-0000-4000-8000-000000000001';
    if not coalesce('Title' = any(v_ev), false) then
        raise exception 'FAIL: expected evidence to include Title for ''the'', got %', v_ev;
    end if;

    -- Stopword in description only
    select array_agg(reference_id) into v_ids from public.search_references('all about');
    select evidence into v_ev from public.search_references('all about')
    where reference_id = '10000000-0000-4000-8000-000000000003';
    if v_ids is distinct from array['10000000-0000-4000-8000-000000000003'::uuid]
       or not coalesce('Title' = any(v_ev), false) then
        raise exception 'FAIL: description stopword search mismatch (ids=%, ev=%)', v_ids, v_ev;
    end if;

    -- Punctuation in user_note only
    select array_agg(reference_id) into v_ids from public.search_references('@#');
    select evidence, snippet into v_ev, v_snip from public.search_references('@#')
    where reference_id = '10000000-0000-4000-8000-000000000004';
    if v_ids is distinct from array['10000000-0000-4000-8000-000000000004'::uuid]
       or not coalesce('Note' = any(v_ev), false)
       or v_snip is distinct from 'Verify gutters @#42' then
        raise exception 'FAIL: user_note punctuation search mismatch (ids=%, ev=%, snip=%)', v_ids, v_ev, v_snip;
    end if;

    -- Stopword in why only
    select array_agg(reference_id) into v_ids from public.search_references('of course');
    select evidence, snippet into v_ev, v_snip from public.search_references('of course')
    where reference_id = '10000000-0000-4000-8000-000000000005';
    if v_ids is distinct from array['10000000-0000-4000-8000-000000000005'::uuid]
       or not coalesce('Why' = any(v_ev), false)
       or v_snip is distinct from 'Of course we need spring physics' then
        raise exception 'FAIL: why stopword search mismatch (ids=%, ev=%, snip=%)', v_ids, v_ev, v_snip;
    end if;

    -- Stopword in source_quote only
    select array_agg(reference_id) into v_ids from public.search_references('to be');
    select evidence, snippet into v_ev, v_snip from public.search_references('to be')
    where reference_id = '10000000-0000-4000-8000-000000000006';
    if v_ids is distinct from array['10000000-0000-4000-8000-000000000006'::uuid]
       or not coalesce('Quote' = any(v_ev), false)
       or v_snip is distinct from 'To be or not to be' then
        raise exception 'FAIL: source_quote stopword search mismatch (ids=%, ev=%, snip=%)', v_ids, v_ev, v_snip;
    end if;

    -- Stopword in original_source_quote only
    select array_agg(reference_id) into v_ids from public.search_references('for the');
    select evidence into v_ev from public.search_references('for the')
    where reference_id = '10000000-0000-4000-8000-000000000007';
    if v_ids is distinct from array['10000000-0000-4000-8000-000000000007'::uuid]
       or not coalesce('Quote' = any(v_ev), false) then
        raise exception 'FAIL: original_source_quote stopword search mismatch (ids=%, ev=%)', v_ids, v_ev;
    end if;

    -- Wildcard escaping (%, _, \): punctuation-only queries isolate like_q
    -- so prefix FTS (e.g. '100:*' matching '1000') does not mask an unescaped wildcard.
    select array_agg(reference_id) into v_ids from public.search_references('%');
    if v_ids is distinct from array['10000000-0000-4000-8000-000000000008'::uuid] then
        raise exception 'FAIL: wildcard %% escaping failed (got %)', v_ids;
    end if;
    select array_agg(reference_id) into v_ids from public.search_references('_');
    if v_ids is distinct from array['10000000-0000-4000-8000-000000000008'::uuid] then
        raise exception 'FAIL: wildcard _ escaping failed (got %)', v_ids;
    end if;
    select array_agg(reference_id) into v_ids from public.search_references('\');
    if v_ids is distinct from array['10000000-0000-4000-8000-000000000008'::uuid] then
        raise exception 'FAIL: backslash escaping failed (got %)', v_ids;
    end if;
    -- Combined literal containing escaped underscore/backslash
    select array_agg(reference_id) into v_ids from public.search_references('real_path');
    if v_ids is distinct from array['10000000-0000-4000-8000-000000000008'::uuid] then
        raise exception 'FAIL: literal real_path search failed (got %)', v_ids;
    end if;
    select array_agg(reference_id) into v_ids from public.search_references('path\v1');
    if v_ids is distinct from array['10000000-0000-4000-8000-000000000008'::uuid] then
        raise exception 'FAIL: literal path\v1 search failed (got %)', v_ids;
    end if;

    -- Heavy body tables stay FTS-only (punctuation-only queries do NOT match via ILIKE)
    select count(*) into v_cnt from public.search_references('@@@');
    if v_cnt is distinct from 0 then
        raise exception 'FAIL: extracted_content.markdown matched punctuation-only query (count=%)', v_cnt;
    end if;
    select count(*) into v_cnt from public.search_references('###');
    if v_cnt is distinct from 0 then
        raise exception 'FAIL: extracted_content.ocr_text matched punctuation-only query (count=%)', v_cnt;
    end if;
    select count(*) into v_cnt from public.search_references('^^^');
    if v_cnt is distinct from 0 then
        raise exception 'FAIL: transcripts.text matched punctuation-only query (count=%)', v_cnt;
    end if;
    select count(*) into v_cnt from public.search_references('&&&');
    if v_cnt is distinct from 0 then
        raise exception 'FAIL: reference_lenses.brief matched punctuation-only query (count=%)', v_cnt;
    end if;

    -- Heavy body FTS: extracted_content (image_description + ocr_text + image_tags)
    select array_agg(reference_id) into v_ids from public.search_references('brutalist');
    select evidence into v_ev from public.search_references('brutalist')
    where reference_id = '10000000-0000-4000-8000-000000000010';
    if v_ids is distinct from array['10000000-0000-4000-8000-000000000010'::uuid]
       or not coalesce('Extracted' = any(v_ev), false) then
        raise exception 'FAIL: extracted_content image_description FTS failed (ids=%, ev=%)', v_ids, v_ev;
    end if;
    select array_agg(reference_id) into v_ids from public.search_references('OCRBANNER');
    select evidence into v_ev from public.search_references('OCRBANNER')
    where reference_id = '10000000-0000-4000-8000-000000000010';
    if v_ids is distinct from array['10000000-0000-4000-8000-000000000010'::uuid]
       or not coalesce('Extracted' = any(v_ev), false) then
        raise exception 'FAIL: extracted_content ocr_text FTS failed (ids=%, ev=%)', v_ids, v_ev;
    end if;
    select array_agg(reference_id) into v_ids from public.search_references('tagcobalt');
    select evidence into v_ev from public.search_references('tagcobalt')
    where reference_id = '10000000-0000-4000-8000-000000000010';
    if v_ids is distinct from array['10000000-0000-4000-8000-000000000010'::uuid]
       or not coalesce('Extracted' = any(v_ev), false) then
        raise exception 'FAIL: extracted_content image_tags FTS failed (ids=%, ev=%)', v_ids, v_ev;
    end if;
    select count(*) into v_cnt from public.search_references('userb_only_tag');
    if v_cnt is distinct from 0 then
        raise exception 'FAIL: leaked user_b extracted_content image_tags row (count=%)', v_cnt;
    end if;

    -- Heavy body FTS: transcripts
    select array_agg(reference_id) into v_ids from public.search_references('prototype');
    select evidence into v_ev from public.search_references('prototype')
    where reference_id = '10000000-0000-4000-8000-000000000010';
    if v_ids is distinct from array['10000000-0000-4000-8000-000000000010'::uuid]
       or not coalesce('Transcript' = any(v_ev), false) then
        raise exception 'FAIL: transcripts FTS failed (ids=%, ev=%)', v_ids, v_ev;
    end if;

    -- Heavy body FTS: all 5 reference_lenses columns
    select array_agg(reference_id) into v_ids from public.search_references('Briefcadence');
    select evidence into v_ev from public.search_references('Briefcadence')
    where reference_id = '10000000-0000-4000-8000-000000000010';
    if v_ids is distinct from array['10000000-0000-4000-8000-000000000010'::uuid]
       or not coalesce('Lens' = any(v_ev), false) then
        raise exception 'FAIL: reference_lenses.brief FTS failed (ids=%, ev=%)', v_ids, v_ev;
    end if;
    select array_agg(reference_id) into v_ids from public.search_references('contrast');
    select evidence into v_ev from public.search_references('contrast')
    where reference_id = '10000000-0000-4000-8000-000000000010';
    if v_ids is distinct from array['10000000-0000-4000-8000-000000000010'::uuid]
       or not coalesce('Lens' = any(v_ev), false) then
        raise exception 'FAIL: reference_lenses.steal_masterclass FTS failed (ids=%, ev=%)', v_ids, v_ev;
    end if;
    select array_agg(reference_id) into v_ids from public.search_references('Receiptproof');
    select evidence into v_ev from public.search_references('Receiptproof')
    where reference_id = '10000000-0000-4000-8000-000000000010';
    if v_ids is distinct from array['10000000-0000-4000-8000-000000000010'::uuid]
       or not coalesce('Lens' = any(v_ev), false) then
        raise exception 'FAIL: reference_lenses.receipts FTS failed (ids=%, ev=%)', v_ids, v_ev;
    end if;
    select array_agg(reference_id) into v_ids from public.search_references('Anglecraft');
    select evidence into v_ev from public.search_references('Anglecraft')
    where reference_id = '10000000-0000-4000-8000-000000000010';
    if v_ids is distinct from array['10000000-0000-4000-8000-000000000010'::uuid]
       or not coalesce('Lens' = any(v_ev), false) then
        raise exception 'FAIL: reference_lenses.angles FTS failed (ids=%, ev=%)', v_ids, v_ev;
    end if;
    select array_agg(reference_id) into v_ids from public.search_references('Catchcaveat');
    select evidence into v_ev from public.search_references('Catchcaveat')
    where reference_id = '10000000-0000-4000-8000-000000000010';
    if v_ids is distinct from array['10000000-0000-4000-8000-000000000010'::uuid]
       or not coalesce('Lens' = any(v_ev), false) then
        raise exception 'FAIL: reference_lenses.catch_items FTS failed (ids=%, ev=%)', v_ids, v_ev;
    end if;

    -- Cross-tenant isolation on heavy body tables
    select count(*) into v_cnt from public.search_references('userb_only_extracted');
    if v_cnt is distinct from 0 then
        raise exception 'FAIL: leaked user_b extracted_content row';
    end if;
    select count(*) into v_cnt from public.search_references('userb_only_transcript');
    if v_cnt is distinct from 0 then
        raise exception 'FAIL: leaked user_b transcript row';
    end if;
    select count(*) into v_cnt from public.search_references('userb_only_lens');
    if v_cnt is distinct from 0 then
        raise exception 'FAIL: leaked user_b reference_lenses row';
    end if;

    -- p_query whitespace trimming and 200-char cap (chars beyond 200 are truncated)
    select array_agg(reference_id) into v_ids
    from public.search_references('   ' || repeat(' ', 20) || 'The Design System' || repeat(' ', 220) || 'nonexistent   ');
    if v_ids is distinct from array['10000000-0000-4000-8000-000000000001'::uuid] then
        raise exception 'FAIL: p_query trimming/200-char cap failed (got %)', v_ids;
    end if;

    -- Empty browse query respects limit and newest-first order
    select array_agg(reference_id) into v_ids
    from public.search_references('', 'all', null, 3);
    if v_ids is distinct from array[
        '10000000-0000-4000-8000-000000000010'::uuid,
        '10000000-0000-4000-8000-000000000009'::uuid,
        '10000000-0000-4000-8000-000000000008'::uuid
    ] then
        raise exception 'FAIL: empty browse query order/limit mismatch (got %)', v_ids;
    end if;

    -- Kind filter
    select array_agg(reference_id) into v_ids
    from public.search_references('', 'link', null, 50);
    if v_ids is distinct from array[
        '10000000-0000-4000-8000-000000000010'::uuid,
        '10000000-0000-4000-8000-000000000001'::uuid
    ] then
        raise exception 'FAIL: kind filter mismatch (got %)', v_ids;
    end if;

    -- Collection filter (explicit collection)
    select array_agg(reference_id) into v_ids
    from public.search_references('', 'all', 'c0000000-0000-4000-8000-000000000002'::uuid, 50);
    if v_ids is distinct from array['10000000-0000-4000-8000-000000000001'::uuid] then
        raise exception 'FAIL: explicit collection filter mismatch (got %)', v_ids;
    end if;

    -- Collection filter (Unsorted matches collection_id IS NULL)
    select count(*) into v_cnt
    from public.search_references('', 'all', 'c0000000-0000-4000-8000-000000000001'::uuid, 50);
    if v_cnt is distinct from 9 then
        raise exception 'FAIL: Unsorted collection filter expected 9 rows, got %', v_cnt;
    end if;

    -- Empty JWT sub returns 0 rows
    perform set_config('request.jwt.claims', '{}', true);
    select count(*) into v_cnt from public.search_references('the');
    if v_cnt is distinct from 0 then
        raise exception 'FAIL: missing JWT sub must return 0 rows, got %', v_cnt;
    end if;

    raise notice 'PASS: search_references() stopword, punctuation, escaping, FTS, cap, and filter assertions verified';
end $$;
rollback;

-- 8. Confirm user_b's storage object still exists (superuser check)
do $$
declare
    v_cnt integer;
begin
    select count(*) into v_cnt
    from storage.objects
    where name = 'user_b/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/secret.png';
    if v_cnt is distinct from 1 then
        raise exception 'FAIL: user_b storage object missing after user_a tests!';
    end if;
    raise notice 'PASS: user_b storage object intact';
end $$;

-- 9. Verify 0006 partial unique index blocks duplicate active jobs
do $$
begin
    insert into public.processing_jobs (reference_id, user_id, job_type, status)
    values ('10000000-0000-4000-8000-000000000001', 'user_a', 'process_link', 'pending');

    begin
        insert into public.processing_jobs (reference_id, user_id, job_type, status)
        values ('10000000-0000-4000-8000-000000000001', 'user_a', 'process_link', 'running');
        raise exception 'FAIL: duplicate active processing_job was allowed!';
    exception when unique_violation then
        null;
    end;

    -- Failed historical row does not block a new active row
    update public.processing_jobs
    set status = 'failed', last_error = 'timeout'
    where reference_id = '10000000-0000-4000-8000-000000000001';

    insert into public.processing_jobs (reference_id, user_id, job_type, status)
    values ('10000000-0000-4000-8000-000000000001', 'user_a', 'process_link', 'pending');

    raise notice 'PASS: processing_jobs partial unique index verified';
end $$;

select 'ALL POSTGRES MIGRATION ASSERTIONS PASSED' as result;
