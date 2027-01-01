import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  handleMcpHttpRequest,
  mcpMethodNotAllowedResponse,
} from "../src/lib/mcp/http.ts";
import {
  DEFAULT_PROTOCOL_VERSION,
  handleMcpPayload,
  isAllowedMcpOrigin,
  isSupportedProtocolVersion,
  JSON_RPC_ERRORS,
  MAX_MCP_BODY_BYTES,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "../src/lib/mcp/server.ts";
import { MCP_TOOLS, type McpAuthContext } from "../src/lib/mcp/tools.ts";
import { resolveAuthenticatedSupabase } from "../src/lib/supabase/api-auth-core.ts";

const USER_A = "user_alice_123";
const USER_B = "user_bob_456";
const UNSORTED_ID = "00000000-0000-4000-8000-000000000001";
const COLLECTION_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_COLLECTION_ID = "22222222-2222-4222-8222-222222222222";
const REF_A_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const REF_B_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const JOB_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ASSET_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

type TableRow = Record<string, unknown>;

type FakeStore = {
  collections: TableRow[];
  references: TableRow[];
  reference_assets: TableRow[];
  extracted_content: TableRow[];
  transcripts: TableRow[];
  reference_lenses: TableRow[];
  processing_jobs: TableRow[];
};

function makeSeededStore(): FakeStore {
  return {
    collections: [
      {
        id: UNSORTED_ID,
        user_id: USER_A,
        name: "Unsorted",
        color_id: "stone",
        custom_hex: null,
        icon: "Inbox",
        is_system: true,
        system_key: "unsorted",
        sort_order: 0,
        created_at: "2026-12-01T00:00:00.000Z",
      },
      {
        id: COLLECTION_ID,
        user_id: USER_A,
        name: "Typography",
        color_id: "blue",
        custom_hex: null,
        icon: "Type",
        is_system: false,
        system_key: null,
        sort_order: 100,
        created_at: "2026-12-02T00:00:00.000Z",
      },
      {
        id: OTHER_COLLECTION_ID,
        user_id: USER_B,
        name: "Bob Secret Folder",
        color_id: "coral",
        custom_hex: null,
        icon: "Lock",
        is_system: false,
        system_key: null,
        sort_order: 100,
        created_at: "2026-12-02T00:00:00.000Z",
      },
    ],
    references: [
      {
        id: REF_A_ID,
        user_id: USER_A,
        collection_id: COLLECTION_ID,
        source_type: "link",
        source_url: "https://example.com/type-essay",
        original_url: "https://example.com/type-essay?ref=hn",
        canonical_url: "https://example.com/type-essay",
        title: "Grid Systems Essay",
        description: "Original page meta description",
        site_name: "example.com",
        preview_image_url: "https://example.com/og.png",
        user_note: "Alice personal annotation about grids",
        why: "Layout",
        source_quote: "Grids clarify hierarchy.",
        original_source_quote: "Grids clarify hierarchy.",
        status: "failed",
        last_error: "Temporary fetch timeout",
        created_at: "2026-12-10T12:00:00.000Z",
        updated_at: "2026-12-10T12:05:00.000Z",
      },
      {
        id: REF_B_ID,
        user_id: USER_B,
        collection_id: OTHER_COLLECTION_ID,
        source_type: "link",
        source_url: "https://secret.example/bob",
        original_url: "https://secret.example/bob",
        canonical_url: "https://secret.example/bob",
        title: "Bob Private Reference",
        description: "Top secret",
        site_name: "secret.example",
        preview_image_url: null,
        user_note: "Do not leak to Alice",
        why: "Secret",
        source_quote: null,
        original_source_quote: null,
        status: "failed",
        last_error: "Timeout",
        created_at: "2026-12-11T12:00:00.000Z",
        updated_at: "2026-12-11T12:00:00.000Z",
      },
    ],
    reference_assets: [
      {
        id: ASSET_ID,
        reference_id: REF_A_ID,
        user_id: USER_A,
        kind: "screenshot",
        bucket: "steal-assets",
        storage_path: `${USER_A}/${REF_A_ID}/capture.png`,
        mime_type: "image/png",
        size_bytes: 4096,
        display_name: "capture.png",
        duration_sec: null,
      },
    ],
    extracted_content: [
      {
        reference_id: REF_A_ID,
        user_id: USER_A,
        extractor: "crawl4ai",
        markdown: "# Grid Systems\nExtracted article markdown body.",
        ocr_text: "OCR heading text",
        image_description: "A minimalist poster layout",
        image_tags: ["grid", "poster"],
        extracted_at: "2026-12-10T12:02:00.000Z",
      },
    ],
    transcripts: [
      {
        reference_id: REF_A_ID,
        user_id: USER_A,
        provider: "whisper",
        model: "large-v3",
        language: "en",
        text: "Spoken transcript about baseline grids.",
        segments: [
          {
            start: 0,
            end: 4.5,
            text: "Spoken transcript about baseline grids.",
          },
        ],
        created_at: "2026-12-10T12:03:00.000Z",
      },
    ],
    reference_lenses: [
      {
        reference_id: REF_A_ID,
        user_id: USER_A,
        model: "claude-test",
        brief: "AI brief summarizing grid principles.",
        steal_masterclass: ["Use a consistent baseline"],
        receipts: ["Grids clarify hierarchy."],
        angles: ["Editorial vs UI grids"],
        catch_items: ["Over-constraining mobile"],
        generated_at: "2026-12-10T12:04:00.000Z",
      },
    ],
    processing_jobs: [],
  };
}

function makeFakeSupabase(store: FakeStore): {
  supabase: SupabaseClient;
  insertedJobs: TableRow[];
  insertedRefs: TableRow[];
} {
  const insertedJobs: TableRow[] = [];
  const insertedRefs: TableRow[] = [];
  let jobCounter = 0;

  const supabase = {
    storage: {
      from() {
        return {
          async createSignedUrls() {
            throw new Error(
              "Signed URLs must not be generated for MCP detail reads",
            );
          },
        };
      },
    },
    from(table: keyof FakeStore) {
      let op: "select" | "insert" | "update" = "select";
      const eqFilters: Array<[string, unknown]> = [];
      const isNullFilters: string[] = [];
      const inFilters: Array<[string, unknown[]]> = [];
      let orFilter: string | null = null;
      let payload: TableRow | null = null;
      let limitVal: number | null = null;
      let rangeVal: [number, number] | null = null;

      const applyFilters = (rows: TableRow[]) =>
        rows.filter((row) => {
          for (const [col, val] of eqFilters) {
            if (row[col] !== val) return false;
          }
          for (const col of isNullFilters) {
            if (row[col] !== null && row[col] !== undefined) return false;
          }
          for (const [col, vals] of inFilters) {
            if (!vals.includes(row[col])) return false;
          }
          if (orFilter) {
            const match = orFilter.match(
              /^collection_id\.eq\.([^,]+),collection_id\.is\.null$/,
            );
            if (match) {
              const target = match[1];
              if (row.collection_id !== target && row.collection_id !== null) {
                return false;
              }
            }
          }
          return true;
        });

      const run = () => {
        if (op === "insert" && payload) {
          const row: TableRow = { ...payload };
          if (!row.id) {
            if (table === "processing_jobs") {
              jobCounter += 1;
              row.id =
                jobCounter === 1
                  ? JOB_ID
                  : `00000000-0000-4000-8000-0000000000${jobCounter + 10}`;
              row.created_at = "2026-12-12T00:00:00.000Z";
              insertedJobs.push(row);
            } else if (table === "references") {
              row.id = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
              row.created_at = "2026-12-12T00:00:00.000Z";
              row.updated_at = "2026-12-12T00:00:00.000Z";
              row.canonical_url = row.canonical_url ?? null;
              row.description = row.description ?? null;
              row.preview_image_url = row.preview_image_url ?? null;
              row.last_error = null;
              insertedRefs.push(row);
            }
          }
          store[table].push(row);
          return [row];
        }
        if (op === "update" && payload) {
          const matched = applyFilters(store[table]);
          for (const row of matched) {
            Object.assign(row, payload);
          }
          return matched;
        }
        let rows = applyFilters(store[table]);
        if (rangeVal) {
          rows = rows.slice(rangeVal[0], rangeVal[1] + 1);
        } else if (limitVal !== null) {
          rows = rows.slice(0, limitVal);
        }
        return rows;
      };

      const builder = {
        select() {
          return builder;
        },
        insert(data: TableRow) {
          op = "insert";
          payload = data;
          return builder;
        },
        update(data: TableRow) {
          op = "update";
          payload = data;
          return builder;
        },
        eq(col: string, val: unknown) {
          eqFilters.push([col, val]);
          return builder;
        },
        is(col: string, val: unknown) {
          if (val === null) isNullFilters.push(col);
          return builder;
        },
        in(col: string, vals: unknown[]) {
          inFilters.push([col, vals]);
          return builder;
        },
        or(expr: string) {
          orFilter = expr;
          return builder;
        },
        order() {
          return builder;
        },
        limit(n: number) {
          limitVal = n;
          return builder;
        },
        range(from: number, to: number) {
          rangeVal = [from, to];
          return builder;
        },
        async maybeSingle() {
          const rows = run();
          return { data: rows[0] ?? null, error: null };
        },
        async single() {
          const rows = run();
          if (!rows[0]) {
            return { data: null, error: { message: "Not found" } };
          }
          return { data: rows[0], error: null };
        },
        // biome-ignore lint/suspicious/noThenProperty: mimics Supabase PostgrestBuilder thenable
        then(
          resolve: (value: { data: TableRow[]; error: null }) => unknown,
          reject?: (reason: unknown) => unknown,
        ) {
          return Promise.resolve({ data: run(), error: null }).then(
            resolve,
            reject,
          );
        },
      };

      return builder;
    },
    async rpc() {
      return { data: [], error: null };
    },
  };

  return {
    supabase: supabase as unknown as SupabaseClient,
    insertedJobs,
    insertedRefs,
  };
}

function makeAuth(
  store: FakeStore,
  overrides: Partial<McpAuthContext> = {},
): {
  auth: McpAuthContext;
  insertedJobs: TableRow[];
  insertedRefs: TableRow[];
} {
  const { supabase, insertedJobs, insertedRefs } = makeFakeSupabase(store);
  return {
    auth: {
      supabase,
      userId: USER_A,
      authMethod: "api_key",
      scopes: ["references:read", "references:write"],
      ...overrides,
    },
    insertedJobs,
    insertedRefs,
  };
}

describe("MCP auth gate (requiredAnyScope)", () => {
  it("rejects unauthenticated requests with 401", async () => {
    const res = await resolveAuthenticatedSupabase({
      isSupabaseConfigured: () => true,
      isClerkConfigured: () => true,
      requiredAnyScope: ["references:read", "references:write"],
      getClerkAuth: async () => ({
        tokenType: null,
        isAuthenticated: false,
      }),
      createClient: () => ({}),
      createServiceRoleClient: () => ({}),
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.status, 401);
  });

  it("rejects API keys with only delete or missing scopes with 403", async () => {
    for (const scopes of [[], ["references:delete"], ["other:read"]]) {
      const res = await resolveAuthenticatedSupabase({
        isSupabaseConfigured: () => true,
        isClerkConfigured: () => true,
        requiredAnyScope: ["references:read", "references:write"],
        getClerkAuth: async () => ({
          tokenType: "api_key",
          isAuthenticated: true,
          userId: USER_A,
          scopes,
        }),
        createClient: () => ({}),
        createServiceRoleClient: () => ({}),
      });
      assert.equal(res.ok, false);
      if (!res.ok) assert.equal(res.status, 403);
    }
  });

  it("allows read-only and write-only API keys through the gate", async () => {
    for (const scopes of [["references:read"], ["references:write"]]) {
      const res = await resolveAuthenticatedSupabase({
        isSupabaseConfigured: () => true,
        isClerkConfigured: () => true,
        requiredAnyScope: ["references:read", "references:write"],
        getClerkAuth: async () => ({
          tokenType: "api_key",
          isAuthenticated: true,
          userId: USER_A,
          scopes,
        }),
        createClient: () => ({}),
        createServiceRoleClient: () => ({}),
      });
      assert.equal(res.ok, true);
    }
  });

  it("fails closed if neither requiredScope nor requiredAnyScope is supplied", async () => {
    const res = await resolveAuthenticatedSupabase({
      isSupabaseConfigured: () => true,
      isClerkConfigured: () => true,
      getClerkAuth: async () => ({
        tokenType: "api_key",
        isAuthenticated: true,
        userId: USER_A,
        scopes: ["*"],
      }),
      createClient: () => ({}),
      createServiceRoleClient: () => ({}),
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.status, 403);
  });
});

describe("MCP lifecycle and JSON-RPC validation", () => {
  it("handles initialize, protocol negotiation, notifications/initialized, ping, and tools/list", async () => {
    const { auth } = makeAuth(makeSeededStore());

    const init = await handleMcpPayload(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          clientInfo: { name: "test-client", version: "1.0.0" },
        },
      },
      auth,
    );
    assert.equal(init.status, 200);
    assert.equal(init.protocolVersion, "2025-03-26");
    assert.ok(init.body && "result" in init.body);
    assert.equal(init.body.result.protocolVersion, "2025-03-26");

    const initFallback = await handleMcpPayload(
      {
        jsonrpc: "2.0",
        id: "init-2",
        method: "initialize",
        params: { protocolVersion: "2099-01-01" },
      },
      auth,
    );
    assert.equal(initFallback.status, 200);
    assert.equal(initFallback.protocolVersion, DEFAULT_PROTOCOL_VERSION);
    assert.equal(isSupportedProtocolVersion("2025-06-18"), true);
    assert.equal(isSupportedProtocolVersion("1999-01-01"), false);
    assert.ok(SUPPORTED_PROTOCOL_VERSIONS.includes("2025-06-18"));

    const notif = await handleMcpPayload(
      { jsonrpc: "2.0", method: "notifications/initialized" },
      auth,
    );
    assert.equal(notif.status, 202);
    assert.equal(notif.body, null);

    const malformedNotif = await handleMcpPayload(
      { jsonrpc: "2.0", method: "notifications/initialized", params: [] },
      auth,
    );
    assert.equal(malformedNotif.status, 202);
    assert.equal(malformedNotif.body, null);

    const ping = await handleMcpPayload(
      { jsonrpc: "2.0", id: 3, method: "ping" },
      auth,
    );
    assert.equal(ping.status, 200);
    assert.ok(ping.body && "result" in ping.body);
    assert.deepEqual(ping.body.result, {});

    const listed = await handleMcpPayload(
      { jsonrpc: "2.0", id: 4, method: "tools/list" },
      auth,
    );
    assert.equal(listed.status, 200);
    assert.ok(listed.body && "result" in listed.body);
    const tools = listed.body.result.tools as Array<{
      name: string;
      annotations: { readOnlyHint: boolean; destructiveHint: boolean };
    }>;
    const names = tools.map((t) => t.name);
    assert.deepEqual(names, [
      "search_references",
      "list_references",
      "get_reference",
      "list_collections",
      "get_collection",
      "add_reference",
      "retry_reference",
    ]);
    for (const tool of tools) {
      assert.equal(tool.annotations.destructiveHint, false);
      assert.equal(
        /delete|remove|drop|bulk|reorgani|update|edit/i.test(tool.name),
        false,
      );
    }
  });

  it("rejects invalid JSON-RPC envelopes, arrays, null IDs, unknown methods, and invalid params", async () => {
    const { auth } = makeAuth(makeSeededStore());

    for (const payload of [
      null,
      "hello",
      [],
      { id: 1, method: "ping" },
      { jsonrpc: "1.0", id: 1, method: "ping" },
      { jsonrpc: "2.0", id: 1, method: "" },
      { jsonrpc: "2.0", id: null, method: "ping" },
      { jsonrpc: "2.0", id: true, method: "ping" },
      { jsonrpc: "2.0", id: Number.POSITIVE_INFINITY, method: "ping" },
    ]) {
      const res = await handleMcpPayload(payload, auth);
      assert.equal(res.status, 400);
      assert.ok(res.body && "error" in res.body);
      assert.equal(res.body.error.code, JSON_RPC_ERRORS.INVALID_REQUEST);
    }

    const unknownMethod = await handleMcpPayload(
      { jsonrpc: "2.0", id: 9, method: "resources/list" },
      auth,
    );
    assert.equal(unknownMethod.status, 200);
    assert.ok(unknownMethod.body && "error" in unknownMethod.body);
    assert.equal(unknownMethod.body.id, 9);
    assert.equal(
      unknownMethod.body.error.code,
      JSON_RPC_ERRORS.METHOD_NOT_FOUND,
    );

    const emptyMethodKeepsId = await handleMcpPayload(
      { jsonrpc: "2.0", id: 42, method: "" },
      auth,
    );
    assert.equal(emptyMethodKeepsId.status, 400);
    assert.ok(emptyMethodKeepsId.body && "error" in emptyMethodKeepsId.body);
    assert.equal(emptyMethodKeepsId.body.id, 42);

    const badParams = await handleMcpPayload(
      { jsonrpc: "2.0", id: 10, method: "tools/call", params: [] },
      auth,
    );
    assert.equal(badParams.status, 200);
    assert.ok(badParams.body && "error" in badParams.body);
    assert.equal(badParams.body.error.code, JSON_RPC_ERRORS.INVALID_PARAMS);

    const unknownTool = await handleMcpPayload(
      {
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: { name: "delete_reference", arguments: { id: REF_A_ID } },
      },
      auth,
    );
    assert.equal(unknownTool.status, 200);
    assert.ok(unknownTool.body && "error" in unknownTool.body);
    assert.equal(unknownTool.body.error.code, JSON_RPC_ERRORS.INVALID_PARAMS);
  });

  it("validates Origin headers safely for browser vs non-browser clients", () => {
    assert.equal(
      isAllowedMcpOrigin(
        new Request("https://steal.app/api/mcp", { method: "POST" }),
      ),
      true,
    );
    assert.equal(
      isAllowedMcpOrigin(
        new Request("https://steal.app/api/mcp", {
          method: "POST",
          headers: { origin: "https://steal.app" },
        }),
      ),
      true,
    );
    assert.equal(
      isAllowedMcpOrigin(
        new Request("https://steal.app/api/mcp", {
          method: "POST",
          headers: { origin: "https://evil.example" },
        }),
      ),
      false,
    );
    assert.equal(
      isAllowedMcpOrigin(
        new Request("https://steal.app/api/mcp", {
          method: "POST",
          headers: { origin: "null" },
        }),
      ),
      false,
    );
    assert.equal(
      isAllowedMcpOrigin(
        new Request("http://127.0.0.1:3000/api/mcp", {
          method: "POST",
          headers: {
            origin: "https://steal.vercel.app",
            "x-forwarded-host": "steal.vercel.app",
            "x-forwarded-proto": "https",
          },
        }),
      ),
      true,
    );
    assert.equal(
      isAllowedMcpOrigin(
        new Request("http://127.0.0.1:3000/api/mcp", {
          method: "POST",
          headers: {
            origin: "https://steal.vercel.app",
            host: "steal.vercel.app:443",
            "x-forwarded-proto": "https",
          },
        }),
      ),
      true,
    );
    assert.equal(
      isAllowedMcpOrigin(
        new Request("http://127.0.0.1:3000/api/mcp", {
          method: "POST",
          headers: {
            origin: "http://steal.local",
            host: "steal.local:80",
            "x-forwarded-proto": "http",
          },
        }),
      ),
      true,
    );
  });
});

describe("MCP scope enforcement and ownership isolation", () => {
  it("filters tools/list and blocks cross-scope tool calls for read-only and write-only keys", async () => {
    const store = makeSeededStore();
    const readOnly = makeAuth(store, { scopes: ["references:read"] });
    const writeOnly = makeAuth(store, { scopes: ["references:write"] });

    const readList = await handleMcpPayload(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      readOnly.auth,
    );
    assert.ok(readList.body && "result" in readList.body);
    assert.deepEqual(
      (readList.body.result.tools as Array<{ name: string }>).map(
        (t) => t.name,
      ),
      [
        "search_references",
        "list_references",
        "get_reference",
        "list_collections",
        "get_collection",
      ],
    );

    const readTriesAdd = await handleMcpPayload(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "add_reference",
          arguments: { kind: "note", title: "Blocked" },
        },
      },
      readOnly.auth,
    );
    assert.equal(readTriesAdd.status, 403);
    assert.ok(readTriesAdd.body && "error" in readTriesAdd.body);
    assert.equal(readTriesAdd.body.error.code, JSON_RPC_ERRORS.FORBIDDEN);

    const readTriesRetry = await handleMcpPayload(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "retry_reference", arguments: { id: REF_A_ID } },
      },
      readOnly.auth,
    );
    assert.equal(readTriesRetry.status, 403);
    assert.equal(readOnly.insertedJobs.length, 0);

    const writeList = await handleMcpPayload(
      { jsonrpc: "2.0", id: 4, method: "tools/list" },
      writeOnly.auth,
    );
    assert.ok(writeList.body && "result" in writeList.body);
    assert.deepEqual(
      (writeList.body.result.tools as Array<{ name: string }>).map(
        (t) => t.name,
      ),
      ["add_reference", "retry_reference"],
    );

    const writeTriesGet = await handleMcpPayload(
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "get_reference", arguments: { id: REF_A_ID } },
      },
      writeOnly.auth,
    );
    assert.equal(writeTriesGet.status, 403);

    const writeRetry = await handleMcpPayload(
      {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "retry_reference", arguments: { id: REF_A_ID } },
      },
      writeOnly.auth,
    );
    assert.equal(writeRetry.status, 200);
    assert.ok(writeRetry.body && "result" in writeRetry.body);
    const structured = writeRetry.body.result.structuredContent as Record<
      string,
      unknown
    >;
    assert.equal(structured.id, REF_A_ID);
    assert.equal(structured.extractedContent, undefined);
    assert.equal(structured.transcript, undefined);
    assert.equal(structured.referenceLenses, undefined);
    assert.equal(structured.userAnnotations, undefined);
    assert.equal(writeOnly.insertedJobs.length, 1);
  });

  it("enforces ownership isolation across get_reference, get_collection, add_reference, and retry_reference", async () => {
    const store = makeSeededStore();
    const { auth, insertedJobs, insertedRefs } = makeAuth(store);

    const getOtherRef = await handleMcpPayload(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_reference", arguments: { id: REF_B_ID } },
      },
      auth,
    );
    assert.equal(getOtherRef.status, 200);
    assert.ok(getOtherRef.body && "result" in getOtherRef.body);
    assert.equal(getOtherRef.body.result.isError, true);

    const retryOtherRef = await handleMcpPayload(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "retry_reference", arguments: { id: REF_B_ID } },
      },
      auth,
    );
    assert.equal(retryOtherRef.status, 200);
    assert.ok(retryOtherRef.body && "result" in retryOtherRef.body);
    assert.equal(retryOtherRef.body.result.isError, true);
    assert.equal(insertedJobs.length, 0);

    const getOtherCol = await handleMcpPayload(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "get_collection",
          arguments: { id: OTHER_COLLECTION_ID },
        },
      },
      auth,
    );
    assert.equal(getOtherCol.status, 200);
    assert.ok(getOtherCol.body && "result" in getOtherCol.body);
    assert.equal(getOtherCol.body.result.isError, true);

    const addIntoOtherCol = await handleMcpPayload(
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "add_reference",
          arguments: {
            kind: "note",
            title: "Should fail",
            collectionId: OTHER_COLLECTION_ID,
          },
        },
      },
      auth,
    );
    assert.equal(addIntoOtherCol.status, 200);
    assert.ok(addIntoOtherCol.body && "result" in addIntoOtherCol.body);
    assert.equal(addIntoOtherCol.body.result.isError, true);
    assert.equal(insertedRefs.length, 0);
  });
});

