import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import ts from "typescript";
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
import { callMcpTool } from "../src/lib/mcp/tools.ts";

const USER_ID = "user_sr_owner";
const UNSORTED_ID = "00000000-0000-4000-8000-000000000001";
const COL_ID = "11111111-1111-4111-8111-111111111111";
const REF_ID = "22222222-2222-4222-8222-222222222222";
const JOB_ID = "33333333-3333-4333-8333-333333333333";

const USER_OWNED_TABLES = new Set([
  "references",
  "reference_assets",
  "extracted_content",
  "transcripts",
  "reference_lenses",
  "processing_jobs",
  "collections",
  "user_preferences",
]);

const JWT_ONLY_RPCS = new Set([
  "ensure_unsorted_collection",
  "search_references",
]);

type DbCall = {
  table: string;
  op: "select" | "insert" | "update" | "delete" | "upsert";
  eqFilters: Array<{ col: string; val: unknown }>;
  single: boolean;
  payload?: unknown;
};

type StorageCall = {
  op: "createSignedUrls" | "remove";
  bucket: string;
  paths: string[];
};

function assertServiceRoleUserScoping(
  calls: DbCall[],
  rpcs: string[],
  storageCalls: StorageCall[],
  expectedUserId: string,
): void {
  for (const rpc of rpcs) {
    assert.equal(
      JWT_ONLY_RPCS.has(rpc),
      false,
      `Service-role mode must not call JWT-dependent RPC "${rpc}"`,
    );
  }

  for (const call of calls) {
    if (!USER_OWNED_TABLES.has(call.table)) continue;

    if (call.op === "insert" || call.op === "upsert") {
      const rows = Array.isArray(call.payload) ? call.payload : [call.payload];
      assert.ok(
        rows.length > 0,
        `${call.op} on "${call.table}" must include a non-empty payload`,
      );
      for (const row of rows) {
        const record =
          row && typeof row === "object"
            ? (row as Record<string, unknown>)
            : null;
        assert.equal(
          record?.user_id,
          expectedUserId,
          `${call.op} on "${call.table}" must set user_id to ${expectedUserId}`,
        );
      }
      continue;
    }

    const hasUserFilter = call.eqFilters.some(
      (f) => f.col === "user_id" && f.val === expectedUserId,
    );
    assert.equal(
      hasUserFilter,
      true,
      `${call.op} on "${call.table}" must filter by .eq("user_id", "${expectedUserId}") (got ${JSON.stringify(call.eqFilters)})`,
    );
  }

  for (const sc of storageCalls) {
    assert.equal(
      sc.bucket,
      "steal-assets",
      `Storage ${sc.op} must target steal-assets, got ${sc.bucket}`,
    );
    for (const path of sc.paths) {
      assert.equal(
        path.startsWith(`${expectedUserId}/`),
        true,
        `Storage ${sc.op} path must stay under ${expectedUserId}/, got ${path}`,
      );
    }
  }
}

function makeCollectionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: COL_ID,
    user_id: USER_ID,
    name: "Design",
    color_id: "stone",
    custom_hex: null,
    icon: "Folder",
    is_system: false,
    system_key: null,
    sort_order: 100,
    ...overrides,
  };
}

function makeReferenceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: REF_ID,
    user_id: USER_ID,
    collection_id: COL_ID,
    source_type: "link",
    source_url: "https://example.com",
    original_url: "https://example.com",
    canonical_url: null,
    title: "Example grid",
    description: "Editorial layout",
    site_name: "example.com",
    preview_image_url: null,
    user_note: "Great grid",
    why: "Layout",
    source_quote: "Original quote",
    original_source_quote: null,
    status: "failed",
    last_error: "timeout",
    created_at: "2026-12-30T00:00:00.000Z",
    updated_at: "2026-12-30T00:00:00.000Z",
    ...overrides,
  };
}

