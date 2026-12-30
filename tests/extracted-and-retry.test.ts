import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  mapExtractedContentRow,
  mapReferenceRow,
  type ReferenceRow,
} from "../src/lib/db/mappers.ts";
import {
  createReference,
  getReferenceById,
  jobTypeForSourceType,
  listReferences,
  retryReference,
} from "../src/lib/db/repository.ts";
import {
  hasVisibleExtractedContent,
  isRetryableItemKind,
} from "../src/lib/items.ts";
import { VALID_ITEM_KINDS } from "../src/lib/validation.ts";

type FakeCall = {
  table: string;
  op: "select" | "insert" | "update" | "delete" | "upsert";
  filters: Record<string, unknown>;
  inFilters: Record<string, unknown[]>;
  payload?: unknown;
  selectCols?: string;
};

function makeFakeSupabase(options: {
  resolve: (call: FakeCall) => {
    data: unknown;
    error: { message: string; code?: string } | null;
  };
}) {
  const calls: FakeCall[] = [];
  const supabase = {
    from(table: string) {
      const call: FakeCall = {
        table,
        op: "select",
        filters: {},
        inFilters: {},
      };
      const exec = () => {
        calls.push(call);
        return options.resolve(call);
      };
      const builder = {
        select(cols?: string) {
          if (call.op === "select") call.selectCols = cols;
          return builder;
        },
        insert(payload: unknown) {
          call.op = "insert";
          call.payload = payload;
          return builder;
        },
        update(payload: unknown) {
          call.op = "update";
          call.payload = payload;
          return builder;
        },
        delete() {
          call.op = "delete";
          return builder;
        },
        upsert(payload: unknown) {
          call.op = "upsert";
          call.payload = payload;
          return builder;
        },
        eq(col: string, val: unknown) {
          call.filters[col] = val;
          return builder;
        },
        is(col: string, val: unknown) {
          call.filters[`${col}__is`] = val;
          return builder;
        },
        in(col: string, vals: unknown[]) {
          call.inFilters[col] = vals;
          return builder;
        },
        order() {
          return builder;
        },
        limit() {
          return builder;
        },
        maybeSingle() {
          return Promise.resolve(exec());
        },
        single() {
          return Promise.resolve(exec());
        },
        // biome-ignore lint/suspicious/noThenProperty: fake PostgREST thenable builder for unit tests
        then(
          onFulfilled?: (v: unknown) => unknown,
          onRejected?: (e: unknown) => unknown,
        ) {
          return Promise.resolve(exec()).then(onFulfilled, onRejected);
        },
      };
      return builder;
    },
    storage: {
      from() {
        return {
          createSignedUrls: async () => ({ data: [], error: null }),
          remove: async () => ({ data: [], error: null }),
        };
      },
    },
  };
  return { supabase: supabase as unknown as SupabaseClient, calls };
}

const USER_ID = "user_clerk_123";
const UNSORTED_ID = "550e8400-e29b-41d4-a716-446655440001";
const REF_ID = "550e8400-e29b-41d4-a716-446655440002";

