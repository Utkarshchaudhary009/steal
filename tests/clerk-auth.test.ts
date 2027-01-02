import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  getClerkSupabaseTokenTemplate,
  isClerkConfigured,
} from "../src/lib/clerk/env.ts";
import { mapCollectionRow, mapReferenceRow } from "../src/lib/db/mappers.ts";
import {
  createReference,
  createSignedAssetUrl,
  deleteCollection,
  deleteReferences,
  ensureUnsortedCollection,
  getReferenceById,
  searchReferences,
  updateCollection,
  updateReference,
} from "../src/lib/db/repository.ts";
import {
  hasApiKeyScope,
  resolveAuthenticatedSupabase,
} from "../src/lib/supabase/api-auth-core.ts";

function withClerkEnv(vars: { pk?: string; sk?: string }, fn: () => void) {
  const prevPk = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  const prevSk = process.env.CLERK_SECRET_KEY;
  try {
    if (vars.pk === undefined) {
      delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    } else {
      process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = vars.pk;
    }
    if (vars.sk === undefined) {
      delete process.env.CLERK_SECRET_KEY;
    } else {
      process.env.CLERK_SECRET_KEY = vars.sk;
    }
    fn();
  } finally {
    if (prevPk === undefined) {
      delete process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    } else {
      process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY = prevPk;
    }
    if (prevSk === undefined) {
      delete process.env.CLERK_SECRET_KEY;
    } else {
      process.env.CLERK_SECRET_KEY = prevSk;
    }
  }
}

describe("Clerk env detection", () => {
  it("returns false when missing or placeholder", () => {
    withClerkEnv({}, () => assert.equal(isClerkConfigured(), false));
    withClerkEnv(
      { pk: "pk_test_your-publishable-key", sk: "sk_test_real" },
      () => assert.equal(isClerkConfigured(), false),
    );
    withClerkEnv({ pk: "pk_test_real", sk: "sk_test_your-secret-key" }, () =>
      assert.equal(isClerkConfigured(), false),
    );
    withClerkEnv({ pk: "pk_test_real" }, () =>
      assert.equal(isClerkConfigured(), false),
    );
  });

  it("returns true when both publishable and secret keys are set", () => {
    withClerkEnv({ pk: "pk_test_real", sk: "sk_test_real" }, () =>
      assert.equal(isClerkConfigured(), true),
    );
  });

  it("reads the optional Supabase JWT template name", () => {
    const prev = process.env.CLERK_SUPABASE_JWT_TEMPLATE;
    try {
      delete process.env.CLERK_SUPABASE_JWT_TEMPLATE;
      assert.equal(getClerkSupabaseTokenTemplate(), undefined);
      process.env.CLERK_SUPABASE_JWT_TEMPLATE = "  ";
      assert.equal(getClerkSupabaseTokenTemplate(), undefined);
      process.env.CLERK_SUPABASE_JWT_TEMPLATE = " supabase ";
      assert.equal(getClerkSupabaseTokenTemplate(), "supabase");
    } finally {
      if (prev === undefined) {
        delete process.env.CLERK_SUPABASE_JWT_TEMPLATE;
      } else {
        process.env.CLERK_SUPABASE_JWT_TEMPLATE = prev;
      }
    }
  });
});

describe("hasApiKeyScope fail-closed contract", () => {
  it("denies empty, missing, or unrelated scopes", () => {
    assert.equal(hasApiKeyScope(undefined, "references:read"), false);
    assert.equal(hasApiKeyScope(null, "references:read"), false);
    assert.equal(hasApiKeyScope([], "references:read"), false);
    assert.equal(hasApiKeyScope(["", "   "], "references:read"), false);
    assert.equal(
      hasApiKeyScope(["references:read"], "references:write"),
      false,
    );
    assert.equal(
      hasApiKeyScope(["references:read"], "references:delete"),
      false,
    );
    assert.equal(hasApiKeyScope(["other:*"], "references:read"), false);
  });

  it("allows exact matches, namespace wildcards, and global wildcard", () => {
    assert.equal(hasApiKeyScope(["references:read"], "references:read"), true);
    assert.equal(
      hasApiKeyScope([" references:write "], "references:write"),
      true,
    );
    assert.equal(hasApiKeyScope(["references:*"], "references:read"), true);
    assert.equal(hasApiKeyScope(["references:*"], "references:write"), true);
    assert.equal(hasApiKeyScope(["references:*"], "references:delete"), true);
    assert.equal(hasApiKeyScope(["*"], "references:delete"), true);
  });
});

