-- Harden Clerk RLS policies, private steal-assets Storage bucket, and asset path invariants.
-- Scope all 15 user/storage policies TO authenticated instead of TO public,
-- enforce size/MIME limits on steal-assets, reject path traversal segments,
-- and bind reference_assets.storage_path to the caller's Clerk JWT sub prefix.

begin;

-- 1. Harden private steal-assets bucket limits (25 MB max, safe MIME allowlist; excludes active markup SVG/HTML/XHTML)
update storage.buckets
set
    public = false,
    file_size_limit = 26214400,
    allowed_mime_types = array[
        'image/png',
        'image/jpeg',
        'image/webp',
        'image/gif',
        'image/avif',
        'image/heic',
        'image/heif',
        'image/bmp',
        'image/tiff',
        'audio/webm',
        'audio/mpeg',
        'audio/mp4',
        'audio/x-m4a',
        'audio/m4a',
        'audio/ogg',
        'audio/wav',
        'audio/x-wav',
        'audio/wave',
        'audio/flac',
        'audio/aac',
        'audio/opus',
        'video/mp4',
        'video/webm',
        'video/quicktime',
        'video/ogg',
        'application/pdf',
        'text/plain',
        'text/markdown',
        'text/csv',
        'application/json',
        'application/zip',
        'application/x-zip-compressed',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'application/msword',
        'application/vnd.ms-excel',
        'application/vnd.ms-powerpoint',
        'application/rtf',
        'text/rtf',
        'application/octet-stream'
    ]
where id = 'steal-assets';

-- 2. Drop and recreate all 12 public.* RLS policies scoped strictly TO authenticated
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

create policy "collections_owner_select" on public.collections
    for select to authenticated
    using ((select auth.jwt() ->> 'sub') = user_id);
create policy "collections_owner_insert" on public.collections
    for insert to authenticated
    with check ((select auth.jwt() ->> 'sub') = user_id and is_system = false and system_key is null);
create policy "collections_owner_update" on public.collections
    for update to authenticated
    using ((select auth.jwt() ->> 'sub') = user_id and is_system = false)
    with check ((select auth.jwt() ->> 'sub') = user_id and is_system = false);
create policy "collections_owner_delete" on public.collections
    for delete to authenticated
    using ((select auth.jwt() ->> 'sub') = user_id and is_system = false);

create policy "references_owner_all" on public.references
    for all to authenticated
    using ((select auth.jwt() ->> 'sub') = user_id)
    with check ((select auth.jwt() ->> 'sub') = user_id);

create policy "reference_assets_owner_all" on public.reference_assets
    for all to authenticated
    using (
        (select auth.jwt() ->> 'sub') = user_id
        and bucket = 'steal-assets'
        and starts_with(storage_path, (select auth.jwt() ->> 'sub') || '/' || reference_id::text || '/')
        and storage_path !~ '(^|/)\.\.?(/|$)'
        and storage_path !~ '\\'
        and position('//' in storage_path) = 0
        and left(storage_path, 1) <> '/'
    )
    with check (
        (select auth.jwt() ->> 'sub') = user_id
        and bucket = 'steal-assets'
        and starts_with(storage_path, (select auth.jwt() ->> 'sub') || '/' || reference_id::text || '/')
        and storage_path !~ '(^|/)\.\.?(/|$)'
        and storage_path !~ '\\'
        and position('//' in storage_path) = 0
        and left(storage_path, 1) <> '/'
    );

create policy "extracted_content_owner_all" on public.extracted_content
    for all to authenticated
    using ((select auth.jwt() ->> 'sub') = user_id)
    with check ((select auth.jwt() ->> 'sub') = user_id);

create policy "transcripts_owner_all" on public.transcripts
    for all to authenticated
    using ((select auth.jwt() ->> 'sub') = user_id)
    with check ((select auth.jwt() ->> 'sub') = user_id);

create policy "reference_lenses_owner_all" on public.reference_lenses
    for all to authenticated
    using ((select auth.jwt() ->> 'sub') = user_id)
    with check ((select auth.jwt() ->> 'sub') = user_id);

create policy "processing_jobs_owner_select" on public.processing_jobs
    for select to authenticated
    using ((select auth.jwt() ->> 'sub') = user_id);
create policy "processing_jobs_owner_insert" on public.processing_jobs
    for insert to authenticated
    with check (
        (select auth.jwt() ->> 'sub') = user_id
        and status = 'pending'
        and attempts = 0
        and locked_at is null
        and locked_by is null
    );

create policy "user_preferences_owner_all" on public.user_preferences
    for all to authenticated
    using ((select auth.jwt() ->> 'sub') = user_id)
    with check ((select auth.jwt() ->> 'sub') = user_id);

-- 3. Drop and recreate all 3 steal-assets storage.objects policies TO authenticated with strict path checks
drop policy if exists "steal_assets_owner_select" on storage.objects;
drop policy if exists "steal_assets_owner_insert" on storage.objects;
drop policy if exists "steal_assets_owner_delete" on storage.objects;

create policy "steal_assets_owner_select" on storage.objects
    for select to authenticated
    using (
        bucket_id = 'steal-assets'
        and (select auth.jwt() ->> 'sub') = (storage.foldername(name))[1]
        and coalesce(array_length(storage.foldername(name), 1), 0) = 2
        and name !~ '(^|/)\.\.?(/|$)'
        and name !~ '\\'
        and position('//' in name) = 0
        and left(name, 1) <> '/'
    );

create policy "steal_assets_owner_insert" on storage.objects
    for insert to authenticated
    with check (
        bucket_id = 'steal-assets'
        and (select auth.jwt() ->> 'sub') = (storage.foldername(name))[1]
        and coalesce(array_length(storage.foldername(name), 1), 0) = 2
        and name !~ '(^|/)\.\.?(/|$)'
        and name !~ '\\'
        and position('//' in name) = 0
        and left(name, 1) <> '/'
    );

create policy "steal_assets_owner_delete" on storage.objects
    for delete to authenticated
    using (
        bucket_id = 'steal-assets'
        and (select auth.jwt() ->> 'sub') = (storage.foldername(name))[1]
        and coalesce(array_length(storage.foldername(name), 1), 0) = 2
        and name !~ '(^|/)\.\.?(/|$)'
        and name !~ '\\'
        and position('//' in name) = 0
        and left(name, 1) <> '/'
    );

commit;
