import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { isClerkConfigured } from "../src/lib/clerk/env.ts";
import { mapCollectionRow, mapReferenceRow } from "../src/lib/db/mappers.ts";
import { resolveAuthenticatedSupabase } from "../src/lib/supabase/api-auth-core.ts";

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
});

describe("resolveAuthenticatedSupabase boundary", () => {
  it("returns 503 local mode when Supabase or Clerk is unconfigured", async () => {
    const res = await resolveAuthenticatedSupabase({
      isSupabaseConfigured: () => true,
      isClerkConfigured: () => false,
      getClerkAuth: async () => ({
        userId: "user_123",
        getToken: async () => "jwt",
      }),
      createClient: () => ({ tag: "client" }),
    });
    assert.deepEqual(res, {
      ok: false,
      status: 503,
      error: "Supabase and Clerk authentication are not configured",
      mode: "local",
    });
  });

  it("returns 401 when userId or token is missing", async () => {
    const noUser = await resolveAuthenticatedSupabase({
      isSupabaseConfigured: () => true,
      isClerkConfigured: () => true,
      getClerkAuth: async () => ({
        userId: null,
        getToken: async () => "jwt",
      }),
      createClient: () => ({ tag: "client" }),
    });
    assert.equal(noUser.ok, false);
    if (!noUser.ok) assert.equal(noUser.status, 401);

    const noToken = await resolveAuthenticatedSupabase({
      isSupabaseConfigured: () => true,
      isClerkConfigured: () => true,
      getClerkAuth: async () => ({
        userId: "user_123",
        getToken: async () => null,
      }),
      createClient: () => ({ tag: "client" }),
    });
    assert.equal(noToken.ok, false);
    if (!noToken.ok) assert.equal(noToken.status, 401);
  });

  it("returns 503 when Clerk auth throws", async () => {
    const res = await resolveAuthenticatedSupabase({
      isSupabaseConfigured: () => true,
      isClerkConfigured: () => true,
      getClerkAuth: async () => {
        throw new Error("boom");
      },
      createClient: () => ({ tag: "client" }),
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.status, 503);
  });

  it("forwards the Clerk session token getter to Supabase createClient", async () => {
    let capturedGetter: (() => Promise<string | null>) | null = null;
    const res = await resolveAuthenticatedSupabase({
      isSupabaseConfigured: () => true,
      isClerkConfigured: () => true,
      getClerkAuth: async () => ({
        userId: "user_clerk_abc",
        getToken: async () => "session-jwt-value",
      }),
      createClient: (getAccessToken) => {
        capturedGetter = getAccessToken;
        return { tag: "client" };
      },
    });
    assert.equal(res.ok, true);
    if (res.ok) assert.equal(res.userId, "user_clerk_abc");
    assert.ok(capturedGetter !== null);
    const token = await (capturedGetter as () => Promise<string | null>)();
    assert.equal(token, "session-jwt-value");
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