describe("resolveAuthenticatedSupabase boundary", () => {
  it("returns 503 local mode when Supabase or Clerk is unconfigured", async () => {
    const res = await resolveAuthenticatedSupabase({
      isSupabaseConfigured: () => true,
      isClerkConfigured: () => false,
      requiredScope: "references:read",
      getClerkAuth: async () => ({
        tokenType: "session_token",
        isAuthenticated: true,
        userId: "user_123",
        getToken: async () => "jwt",
      }),
      createClient: () => ({ tag: "rls" }),
      createServiceRoleClient: () => ({ tag: "service" }),
    });
    assert.deepEqual(res, {
      ok: false,
      status: 503,
      error: "Supabase and Clerk authentication are not configured",
      mode: "local",
    });
  });

  it("returns 401 when unauthenticated, revoked, or session token is missing", async () => {
    const revokedOrInvalid = await resolveAuthenticatedSupabase({
      isSupabaseConfigured: () => true,
      isClerkConfigured: () => true,
      requiredScope: "references:read",
      getClerkAuth: async () => ({
        tokenType: null,
        isAuthenticated: false,
      }),
      createClient: () => ({ tag: "rls" }),
      createServiceRoleClient: () => ({ tag: "service" }),
    });
    assert.equal(revokedOrInvalid.ok, false);
    if (!revokedOrInvalid.ok) assert.equal(revokedOrInvalid.status, 401);

    const noApiKey = await resolveAuthenticatedSupabase({
      isSupabaseConfigured: () => true,
      isClerkConfigured: () => true,
      requiredScope: "references:read",
      getClerkAuth: async () => ({
        tokenType: "api_key",
        isAuthenticated: false,
      }),
      createClient: () => ({ tag: "rls" }),
      createServiceRoleClient: () => ({ tag: "service" }),
    });
    assert.equal(noApiKey.ok, false);
    if (!noApiKey.ok) assert.equal(noApiKey.status, 401);

    const noUser = await resolveAuthenticatedSupabase({
      isSupabaseConfigured: () => true,
      isClerkConfigured: () => true,
      requiredScope: "references:read",
      getClerkAuth: async () => ({
        tokenType: "session_token",
        isAuthenticated: true,
        userId: null,
        getToken: async () => "jwt",
      }),
      createClient: () => ({ tag: "rls" }),
      createServiceRoleClient: () => ({ tag: "service" }),
    });
    assert.equal(noUser.ok, false);
    if (!noUser.ok) assert.equal(noUser.status, 401);

    const noToken = await resolveAuthenticatedSupabase({
      isSupabaseConfigured: () => true,
      isClerkConfigured: () => true,
      requiredScope: "references:read",
      getClerkAuth: async () => ({
        tokenType: "session_token",
        isAuthenticated: true,
        userId: "user_123",
        getToken: async () => null,
      }),
      createClient: () => ({ tag: "rls" }),
      createServiceRoleClient: () => ({ tag: "service" }),
    });
    assert.equal(noToken.ok, false);
    if (!noToken.ok) assert.equal(noToken.status, 401);
  });

  it("returns 503 when Clerk auth or session getToken throws", async () => {
    const authThrows = await resolveAuthenticatedSupabase({
      isSupabaseConfigured: () => true,
      isClerkConfigured: () => true,
      requiredScope: "references:read",
      getClerkAuth: async () => {
        throw new Error("boom");
      },
      createClient: () => ({ tag: "rls" }),
      createServiceRoleClient: () => ({ tag: "service" }),
    });
    assert.equal(authThrows.ok, false);
    if (!authThrows.ok) assert.equal(authThrows.status, 503);

    const tokenThrows = await resolveAuthenticatedSupabase({
      isSupabaseConfigured: () => true,
      isClerkConfigured: () => true,
      requiredScope: "references:read",
      getClerkAuth: async () => ({
        tokenType: "session_token",
        isAuthenticated: true,
        userId: "user_123",
        getToken: async () => {
          throw new Error("token service down");
        },
      }),
      createClient: () => ({ tag: "rls" }),
      createServiceRoleClient: () => ({ tag: "service" }),
    });
    assert.equal(tokenThrows.ok, false);
    if (!tokenThrows.ok) assert.equal(tokenThrows.status, 503);
  });

  it("forwards session token to RLS createClient and bypasses API key scope check", async () => {
    let capturedGetter: (() => Promise<string | null>) | null = null;
    let serviceRoleCalled = false;
    const res = await resolveAuthenticatedSupabase({
      isSupabaseConfigured: () => true,
      isClerkConfigured: () => true,
      requiredScope: "references:delete",
      getClerkAuth: async () => ({
        tokenType: "session_token",
        isAuthenticated: true,
        userId: "user_clerk_abc",
        getToken: async () => "session-jwt-value",
      }),
      createClient: (getAccessToken) => {
        capturedGetter = getAccessToken;
        return { tag: "rls" };
      },
      createServiceRoleClient: () => {
        serviceRoleCalled = true;
        return { tag: "service" };
      },
    });
    assert.equal(res.ok, true);
    assert.equal(serviceRoleCalled, false);
    if (res.ok) {
      assert.equal(res.userId, "user_clerk_abc");
      assert.equal(res.authMethod, "session_token");
      assert.equal(res.scopes, null);
      assert.deepEqual(res.supabase, { tag: "rls" });
    }
    assert.ok(capturedGetter !== null);
    const token = await (capturedGetter as () => Promise<string | null>)();
    assert.equal(token, "session-jwt-value");
  });

  it("uses service-role client for a valid user-scoped API key with required scope", async () => {
    let rlsCalled = false;
    const res = await resolveAuthenticatedSupabase({
      isSupabaseConfigured: () => true,
      isClerkConfigured: () => true,
      requiredScope: "references:write",
      getClerkAuth: async () => ({
        tokenType: "api_key",
        isAuthenticated: true,
        userId: "user_api_123",
        scopes: ["references:read", "references:write"],
      }),
      createClient: () => {
        rlsCalled = true;
        return { tag: "rls" };
      },
      createServiceRoleClient: () => ({ tag: "service" }),
    });
    assert.equal(rlsCalled, false);
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.userId, "user_api_123");
      assert.equal(res.authMethod, "api_key");
      assert.deepEqual(res.scopes, ["references:read", "references:write"]);
      assert.deepEqual(res.supabase, { tag: "service" });
    }
  });

  it("returns 403 for org-scoped, unscoped, under-scoped, or missing-requiredScope API keys", async () => {
    const orgKey = await resolveAuthenticatedSupabase({
      isSupabaseConfigured: () => true,
      isClerkConfigured: () => true,
      requiredScope: "references:read",
      getClerkAuth: async () => ({
        tokenType: "api_key",
        isAuthenticated: true,
        userId: null,
        scopes: ["*"],
      }),
      createClient: () => ({ tag: "rls" }),
      createServiceRoleClient: () => ({ tag: "service" }),
    });
    assert.equal(orgKey.ok, false);
    if (!orgKey.ok) assert.equal(orgKey.status, 403);

    const emptyScopes = await resolveAuthenticatedSupabase({
      isSupabaseConfigured: () => true,
      isClerkConfigured: () => true,
      requiredScope: "references:read",
      getClerkAuth: async () => ({
        tokenType: "api_key",
        isAuthenticated: true,
        userId: "user_api_123",
        scopes: [],
      }),
      createClient: () => ({ tag: "rls" }),
      createServiceRoleClient: () => ({ tag: "service" }),
    });
    assert.equal(emptyScopes.ok, false);
    if (!emptyScopes.ok) assert.equal(emptyScopes.status, 403);

    const readOnlyOnWrite = await resolveAuthenticatedSupabase({
      isSupabaseConfigured: () => true,
      isClerkConfigured: () => true,
      requiredScope: "references:write",
      getClerkAuth: async () => ({
        tokenType: "api_key",
        isAuthenticated: true,
        userId: "user_api_123",
        scopes: ["references:read"],
      }),
      createClient: () => ({ tag: "rls" }),
      createServiceRoleClient: () => ({ tag: "service" }),
    });
    assert.equal(readOnlyOnWrite.ok, false);
    if (!readOnlyOnWrite.ok) assert.equal(readOnlyOnWrite.status, 403);

    const missingRequiredScope = await resolveAuthenticatedSupabase({
      isSupabaseConfigured: () => true,
      isClerkConfigured: () => true,
      getClerkAuth: async () => ({
        tokenType: "api_key",
        isAuthenticated: true,
        userId: "user_api_123",
        scopes: ["*"],
      }),
      createClient: () => ({ tag: "rls" }),
      createServiceRoleClient: () => ({ tag: "service" }),
    });
    assert.equal(missingRequiredScope.ok, false);
    if (!missingRequiredScope.ok)
      assert.equal(missingRequiredScope.status, 403);
  });

  it("returns 503 without local mode when service-role client is unavailable for a valid API key", async () => {
    const res = await resolveAuthenticatedSupabase({
      isSupabaseConfigured: () => true,
      isClerkConfigured: () => true,
      requiredScope: "references:read",
      getClerkAuth: async () => ({
        tokenType: "api_key",
        isAuthenticated: true,
        userId: "user_api_123",
        scopes: ["references:read"],
      }),
      createClient: () => ({ tag: "rls" }),
      createServiceRoleClient: () => null,
    });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.status, 503);
      assert.equal(res.mode, undefined);
    }
  });
});

