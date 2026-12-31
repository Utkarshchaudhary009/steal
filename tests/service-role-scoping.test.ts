import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  createCollection,
  createReference,
  deleteCollection,
  deleteReferences,
  ensureUnsortedCollection,
  getCollectionById,
  getPreferences,
  getReferenceById,
  getReferenceDetailById,
  listCollections,
  listReferences,
  retryReference,
  searchReferences,
  updateCollection,
  updatePreferences,
  updateReference,
} from "../src/lib/db/repository.ts";
import { sanitizeStorageError } from "../src/lib/uploads.ts";

const USER_A = "user_service_scope_a";
const UNSORTED_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_COL_ID = "22222222-2222-4222-8222-222222222222";
const REF_ID = "33333333-3333-4333-8333-333333333333";

const USER_OWNED_TABLES = new Set([
  "references",
  "collections",
  "reference_assets",
  "transcripts",
  "reference_lenses",
  "extracted_content",
  "processing_jobs",
  "user_preferences",
]);

type RecordedCall = {
  table: string;
  op: "select" | "insert" | "update" | "delete" | "upsert";
  filters: { op: string; col: string; val: unknown }[];
  payload?: unknown;
};

function assertQueriesScopedToUser(calls: RecordedCall[], userId: string) {
  assert.ok(calls.length > 0, "Expected at least one recorded query");
  for (const call of calls) {
    if (!USER_OWNED_TABLES.has(call.table)) {
      throw new Error(`Unexpected uncategorized table: ${call.table}`);
    }
    if (call.op === "insert" || call.op === "upsert") {
      const rows = Array.isArray(call.payload) ? call.payload : [call.payload];
      for (const row of rows) {
        assert.equal(
          (row as Record<string, unknown> | undefined)?.user_id,
          userId,
          `${call.op} on ${call.table} must set user_id=${userId}`,
        );
      }
      continue;
    }
    const hasUserEq = call.filters.some(
      (f) => f.op === "eq" && f.col === "user_id" && f.val === userId,
    );
    assert.equal(
      hasUserEq,
      true,
      `${call.op} on ${call.table} omitted .eq("user_id", "${userId}"); filters=${JSON.stringify(call.filters)}`,
    );
  }
}