function makeRefRow(overrides: Partial<ReferenceRow> = {}): ReferenceRow {
  return {
    id: REF_ID,
    user_id: USER_ID,
    collection_id: UNSORTED_ID,
    source_type: "link",
    source_url: "https://example.com/post",
    original_url: "https://example.com/post",
    canonical_url: null,
    title: "Example Post",
    description: null,
    site_name: "example.com",
    preview_image_url: null,
    user_note: "User personal note",
    why: "Layout",
    source_quote: null,
    original_source_quote: null,
    status: "failed",
    last_error: "process_url_timeout",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

function makeExtractedRow(overrides: Record<string, unknown> = {}) {
  return {
    reference_id: REF_ID,
    extractor: "firecrawl",
    markdown: "# Extracted Heading\nSome body text.",
    ocr_text: "OCR line 1",
    image_description: "A minimalist dashboard screenshot",
    image_tags: ["ui", "dashboard", 42 as unknown as string],
    extracted_at: "2026-12-30T01:00:00.000Z",
    ...overrides,
  };
}

describe("extracted_content mapping & loading", () => {
  it("maps extracted_content cleanly without conflating it with note, why, transcript, or lenses", () => {
    assert.equal(mapExtractedContentRow(null), undefined);
    assert.equal(mapExtractedContentRow(undefined), undefined);

    const mapped = mapExtractedContentRow(
      makeExtractedRow({
        image_tags: [
          " ui ",
          "",
          "   ",
          "dashboard",
          "ui",
          42 as unknown as string,
        ],
      }),
    );
    assert.deepEqual(mapped, {
      extractor: "firecrawl",
      markdown: "# Extracted Heading\nSome body text.",
      ocrText: "OCR line 1",
      imageDescription: "A minimalist dashboard screenshot",
      imageTags: ["ui", "dashboard"],
      extractedAt: "2026-12-30T01:00:00.000Z",
    });

    assert.equal(hasVisibleExtractedContent(undefined), false);
    assert.equal(
      hasVisibleExtractedContent({
        extractor: "firecrawl",
        markdown: "   ",
        ocrText: "",
        imageDescription: "\n",
        imageTags: ["", "   "],
        extractedAt: "",
      }),
      false,
    );
    assert.equal(hasVisibleExtractedContent(mapped), true);

    const ref = mapReferenceRow(makeRefRow(), {
      unsortedCollectionId: UNSORTED_ID,
      extractedContent: makeExtractedRow(),
      transcript: { reference_id: REF_ID, text: "Spoken words" },
      lenses: {
        reference_id: REF_ID,
        brief: "AI brief",
        steal_masterclass: [],
        receipts: [],
        angles: [],
        catch_items: [],
      },
    });
    assert.equal(ref.note, "User personal note");
    assert.equal(ref.why, "Layout");
    assert.equal(ref.extractedContent?.extractor, "firecrawl");
    assert.equal(
      ref.extractedContent?.markdown,
      "# Extracted Heading\nSome body text.",
    );
    assert.equal(ref.lenses?.find((l) => l.kind === "ai")?.body, "AI brief");
  });

  it("getReferenceById loads extracted_content scoped to user_id without selecting search_tsv", async () => {
    const fake = makeFakeSupabase({
      resolve: (call) => {
        if (call.table === "references") {
          return { data: makeRefRow(), error: null };
        }
        if (call.table === "extracted_content") {
          return { data: [makeExtractedRow()], error: null };
        }
        return { data: [], error: null };
      },
    });

    const item = await getReferenceById(
      fake.supabase,
      USER_ID,
      REF_ID,
      UNSORTED_ID,
    );
    assert.ok(item);
    assert.equal(item.extractedContent?.extractor, "firecrawl");
    assert.equal(item.extractedContent?.ocrText, "OCR line 1");
    assert.deepEqual(item.extractedContent?.imageTags, ["ui", "dashboard"]);

    const extractedCall = fake.calls.find(
      (c) => c.table === "extracted_content",
    );
    assert.ok(extractedCall);
    assert.equal(extractedCall.filters.user_id, USER_ID);
    assert.deepEqual(extractedCall.inFilters.reference_id, [REF_ID]);
    assert.equal(
      extractedCall.selectCols?.includes("search_tsv"),
      false,
      "should not select generated search_tsv column",
    );
  });

  it("getReferenceById surfaces extracted_content database errors", async () => {
    const fake = makeFakeSupabase({
      resolve: (call) => {
        if (call.table === "references") {
          return { data: makeRefRow(), error: null };
        }
        if (call.table === "extracted_content") {
          return { data: null, error: { message: "boom" } };
        }
        return { data: [], error: null };
      },
    });

    await assert.rejects(
      () => getReferenceById(fake.supabase, USER_ID, REF_ID, UNSORTED_ID),
      /boom/,
    );
  });

  it("listReferences does not query extracted_content to keep list payloads light", async () => {
    const fake = makeFakeSupabase({
      resolve: (call) => {
        if (call.table === "references") {
          return { data: [makeRefRow()], error: null };
        }
        return { data: [], error: null };
      },
    });

    const items = await listReferences(fake.supabase, USER_ID, UNSORTED_ID);
    assert.equal(items.length, 1);
    assert.equal(items[0].extractedContent, undefined);
    assert.equal(
      fake.calls.some((c) => c.table === "extracted_content"),
      false,
    );
  });
});

describe("jobTypeForSourceType & retryReference", () => {
  it("maps each source_type to the expected processing job kind and retryability", () => {
    assert.equal(jobTypeForSourceType("link"), "process_link");
    assert.equal(jobTypeForSourceType("image"), "read_image");
    assert.equal(jobTypeForSourceType("audio"), "transcribe_media");
    assert.equal(jobTypeForSourceType("video"), "transcribe_media");
    assert.equal(jobTypeForSourceType("file"), null);
    assert.equal(jobTypeForSourceType("note"), null);

    assert.equal(isRetryableItemKind("link"), true);
    assert.equal(isRetryableItemKind("image"), true);
    assert.equal(isRetryableItemKind("audio"), true);
    assert.equal(isRetryableItemKind("video"), true);
    assert.equal(isRetryableItemKind("file"), false);
    assert.equal(isRetryableItemKind("note"), false);

    for (const kind of VALID_ITEM_KINDS) {
      assert.equal(
        jobTypeForSourceType(kind) !== null,
        isRetryableItemKind(kind),
        `jobTypeForSourceType and isRetryableItemKind drifted for ${kind}`,
      );
    }
  });

  it("createReference marks file and note completed without enqueueing jobs, and queues supported types", async () => {
    const cases = [
      { sourceType: "file", expectedJob: null },
      { sourceType: "note", expectedJob: null },
      { sourceType: "link", expectedJob: "process_link" },
      { sourceType: "image", expectedJob: "read_image" },
      { sourceType: "audio", expectedJob: "transcribe_media" },
      { sourceType: "video", expectedJob: "transcribe_media" },
    ] as const;

    for (const { sourceType, expectedJob } of cases) {
      const fake = makeFakeSupabase({
        resolve: (call) => {
          if (call.table === "collections") {
            return { data: { id: UNSORTED_ID }, error: null };
          }
          if (call.table === "references" && call.op === "insert") {
            const payload = call.payload as Record<string, unknown>;
            return {
              data: makeRefRow({
                source_type: sourceType,
                status: payload.status as ReferenceRow["status"],
                last_error: null,
              }),
              error: null,
            };
          }
          if (call.table === "processing_jobs" && call.op === "insert") {
            return { data: { id: "job-1" }, error: null };
          }
          return { data: [], error: null };
        },
      });

      const item = await createReference(
        fake.supabase,
        USER_ID,
        {
          collectionId: UNSORTED_ID,
          sourceType,
          sourceUrl: sourceType === "link" ? "https://example.com/post" : null,
          siteName: sourceType === "link" ? "example.com" : null,
          title: `Test ${sourceType}`,
          userNote: sourceType === "note" ? "Hello" : "",
          why: "",
        },
        UNSORTED_ID,
      );

      const refInsert = fake.calls.find(
        (c) => c.table === "references" && c.op === "insert",
      );
      assert.ok(refInsert, `expected references insert for ${sourceType}`);
      const refPayload = refInsert.payload as Record<string, unknown>;
      const jobInserts = fake.calls.filter(
        (c) => c.table === "processing_jobs" && c.op === "insert",
      );

      if (expectedJob === null) {
        assert.equal(refPayload.status, "completed");
        assert.equal(item.rawStatus, "completed");
        assert.equal(item.status, "ready");
        assert.equal(jobInserts.length, 0);
      } else {
        assert.equal(refPayload.status, "pending");
        assert.equal(item.rawStatus, "pending");
        assert.equal(item.status, "queued");
        assert.equal(jobInserts.length, 1);
        assert.equal(
          (jobInserts[0].payload as Record<string, unknown>).job_type,
          expectedJob,
        );
      }
    }
  });

  it("rejects file references with UNSUPPORTED_SOURCE_TYPE until worker handles generate_lenses", async () => {
    const fake = makeFakeSupabase({
      resolve: (call) => {
        if (call.table === "references") {
          return {
            data: makeRefRow({ source_type: "file", status: "failed" }),
            error: null,
          };
        }
        return { data: [], error: null };
      },
    });

    const res = await retryReference(
      fake.supabase,
      USER_ID,
      REF_ID,
      UNSORTED_ID,
    );
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, "UNSUPPORTED_SOURCE_TYPE");
    assert.equal(
      fake.calls.some((c) => c.table === "processing_jobs"),
      false,
    );
  });

  it("returns NOT_FOUND for missing or unowned references without touching processing_jobs", async () => {
    const fake = makeFakeSupabase({
      resolve: () => ({ data: null, error: null }),
    });

    const res = await retryReference(
      fake.supabase,
      USER_ID,
      REF_ID,
      UNSORTED_ID,
    );
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, "NOT_FOUND");
    assert.equal(
      fake.calls.some((c) => c.table === "processing_jobs"),
      false,
    );
  });

  it("rejects note references with UNSUPPORTED_SOURCE_TYPE", async () => {
    const fake = makeFakeSupabase({
      resolve: (call) => {
        if (call.table === "references") {
          return {
            data: makeRefRow({ source_type: "note", status: "completed" }),
            error: null,
          };
        }
        return { data: [], error: null };
      },
    });

    const res = await retryReference(
      fake.supabase,
      USER_ID,
      REF_ID,
      UNSORTED_ID,
    );
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, "UNSUPPORTED_SOURCE_TYPE");
    assert.equal(
      fake.calls.some((c) => c.table === "processing_jobs"),
      false,
    );
  });

  it("returns JOB_ALREADY_ACTIVE when a pending or running job already exists", async () => {
    const fake = makeFakeSupabase({
      resolve: (call) => {
        if (call.table === "references") {
          return { data: makeRefRow(), error: null };
        }
        if (call.table === "processing_jobs" && call.op === "select") {
          return {
            data: [{ id: "job-active-1", status: "running" }],
            error: null,
          };
        }
        return { data: [], error: null };
      },
    });

    const res = await retryReference(
      fake.supabase,
      USER_ID,
      REF_ID,
      UNSORTED_ID,
    );
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.code, "JOB_ALREADY_ACTIVE");
      assert.equal(res.activeJob?.id, "job-active-1");
      assert.equal(res.activeJob?.status, "running");
      assert.equal(res.activeJob?.jobType, "process_link");
    }
    assert.equal(
      fake.calls.some(
        (c) => c.table === "processing_jobs" && c.op === "insert",
      ),
      false,
    );
    assert.equal(
      fake.calls.some((c) => c.table === "references" && c.op === "update"),
      false,
    );
  });

  it("enqueues an RLS-compliant pending job, clears stale last_error, and hydrates extracted_content", async () => {
    const fake = makeFakeSupabase({
      resolve: (call) => {
        if (call.table === "references" && call.op === "select") {
          return {
            data: makeRefRow({
              source_type: "image",
              status: "failed",
              last_error: "read_image_timeout",
            }),
            error: null,
          };
        }
        if (call.table === "processing_jobs" && call.op === "select") {
          return { data: [], error: null };
        }
        if (call.table === "processing_jobs" && call.op === "insert") {
          return { data: { id: "job-new-1", status: "pending" }, error: null };
        }
        if (call.table === "references" && call.op === "update") {
          return {
            data: makeRefRow({
              source_type: "image",
              status: "pending",
              last_error: null,
            }),
            error: null,
          };
        }
        if (call.table === "extracted_content") {
          return { data: [makeExtractedRow()], error: null };
        }
        return { data: [], error: null };
      },
    });

    const res = await retryReference(
      fake.supabase,
      USER_ID,
      REF_ID,
      UNSORTED_ID,
    );
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.deepEqual(res.job, {
        id: "job-new-1",
        jobType: "read_image",
        status: "pending",
      });
      assert.equal(res.item.status, "queued");
      assert.equal(res.item.rawStatus, "pending");
      assert.equal(res.item.lastError, null);
      assert.equal(res.item.extractedContent?.extractor, "firecrawl");
    }

    const insertCall = fake.calls.find(
      (c) => c.table === "processing_jobs" && c.op === "insert",
    );
    assert.ok(insertCall);
    assert.deepEqual(insertCall.payload, {
      reference_id: REF_ID,
      user_id: USER_ID,
      job_type: "read_image",
      status: "pending",
      attempts: 0,
      locked_at: null,
      locked_by: null,
    });

    const activeCheck = fake.calls.find(
      (c) => c.table === "processing_jobs" && c.op === "select",
    );
    assert.ok(activeCheck);
    assert.equal(activeCheck.filters.user_id, USER_ID);
    assert.equal(activeCheck.filters.reference_id, REF_ID);
    assert.equal(activeCheck.filters.job_type, "read_image");
    assert.deepEqual(activeCheck.inFilters.status, ["pending", "running"]);

    const refUpdate = fake.calls.find(
      (c) => c.table === "references" && c.op === "update",
    );
    assert.ok(refUpdate);
    assert.equal(refUpdate.filters.user_id, USER_ID);
    assert.equal(refUpdate.filters.id, REF_ID);
    assert.equal(refUpdate.filters.status, "failed");
    assert.equal(refUpdate.filters.last_error, "read_image_timeout");
    assert.deepEqual(refUpdate.payload, {
      status: "pending",
      last_error: null,
    });
  });

  it("returns NOT_FOUND instead of fabricated 202 if reference was deleted concurrently", async () => {
    let refSelectCount = 0;
    const fake = makeFakeSupabase({
      resolve: (call) => {
        if (call.table === "references" && call.op === "select") {
          refSelectCount += 1;
          return {
            data: refSelectCount === 1 ? makeRefRow() : null,
            error: null,
          };
        }
        if (call.table === "processing_jobs" && call.op === "select") {
          return { data: [], error: null };
        }
        if (call.table === "processing_jobs" && call.op === "insert") {
          return { data: { id: "job-new-2", status: "pending" }, error: null };
        }
        if (call.table === "references" && call.op === "update") {
          return { data: null, error: null };
        }
        return { data: [], error: null };
      },
    });

    const res = await retryReference(
      fake.supabase,
      USER_ID,
      REF_ID,
      UNSORTED_ID,
    );
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, "NOT_FOUND");
  });

  it("keeps worker-updated status instead of clobbering back to pending", async () => {
    let refSelectCount = 0;
    const fake = makeFakeSupabase({
      resolve: (call) => {
        if (call.table === "references" && call.op === "select") {
          refSelectCount += 1;
          return {
            data:
              refSelectCount === 1
                ? makeRefRow({ status: "failed", last_error: "old_err" })
                : makeRefRow({ status: "completed", last_error: null }),
            error: null,
          };
        }
        if (call.table === "processing_jobs" && call.op === "select") {
          return { data: [], error: null };
        }
        if (call.table === "processing_jobs" && call.op === "insert") {
          return { data: { id: "job-new-3", status: "pending" }, error: null };
        }
        if (call.table === "references" && call.op === "update") {
          return { data: null, error: null };
        }
        return { data: [], error: null };
      },
    });

    const res = await retryReference(
      fake.supabase,
      USER_ID,
      REF_ID,
      UNSORTED_ID,
    );
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.item.rawStatus, "completed");
      assert.equal(res.item.lastError, null);
    }
  });

  it("returns ok with statusWarning when references.update or post-commit hydration fails", async () => {
    const fakeUpdateErr = makeFakeSupabase({
      resolve: (call) => {
        if (call.table === "references" && call.op === "select") {
          return { data: makeRefRow(), error: null };
        }
        if (call.table === "processing_jobs" && call.op === "select") {
          return { data: [], error: null };
        }
        if (call.table === "processing_jobs" && call.op === "insert") {
          return { data: { id: "job-new-4", status: "pending" }, error: null };
        }
        if (call.table === "references" && call.op === "update") {
          return { data: null, error: { message: "transient update error" } };
        }
        return { data: [], error: null };
      },
    });
    const res1 = await retryReference(
      fakeUpdateErr.supabase,
      USER_ID,
      REF_ID,
      UNSORTED_ID,
    );
    assert.equal(res1.ok, true);
    if (res1.ok) {
      assert.equal(res1.statusWarning, true);
      assert.equal(res1.job.id, "job-new-4");
    }

    const fakeHydrateErr = makeFakeSupabase({
      resolve: (call) => {
        if (call.table === "references" && call.op === "select") {
          return { data: makeRefRow(), error: null };
        }
        if (call.table === "processing_jobs" && call.op === "select") {
          return { data: [], error: null };
        }
        if (call.table === "processing_jobs" && call.op === "insert") {
          return { data: { id: "job-new-5", status: "pending" }, error: null };
        }
        if (call.table === "references" && call.op === "update") {
          return {
            data: makeRefRow({ status: "pending", last_error: null }),
            error: null,
          };
        }
        if (call.table === "extracted_content") {
          return { data: null, error: { message: "read hiccup" } };
        }
        return { data: [], error: null };
      },
    });
    const res2 = await retryReference(
      fakeHydrateErr.supabase,
      USER_ID,
      REF_ID,
      UNSORTED_ID,
    );
    assert.equal(res2.ok, true);
    if (res2.ok) {
      assert.equal(res2.statusWarning, true);
      assert.equal(res2.item.rawStatus, "pending");
    }
  });

  it("handles 23505 unique conflict on insert as JOB_ALREADY_ACTIVE without updating reference", async () => {
    const fake = makeFakeSupabase({
      resolve: (call) => {
        if (call.table === "references" && call.op === "select") {
          return { data: makeRefRow(), error: null };
        }
        if (call.table === "processing_jobs" && call.op === "select") {
          return { data: [], error: null };
        }
        if (call.table === "processing_jobs" && call.op === "insert") {
          return {
            data: null,
            error: { message: "duplicate key", code: "23505" },
          };
        }
        return { data: [], error: null };
      },
    });

    const res = await retryReference(
      fake.supabase,
      USER_ID,
      REF_ID,
      UNSORTED_ID,
    );
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, "JOB_ALREADY_ACTIVE");
    assert.equal(
      fake.calls.some((c) => c.table === "references" && c.op === "update"),
      false,
    );
  });

  it("does not clear last_error when processing_jobs insert fails", async () => {
    const fake = makeFakeSupabase({
      resolve: (call) => {
        if (call.table === "references" && call.op === "select") {
          return { data: makeRefRow(), error: null };
        }
        if (call.table === "processing_jobs" && call.op === "select") {
          return { data: [], error: null };
        }
        if (call.table === "processing_jobs" && call.op === "insert") {
          return { data: null, error: { message: "rls denied" } };
        }
        return { data: [], error: null };
      },
    });

    await assert.rejects(
      () => retryReference(fake.supabase, USER_ID, REF_ID, UNSORTED_ID),
      /rls denied/,
    );
    assert.equal(
      fake.calls.some((c) => c.table === "references" && c.op === "update"),
      false,
    );
  });
});

