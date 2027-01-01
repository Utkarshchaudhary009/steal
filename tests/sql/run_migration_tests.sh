#!/usr/bin/env bash
set -euo pipefail

# Expects a fresh/disposable PostgreSQL database pointed to by DATABASE_URL.
if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "ERROR: DATABASE_URL is required (e.g. postgresql://postgres:postgres@127.0.0.1:5432/steal_test)" >&2
  exit 1
fi

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BOOTSTRAP_SQL="${REPO_ROOT}/tests/sql/supabase_bootstrap.sql"
ASSERTIONS_SQL="${REPO_ROOT}/tests/sql/assertions.sql"

echo "==> Bootstrapping minimal Supabase stubs (storage.objects starts with RLS disabled)"
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$BOOTSTRAP_SQL"

while IFS= read -r migration; do
  echo "==> Applying $(basename "$migration")"
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$migration"
done < <(find "${REPO_ROOT}/supabase/migrations" -maxdepth 1 -type f -name '*.sql' | LC_ALL=C sort)

echo "==> Re-applying 0007_storage_rls_and_search_fallback.sql to verify idempotency"
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "${REPO_ROOT}/supabase/migrations/0007_storage_rls_and_search_fallback.sql"

echo "==> Re-applying 0008_index_image_tags.sql to verify idempotency"
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "${REPO_ROOT}/supabase/migrations/0008_index_image_tags.sql"

echo "==> Running behavioral RLS and search assertions"
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$ASSERTIONS_SQL"
