-- Prevent duplicate active processing jobs for the same (reference_id, job_type).
-- Safe to run on databases that may already contain duplicate active rows:
-- keeps the earliest row per (reference_id, job_type) and marks extras as failed
-- with last_error = 'superseded_duplicate' before creating the partial unique index.

begin;

with ranked as (
    select
        id,
        row_number() over (
            partition by reference_id, job_type
            order by
                case when status = 'running' then 0 else 1 end,
                created_at asc,
                id asc
        ) as rn
    from public.processing_jobs
    where status in ('pending', 'running')
)
update public.processing_jobs as pj
set
    status = 'failed',
    last_error = 'superseded_duplicate',
    locked_at = null,
    locked_by = null
from ranked
where pj.id = ranked.id
  and ranked.rn > 1;

create unique index if not exists processing_jobs_active_ref_type_uidx
    on public.processing_jobs (reference_id, job_type)
    where status in ('pending', 'running');

commit;