function makeRefRow(overrides: Record<string, unknown> = {}) {
  const now = "2026-12-30T00:00:00.000Z";
  return {
    id: REF_ID,
    user_id: USER_A,
    collection_id: OTHER_COL_ID,
    source_type: "link",
    source_url: "https://example.com/article",
    original_url: "https://example.com/article",
    canonical_url: null,
    title: "Example Article",
    description: "Grid layout study",
    site_name: "example.com",
    preview_image_url: null,
    user_note: "Great spacing",
    why: "Clean hierarchy",
    source_quote: "Less is more",
    original_source_quote: null,
    status: "completed",
    last_error: null,
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}

function makeCollectionRow(overrides: Record<string, unknown> = {}) {
  const now = "2026-12-30T00:00:00.000Z";
  return {
    id: UNSORTED_ID,
    user_id: USER_A,
    name: "Unsorted",
    color_id: "stone",
    custom_hex: null,
    icon: "Inbox",
    is_system: true,
    system_key: "unsorted",
    sort_order: 0,
    created_at: now,
    ...overrides,
  };
}

function makeRecordingSupabase(options: {
  resolve: (call: RecordedCall) => {
    data: unknown;
    error: { message: string; code?: string } | null;
  };
  createSignedUrls?: (paths: string[]) => Promise<{
    data:
      | { path: string; signedUrl: string | null; error?: string | null }[]
      | null;
    error: { message: string } | null;
  }>;
}) {
  const calls: RecordedCall[] = [];
  const rpcCalls: string[] = [];

  const client = {
    rpc: async (name: string) => {
      rpcCalls.push(name);
      throw new Error(`Unexpected RPC call in service-role mode: ${name}`);
    },
    storage: {
      from: (_bucket: string) => ({
        createSignedUrls:
          options.createSignedUrls ??
          (async (paths: string[]) => ({
            data: paths.map((path) => ({
              path,
              signedUrl: `https://signed.example/${path}?token=secret`,
              error: null,
            })),
            error: null,
          })),
        remove: async (paths: string[]) => ({ data: paths, error: null }),
      }),
    },
    from: (table: string) => {
      const call: RecordedCall = { table, op: "select", filters: [] };
      const execute = async () => {
        calls.push({ ...call, filters: [...call.filters] });
        return options.resolve(call);
      };
      const builder = {
        select: () => builder,
        insert: (payload: unknown) => {
          call.op = "insert";
          call.payload = payload;
          return builder;
        },
        update: (payload: unknown) => {
          call.op = "update";
          call.payload = payload;
          return builder;
        },
        delete: () => {
          call.op = "delete";
          return builder;
        },
        upsert: (payload: unknown) => {
          call.op = "upsert";
          call.payload = payload;
          return builder;
        },
        eq: (col: string, val: unknown) => {
          call.filters.push({ op: "eq", col, val });
          return builder;
        },
        in: (col: string, val: unknown) => {
          call.filters.push({ op: "in", col, val });
          return builder;
        },
        is: (col: string, val: unknown) => {
          call.filters.push({ op: "is", col, val });
          return builder;
        },
        or: (expr: string) => {
          call.filters.push({ op: "or", col: "or", val: expr });
          return builder;
        },
        order: () => builder,
        limit: () => builder,
        range: () => builder,
        maybeSingle: execute,
        single: execute,
        // biome-ignore lint/suspicious/noThenProperty: Mimic PostgREST PromiseLike query builder.
        then: (
          onFulfilled?: (value: unknown) => unknown,
          onRejected?: (reason: unknown) => unknown,
        ) => execute().then(onFulfilled, onRejected),
      };
      return builder;
    },
  };

  return {
    supabase: client as unknown as SupabaseClient,
    calls,
    rpcCalls,
  };
}

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...collectSourceFiles(full));
    } else if (full.endsWith(".ts") || full.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

describe("N1: signed storage URL error surfacing", () => {
  it("sanitizeStorageError redacts URLs and storage paths without crashing on odd shapes", () => {
    const secretPath = `${USER_A}/${REF_ID}/private-screenshot.png`;
    const secretUrl = `https://proj.supabase.co/storage/v1/object/sign/steal-assets/${secretPath}?token=abc123`;
    const sanitized = sanitizeStorageError(
      new Error(`Failed signing ${secretPath} via ${secretUrl}`),
      [secretPath],
    );
    assert.equal(sanitized.includes(USER_A), false);
    assert.equal(sanitized.includes("private-screenshot.png"), false);
    assert.equal(sanitized.includes("abc123"), false);
    assert.match(sanitized, /\[redacted-path\]/);
    assert.match(sanitized, /\[redacted-url\]/);
    assert.equal(sanitizeStorageError("plain error"), "plain error");
    assert.equal(sanitizeStorageError({ message: "obj error" }), "obj error");
    assert.equal(sanitizeStorageError(null), "Unknown storage error");
    assert.equal(sanitizeStorageError("   \n\t  "), "Unknown storage error");

    const encodedPath = encodeURIComponent(secretPath);
    const segmentEncodedPath = secretPath
      .split("/")
      .map((s) => encodeURIComponent(s))
      .join("/");
    const encodedErr = sanitizeStorageError(
      `Denied:\n${encodedPath} and ${segmentEncodedPath} at /storage/v1/object/sign/steal-assets/foo?token=reltok signature=sigval apikey=keyval`,
      [`${USER_A}/${REF_ID}`, secretPath],
    );
    assert.equal(encodedErr.includes("\n"), false);
    assert.equal(encodedErr.includes(USER_A), false);
    assert.equal(encodedErr.includes("private-screenshot.png"), false);
    assert.equal(encodedErr.includes("reltok"), false);
    assert.equal(encodedErr.includes("sigval"), false);
    assert.equal(encodedErr.includes("keyval"), false);
    assert.match(encodedErr, /\[redacted-path\]/);
    assert.match(encodedErr, /\[redacted-url\]/);
    assert.match(encodedErr, /signature=\[redacted\]/);
    assert.match(encodedErr, /apikey=\[redacted\]/);

    // Cover quoted JSON keys/values, colon separators, spaced separators, and escaped quotes.
    const assignmentErr = sanitizeStorageError(
      '{"token":"tok_json_secret","x-amz-signature":"aws\\"escaped_secret"} token = tok_spaced sig: sig_colon \'apikey\': \'key_single\' signature = "sig with space"',
    );
    for (const leaked of [
      "tok_json_secret",
      "escaped_secret",
      "aws",
      "tok_spaced",
      "sig_colon",
      "key_single",
      "sig with space",
    ]) {
      assert.equal(
        assignmentErr.includes(leaked),
        false,
        `Expected "${leaked}" to be redacted from: ${assignmentErr}`,
      );
    }
    assert.match(assignmentErr, /"token":\[redacted\]/);
    assert.match(assignmentErr, /"x-amz-signature":\[redacted\]/);
    assert.match(assignmentErr, /token = \[redacted\]/);
    assert.match(assignmentErr, /sig: \[redacted\]/);
    assert.match(assignmentErr, /'apikey': \[redacted\]/);
    assert.match(assignmentErr, /signature = \[redacted\]/);
  });

  it("logs top-level createSignedUrls error without leaking paths or signed URLs", async () => {
    const assetPath = `${USER_A}/${REF_ID}/cover.png`;
    const fake = makeRecordingSupabase({
      resolve: (call) => {
        if (call.table === "references") {
          return { data: [makeRefRow()], error: null };
        }
        if (call.table === "reference_assets") {
          return {
            data: [
              {
                id: "asset-1",
                reference_id: REF_ID,
                kind: "preview_image",
                bucket: "steal-assets",
                storage_path: assetPath,
                mime_type: "image/png",
                size_bytes: 123,
                display_name: "cover.png",
                duration_sec: null,
              },
            ],
            error: null,
          };
        }
        return { data: [], error: null };
      },
      createSignedUrls: async () => ({
        data: null,
        error: {
          message: `Storage failure for ${assetPath} at https://signed.example/${assetPath}?token=topsecret`,
        },
      }),
    });

    const logged: unknown[][] = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => {
      logged.push(args);
    };
    try {
      const items = await listReferences(fake.supabase, USER_A, UNSORTED_ID);
      assert.equal(items.length, 1);
      assert.equal(items[0].attachments?.[0]?.previewUrl, undefined);
    } finally {
      console.error = origError;
    }

    assert.equal(logged.length, 1);
    const serialized = JSON.stringify(logged[0]);
    assert.match(serialized, /Failed to create signed storage URLs/);
    assert.equal(serialized.includes("topsecret"), false);
    assert.equal(serialized.includes(assetPath), false);
    assert.equal(serialized.includes(USER_A), false);
  });

  it("logs per-item createSignedUrls error while preserving healthy signed URLs", async () => {
    const okPath = `${USER_A}/${REF_ID}/ok.png`;
    const badPath = `${USER_A}/${REF_ID}/missing.png`;
    const okSignedUrl = `https://signed.example/${okPath}?token=healthy`;
    const fake = makeRecordingSupabase({
      resolve: (call) => {
        if (call.table === "references") {
          return { data: [makeRefRow()], error: null };
        }
        if (call.table === "reference_assets") {
          return {
            data: [
              {
                id: "asset-ok",
                reference_id: REF_ID,
                kind: "preview_image",
                bucket: "steal-assets",
                storage_path: okPath,
                mime_type: "image/png",
                size_bytes: 100,
                display_name: "ok.png",
                duration_sec: null,
              },
              {
                id: "asset-bad",
                reference_id: REF_ID,
                kind: "screenshot",
                bucket: "steal-assets",
                storage_path: badPath,
                mime_type: "image/png",
                size_bytes: 200,
                display_name: "missing.png",
                duration_sec: null,
              },
            ],
            error: null,
          };
        }
        return { data: [], error: null };
      },
      createSignedUrls: async () => ({
        data: [
          { path: okPath, signedUrl: okSignedUrl, error: null },
          {
            path: badPath,
            signedUrl: null,
            error: `Object not found: ${badPath} https://signed.example/${badPath}?token=leak`,
          },
        ],
        error: null,
      }),
    });

    const warned: unknown[][] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warned.push(args);
    };
    try {
      const items = await listReferences(fake.supabase, USER_A, UNSORTED_ID);
      assert.equal(items.length, 1);
      assert.equal(items[0].attachments?.[0]?.previewUrl, okSignedUrl);
      assert.equal(items[0].attachments?.[1]?.previewUrl, undefined);
    } finally {
      console.warn = origWarn;
    }

    assert.equal(warned.length, 1);
    const serialized = JSON.stringify(warned[0]);
    assert.match(serialized, /"failedCount":1/);
    assert.match(serialized, /"totalCount":2/);
    assert.equal(serialized.includes("healthy"), false);
    assert.equal(serialized.includes("leak"), false);
    assert.equal(serialized.includes(badPath), false);
    assert.equal(serialized.includes(USER_A), false);
  });

  it("counts missing entries from short createSignedUrls responses and ignores empty error objects", async () => {
    const firstPath = `${USER_A}/${REF_ID}/first.png`;
    const secondPath = `${USER_A}/${REF_ID}/second.png`;
    const thirdPath = `${USER_A}/${REF_ID}/third.png`;
    const fake = makeRecordingSupabase({
      resolve: (call) => {
        if (call.table === "references") {
          return { data: [makeRefRow()], error: null };
        }
        if (call.table === "reference_assets") {
          return {
            data: [
              {
                id: "asset-1",
                reference_id: REF_ID,
                kind: "preview_image",
                bucket: "steal-assets",
                storage_path: firstPath,
                mime_type: "image/png",
                size_bytes: 100,
                display_name: "first.png",
                duration_sec: null,
              },
              {
                id: "asset-2",
                reference_id: REF_ID,
                kind: "screenshot",
                bucket: "steal-assets",
                storage_path: secondPath,
                mime_type: "image/png",
                size_bytes: 200,
                display_name: "second.png",
                duration_sec: null,
              },
              {
                id: "asset-3",
                reference_id: REF_ID,
                kind: "screenshot",
                bucket: "steal-assets",
                storage_path: thirdPath,
                mime_type: "image/png",
                size_bytes: 300,
                display_name: "third.png",
                duration_sec: null,
              },
            ],
            error: null,
          };
        }
        return { data: [], error: null };
      },
      createSignedUrls: async () => ({
        // Return only 2 entries for 3 requested assets, with an empty error object first.
        data: [
          {
            path: firstPath,
            signedUrl: null,
            error: {} as unknown as string,
          },
          {
            path: secondPath,
            signedUrl: null,
            error: `Real failure for ${secondPath}`,
          },
        ],
        error: null,
      }),
    });

    const warned: unknown[][] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warned.push(args);
    };
    try {
      const items = await listReferences(fake.supabase, USER_A, UNSORTED_ID);
      assert.equal(items.length, 1);
      assert.equal(
        items[0].attachments?.every((a) => a.previewUrl === undefined),
        true,
      );
    } finally {
      console.warn = origWarn;
    }

    assert.equal(warned.length, 1);
    const serialized = JSON.stringify(warned[0]);
    assert.match(serialized, /"failedCount":3/);
    assert.match(serialized, /"totalCount":3/);
    assert.match(serialized, /Real failure for \[redacted-path\]/);
    assert.equal(serialized.includes(USER_A), false);
  });

  it("logs when createSignedUrls returns null data with no error object", async () => {
    const assetPath = `${USER_A}/${REF_ID}/null-data.png`;
    const fake = makeRecordingSupabase({
      resolve: (call) => {
        if (call.table === "references") {
          return { data: [makeRefRow()], error: null };
        }
        if (call.table === "reference_assets") {
          return {
            data: [
              {
                id: "asset-null",
                reference_id: REF_ID,
                kind: "preview_image",
                bucket: "steal-assets",
                storage_path: assetPath,
                mime_type: "image/png",
                size_bytes: 123,
                display_name: "null-data.png",
                duration_sec: null,
              },
            ],
            error: null,
          };
        }
        return { data: [], error: null };
      },
      createSignedUrls: async () => ({
        data: null,
        error: null,
      }),
    });

    const logged: unknown[][] = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => {
      logged.push(args);
    };
    try {
      const items = await listReferences(fake.supabase, USER_A, UNSORTED_ID);
      assert.equal(items.length, 1);
      assert.equal(items[0].attachments?.[0]?.previewUrl, undefined);
    } finally {
      console.error = origError;
    }

    assert.equal(logged.length, 1);
    assert.match(JSON.stringify(logged[0]), /Missing signed URL response/);
  });
});