describe("MCP provenance separation and tool execution", () => {
  it("keeps source, userAnnotations, extractedContent, transcript, referenceLenses, and safe asset metadata separate", async () => {
    const { auth } = makeAuth(makeSeededStore());

    const res = await handleMcpPayload(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_reference", arguments: { id: REF_A_ID } },
      },
      auth,
    );
    assert.equal(res.status, 200);
    assert.ok(res.body && "result" in res.body);
    assert.equal(res.body.result.isError, undefined);

    const content = res.body.result.content as Array<{
      type: string;
      text: string;
    }>;
    assert.equal(content[0]?.type, "text");
    const structured = res.body.result.structuredContent as {
      reference: Record<string, unknown>;
    };
    const ref = structured.reference;
    assert.equal(ref.id, REF_A_ID);
    assert.deepEqual(JSON.parse(content[0].text), structured);

    const source = ref.source as Record<string, unknown>;
    assert.equal(source.sourceUrl, "https://example.com/type-essay");
    assert.equal(source.originalUrl, "https://example.com/type-essay?ref=hn");
    assert.equal(source.canonicalUrl, "https://example.com/type-essay");
    assert.equal(source.description, "Original page meta description");

    const annotations = ref.userAnnotations as Record<string, unknown>;
    assert.equal(annotations.userNote, "Alice personal annotation about grids");
    assert.equal(annotations.why, "Layout");

    const extracted = ref.extractedContent as Record<string, unknown>;
    assert.equal(extracted.extractor, "crawl4ai");
    assert.equal(
      extracted.markdown,
      "# Grid Systems\nExtracted article markdown body.",
    );
    assert.equal(extracted.ocrText, "OCR heading text");

    const transcript = ref.transcript as Record<string, unknown>;
    assert.equal(transcript.provider, "whisper");
    assert.equal(transcript.text, "Spoken transcript about baseline grids.");
    assert.equal((transcript.segments as unknown[]).length, 1);

    const lenses = ref.referenceLenses as Record<string, unknown>;
    assert.equal(lenses.model, "claude-test");
    assert.equal(lenses.brief, "AI brief summarizing grid principles.");

    const assets = ref.assets as Array<Record<string, unknown>>;
    assert.equal(assets.length, 1);
    assert.equal(assets[0].id, ASSET_ID);
    assert.equal(assets[0].bucket, undefined);
    assert.equal(assets[0].storagePath, undefined);
    assert.equal(assets[0].storage_path, undefined);
    assert.equal(assets[0].previewUrl, undefined);
  });

  it("reports hasTranscript accurately for transcribed and untranscribed video references", async () => {
    const store = makeSeededStore();
    const videoWithTranscriptId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1";
    const videoWithoutTranscriptId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2";
    store.references.push(
      {
        id: videoWithTranscriptId,
        user_id: USER_A,
        collection_id: COLLECTION_ID,
        source_type: "video",
        source_url: null,
        original_url: null,
        canonical_url: null,
        title: "Transcribed Video",
        description: null,
        site_name: null,
        preview_image_url: null,
        user_note: null,
        why: null,
        source_quote: null,
        original_source_quote: null,
        status: "completed",
        last_error: null,
        created_at: "2026-12-12T12:00:00.000Z",
        updated_at: "2026-12-12T12:00:00.000Z",
      },
      {
        id: videoWithoutTranscriptId,
        user_id: USER_A,
        collection_id: COLLECTION_ID,
        source_type: "video",
        source_url: null,
        original_url: null,
        canonical_url: null,
        title: "Silent Video",
        description: null,
        site_name: null,
        preview_image_url: null,
        user_note: null,
        why: null,
        source_quote: null,
        original_source_quote: null,
        status: "completed",
        last_error: null,
        created_at: "2026-12-11T12:00:00.000Z",
        updated_at: "2026-12-11T12:00:00.000Z",
      },
    );
    store.reference_assets.push(
      {
        id: "ffffffff-ffff-4fff-8fff-fffffffffff1",
        reference_id: videoWithTranscriptId,
        user_id: USER_A,
        kind: "original",
        bucket: "steal-assets",
        storage_path: `${USER_A}/${videoWithTranscriptId}/clip.mp4`,
        mime_type: "video/mp4",
        size_bytes: 8192,
        display_name: "clip.mp4",
        duration_sec: null,
      },
      {
        id: "ffffffff-ffff-4fff-8fff-fffffffffff2",
        reference_id: videoWithoutTranscriptId,
        user_id: USER_A,
        kind: "original",
        bucket: "steal-assets",
        storage_path: `${USER_A}/${videoWithoutTranscriptId}/silent.mp4`,
        mime_type: "video/mp4",
        size_bytes: 4096,
        display_name: "silent.mp4",
        duration_sec: null,
      },
    );
    store.transcripts.push({
      reference_id: videoWithTranscriptId,
      user_id: USER_A,
      provider: "whisper",
      model: "large-v3",
      language: "en",
      text: "Video walkthrough transcript.",
      segments: [],
      created_at: "2026-12-12T12:01:00.000Z",
    });

    const { auth } = makeAuth(store);
    const listRes = await handleMcpPayload(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "list_references", arguments: { kind: "video" } },
      },
      auth,
    );
    assert.equal(listRes.status, 200);
    assert.ok(listRes.body && "result" in listRes.body);
    const items = (
      listRes.body.result.structuredContent as {
        items: Array<{
          id: string;
          hasTranscript: boolean;
          assetCount: number;
        }>;
      }
    ).items;
    assert.equal(items.length, 2);
    const withT = items.find((i) => i.id === videoWithTranscriptId);
    const withoutT = items.find((i) => i.id === videoWithoutTranscriptId);
    assert.equal(withT?.hasTranscript, true);
    assert.equal(withT?.assetCount, 1);
    assert.equal(withoutT?.hasTranscript, false);
    assert.equal(withoutT?.assetCount, 1);

    const searchRes = await handleMcpPayload(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "search_references",
          arguments: { query: "walkthrough", kind: "video" },
        },
      },
      auth,
    );
    assert.equal(searchRes.status, 200);
    assert.ok(searchRes.body && "result" in searchRes.body);
    const matches = (
      searchRes.body.result.structuredContent as {
        matches: Array<{
          id: string;
          hasTranscript: boolean;
          evidence: string[];
        }>;
      }
    ).matches;
    assert.equal(matches.length, 1);
    assert.equal(matches[0].id, videoWithTranscriptId);
    assert.equal(matches[0].hasTranscript, true);
    assert.ok(matches[0].evidence.includes("Transcript"));
  });

  it("supports search_references, list_references, list_collections, get_collection, and add_reference", async () => {
    const store = makeSeededStore();
    const { auth, insertedJobs, insertedRefs } = makeAuth(store);

    const search = await handleMcpPayload(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "search_references",
          arguments: { query: "grid", limit: 10 },
        },
      },
      auth,
    );
    assert.equal(search.status, 200);
    assert.ok(search.body && "result" in search.body);
    const searchData = search.body.result.structuredContent as {
      count: number;
      matches: Array<{
        id: string;
        source: { sourceUrl: string };
        evidence: string[];
        userAnnotations: { userNote: string };
      }>;
    };
    assert.equal(searchData.count, 1);
    assert.equal(searchData.matches[0].id, REF_A_ID);
    assert.equal(
      searchData.matches[0].source.sourceUrl,
      "https://example.com/type-essay",
    );
    assert.ok(searchData.matches[0].evidence.includes("Extracted"));
    assert.ok(searchData.matches[0].evidence.includes("Transcript"));
    assert.ok(searchData.matches[0].evidence.includes("Lens"));
    assert.equal(
      searchData.matches[0].userAnnotations.userNote,
      "Alice personal annotation about grids",
    );

    const list = await handleMcpPayload(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "list_references",
          arguments: { kind: "link", limit: 10, offset: 0 },
        },
      },
      auth,
    );
    assert.equal(list.status, 200);
    assert.ok(list.body && "result" in list.body);
    assert.equal(
      (list.body.result.structuredContent as { count: number }).count,
      1,
    );

    const cols = await handleMcpPayload(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "list_collections" },
      },
      auth,
    );
    assert.equal(cols.status, 200);
    assert.ok(cols.body && "result" in cols.body);
    assert.equal(
      (cols.body.result.structuredContent as { count: number }).count,
      2,
    );

    const col = await handleMcpPayload(
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "get_collection", arguments: { id: COLLECTION_ID } },
      },
      auth,
    );
    assert.equal(col.status, 200);
    assert.ok(col.body && "result" in col.body);
    assert.equal(
      (col.body.result.structuredContent as { itemCount: number }).itemCount,
      1,
    );

    const addQueued: Array<{ referenceId: string; userId: string }> = [];
    const add = await handleMcpPayload(
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "add_reference",
          arguments: {
            kind: "link",
            url: "https://example.org/new-ref",
            title: "New Reference",
            note: "Saved via MCP",
          },
        },
      },
      { ...auth, onJobQueued: (j) => addQueued.push(j) },
    );
    assert.equal(add.status, 200);
    assert.ok(add.body && "result" in add.body);
    assert.equal(insertedRefs.length, 1);
    assert.equal(insertedJobs.length, 1);
    assert.equal(insertedRefs[0].source_type, "link");
    assert.equal(insertedJobs[0].job_type, "process_link");
    assert.equal(addQueued.length, 1);
    assert.equal(addQueued[0]?.referenceId, insertedRefs[0].id);
    const addedItem = (
      add.body.result.structuredContent as {
        item: { kind: string; rawStatus: string };
      }
    ).item;
    assert.equal(addedItem.kind, "link");
    assert.equal(addedItem.rawStatus, "pending");
  });

  it("validates tool arguments strictly (UUIDs, URL schemes, limits, unexpected userId)", async () => {
    const { auth } = makeAuth(makeSeededStore());

    const invalidCases: Array<{
      name: string;
      arguments: Record<string, unknown>;
    }> = [
      { name: "get_reference", arguments: { id: "not-a-uuid" } },
      { name: "retry_reference", arguments: { id: "123" } },
      { name: "get_collection", arguments: { id: "bad" } },
      {
        name: "add_reference",
        arguments: { kind: "link", url: "javascript:alert(1)" },
      },
      {
        name: "add_reference",
        arguments: { kind: "link", url: "file:///etc/passwd" },
      },
      {
        name: "add_reference",
        arguments: { kind: "link", url: "http://127.0.0.1/admin" },
      },
      { name: "add_reference", arguments: { kind: "note" } },
      { name: "add_reference", arguments: { kind: "file", title: "nope" } },
      { name: "search_references", arguments: { query: "hi", limit: 500 } },
      { name: "list_references", arguments: { limit: 0 } },
      { name: "list_references", arguments: { offset: -1 } },
      { name: "list_references", arguments: { userId: USER_B } },
      { name: "get_reference", arguments: { id: REF_A_ID, userId: USER_B } },
      { name: "search_references", arguments: { query: "a".repeat(201) } },
      {
        name: "add_reference",
        arguments: { kind: "note", title: "t".repeat(241) },
      },
      {
        name: "add_reference",
        arguments: { kind: "note", note: "n".repeat(20001) },
      },
      {
        name: "add_reference",
        arguments: { kind: "note", title: "ok", why: "w".repeat(2001) },
      },
    ];

    for (const tc of invalidCases) {
      const res = await handleMcpPayload(
        {
          jsonrpc: "2.0",
          id: 99,
          method: "tools/call",
          params: tc,
        },
        auth,
      );
      assert.equal(
        res.status,
        200,
        `Expected JSON-RPC 200 error for ${tc.name} ${JSON.stringify(tc.arguments).slice(0, 80)}`,
      );
      assert.ok(res.body && "error" in res.body);
      assert.equal(res.body.error.code, JSON_RPC_ERRORS.INVALID_PARAMS);
    }
  });

  it("supports session_token, wildcard scopes, note creation, audio asset counts, Unsorted/offset pagination, and retry error codes", async () => {
    const store = makeSeededStore();
    const audioRefId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    const noteRefId = "99999999-9999-4999-8999-999999999999";
    store.references.push(
      {
        id: audioRefId,
        user_id: USER_A,
        collection_id: null,
        source_type: "audio",
        source_url: null,
        original_url: null,
        canonical_url: null,
        title: "Voice memo",
        description: null,
        site_name: null,
        preview_image_url: null,
        user_note: "Recorded thought",
        why: "",
        source_quote: null,
        original_source_quote: null,
        status: "completed",
        last_error: null,
        created_at: "2026-12-12T00:00:00.000Z",
        updated_at: "2026-12-12T00:00:00.000Z",
      },
      {
        id: noteRefId,
        user_id: USER_A,
        collection_id: null,
        source_type: "note",
        source_url: null,
        original_url: null,
        canonical_url: null,
        title: "Quick note",
        description: null,
        site_name: null,
        preview_image_url: null,
        user_note: "Note body",
        why: "",
        source_quote: null,
        original_source_quote: null,
        status: "completed",
        last_error: null,
        created_at: "2026-12-13T00:00:00.000Z",
        updated_at: "2026-12-13T00:00:00.000Z",
      },
    );
    store.reference_assets.push({
      id: "88888888-8888-4888-8888-888888888888",
      reference_id: audioRefId,
      user_id: USER_A,
      kind: "audio_derived",
      bucket: "steal-assets",
      storage_path: `${USER_A}/${audioRefId}/memo.m4a`,
      mime_type: "audio/mp4",
      size_bytes: 2048,
      display_name: "memo.m4a",
      duration_sec: 12,
    });

    const session = makeAuth(store, {
      authMethod: "session_token",
      scopes: null,
    });
    const sessionTools = await handleMcpPayload(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      session.auth,
    );
    assert.ok(sessionTools.body && "result" in sessionTools.body);
    assert.equal((sessionTools.body.result.tools as unknown[]).length, 7);

    const sessionSearch = await handleMcpPayload(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "search_references", arguments: { query: "grid" } },
      },
      session.auth,
    );
    assert.equal(sessionSearch.status, 200);
    assert.ok(sessionSearch.body && "result" in sessionSearch.body);

    for (const wildcard of [["references:*"], ["*"]]) {
      const wAuth = makeAuth(store, { scopes: wildcard });
      const wList = await handleMcpPayload(
        { jsonrpc: "2.0", id: 3, method: "tools/list" },
        wAuth.auth,
      );
      assert.ok(wList.body && "result" in wList.body);
      assert.equal((wList.body.result.tools as unknown[]).length, 7);
    }

    const { auth, insertedJobs, insertedRefs } = makeAuth(store);

    // Unsorted matches collection_id IS NULL, and offset paginates.
    const unsortedPage0 = await handleMcpPayload(
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "list_references",
          arguments: { collectionId: UNSORTED_ID, limit: 1, offset: 0 },
        },
      },
      auth,
    );
    assert.ok(unsortedPage0.body && "result" in unsortedPage0.body);
    const page0Items = (
      unsortedPage0.body.result.structuredContent as {
        items: Array<{ id: string; assetCount: number }>;
      }
    ).items;
    assert.equal(page0Items.length, 1);
    assert.equal(page0Items[0].id, audioRefId);
    assert.equal(page0Items[0].assetCount, 1);

    const unsortedPage1 = await handleMcpPayload(
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "list_references",
          arguments: { collectionId: UNSORTED_ID, limit: 1, offset: 1 },
        },
      },
      auth,
    );
    assert.ok(unsortedPage1.body && "result" in unsortedPage1.body);
    const page1Items = (
      unsortedPage1.body.result.structuredContent as {
        items: Array<{ id: string }>;
      }
    ).items;
    assert.equal(page1Items.length, 1);
    assert.equal(page1Items[0].id, noteRefId);

    // Notes save completed without enqueueing a processing job.
    const addNote = await handleMcpPayload(
      {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: {
          name: "add_reference",
          arguments: { kind: "note", title: "Saved note", note: "Body" },
        },
      },
      auth,
    );
    assert.equal(addNote.status, 200);
    assert.equal(insertedRefs.length, 1);
    assert.equal(insertedJobs.length, 0);

    // Retry on note returns UNSUPPORTED_SOURCE_TYPE.
    const retryNote = await handleMcpPayload(
      {
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: "retry_reference", arguments: { id: noteRefId } },
      },
      auth,
    );
    assert.ok(retryNote.body && "result" in retryNote.body);
    assert.equal(retryNote.body.result.isError, true);
    assert.equal(
      (retryNote.body.result.structuredContent as { code: string }).code,
      "UNSUPPORTED_SOURCE_TYPE",
    );

    // Retry twice on failed link returns JOB_ALREADY_ACTIVE on the second call.
    const queued: Array<{
      referenceId: string;
      userId: string;
      jobId?: string;
    }> = [];
    const firstRetry = await handleMcpPayload(
      {
        jsonrpc: "2.0",
        id: 8,
        method: "tools/call",
        params: { name: "retry_reference", arguments: { id: REF_A_ID } },
      },
      { ...auth, onJobQueued: (j) => queued.push(j) },
    );
    assert.ok(firstRetry.body && "result" in firstRetry.body);
    assert.equal(firstRetry.body.result.isError, undefined);
    assert.equal(queued.length, 1);
    assert.equal(queued[0]?.referenceId, REF_A_ID);
    assert.ok(queued[0]?.jobId);

    const secondRetry = await handleMcpPayload(
      {
        jsonrpc: "2.0",
        id: 9,
        method: "tools/call",
        params: { name: "retry_reference", arguments: { id: REF_A_ID } },
      },
      auth,
    );
    assert.ok(secondRetry.body && "result" in secondRetry.body);
    assert.equal(secondRetry.body.result.isError, true);
    assert.equal(
      (secondRetry.body.result.structuredContent as { code: string }).code,
      "JOB_ALREADY_ACTIVE",
    );
  });

  it("executes HTTP transport pipeline (405, Origin 403, auth no-store, protocol header, 415, 413, UTF-8, 202, 200)", async () => {
    const methodNotAllowed = mcpMethodNotAllowedResponse();
    assert.equal(methodNotAllowed.status, 405);
    assert.equal(methodNotAllowed.headers.get("allow"), "POST");
    assert.equal(
      methodNotAllowed.headers.get("cache-control"),
      "private, no-store",
    );

    const { auth } = makeAuth(makeSeededStore());
    const okAuth = async () => ({ ok: true as const, ...auth });

    // Cross-origin rejected before auth.
    let authCalled = false;
    const crossOrigin = await handleMcpHttpRequest(
      new Request("https://steal.app/api/mcp", {
        method: "POST",
        headers: { origin: "https://evil.example" },
        body: "{}",
      }),
      async () => {
        authCalled = true;
        return okAuth();
      },
    );
    assert.equal(crossOrigin.status, 403);
    assert.equal(authCalled, false);

    // Auth failure gets private, no-store.
    const unauth = await handleMcpHttpRequest(
      new Request("https://steal.app/api/mcp", { method: "POST" }),
      async () => ({
        ok: false as const,
        response: new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
        }),
      }),
    );
    assert.equal(unauth.status, 401);
    assert.equal(unauth.headers.get("cache-control"), "private, no-store");

    // Unsupported and whitespace-only MCP-Protocol-Version rejected with 400.
    for (const version of ["1999-01-01", "   "]) {
      const badProto = await handleMcpHttpRequest(
        new Request("https://steal.app/api/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "mcp-protocol-version": version,
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
        }),
        okAuth,
      );
      assert.equal(badProto.status, 400);
    }

    // Non-JSON Content-Type rejected with 415.
    const wrongType = await handleMcpHttpRequest(
      new Request("https://steal.app/api/mcp", {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: "ping",
      }),
      okAuth,
    );
    assert.equal(wrongType.status, 415);

    // Content-Length > limit rejected with 413.
    const bigHeader = await handleMcpHttpRequest(
      new Request("https://steal.app/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": String(MAX_MCP_BODY_BYTES + 1),
        },
        body: "{}",
      }),
      okAuth,
    );
    assert.equal(bigHeader.status, 413);

    // Streamed body > limit without Content-Length rejected with 413.
    const chunk = new Uint8Array(MAX_MCP_BODY_BYTES + 16).fill(0x61);
    const bigStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(chunk);
        controller.close();
      },
    });
    const bigStreamed = await handleMcpHttpRequest(
      new Request("https://steal.app/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: bigStream,
        duplex: "half",
      } as RequestInit),
      okAuth,
    );
    assert.equal(bigStreamed.status, 413);

    // Invalid UTF-8 rejected with 400 PARSE_ERROR.
    const badUtf8 = await handleMcpHttpRequest(
      new Request("https://steal.app/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: new Uint8Array([0xff, 0xfe]),
      }),
      okAuth,
    );
    assert.equal(badUtf8.status, 400);
    assert.equal(
      ((await badUtf8.json()) as { error: { code: number } }).error.code,
      JSON_RPC_ERRORS.PARSE_ERROR,
    );

    // Malformed JSON rejected with 400 PARSE_ERROR.
    const badJson = await handleMcpHttpRequest(
      new Request("https://steal.app/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not json",
      }),
      okAuth,
    );
    assert.equal(badJson.status, 400);
    assert.equal(
      ((await badJson.json()) as { error: { code: number } }).error.code,
      JSON_RPC_ERRORS.PARSE_ERROR,
    );

    // Notification returns 202 with empty body.
    const notif = await handleMcpHttpRequest(
      new Request("https://steal.app/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/initialized",
        }),
      }),
      okAuth,
    );
    assert.equal(notif.status, 202);
    assert.equal(await notif.text(), "");
    assert.equal(notif.headers.get("cache-control"), "private, no-store");

    // Route wrapper contract & no secret logging.
    const route = readFileSync("src/app/api/mcp/route.ts", "utf8");
    assert.match(route, /handleMcpHttpRequest/);
    assert.match(route, /mcpMethodNotAllowedResponse/);
    assert.match(
      route,
      /requiredAnyScope:\s*\["references:read",\s*"references:write"\]/,
    );
    const httpSrc = readFileSync("src/lib/mcp/http.ts", "utf8");
    assert.equal(/console\.(log|info|debug|warn|error)/.test(route), false);
    assert.equal(/console\.(log|info|debug|warn|error)/.test(httpSrc), false);
    assert.equal(MCP_TOOLS.length, 7);
  });
});