function makeRecordingClient(
  resolve: (call: DbCall) => {
    data: unknown;
    error: { message: string; code?: string } | null;
  },
) {
  const calls: DbCall[] = [];
  const rpcs: string[] = [];
  const storageCalls: StorageCall[] = [];

  const client = {
    rpc: async (name: string) => {
      rpcs.push(name);
      return { data: UNSORTED_ID, error: null };
    },
    storage: {
      from: (bucket: string) => ({
        createSignedUrls: async (paths: string[]) => {
          storageCalls.push({ op: "createSignedUrls", bucket, paths });
          return {
            data: paths.map((p) => ({
              path: p,
              signedUrl: `https://signed.example/${p}`,
              error: null,
            })),
            error: null,
          };
        },
        remove: async (paths: string[]) => {
          storageCalls.push({ op: "remove", bucket, paths });
          return { data: paths, error: null };
        },
      }),
    },
    from: (table: string) => {
      const call: DbCall = {
        table,
        op: "select",
        eqFilters: [],
        single: false,
      };
      const execute = async () => {
        const snapshot: DbCall = { ...call, eqFilters: [...call.eqFilters] };
        calls.push(snapshot);
        return resolve(snapshot);
      };
      const executeSingle = async () => {
        call.single = true;
        return execute();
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
          call.eqFilters.push({ col, val });
          return builder;
        },
        in: () => builder,
        is: () => builder,
        or: () => builder,
        order: () => builder,
        limit: () => builder,
        range: () => builder,
        maybeSingle: executeSingle,
        single: executeSingle,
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
    rpcs,
    storageCalls,
  };
}

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

describe("service-role user_id scoping guardrails", () => {
  it("checker fails when a user-owned query omits user_id or calls a JWT RPC", () => {
    assert.throws(
      () =>
        assertServiceRoleUserScoping(
          [{ table: "references", op: "select", eqFilters: [], single: false }],
          [],
          [],
          USER_ID,
        ),
      /must filter by \.eq\("user_id"/,
    );
    assert.throws(
      () =>
        assertServiceRoleUserScoping(
          [
            {
              table: "references",
              op: "update",
              eqFilters: [{ col: "user_id", val: "user_other" }],
              single: false,
            },
          ],
          [],
          [],
          USER_ID,
        ),
      /must filter by \.eq\("user_id"/,
    );
    assert.throws(
      () =>
        assertServiceRoleUserScoping(
          [
            {
              table: "processing_jobs",
              op: "insert",
              eqFilters: [],
              single: true,
              payload: { reference_id: REF_ID },
            },
          ],
          [],
          [],
          USER_ID,
        ),
      /must set user_id/,
    );
    assert.throws(
      () =>
        assertServiceRoleUserScoping(
          [],
          ["ensure_unsorted_collection"],
          [],
          USER_ID,
        ),
      /JWT-dependent RPC/,
    );
    assert.throws(
      () =>
        assertServiceRoleUserScoping(
          [],
          [],
          [
            {
              op: "remove",
              bucket: "steal-assets",
              paths: ["user_other/ref/a.png"],
            },
          ],
          USER_ID,
        ),
      /must stay under/,
    );
  });

  it("scopes every repository operation executed in service-role mode by user_id", async () => {
    const safePath = `${USER_ID}/${REF_ID}/img.png`;
    let ensureInsertAttempt = 0;
    let retryUpdateAttempt = 0;
    let createJobFail = false;

    const recorder = makeRecordingClient((call) => {
      if (call.table === "collections") {
        if (call.op === "insert") {
          ensureInsertAttempt += 1;
          if (ensureInsertAttempt === 1) {
            return { data: null, error: { message: "dup", code: "23505" } };
          }
          return {
            data: makeCollectionRow({
              is_system: true,
              system_key: "unsorted",
            }),
            error: null,
          };
        }
        if (call.op === "select") {
          if (
            call.eqFilters.some(
              (f) => f.col === "system_key" && f.val === "unsorted",
            )
          ) {
            return ensureInsertAttempt === 0
              ? { data: null, error: null }
              : {
                  data: makeCollectionRow({
                    id: UNSORTED_ID,
                    is_system: true,
                    system_key: "unsorted",
                  }),
                  error: null,
                };
          }
          const row = makeCollectionRow();
          return { data: call.single ? row : [row], error: null };
        }
        if (call.op === "update") {
          return { data: makeCollectionRow({ name: "Renamed" }), error: null };
        }
        return { data: null, error: null };
      }

      if (call.table === "references") {
        if (call.op === "insert") {
          return {
            data: call.single ? makeReferenceRow() : [makeReferenceRow()],
            error: null,
          };
        }
        if (call.op === "update") {
          retryUpdateAttempt += 1;
          if (retryUpdateAttempt === 1) {
            // Force retryReference's concurrent-update recheck branch.
            return { data: null, error: null };
          }
          return { data: makeReferenceRow({ status: "pending" }), error: null };
        }
        if (call.op === "delete") {
          return { data: null, error: null };
        }
        return {
          data: call.single ? makeReferenceRow() : [makeReferenceRow()],
          error: null,
        };
      }

      if (call.table === "processing_jobs") {
        if (call.op === "insert") {
          if (createJobFail) {
            return { data: null, error: { message: "queue down" } };
          }
          return { data: { id: JOB_ID, status: "pending" }, error: null };
        }
        return { data: [], error: null };
      }

      if (call.table === "reference_assets") {
        return {
          data: [
            {
              id: "asset-1",
              reference_id: REF_ID,
              kind: "preview_image",
              bucket: "steal-assets",
              storage_path: safePath,
              mime_type: "image/png",
              size_bytes: 12,
              display_name: "img.png",
              duration_sec: null,
            },
          ],
          error: null,
        };
      }

      if (call.table === "user_preferences") {
        return {
          data: { sound_enabled: true, avatar_pack: "classic" },
          error: null,
        };
      }

      return { data: [], error: null };
    });

    const opts = { serviceRole: true };
    // First call hits 23505 race retry; second call exercises non-race insert success.
    await ensureUnsortedCollection(recorder.supabase, USER_ID, opts);
    ensureInsertAttempt = 1;
    const happyEnsureRecorder = makeRecordingClient((call) => {
      if (call.op === "select") return { data: null, error: null };
      return {
        data: makeCollectionRow({
          id: UNSORTED_ID,
          is_system: true,
          system_key: "unsorted",
        }),
        error: null,
      };
    });
    await ensureUnsortedCollection(happyEnsureRecorder.supabase, USER_ID, opts);
    await listCollections(recorder.supabase, USER_ID, opts);
    await createCollection(recorder.supabase, USER_ID, {
      name: "Type",
      colorId: "stone",
      customHex: null,
      icon: "Folder",
    });
    await updateCollection(recorder.supabase, USER_ID, COL_ID, {
      name: "Renamed",
    });
    await deleteCollection(recorder.supabase, USER_ID, COL_ID);
    await getCollectionById(recorder.supabase, USER_ID, COL_ID, {
      ...opts,
      limit: 10,
      offset: 0,
    });
    await listReferences(recorder.supabase, USER_ID, UNSORTED_ID, 20, {
      kind: "link",
      collectionId: UNSORTED_ID,
      offset: 5,
    });
    await getReferenceById(recorder.supabase, USER_ID, REF_ID, UNSORTED_ID);
    await getReferenceDetailById(
      recorder.supabase,
      USER_ID,
      REF_ID,
      UNSORTED_ID,
    );
    await retryReference(recorder.supabase, USER_ID, REF_ID, UNSORTED_ID);
    await createReference(
      recorder.supabase,
      USER_ID,
      {
        sourceType: "link",
        sourceUrl: "https://example.com",
        siteName: "example.com",
        title: "Example",
        userNote: "",
        why: "",
        collectionId: COL_ID,
      },
      UNSORTED_ID,
    );
    createJobFail = true;
    await createReference(
      recorder.supabase,
      USER_ID,
      {
        sourceType: "link",
        sourceUrl: "https://example.com",
        siteName: "example.com",
        title: "Example 2",
        userNote: "",
        why: "",
        collectionId: null,
      },
      UNSORTED_ID,
    );
    createJobFail = false;
    await updateReference(
      recorder.supabase,
      USER_ID,
      REF_ID,
      { sourceQuote: "Updated quote", collectionId: COL_ID },
      UNSORTED_ID,
    );
    await deleteReferences(recorder.supabase, USER_ID, [REF_ID]);
    await getPreferences(recorder.supabase, USER_ID);
    await updatePreferences(recorder.supabase, USER_ID, {
      soundEnabled: false,
    });

    // Exercise searchReferences empty query + keyword + chunked >100 refs path.
    const manyRefs = Array.from({ length: 105 }, (_, i) =>
      makeReferenceRow({
        id: `44444444-4444-4444-8444-${String(i).padStart(12, "0")}`,
        title: `Grid item ${i}`,
      }),
    );
    const searchRecorder = makeRecordingClient((call) => {
      if (call.table === "references") return { data: manyRefs, error: null };
      if (call.table === "collections")
        return { data: [makeCollectionRow()], error: null };
      return { data: [], error: null };
    });
    await searchReferences(
      searchRecorder.supabase,
      USER_ID,
      UNSORTED_ID,
      { query: "", kind: "all", collectionId: UNSORTED_ID },
      opts,
    );
    await searchReferences(
      searchRecorder.supabase,
      USER_ID,
      UNSORTED_ID,
      { query: "grid", kind: "link", collectionId: COL_ID },
      opts,
    );

    const allCalls = [
      ...recorder.calls,
      ...happyEnsureRecorder.calls,
      ...searchRecorder.calls,
    ];
    const allRpcs = [
      ...recorder.rpcs,
      ...happyEnsureRecorder.rpcs,
      ...searchRecorder.rpcs,
    ];
    const allStorage = [
      ...recorder.storageCalls,
      ...happyEnsureRecorder.storageCalls,
      ...searchRecorder.storageCalls,
    ];

    assert.ok(
      allCalls.length >= 40,
      `Expected >=40 DB calls, got ${allCalls.length}`,
    );
    assert.ok(
      allStorage.length >= 2,
      `Expected storage calls to be recorded, got ${allStorage.length}`,
    );
    assertServiceRoleUserScoping(allCalls, allRpcs, allStorage, USER_ID);
  });

  it("scopes every MCP tool invocation with API-key auth by user_id", async () => {
    const recorder = makeRecordingClient((call) => {
      if (call.table === "collections") {
        const col = makeCollectionRow({
          id: UNSORTED_ID,
          is_system: true,
          system_key: "unsorted",
        });
        return {
          data: call.single ? col : [col],
          error: null,
        };
      }
      if (call.table === "references") {
        const ref = makeReferenceRow();
        return {
          data: call.single ? ref : [ref],
          error: null,
        };
      }
      if (call.table === "processing_jobs") {
        return call.op === "insert"
          ? { data: { id: JOB_ID, status: "pending" }, error: null }
          : { data: [], error: null };
      }
      return { data: [], error: null };
    });

    const auth = {
      supabase: recorder.supabase,
      userId: USER_ID,
      authMethod: "api_key" as const,
      scopes: ["references:read", "references:write"],
    };

    const callsToRun: Array<[string, Record<string, unknown>]> = [
      ["search_references", { query: "grid" }],
      ["list_references", { limit: 10, offset: 0 }],
      ["get_reference", { id: REF_ID }],
      ["list_collections", {}],
      ["get_collection", { id: UNSORTED_ID }],
      ["add_reference", { kind: "note", title: "Note", note: "Body" }],
      ["add_reference", { kind: "link", url: "https://example.com" }],
      ["retry_reference", { id: REF_ID }],
    ];
    for (const [tool, args] of callsToRun) {
      const outcome = await callMcpTool(auth, tool, args);
      assert.equal(outcome.kind, "result", `Expected result for ${tool}`);
    }

    assert.ok(recorder.calls.length >= 15);
    assertServiceRoleUserScoping(
      recorder.calls,
      recorder.rpcs,
      recorder.storageCalls,
      USER_ID,
    );
  });

  it("AST-checks direct non-repository queries, JWT RPCs, and per-call serviceRole forwarding", () => {
    const SERVICE_ROLE_AWARE_FNS = new Set([
      "ensureUnsortedCollection",
      "listCollections",
      "getCollectionById",
      "searchReferences",
    ]);

    const hasServiceRoleTrueForApiKey = (node: ts.ObjectLiteralExpression) =>
      node.properties.some(
        (prop) =>
          ts.isPropertyAssignment(prop) &&
          ts.isIdentifier(prop.name) &&
          prop.name.text === "serviceRole" &&
          prop.initializer.getText().replace(/\s+/g, " ") ===
            'auth.authMethod === "api_key"',
      );

    const hasEqUserId = (chain: ts.CallExpression[]): boolean =>
      chain.some((call) => {
        if (
          !ts.isPropertyAccessExpression(call.expression) ||
          call.expression.name.text !== "eq"
        ) {
          return false;
        }
        const firstArg = call.arguments[0];
        return (
          firstArg !== undefined &&
          ts.isStringLiteral(firstArg) &&
          firstArg.text === "user_id"
        );
      });

    const hasInsertUserId = (call: ts.CallExpression): boolean => {
      const arg = call.arguments[0];
      if (!arg || !ts.isObjectLiteralExpression(arg)) return false;
      return arg.properties.some(
        (prop) =>
          (ts.isPropertyAssignment(prop) ||
            ts.isShorthandPropertyAssignment(prop)) &&
          ts.isIdentifier(prop.name) &&
          prop.name.text === "user_id",
      );
    };

    const collectFluentChain = (node: ts.Node): ts.CallExpression[] => {
      const chain: ts.CallExpression[] = [];
      let cur: ts.Node = node;
      while (cur.parent) {
        if (
          ts.isPropertyAccessExpression(cur.parent) &&
          cur.parent.expression === cur &&
          cur.parent.parent &&
          ts.isCallExpression(cur.parent.parent)
        ) {
          chain.push(cur.parent.parent);
          cur = cur.parent.parent;
          continue;
        }
        break;
      }
      return chain;
    };

    const files = [
      ...collectTsFiles("src/app/api"),
      ...collectTsFiles("src/lib"),
    ].filter((f) => f !== "src/lib/db/repository.ts");

    let checkedDirectQueries = 0;
    let checkedRouteCalls = 0;

    for (const file of files) {
      const src = readFileSync(file, "utf8");
      const sf = ts.createSourceFile(
        file,
        src,
        ts.ScriptTarget.Latest,
        true,
        file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );
      const isApiRoute = file.startsWith("src/app/api/");
      const usesRequireAuth = src.includes("requireAuthenticatedSupabase");
      const serviceRoleOptionVars = new Set<string>();

      const collectVars = (node: ts.Node) => {
        if (
          ts.isVariableDeclaration(node) &&
          ts.isIdentifier(node.name) &&
          node.initializer &&
          ts.isObjectLiteralExpression(node.initializer) &&
          hasServiceRoleTrueForApiKey(node.initializer)
        ) {
          serviceRoleOptionVars.add(node.name.text);
        }
        ts.forEachChild(node, collectVars);
      };
      collectVars(sf);

      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node)) {
          // Flag any JWT-only RPC called outside repository.ts.
          if (
            ts.isPropertyAccessExpression(node.expression) &&
            node.expression.name.text === "rpc"
          ) {
            const rpcArg = node.arguments[0];
            if (rpcArg && ts.isStringLiteral(rpcArg)) {
              assert.equal(
                JWT_ONLY_RPCS.has(rpcArg.text),
                false,
                `Non-repository file ${file} must not call JWT-dependent RPC "${rpcArg.text}"`,
              );
            }
          }

          // Check direct .from("<table>") queries on user-owned tables.
          if (
            ts.isPropertyAccessExpression(node.expression) &&
            node.expression.name.text === "from"
          ) {
            const tableArg = node.arguments[0];
            if (
              tableArg &&
              ts.isStringLiteral(tableArg) &&
              USER_OWNED_TABLES.has(tableArg.text)
            ) {
              checkedDirectQueries += 1;
              const chain = collectFluentChain(node);
              const mutationCall = chain.find(
                (c) =>
                  ts.isPropertyAccessExpression(c.expression) &&
                  (c.expression.name.text === "insert" ||
                    c.expression.name.text === "upsert"),
              );
              if (mutationCall) {
                assert.equal(
                  hasInsertUserId(mutationCall),
                  true,
                  `Direct ${tableArg.text} insert/upsert in ${file} must set user_id`,
                );
              } else {
                assert.equal(
                  hasEqUserId(chain),
                  true,
                  `Direct ${tableArg.text} query in ${file} must chain .eq("user_id", ...)`,
                );
              }
            }
          }

          // Check EVERY call site of service-role-aware repo helpers in API routes.
          if (
            isApiRoute &&
            usesRequireAuth &&
            ts.isIdentifier(node.expression) &&
            SERVICE_ROLE_AWARE_FNS.has(node.expression.text)
          ) {
            checkedRouteCalls += 1;
            const fnName = node.expression.text;
            const optsArgIndex =
              fnName === "searchReferences"
                ? 4
                : fnName === "getCollectionById"
                  ? 3
                  : 2;
            const optsArg = node.arguments[optsArgIndex];
            const valid =
              optsArg !== undefined &&
              ((ts.isObjectLiteralExpression(optsArg) &&
                hasServiceRoleTrueForApiKey(optsArg)) ||
                (ts.isIdentifier(optsArg) &&
                  serviceRoleOptionVars.has(optsArg.text)));
            assert.equal(
              valid,
              true,
              `API route ${file} calls ${fnName} without forwarding serviceRole: auth.authMethod === "api_key"`,
            );
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }

    assert.ok(
      checkedDirectQueries >= 8,
      `Expected >=8 direct queries checked outside repository.ts, got ${checkedDirectQueries}`,
    );
    assert.ok(
      checkedRouteCalls >= 7,
      `Expected >=7 API route service-role call sites checked, got ${checkedRouteCalls}`,
    );
  });
});