describe("service-role user_id scoping guard", () => {
  it("fails when a user-owned query omits or mismatches user_id", () => {
    assert.throws(() =>
      assertQueriesScopedToUser(
        [{ table: "references", op: "select", filters: [] }],
        USER_A,
      ),
    );
    assert.throws(() =>
      assertQueriesScopedToUser(
        [
          {
            table: "references",
            op: "delete",
            filters: [{ op: "eq", col: "user_id", val: "user_other" }],
          },
        ],
        USER_A,
      ),
    );
    assert.throws(() =>
      assertQueriesScopedToUser(
        [
          {
            table: "processing_jobs",
            op: "insert",
            filters: [],
            payload: { reference_id: REF_ID },
          },
        ],
        USER_A,
      ),
    );
  });

  it("scopes every repository operation to user_id and avoids JWT RPCs in service-role mode", async () => {
    const repoOptions = { serviceRole: true };
    let unsortedLookupCount = 0;
    let retryRefSelectCount = 0;
    let failNextJobInsert = false;

    const fake = makeRecordingSupabase({
      resolve: (call) => {
        if (call.table === "collections") {
          if (call.op === "select") {
            const isUnsortedCheck = call.filters.some(
              (f) => f.col === "system_key" && f.val === "unsorted",
            );
            if (isUnsortedCheck) {
              unsortedLookupCount += 1;
              if (unsortedLookupCount === 1) {
                return { data: null, error: null };
              }
              return { data: makeCollectionRow(), error: null };
            }
            const isOwnerCheck = call.filters.some(
              (f) => f.col === "id" && f.val === OTHER_COL_ID,
            );
            if (isOwnerCheck) {
              return {
                data: makeCollectionRow({
                  id: OTHER_COL_ID,
                  name: "Design",
                  is_system: false,
                  system_key: null,
                }),
                error: null,
              };
            }
            return { data: [makeCollectionRow()], error: null };
          }
          if (call.op === "insert") {
            return {
              data: makeCollectionRow({
                id: OTHER_COL_ID,
                name: "Design",
                is_system: false,
                system_key: null,
              }),
              error: null,
            };
          }
          if (call.op === "update") {
            return {
              data: makeCollectionRow({
                id: OTHER_COL_ID,
                name: "Renamed",
                is_system: false,
                system_key: null,
              }),
              error: null,
            };
          }
          return { data: null, error: null };
        }
        if (call.table === "references") {
          if (call.op === "select") {
            const hasId = call.filters.some((f) => f.col === "id");
            if (hasId) {
              retryRefSelectCount += 1;
              return {
                data: makeRefRow({
                  status: retryRefSelectCount % 2 === 0 ? "running" : "failed",
                }),
                error: null,
              };
            }
            return { data: [makeRefRow()], error: null };
          }
          if (call.op === "insert" || call.op === "update") {
            return { data: makeRefRow(), error: null };
          }
          return { data: null, error: null };
        }
        if (call.table === "processing_jobs") {
          if (call.op === "insert") {
            if (failNextJobInsert) {
              failNextJobInsert = false;
              return { data: null, error: { message: "enqueue failed" } };
            }
            return { data: { id: "job-1", status: "pending" }, error: null };
          }
          return { data: [], error: null };
        }
        if (call.table === "reference_assets") {
          return { data: [], error: null };
        }
        if (call.table === "transcripts") {
          return { data: null, error: null };
        }
        if (call.table === "reference_lenses") {
          return { data: null, error: null };
        }
        if (call.table === "extracted_content") {
          return { data: null, error: null };
        }
        if (call.table === "user_preferences") {
          return { data: null, error: null };
        }
        return { data: [], error: null };
      },
    });

    await ensureUnsortedCollection(fake.supabase, USER_A, repoOptions);

    // Also exercise the 23505 race-recovery path in ensureUnsortedCollection.
    let raceLookups = 0;
    const raceFake = makeRecordingSupabase({
      resolve: (call) => {
        if (call.table === "collections" && call.op === "select") {
          raceLookups += 1;
          return {
            data: raceLookups === 1 ? null : makeCollectionRow(),
            error: null,
          };
        }
        if (call.table === "collections" && call.op === "insert") {
          return { data: null, error: { message: "duplicate", code: "23505" } };
        }
        return { data: [], error: null };
      },
    });
    await ensureUnsortedCollection(raceFake.supabase, USER_A, repoOptions);
    assert.equal(raceFake.rpcCalls.length, 0);
    assertQueriesScopedToUser(raceFake.calls, USER_A);

    // Also exercise the retryReference concurrent-update recheck path.
    let retryRecheckRefUpdates = 0;
    const retryRecheckFake = makeRecordingSupabase({
      resolve: (call) => {
        if (call.table === "references" && call.op === "select") {
          return { data: makeRefRow({ status: "failed" }), error: null };
        }
        if (call.table === "references" && call.op === "update") {
          retryRecheckRefUpdates += 1;
          return { data: null, error: null };
        }
        if (call.table === "processing_jobs" && call.op === "insert") {
          return {
            data: { id: "job-recheck", status: "pending" },
            error: null,
          };
        }
        return { data: [], error: null };
      },
    });
    const recheckRes = await retryReference(
      retryRecheckFake.supabase,
      USER_A,
      REF_ID,
      UNSORTED_ID,
    );
    assert.equal(recheckRes.ok, true);
    assert.equal(retryRecheckRefUpdates, 1);
    assertQueriesScopedToUser(retryRecheckFake.calls, USER_A);
    await listCollections(fake.supabase, USER_A, repoOptions);
    await createCollection(fake.supabase, USER_A, {
      name: "Design",
      colorId: "stone",
      customHex: null,
      icon: "Folder",
    });
    await updateCollection(fake.supabase, USER_A, OTHER_COL_ID, {
      name: "Renamed",
    });
    await deleteCollection(fake.supabase, USER_A, OTHER_COL_ID);
    await listReferences(fake.supabase, USER_A, UNSORTED_ID, 25, {
      kind: "link",
      collectionId: OTHER_COL_ID,
      offset: 5,
    });
    await listReferences(fake.supabase, USER_A, UNSORTED_ID, 25, {
      collectionId: UNSORTED_ID,
    });
    await getReferenceDetailById(fake.supabase, USER_A, REF_ID, UNSORTED_ID);
    await getCollectionById(fake.supabase, USER_A, OTHER_COL_ID, repoOptions);
    await getReferenceById(fake.supabase, USER_A, REF_ID, UNSORTED_ID);
    await retryReference(fake.supabase, USER_A, REF_ID, UNSORTED_ID);
    await createReference(
      fake.supabase,
      USER_A,
      {
        sourceType: "link",
        sourceUrl: "https://example.com",
        siteName: "example.com",
        title: "Saved",
        userNote: "",
        why: "",
        collectionId: OTHER_COL_ID,
      },
      UNSORTED_ID,
    );
    failNextJobInsert = true;
    await createReference(
      fake.supabase,
      USER_A,
      {
        sourceType: "link",
        sourceUrl: "https://example.com/fail",
        siteName: "example.com",
        title: "Fail job",
        userNote: "",
        why: "",
        collectionId: OTHER_COL_ID,
      },
      UNSORTED_ID,
    );
    await updateReference(
      fake.supabase,
      USER_A,
      REF_ID,
      {
        title: "Updated",
        sourceQuote: "New quote",
        collectionId: OTHER_COL_ID,
      },
      UNSORTED_ID,
    );
    await deleteReferences(fake.supabase, USER_A, [REF_ID]);
    await searchReferences(
      fake.supabase,
      USER_A,
      UNSORTED_ID,
      { query: "", kind: "all" },
      repoOptions,
    );
    await searchReferences(
      fake.supabase,
      USER_A,
      UNSORTED_ID,
      { query: "spacing", kind: "link", collectionId: OTHER_COL_ID },
      repoOptions,
    );
    await getPreferences(fake.supabase, USER_A);
    await updatePreferences(fake.supabase, USER_A, { soundEnabled: false });

    assert.equal(fake.rpcCalls.length, 0);
    assertQueriesScopedToUser(fake.calls, USER_A);
  });

  it("keeps direct DB .from() and .rpc() calls confined to audited files and scoped in routes", () => {
    const files = collectSourceFiles("src");
    const allowedDirectDbFiles = new Set([
      "src/lib/db/repository.ts",
      "src/app/api/references/[id]/assets/route.ts",
      "src/app/api/webhooks/clerk/route.ts",
    ]);

    const dbCallPattern = /([A-Za-z0-9_$]+)?\s*\??\.\s*(from|rpc)\s*\(/g;
    const nonDbReceivers = new Set([
      "storage",
      "Array",
      "Buffer",
      "Set",
      "Uint8Array",
    ]);

    for (const file of files) {
      const normalized = file.replaceAll("\\", "/");
      const src = readFileSync(file, "utf8");
      const stripped = src
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/.*$/gm, "$1");

      for (const match of stripped.matchAll(dbCallPattern)) {
        const receiver = match[1] ?? "";
        const method = match[2];
        const idx = match.index ?? 0;
        const prefix = stripped.slice(Math.max(0, idx - 24), idx);
        if (method === "from") {
          if (nonDbReceivers.has(receiver)) continue;
          if (/\.storage\s*\??\.\s*$/.test(prefix + receiver)) continue;
        }
        const lineNo = stripped.slice(0, idx).split("\n").length;
        if (method === "rpc") {
          assert.equal(
            normalized,
            "src/lib/db/repository.ts",
            `Unexpected .rpc() call in ${normalized}:${lineNo}`,
          );
          continue;
        }
        assert.equal(
          allowedDirectDbFiles.has(normalized),
          true,
          `Unexpected direct DB .from() call in ${normalized}:${lineNo}`,
        );
      }
    }

    // Verify every direct DB .from("<table>") chain in non-repository route files
    // scopes by the expected authenticated user identity (not just column name).
    function assertRouteQueriesScoped(
      src: string,
      routeFile: string,
      allowedUserIdExprs: ReadonlySet<string>,
    ) {
      const stripped = src
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/.*$/gm, "$1");
      const matches = [
        ...stripped.matchAll(/\??\.\s*from\s*\(\s*["']([^"']+)["']\s*\)/g),
      ];
      assert.ok(
        matches.length > 0,
        `Expected DB .from() calls in ${routeFile}`,
      );
      for (const match of matches) {
        const table = match[1];
        assert.ok(
          USER_OWNED_TABLES.has(table),
          `Unexpected uncategorized table "${table}" in ${routeFile}`,
        );
        const start = match.index ?? 0;
        const statementEnd = stripped.indexOf(";", start);
        const chain = stripped.slice(
          start,
          statementEnd === -1 ? undefined : statementEnd,
        );
        const insertMatches = [
          ...chain.matchAll(
            /\.insert\s*\(\s*\{[\s\S]*?\buser_id\s*:\s*([^,\n}]+)/g,
          ),
        ].map((m) => m[1].trim());
        const eqMatches = [
          ...chain.matchAll(/\.eq\s*\(\s*["']user_id["']\s*,\s*([^,\n)]+)/g),
        ].map((m) => m[1].trim());
        const hasValidInsert = insertMatches.some((expr) =>
          allowedUserIdExprs.has(expr),
        );
        const hasValidEq = eqMatches.some((expr) =>
          allowedUserIdExprs.has(expr),
        );
        assert.equal(
          hasValidInsert || hasValidEq,
          true,
          `DB query on "${table}" in ${routeFile} must scope user_id to ${[...allowedUserIdExprs].join(" | ")}:\n${chain}`,
        );
      }
    }

    // Negative controls: mismatched filter/insert identities must be rejected.
    assert.throws(() =>
      assertRouteQueriesScoped(
        'await supabase.from("references").select("id").eq("user_id", "user_other");',
        "negative-control-eq.ts",
        new Set(["auth.userId"]),
      ),
    );
    assert.throws(() =>
      assertRouteQueriesScoped(
        'await supabase.from("references").select("id").eq("user_id", otherUserId);',
        "negative-control-var.ts",
        new Set(["auth.userId"]),
      ),
    );
    assert.throws(() =>
      assertRouteQueriesScoped(
        'await supabase.from("reference_assets").insert({ reference_id: id, user_id: "user_other" });',
        "negative-control-insert.ts",
        new Set(["params.userId"]),
      ),
    );

    const routeExpectations: { file: string; allowed: string[] }[] = [
      {
        file: "src/app/api/references/[id]/assets/route.ts",
        allowed: ["auth.userId", "params.userId"],
      },
      {
        file: "src/app/api/webhooks/clerk/route.ts",
        allowed: ["userId"],
      },
    ];
    for (const { file, allowed } of routeExpectations) {
      const src = readFileSync(file, "utf8");
      assertRouteQueriesScoped(src, file, new Set(allowed));
    }

    // Ensure every caller of recordAssetAndRespond passes auth.userId.
    const assetsSrc = readFileSync(
      "src/app/api/references/[id]/assets/route.ts",
      "utf8",
    );
    const assetHelperCalls = [
      ...assetsSrc.matchAll(
        /(?<!function\s+)recordAssetAndRespond\s*\([\s\S]*?\}\s*\);/g,
      ),
    ];
    assert.equal(assetHelperCalls.length, 2);
    for (const call of assetHelperCalls) {
      assert.match(call[0], /\buserId:\s*auth\.userId\b/);
    }
  });
});