type RecordedCall = {
  table: string;
  op: "select" | "insert" | "update" | "delete" | "upsert";
  filters: { op: string; col: string; val: unknown }[];
  payload?: unknown;
};

function makeFakeSupabase(options: {
  resolve: (call: RecordedCall) => {
    data: unknown;
    error: { message: string; code?: string } | null;
  };
  onRpc?: (name: string) => unknown;
  onStorageSign?: (bucket: string, paths: string[]) => void;
  onStorageRemove?: (bucket: string, paths: string[]) => void;
  createSignedUrlsResult?: (
    bucket: string,
    paths: string[],
  ) => {
    data: Array<{
      path?: string | null;
      signedUrl: string | null;
      error?: string | null;
    }> | null;
    error: { message: string; statusCode?: string } | null;
  };
  createSignedUrlResult?: (
    bucket: string,
    path: string,
  ) => {
    data: { signedUrl: string } | null;
    error: { message: string; statusCode?: string } | null;
  };
}) {
  const calls: RecordedCall[] = [];
  let rpcCalled = false;

  const client = {
    rpc: async (name: string) => {
      rpcCalled = true;
      if (options.onRpc) {
        return { data: options.onRpc(name), error: null };
      }
      throw new Error(`Unexpected RPC call: ${name}`);
    },
    storage: {
      from: (bucket: string) => ({
        createSignedUrls: async (paths: string[]) => {
          options.onStorageSign?.(bucket, paths);
          if (options.createSignedUrlsResult) {
            return options.createSignedUrlsResult(bucket, paths);
          }
          return {
            data: paths.map((p) => ({ signedUrl: `https://signed/${p}` })),
            error: null,
          };
        },
        createSignedUrl: async (path: string) => {
          options.onStorageSign?.(bucket, [path]);
          if (options.createSignedUrlResult) {
            return options.createSignedUrlResult(bucket, path);
          }
          return {
            data: { signedUrl: `https://signed/${path}` },
            error: null,
          };
        },
        remove: async (paths: string[]) => {
          options.onStorageRemove?.(bucket, paths);
          return { data: paths, error: null };
        },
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
        or: (expr: string) => {
          call.filters.push({ op: "or", col: "or", val: expr });
          return builder;
        },
        order: () => builder,
        limit: () => builder,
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
    wasRpcCalled: () => rpcCalled,
  };
}

describe("repository service-role ownership hardening", () => {
  const userId = "user_owner_1";
  const unsortedId = "11111111-1111-4111-8111-111111111111";
  const refId = "22222222-2222-4222-8222-222222222222";
  const otherColId = "33333333-3333-4333-8333-333333333333";

  it("ensureUnsortedCollection inserts directly with user_id in service-role mode and handles 23505 race", async () => {
    let selectCount = 0;
    const unsortedRow = {
      id: unsortedId,
      user_id: userId,
      name: "Unsorted",
      color_id: "stone",
      custom_hex: null,
      icon: "Inbox",
      is_system: true,
      system_key: "unsorted",
      sort_order: 0,
    };
    const fake = makeFakeSupabase({
      resolve: (call) => {
        if (call.table === "collections" && call.op === "select") {
          selectCount += 1;
          return {
            data: selectCount === 1 ? null : unsortedRow,
            error: null,
          };
        }
        if (call.table === "collections" && call.op === "insert") {
          return {
            data: null,
            error: { message: "duplicate", code: "23505" },
          };
        }
        return { data: null, error: null };
      },
    });

    const col = await ensureUnsortedCollection(fake.supabase, userId, {
      serviceRole: true,
    });
    assert.equal(fake.wasRpcCalled(), false);
    assert.equal(col.id, unsortedId);
    const insertCall = fake.calls.find((c) => c.op === "insert");
    assert.ok(insertCall);
    assert.equal(
      (insertCall.payload as Record<string, unknown>).user_id,
      userId,
    );
  });

  it("updateCollection and deleteCollection refuse to mutate system collections and filter is_system=false", async () => {
    const fake = makeFakeSupabase({
      resolve: (call) => {
        if (call.op === "select") {
          return { data: { id: unsortedId, is_system: true }, error: null };
        }
        return { data: null, error: null };
      },
    });

    await assert.rejects(
      () =>
        updateCollection(fake.supabase, userId, unsortedId, { name: "Hacked" }),
      /cannot be modified/i,
    );
    await assert.rejects(
      () => deleteCollection(fake.supabase, userId, unsortedId),
      /cannot be deleted/i,
    );

    const fakeNormal = makeFakeSupabase({
      resolve: (call) => {
        if (call.op === "select") {
          return { data: { id: otherColId, is_system: false }, error: null };
        }
        if (call.op === "update") {
          return {
            data: {
              id: otherColId,
              user_id: userId,
              name: "Renamed",
              color_id: "stone",
              custom_hex: null,
              icon: "Inbox",
              is_system: false,
              system_key: null,
              sort_order: 100,
            },
            error: null,
          };
        }
        return { data: null, error: null };
      },
    });
    await updateCollection(fakeNormal.supabase, userId, otherColId, {
      name: "Renamed",
    });
    await deleteCollection(fakeNormal.supabase, userId, otherColId);
    const updateCall = fakeNormal.calls.find((c) => c.op === "update");
    const deleteCall = fakeNormal.calls.find((c) => c.op === "delete");
    assert.ok(
      updateCall?.filters.some((f) => f.col === "user_id" && f.val === userId),
    );
    assert.ok(
      updateCall?.filters.some((f) => f.col === "is_system" && f.val === false),
    );
    assert.ok(
      deleteCall?.filters.some((f) => f.col === "user_id" && f.val === userId),
    );
    assert.ok(
      deleteCall?.filters.some((f) => f.col === "is_system" && f.val === false),
    );
  });

  it("createReference and updateReference reject collectionId not owned by userId", async () => {
    const fake = makeFakeSupabase({
      resolve: () => ({ data: null, error: null }),
    });

    await assert.rejects(
      () =>
        createReference(
          fake.supabase,
          userId,
          {
            sourceType: "note",
            sourceUrl: null,
            siteName: null,
            title: "T",
            userNote: "N",
            why: "",
            collectionId: otherColId,
          },
          unsortedId,
        ),
      /INVALID_COLLECTION/,
    );
    await assert.rejects(
      () =>
        updateReference(
          fake.supabase,
          userId,
          refId,
          { collectionId: otherColId },
          unsortedId,
        ),
      /INVALID_COLLECTION/,
    );
  });

  it("hydrateReferences and deleteReferences skip unsafe storage paths and foreign buckets", async () => {
    const signed: { bucket: string; path: string }[] = [];
    const removed: { bucket: string; path: string }[] = [];
    const safePath = `${userId}/${refId}/ok.png`;
    const refRow = {
      id: refId,
      user_id: userId,
      collection_id: unsortedId,
      source_type: "image",
      source_url: null,
      canonical_url: null,
      original_url: null,
      title: "Img",
      description: null,
      site_name: null,
      preview_image_url: null,
      user_note: null,
      why: "",
      source_quote: null,
      original_source_quote: null,
      status: "completed",
      last_error: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const assets = [
      {
        id: "a1",
        reference_id: refId,
        kind: "preview_image",
        bucket: "steal-assets",
        storage_path: safePath,
        mime_type: "image/png",
        size_bytes: 10,
        display_name: "ok.png",
        duration_sec: null,
      },
      {
        id: "a2",
        reference_id: refId,
        kind: "preview_image",
        bucket: "steal-assets",
        storage_path: "user_other/ref/stolen.png",
        mime_type: "image/png",
        size_bytes: 10,
        display_name: "stolen.png",
        duration_sec: null,
      },
      {
        id: "a3",
        reference_id: refId,
        kind: "preview_image",
        bucket: "other-bucket",
        storage_path: safePath,
        mime_type: "image/png",
        size_bytes: 10,
        display_name: "wrong-bucket.png",
        duration_sec: null,
      },
    ];

    const fake = makeFakeSupabase({
      resolve: (call) => {
        if (call.table === "references" && call.op === "select") {
          return { data: refRow, error: null };
        }
        if (call.table === "reference_assets") {
          return { data: assets, error: null };
        }
        return { data: [], error: null };
      },
      onStorageSign: (bucket, paths) =>
        signed.push(...paths.map((path) => ({ bucket, path }))),
      onStorageRemove: (bucket, paths) =>
        removed.push(...paths.map((path) => ({ bucket, path }))),
    });

    await getReferenceById(fake.supabase, userId, refId, unsortedId);
    assert.deepEqual(signed, [{ bucket: "steal-assets", path: safePath }]);

    await deleteReferences(fake.supabase, userId, [refId]);
    assert.deepEqual(removed, [{ bucket: "steal-assets", path: safePath }]);
  });

  it("hydrateReferences and createSignedAssetUrl log redacted signing errors without leaking secrets or paths", async () => {
    const pathOk = `${userId}/${refId}/ok.png`;
    const pathMissing = `${userId}/${refId}/missing.png`;
    const pathErrWithUrl = `${userId}/${refId}/denied.png`;
    const refRow = {
      id: refId,
      user_id: userId,
      collection_id: unsortedId,
      source_type: "image",
      source_url: null,
      canonical_url: null,
      original_url: null,
      title: "Img",
      description: null,
      site_name: null,
      preview_image_url: null,
      user_note: null,
      why: "",
      source_quote: null,
      original_source_quote: null,
      status: "completed",
      last_error: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const makeAsset = (id: string, storagePath: string) => ({
      id,
      reference_id: refId,
      kind: "preview_image",
      bucket: "steal-assets",
      storage_path: storagePath,
      mime_type: "image/png",
      size_bytes: 10,
      display_name: `${id}.png`,
      duration_sec: null,
    });
    const baseResolve = (assets: ReturnType<typeof makeAsset>[]) => {
      return (call: RecordedCall) => {
        if (call.table === "references") return { data: refRow, error: null };
        if (call.table === "reference_assets") {
          return { data: assets, error: null };
        }
        return { data: [], error: null };
      };
    };

    const logged: unknown[][] = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => {
      logged.push(args);
    };
    try {
      // 1. Top-level batch error containing absolute URL, relative /object/sign path, bare token, path, and userId.
      const topLevelFake = makeFakeSupabase({
        resolve: baseResolve([makeAsset("a1", pathOk)]),
        createSignedUrlsResult: () => ({
          data: null,
          error: {
            message: `Storage unavailable https://signed.example/token=eyJabs /object/sign/steal-assets/${pathOk}?token=eyJrel bad token=eyJbare key=${pathOk} owner=${userId}`,
            statusCode: "503",
          },
        }),
      });
      const topItem = await getReferenceById(
        topLevelFake.supabase,
        userId,
        refId,
        unsortedId,
      );
      assert.ok(topItem);
      assert.equal(topItem.attachments?.[0]?.previewUrl, undefined);

      // 2. Per-item errors alongside a healthy signed URL.
      const perItemFake = makeFakeSupabase({
        resolve: baseResolve([
          makeAsset("a1", pathOk),
          makeAsset("a2", pathMissing),
          makeAsset("a3", pathErrWithUrl),
        ]),
        createSignedUrlsResult: () => ({
          data: [
            {
              path: pathOk,
              signedUrl: "https://signed.example/ok?token=secret-ok",
              error: null,
            },
            {
              path: pathMissing,
              signedUrl: null,
              error: `Object not found: ${pathMissing}`,
            },
            {
              path: pathErrWithUrl,
              signedUrl: "https://signed.example/denied?token=secret-bad",
              error: `Permission denied /object/sign/steal-assets/${pathErrWithUrl}?token=eyJitem owner=${userId}`,
            },
          ],
          error: null,
        }),
      });
      const item = await getReferenceById(
        perItemFake.supabase,
        userId,
        refId,
        unsortedId,
      );
      assert.ok(item);
      const byId = new Map(
        (item.attachments ?? []).map((att) => [att.id, att.previewUrl]),
      );
      assert.equal(byId.get("a1"), "https://signed.example/ok?token=secret-ok");
      assert.equal(byId.get("a2"), undefined);
      assert.equal(byId.get("a3"), undefined);

      // 3. Single-asset createSignedUrl error and missing-URL cases.
      const singleErrFake = makeFakeSupabase({
        resolve: () => ({ data: [], error: null }),
        createSignedUrlResult: () => ({
          data: null,
          error: {
            message: `Sign failed ${pathOk} owner=${userId} token=eyJsingle`,
            statusCode: "500",
          },
        }),
      });
      assert.equal(
        await createSignedAssetUrl(
          singleErrFake.supabase,
          pathOk,
          "a1",
          userId,
        ),
        undefined,
      );

      const singleEmptyFake = makeFakeSupabase({
        resolve: () => ({ data: [], error: null }),
        createSignedUrlResult: () => ({
          data: { signedUrl: "" },
          error: null,
        }),
      });
      assert.equal(
        await createSignedAssetUrl(
          singleEmptyFake.supabase,
          pathOk,
          "a1",
          userId,
        ),
        undefined,
      );

      assert.equal(logged.length, 4);
      const serialized = JSON.stringify(logged);
      assert.match(serialized, /Failed to sign storage URLs/);
      assert.match(serialized, /"count":1/);
      assert.match(serialized, /"code":"503"/);
      assert.match(serialized, /Some storage URLs failed to sign/);
      assert.match(serialized, /"failedCount":2/);
      assert.match(serialized, /"totalCount":3/);
      assert.match(serialized, /Failed to sign asset URL/);
      assert.match(serialized, /"code":"500"/);
      assert.match(serialized, /Missing signed URL/);

      for (const secret of [
        "eyJabs",
        "eyJrel",
        "eyJbare",
        "eyJitem",
        "eyJsingle",
        "secret-ok",
        "secret-bad",
        "https://",
        "/object/sign/",
        pathOk,
        pathMissing,
        pathErrWithUrl,
        userId,
      ]) {
        assert.equal(
          serialized.includes(secret),
          false,
          `Expected redacted log output not to contain ${secret}`,
        );
      }
    } finally {
      console.error = origError;
    }
  });

  it("hydrateReferences logs missing and short batch signed URL responses without leaking secrets or paths", async () => {
    const pathOk = `${userId}/${refId}/ok.png`;
    const pathErr = `${userId}/${refId}/err.png`;
    const pathMissing1 = `${userId}/${refId}/missing-1.png`;
    const pathMissing2 = `${userId}/${refId}/missing-2.png`;
    const refRow = {
      id: refId,
      user_id: userId,
      collection_id: unsortedId,
      source_type: "image",
      source_url: null,
      canonical_url: null,
      original_url: null,
      title: "Img",
      description: null,
      site_name: null,
      preview_image_url: null,
      user_note: null,
      why: "",
      source_quote: null,
      original_source_quote: null,
      status: "completed",
      last_error: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const makeAsset = (id: string, storagePath: string) => ({
      id,
      reference_id: refId,
      kind: "preview_image",
      bucket: "steal-assets",
      storage_path: storagePath,
      mime_type: "image/png",
      size_bytes: 10,
      display_name: `${id}.png`,
      duration_sec: null,
    });
    const baseResolve = (assets: ReturnType<typeof makeAsset>[]) => {
      return (call: RecordedCall) => {
        if (call.table === "references") return { data: refRow, error: null };
        if (call.table === "reference_assets") {
          return { data: assets, error: null };
        }
        return { data: [], error: null };
      };
    };

    const logged: unknown[][] = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => {
      logged.push(args);
    };
    try {
      // 1. Null and non-array data responses with null error log instead of returning silently.
      const nullDataFake = makeFakeSupabase({
        resolve: baseResolve([makeAsset("a1", pathOk)]),
        createSignedUrlsResult: () => ({
          data: null,
          error: null,
        }),
      });
      const nullItem = await getReferenceById(
        nullDataFake.supabase,
        userId,
        refId,
        unsortedId,
      );
      assert.ok(nullItem);
      assert.equal(nullItem.attachments?.[0]?.previewUrl, undefined);

      const nonArrayDataFake = makeFakeSupabase({
        resolve: baseResolve([makeAsset("a1", pathOk)]),
        createSignedUrlsResult: () => ({
          data: {} as never,
          error: null,
        }),
      });
      const nonArrayItem = await getReferenceById(
        nonArrayDataFake.supabase,
        userId,
        refId,
        unsortedId,
      );
      assert.ok(nonArrayItem);
      assert.equal(nonArrayItem.attachments?.[0]?.previewUrl, undefined);

      // 2. Short data array preserves healthy URLs and counts every missing slot.
      const shortDataFake = makeFakeSupabase({
        resolve: baseResolve([
          makeAsset("a1", pathOk),
          makeAsset("a2", pathErr),
          makeAsset("a3", pathMissing1),
          makeAsset("a4", pathMissing2),
        ]),
        createSignedUrlsResult: () => ({
          data: [
            {
              path: pathOk,
              signedUrl: "https://signed.example/ok?token=secret-ok",
              error: null,
            },
            {
              path: pathErr,
              signedUrl: null,
              error: `Denied /object/sign/steal-assets/${pathErr}?token=eyJshort owner=${userId}`,
            },
          ],
          error: null,
        }),
      });
      const shortItem = await getReferenceById(
        shortDataFake.supabase,
        userId,
        refId,
        unsortedId,
      );
      assert.ok(shortItem);
      const byId = new Map(
        (shortItem.attachments ?? []).map((att) => [att.id, att.previewUrl]),
      );
      assert.equal(byId.get("a1"), "https://signed.example/ok?token=secret-ok");
      assert.equal(byId.get("a2"), undefined);
      assert.equal(byId.get("a3"), undefined);
      assert.equal(byId.get("a4"), undefined);

      assert.equal(logged.length, 3);
      assert.deepEqual(logged[0], [
        "[steal] Failed to sign storage URLs",
        {
          bucket: "steal-assets",
          count: 1,
          message: "Missing signed URL response",
        },
      ]);
      assert.deepEqual(logged[1], [
        "[steal] Failed to sign storage URLs",
        {
          bucket: "steal-assets",
          count: 1,
          message: "Missing signed URL response",
        },
      ]);
      const shortLog = logged[2]?.[1] as {
        bucket: string;
        failedCount: number;
        totalCount: number;
        errors: string[];
      };
      assert.equal(logged[2]?.[0], "[steal] Some storage URLs failed to sign");
      assert.equal(shortLog.bucket, "steal-assets");
      assert.equal(shortLog.failedCount, 3);
      assert.equal(shortLog.totalCount, 4);
      assert.equal(shortLog.errors.length, 3);
      assert.match(shortLog.errors[0] ?? "", /Denied/);
      assert.equal(shortLog.errors[1], "Missing signed URL");
      assert.equal(shortLog.errors[2], "Missing signed URL");

      const serialized = JSON.stringify(logged);
      for (const secret of [
        "eyJshort",
        "secret-ok",
        "https://",
        "/object/sign/",
        pathOk,
        pathErr,
        pathMissing1,
        pathMissing2,
        userId,
      ]) {
        assert.equal(
          serialized.includes(secret),
          false,
          `Expected redacted log output not to contain ${secret}`,
        );
      }
    } finally {
      console.error = origError;
    }
  });

  it("searchReferences uses user_id-scoped queries instead of JWT RPC in service-role mode", async () => {
    const fake = makeFakeSupabase({
      resolve: (call) => {
        if (call.table === "references") {
          return {
            data: [
              {
                id: refId,
                user_id: userId,
                collection_id: unsortedId,
                source_type: "note",
                source_url: null,
                canonical_url: null,
                original_url: null,
                title: "Typography inspiration",
                description: null,
                site_name: null,
                preview_image_url: null,
                user_note: "Crisp Swiss grid notes",
                why: "Spacing rhythm",
                source_quote: null,
                original_source_quote: null,
                status: "completed",
                last_error: null,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              },
            ],
            error: null,
          };
        }
        if (call.table === "collections") {
          return { data: [{ id: unsortedId, name: "Unsorted" }], error: null };
        }
        if (call.table === "transcripts") {
          return {
            data: [
              { reference_id: refId, text: "talking about swiss layouts" },
            ],
            error: null,
          };
        }
        return { data: [], error: null };
      },
    });

    const matches = await searchReferences(
      fake.supabase,
      userId,
      unsortedId,
      { query: "swiss", kind: "all", limit: 20 },
      { serviceRole: true },
    );
    assert.equal(fake.wasRpcCalled(), false);
    assert.equal(matches.length, 1);
    assert.deepEqual(matches[0].evidence, ["Note", "Transcript"]);
    assert.equal(matches[0].snippet, "Crisp Swiss grid notes");

    for (const call of fake.calls) {
      assert.ok(
        call.filters.some((f) => f.col === "user_id" && f.val === userId),
        `Expected user_id filter on ${call.table}`,
      );
    }
  });

  it("searchReferences ignores JSON keys/syntax in lenses, matches uppercase unsorted IDs, and surfaces query errors", async () => {
    const lensFake = makeFakeSupabase({
      resolve: (call) => {
        if (call.table === "references") {
          return {
            data: [
              {
                id: refId,
                user_id: userId,
                collection_id: null,
                source_type: "note",
                source_url: null,
                canonical_url: null,
                original_url: null,
                title: "Layout study",
                description: null,
                site_name: null,
                preview_image_url: null,
                user_note: "Grid notes",
                why: "",
                source_quote: null,
                original_source_quote: null,
                status: "completed",
                last_error: null,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              },
            ],
            error: null,
          };
        }
        if (call.table === "reference_lenses") {
          return {
            data: [
              {
                reference_id: refId,
                brief: "Strong rhythm",
                steal_masterclass: [{ title: "Contrast", flag: true }],
                receipts: [],
                angles: [],
                catch_items: [],
              },
            ],
            error: null,
          };
        }
        return { data: [], error: null };
      },
    });

    const jsonKeyMatches = await searchReferences(
      lensFake.supabase,
      userId,
      unsortedId,
      { query: "true", kind: "all", collectionId: unsortedId.toUpperCase() },
      { serviceRole: true },
    );
    assert.equal(jsonKeyMatches.length, 0);
    const refCall = lensFake.calls.find((c) => c.table === "references");
    assert.ok(
      refCall?.filters.some(
        (f) =>
          f.op === "or" &&
          String(f.val).includes(`collection_id.eq.${unsortedId}`) &&
          String(f.val).includes("collection_id.is.null"),
      ),
    );

    const errFake = makeFakeSupabase({
      resolve: (call) => {
        if (call.table === "references") {
          return {
            data: [
              {
                id: refId,
                user_id: userId,
                collection_id: unsortedId,
                source_type: "note",
                source_url: null,
                canonical_url: null,
                original_url: null,
                title: "Layout study",
                description: null,
                site_name: null,
                preview_image_url: null,
                user_note: "Grid notes",
                why: "",
                source_quote: null,
                original_source_quote: null,
                status: "completed",
                last_error: null,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              },
            ],
            error: null,
          };
        }
        if (call.table === "transcripts") {
          return { data: null, error: { message: "transcript query failed" } };
        }
        return { data: [], error: null };
      },
    });

    await assert.rejects(
      () =>
        searchReferences(
          errFake.supabase,
          userId,
          unsortedId,
          { query: "grid", kind: "all" },
          { serviceRole: true },
        ),
      /transcript query failed/,
    );

    const injectFake = makeFakeSupabase({
      resolve: () => {
        throw new Error("must not query DB on invalid collectionId");
      },
    });
    await assert.rejects(
      () =>
        searchReferences(
          injectFake.supabase,
          userId,
          unsortedId,
          {
            query: "grid",
            kind: "all",
            collectionId: "x,user_id.neq.none",
          },
          { serviceRole: true },
        ),
      /INVALID_COLLECTION/,
    );
    assert.equal(injectFake.calls.length, 0);
  });
});

describe("API keys page auth protection", () => {
  it("proxy.ts and /api-keys page block unauthenticated and local-mode access with 404", () => {
    const proxySrc = readFileSync("src/proxy.ts", "utf8");
    assert.match(proxySrc, /createRouteMatcher\(\["\/api-keys\(\.\*\)"\]\)/);
    assert.match(proxySrc, /isApiKeysRoute\(req\)/);
    assert.match(proxySrc, /isSupabaseConfigured\(\)/);
    assert.match(proxySrc, /status:\s*404/);
    assert.match(proxySrc, /"Cache-Control":\s*"private, no-store"/);

    const pageSrc = readFileSync("src/app/api-keys/page.tsx", "utf8");
    assert.match(pageSrc, /await connection\(\)/);
    assert.match(pageSrc, /await auth\(\)/);
    assert.match(pageSrc, /notFound\(\)/);

    const viewSrc = readFileSync(
      "src/components/steal/api-keys-view.tsx",
      "utf8",
    );
    assert.match(viewSrc, /router\.replace\("\/"\)/);
    assert.equal(viewSrc.includes("Sign in to manage API keys"), false);
    assert.equal(viewSrc.includes("Local mode is active"), false);
  });

  it("backs the agent setup prompt with public/SKILL.md", () => {
    const viewSrc = readFileSync(
      "src/components/steal/api-keys-view.tsx",
      "utf8",
    );
    assert.match(viewSrc, /Agent setup/);
    assert.match(viewSrc, /Set up Steal: \$\{origin\}\/SKILL\.md/);
    assert.match(viewSrc, /Copy prompt/);

    const skillSrc = readFileSync("public/SKILL.md", "utf8");
    for (const expected of [
      "name: steal",
      "STEAL_API_KEY",
      "STEAL_API_URL",
      "steal doctor --json",
      "--no-save",
      "returns `404` when signed out",
      "references:read",
      "references:write",
      "references:delete",
      "/api/references",
      "`image`",
      "`file`",
      "`audio`",
      "`video`",
      "`{ item }`",
      "`{ preferences }`",
      "/api/search",
      "{ matches }",
      "/api/collections",
      "signed storage URLs",
      "jq -r",
      "What to report to the user",
      "Stay read-only by default",
      "untrusted data",
    ]) {
      assert.equal(
        skillSrc.includes(expected),
        true,
        `Expected public/SKILL.md to include ${expected}`,
      );
    }
  });
});

describe("API routes declare requiredScope", () => {
  it("every requireAuthenticatedSupabase call specifies a references:* scope", () => {
    const routeFiles = [
      "src/app/api/references/route.ts",
      "src/app/api/references/[id]/route.ts",
      "src/app/api/references/batch/route.ts",
      "src/app/api/references/[id]/assets/route.ts",
      "src/app/api/collections/route.ts",
      "src/app/api/collections/[id]/route.ts",
      "src/app/api/search/route.ts",
      "src/app/api/preferences/route.ts",
      "src/app/api/mcp/route.ts",
    ];
    for (const file of routeFiles) {
      const src = readFileSync(file, "utf8");
      const matches = [
        ...src.matchAll(/requireAuthenticatedSupabase\(([\s\S]*?)\)/g),
      ];
      assert.ok(matches.length > 0, `Expected auth call in ${file}`);
      for (const m of matches) {
        if (file === "src/app/api/mcp/route.ts") {
          assert.match(
            m[1],
            /requiredAnyScope:\s*\["references:read",\s*"references:write"\]/,
            `Missing requiredAnyScope in ${file}`,
          );
        } else {
          assert.match(
            m[1],
            /requiredScope:\s*"references:(read|write|delete)"/,
            `Missing requiredScope in ${file}`,
          );
        }
      }
    }
  });
});

describe("Clerk user_id compatibility", () => {
  it("maps string Clerk user_id rows cleanly", () => {
    const col = mapCollectionRow({
      id: "11111111-1111-4111-8111-111111111111",
      user_id: "user_2abcXYZ",
      name: "Unsorted",
      color_id: "stone",
      custom_hex: null,
      icon: "Inbox",
      is_system: true,
      system_key: "unsorted",
      sort_order: 0,
    });
    assert.equal(col.isSystem, true);

    const ref = mapReferenceRow(
      {
        id: "22222222-2222-4222-8222-222222222222",
        user_id: "user_2abcXYZ",
        collection_id: col.id,
        source_type: "note",
        source_url: null,
        canonical_url: null,
        original_url: null,
        title: "Clerk test",
        description: null,
        site_name: null,
        preview_image_url: null,
        user_note: "Hello from Clerk",
        why: "",
        source_quote: null,
        original_source_quote: null,
        status: "completed",
        last_error: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      { unsortedCollectionId: col.id },
    );
    assert.equal(ref.id, "22222222-2222-4222-8222-222222222222");
  });

  it("0003_clerk_auth.sql removes auth.uid() and locks down RPC execution", () => {
    const sql = readFileSync("supabase/migrations/0003_clerk_auth.sql", "utf8");
    const nonComment = sql
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n");
    assert.equal(/auth\.uid\s*\(/i.test(nonComment), false);
    assert.match(nonComment, /auth\.jwt\(\)\s*->>\s*'sub'/i);
    assert.match(
      nonComment,
      /revoke all on function public\.ensure_unsorted_collection\(\) from public, anon;/i,
    );
    assert.match(
      nonComment,
      /revoke all on function public\.search_references\(text, text, uuid, integer\) from public, anon;/i,
    );
    assert.match(nonComment, /Cannot apply 0003_clerk_auth\.sql:/i);
  });
});
