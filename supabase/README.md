# Supabase setup

Migration [0001_initial_schema.sql](migrations/0001_initial_schema.sql) defines Steal's core tables, private `steal-assets` Storage bucket, Row Level Security (RLS), FTS indexes, and the service-role-only `public.processor_runtime` table where `.github/workflows/steal-processor.yml` saves the active `cloudflared` tunnel URL.

## Apply migration

Run against your Steal Supabase project (e.g., via Supabase SQL Editor or Supabase CLI once linked):

```bash
supabase db push
```

## Required GitHub Actions secrets

Configure these in the repository settings (never commit values):

- `SUPABASE_URL` — project URL (e.g. `https://<ref>.supabase.co`)
- `SUPABASE_SERVICE_ROLE_KEY` — service-role key used strictly inside the workflow to upsert `public.processor_runtime` (bypasses RLS; never exposed to client code)
- `PROCESSOR_SHARED_SECRET` — bearer token required on every call to the tunnel bridge (except `/health`)
- Optional: `PAT` — repo token with Actions write permission for overlapping ~5h `workflow_dispatch` handoffs
- Optional: `STEAL_STT_URL` + `STEAL_STT_API_KEY` — OpenAI-compatible STT endpoint

## Fetch the active tunnel URL (server-side only)

```sql
select tunnel_url, vision_fallback, expires_at
from public.processor_runtime
where slot = 'primary' and expires_at > now();
```

Use the service-role key on the server (Next.js Route Handler / Server Action). Client code cannot read `processor_runtime`.
