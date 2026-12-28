import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

describe("0005_search_and_perf.sql contract", () => {
  const sql = readFileSync(
    "supabase/migrations/0005_search_and_perf.sql",
    "utf8",
  );
  const nonComment = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");

  it("indexes processing_jobs(reference_id) and all 5 reference_lenses search fields", () => {
    assert.match(
      nonComment,
      /create index if not exists processing_jobs_ref_idx\s+on public\.processing_jobs\s*\(reference_id\)/i,
    );
    assert.match(
      nonComment,
      /add column if not exists search_tsv tsvector generated always as/i,
    );
    for (const field of [
      "brief",
      "steal_masterclass",
      "receipts",
      "angles",
      "catch_items",
    ]) {
      assert.match(nonComment, new RegExp(`coalesce\\(${field}`, "i"));
    }
    assert.match(nonComment, /'\["string"\]'::jsonb/i);
    assert.match(
      nonComment,
      /create index if not exists reference_lenses_fts_idx\s+on public\.reference_lenses using gin\s*\(search_tsv\)/i,
    );
  });

  it("caps p_query with whitespace trimming, avoids negation flooding and body ilike/::text scans, and keeps image_description searchable", () => {
    assert.match(nonComment, /regexp_replace\(coalesce\(p_query,/i);
    assert.match(nonComment, /left\(\s*regexp_replace/i);
    assert.match(nonComment, /200/i);
    assert.match(nonComment, /plainto_tsquery\('english',/i);
    assert.equal(/websearch_to_tsquery/i.test(nonComment), false);
    assert.match(nonComment, /ec\.search_tsv\s*@@\s*p\.tsq/i);
    assert.match(nonComment, /ec\.image_description/i);
    assert.match(nonComment, /rl\.search_tsv\s*@@\s*p\.tsq/i);
    assert.match(nonComment, /numnode\(/i);
    assert.match(
      nonComment,
      /case when length\(tok\) >= 2 then tok \|\| ':\*' else tok end/i,
    );
    assert.match(nonComment, /where length\(tok\) >= 1/i);
    assert.equal(/ec\.markdown\s+ilike/i.test(nonComment), false);
    assert.equal(/ec\.ocr_text\s+ilike/i.test(nonComment), false);
    assert.equal(
      /ec\.image_description,\s*''\)\s*ilike/i.test(nonComment),
      false,
    );
    assert.equal(/tr\.text\s+ilike/i.test(nonComment), false);
    assert.equal(/rl\.\w+::text/i.test(nonComment), false);
  });

  it("preserves security invoker, empty search_path, tenant filters, and RPC execute restrictions", () => {
    assert.match(nonComment, /security invoker/i);
    assert.match(nonComment, /set search_path = ''/i);
    assert.match(nonComment, /\(select auth\.jwt\(\) ->> 'sub'\)/i);
    assert.match(nonComment, /uc\.user_id\s*=\s*p\.uid/i);
    assert.match(nonComment, /r\.user_id\s*=\s*p\.uid/i);
    assert.match(nonComment, /ec\.user_id\s*=\s*p\.uid/i);
    assert.match(nonComment, /tr\.user_id\s*=\s*p\.uid/i);
    assert.match(nonComment, /rl\.user_id\s*=\s*p\.uid/i);
    assert.match(
      nonComment,
      /revoke all on function public\.search_references\(text, text, uuid, integer\) from public, anon;/i,
    );
    assert.match(
      nonComment,
      /grant execute on function public\.search_references\(text, text, uuid, integer\) to authenticated, service_role;/i,
    );
  });
});