describe("0006_processing_jobs_active_unique.sql and route/UI safety contracts", () => {
  it("0006 migration deduplicates active jobs and enforces a partial unique index", () => {
    const sql = readFileSync(
      "supabase/migrations/0006_processing_jobs_active_unique.sql",
      "utf8",
    );
    const nonComment = sql
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n");
    assert.match(nonComment, /superseded_duplicate/i);
    assert.match(
      nonComment,
      /create unique index if not exists processing_jobs_active_ref_type_uidx\s+on public\.processing_jobs\s*\(reference_id,\s*job_type\)\s+where status in \('pending',\s*'running'\)/i,
    );
  });

  it("retry route enforces references:write auth, UUID validation, generic 500, and status codes", () => {
    const route = readFileSync(
      "src/app/api/references/[id]/retry/route.ts",
      "utf8",
    );
    assert.match(route, /requiredScope:\s*"references:write"/);
    assert.match(route, /isUuid\(rawId\)/);
    assert.match(route, /rawId\.toLowerCase\(\)/);
    assert.match(route, /serviceRole:\s*auth\.authMethod === "api_key"/);
    assert.match(route, /status:\s*404/);
    assert.match(route, /status:\s*400/);
    assert.match(route, /status:\s*409/);
    assert.match(route, /status:\s*202/);
    assert.match(route, /"Failed to queue retry"/);
    assert.equal(route.includes("err.message"), false);
  });

  it("item-detail-view renders extracted content safely without dangerouslySetInnerHTML and respects reduced motion", () => {
    const view = readFileSync(
      "src/components/steal/item-detail-view.tsx",
      "utf8",
    );
    assert.equal(view.includes("dangerouslySetInnerHTML"), false);
    assert.match(view, /Extracted content/);
    assert.match(view, /Derived/);
    assert.match(view, /Retry processing/);
    assert.match(view, /Retry if stuck/);
    assert.match(view, /Reprocess/);
    assert.match(view, /motion-reduce:animate-none/);
  });
});
