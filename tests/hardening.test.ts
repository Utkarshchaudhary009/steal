import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  deleteClerkUserData,
  getClerkWebhookSigningSecret,
  type StorageEntry,
  type UserCleanupClient,
  WEBHOOK_SECRET_PLACEHOLDER,
} from "../src/lib/clerk/webhook-cleanup.ts";
import {
  buildAssetStoragePath,
  isSafeUserAssetPath,
  MAX_ASSET_BYTES,
  normalizeAssetMime,
  parseAssetCompleteBody,
  parseAssetPrepareBody,
  parseDurationSec,
  sanitizeAssetFilename,
  stripMimeParameters,
} from "../src/lib/uploads.ts";

function withWebhookSecret(value: string | undefined, fn: () => void) {
  const prev = process.env.CLERK_WEBHOOK_SIGNING_SECRET;
  try {
    if (value === undefined) {
      delete process.env.CLERK_WEBHOOK_SIGNING_SECRET;
    } else {
      process.env.CLERK_WEBHOOK_SIGNING_SECRET = value;
    }
    fn();
  } finally {
    if (prev === undefined) {
      delete process.env.CLERK_WEBHOOK_SIGNING_SECRET;
    } else {
      process.env.CLERK_WEBHOOK_SIGNING_SECRET = prev;
    }
  }
}

describe("asset MIME normalization and storage paths", () => {
  it("strips MIME parameters before allowlist matching", () => {
    assert.equal(
      stripMimeParameters("text/plain; charset=utf-8"),
      "text/plain",
    );
    assert.equal(stripMimeParameters("AUDIO/WEBM; codecs=opus"), "audio/webm");
    assert.deepEqual(normalizeAssetMime("text/plain; charset=utf-8"), {
      mimeType: "text/plain",
      isActiveMarkup: false,
      isImage: false,
      isAudio: false,
      kind: "attachment",
    });
    assert.deepEqual(normalizeAssetMime("audio/webm; codecs=opus"), {
      mimeType: "audio/webm",
      isActiveMarkup: false,
      isImage: false,
      isAudio: true,
      kind: "audio_derived",
    });
    assert.deepEqual(normalizeAssetMime("image/png; charset=binary"), {
      mimeType: "image/png",
      isActiveMarkup: false,
      isImage: true,
      isAudio: false,
      kind: "preview_image",
    });
  });

  it("downgrades active markup (even with parameters) and unknown MIME types", () => {
    for (const mime of [
      "image/svg+xml",
      "image/svg+xml; charset=utf-8",
      "text/html",
      "text/html; charset=utf-8",
      "application/xhtml+xml",
      "application/xml",
      "text/xml; charset=utf-8",
    ]) {
      const res = normalizeAssetMime(mime);
      assert.equal(res.mimeType, "application/octet-stream");
      assert.equal(res.isActiveMarkup, true);
      assert.equal(res.isImage, false);
      assert.equal(res.kind, "attachment");
    }

    const unknown = normalizeAssetMime("application/x-unknown-binary");
    assert.equal(unknown.mimeType, "application/octet-stream");
    assert.equal(unknown.isActiveMarkup, false);
    assert.equal(unknown.kind, "attachment");
  });

  it("enforces safe filenames and user/reference path binding", () => {
    assert.equal(sanitizeAssetFilename("../etc/passwd"), "etc-passwd");
    assert.equal(sanitizeAssetFilename("a..b.png"), "a.b.png");
    assert.equal(sanitizeAssetFilename("   "), "asset");

    const refId = "550e8400-e29b-41d4-a716-446655440000";
    const built = buildAssetStoragePath(
      "user_abc123",
      refId,
      "photo.png",
      "11111111-1111-4111-8111-111111111111",
    );
    assert.equal(
      built,
      `user_abc123/${refId}/11111111-1111-4111-8111-111111111111-photo.png`,
    );
    assert.equal(isSafeUserAssetPath(built, "user_abc123", refId), true);
    assert.equal(isSafeUserAssetPath(built, "user_other", refId), false);
    assert.equal(
      isSafeUserAssetPath(
        `user_abc123/${refId}/../secret.png`,
        "user_abc123",
        refId,
      ),
      false,
    );
    assert.equal(
      isSafeUserAssetPath(`user_abc123//${refId}/a.png`, "user_abc123", refId),
      false,
    );
    assert.equal(
      isSafeUserAssetPath(`user_abc123/${refId}\\a.png`, "user_abc123", refId),
      false,
    );
    assert.equal(
      isSafeUserAssetPath(`/user_abc123/${refId}/a.png`, "user_abc123", refId),
      false,
    );
    assert.equal(
      isSafeUserAssetPath(
        `user_abc123/${refId}/sub/a.png`,
        "user_abc123",
        refId,
      ),
      false,
    );
    for (const bad of [
      `user_abc123/${refId}/.`,
      `user_abc123/${refId}/a?foo=1`,
      `user_abc123/${refId}/a#frag`,
      `user_abc123/${refId}/%2e%2e`,
      `user_abc123/${refId}/a b.png`,
      `user_abc123/${refId}/${"a".repeat(201)}`,
    ]) {
      assert.equal(isSafeUserAssetPath(bad, "user_abc123", refId), false);
    }
    assert.throws(() =>
      buildAssetStoragePath("../evil", refId, "a.png", "uid"),
    );
  });

  it("enforces PostgreSQL integer bounds on durationSec", () => {
    assert.equal(parseDurationSec(0), 0);
    assert.equal(parseDurationSec("42"), 42);
    assert.equal(parseDurationSec(2_147_483_647), 2_147_483_647);
    assert.equal(parseDurationSec(2_147_483_648), null);
    assert.equal(parseDurationSec("999999999999"), null);
    assert.equal(parseDurationSec(-1), null);
  });

  it("validates signed upload prepare and complete payloads", () => {
    assert.equal(
      parseAssetPrepareBody({
        name: "a.png",
        size: 1024,
        mimeType: "image/png",
      }).ok,
      true,
    );
    assert.equal(
      parseAssetPrepareBody({ name: "a.png", size: 0, mimeType: "image/png" })
        .ok,
      false,
    );
    assert.equal(
      parseAssetPrepareBody({
        name: "huge.bin",
        size: MAX_ASSET_BYTES + 1,
        mimeType: "application/octet-stream",
      }).ok,
      false,
    );
    assert.equal(parseAssetCompleteBody({ name: "a.png" }).ok, false);
    assert.equal(
      parseAssetCompleteBody({
        storagePath: "user_1/ref/file.png",
        name: "file.png",
      }).ok,
      true,
    );
  });
});

describe("Clerk user.deleted webhook secret & cleanup", () => {
  it("disables webhook when signing secret is missing or placeholder", () => {
    withWebhookSecret(undefined, () =>
      assert.equal(getClerkWebhookSigningSecret(), null),
    );
    withWebhookSecret("", () =>
      assert.equal(getClerkWebhookSigningSecret(), null),
    );
    withWebhookSecret(WEBHOOK_SECRET_PLACEHOLDER, () =>
      assert.equal(getClerkWebhookSigningSecret(), null),
    );
    withWebhookSecret("whsec_real_secret_value", () =>
      assert.equal(getClerkWebhookSigningSecret(), "whsec_real_secret_value"),
    );
  });

  it("rejects traversal user IDs before touching storage or database", async () => {
    const client: UserCleanupClient = {
      listAssetRows: async () => {
        throw new Error("must not run");
      },
      listStoragePrefix: async () => {
        throw new Error("must not run");
      },
      removeStorageObjects: async () => {
        throw new Error("must not run");
      },
      deleteReferences: async () => {
        throw new Error("must not run");
      },
      deleteCollections: async () => {
        throw new Error("must not run");
      },
      deletePreferences: async () => {
        throw new Error("must not run");
      },
    };
    await assert.rejects(() => deleteClerkUserData(client, "../other_user"));
    await assert.rejects(() => deleteClerkUserData(client, "user_a/user_b"));
  });

  it("collects DB + orphaned bucket objects, deletes in batches before rows, and is idempotent", async () => {
    const ops: string[] = [];
    const removed: { bucket: string; paths: string[] }[] = [];
    const refFolderFiles: StorageEntry[] = Array.from(
      { length: 105 },
      (_, i) => ({
        name: `file-${i}.png`,
        id: `obj-${i}`,
      }),
    );

    const client: UserCleanupClient = {
      listAssetRows: async (userId) => {
        ops.push(`listAssetRows:${userId}`);
        return [
          {
            bucket: "steal-assets",
            path: `${userId}/ref-1/file-0.png`,
          },
          {
            bucket: "steal-assets",
            path: `${userId}/ref-1/db-only.png`,
          },
          {
            bucket: "other-bucket",
            path: `${userId}/ref-1/other-bucket-ignored.png`,
          },
          {
            bucket: "steal-assets",
            path: "user_other/ref-1/other-user-ignored.png",
          },
          {
            bucket: "steal-assets",
            path: `${userId}/../user_other/traversal-ignored.png`,
          },
        ];
      },
      listStoragePrefix: async (_bucket, prefix, offset) => {
        if (prefix === "user_del") {
          return offset === 0 ? [{ name: "ref-1", id: null }] : [];
        }
        if (prefix === "user_del/ref-1") {
          return refFolderFiles.slice(offset, offset + 100);
        }
        return [];
      },
      removeStorageObjects: async (bucket, paths) => {
        ops.push(`remove:${bucket}:${paths.length}`);
        removed.push({ bucket, paths });
      },
      deleteReferences: async (userId) => {
        ops.push(`deleteReferences:${userId}`);
      },
      deleteCollections: async (userId) => {
        ops.push(`deleteCollections:${userId}`);
      },
      deletePreferences: async (userId) => {
        ops.push(`deletePreferences:${userId}`);
      },
    };

    const result = await deleteClerkUserData(client, "user_del");
    // 105 unique bucket files + 1 db-only file = 106 (deduplicated file-0.png)
    assert.equal(result.removedObjects, 106);
    assert.equal(removed.length, 2);
    assert.equal(removed[0].paths.length, 100);
    assert.equal(removed[1].paths.length, 6);
    // Storage removed before DB deletes; references before collections.
    const lastRemoveIdx = ops.findLastIndex((o) => o.startsWith("remove:"));
    const delRefsIdx = ops.indexOf("deleteReferences:user_del");
    const delColsIdx = ops.indexOf("deleteCollections:user_del");
    const delPrefsIdx = ops.indexOf("deletePreferences:user_del");
    assert.ok(lastRemoveIdx < delRefsIdx);
    assert.ok(delRefsIdx < delColsIdx);
    assert.ok(delColsIdx < delPrefsIdx);
    // Ensure ignored cross-bucket, cross-user, and traversal rows were never removed.
    assert.ok(removed.every((r) => r.bucket === "steal-assets"));
    const allRemoved = removed.flatMap((r) => r.paths);
    assert.equal(
      allRemoved.includes("user_del/ref-1/other-bucket-ignored.png"),
      false,
    );
    assert.equal(
      allRemoved.includes("user_other/ref-1/other-user-ignored.png"),
      false,
    );
    assert.equal(
      allRemoved.includes("user_del/../user_other/traversal-ignored.png"),
      false,
    );
    assert.ok(
      allRemoved.every((p) => p.startsWith("user_del/") && !p.includes("..")),
    );

    // Second invocation (webhook retry after data is gone) succeeds cleanly with 0 removals.
    const emptyClient: UserCleanupClient = {
      ...client,
      listAssetRows: async () => [],
      listStoragePrefix: async () => [],
    };
    const retry = await deleteClerkUserData(emptyClient, "user_del");
    assert.equal(retry.removedObjects, 0);
  });

  it("fails loudly if storage nesting exceeds MAX_LIST_DEPTH instead of silently skipping", async () => {
    const deepClient: UserCleanupClient = {
      listAssetRows: async () => [],
      listStoragePrefix: async () => [{ name: "nested", id: null }],
      removeStorageObjects: async () => {},
      deleteReferences: async () => {},
      deleteCollections: async () => {},
      deletePreferences: async () => {},
    };
    await assert.rejects(
      () => deleteClerkUserData(deepClient, "user_deep"),
      /depth exceeded/i,
    );
  });

  it("webhook route never bypasses verification when secret is unset", () => {
    const route = readFileSync("src/app/api/webhooks/clerk/route.ts", "utf8");
    assert.match(route, /getClerkWebhookSigningSecret\(\)/);
    assert.match(route, /status:\s*503/);
    assert.match(route, /verifyWebhook\(request,\s*\{\s*signingSecret\s*\}\)/);
    assert.match(route, /status:\s*400/);
  });
});

describe("0004_auth_hardening.sql contract", () => {
  it("scopes all 15 policies TO authenticated, hardens bucket limits, and checks path traversal", () => {
    const sql = readFileSync(
      "supabase/migrations/0004_auth_hardening.sql",
      "utf8",
    );
    const nonComment = sql
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n");

    const createPolicies = nonComment.match(/create policy\s+"[^"]+"/gi) ?? [];
    assert.equal(createPolicies.length, 15);
    const authenticatedPolicies = nonComment.match(/to authenticated/gi) ?? [];
    assert.equal(authenticatedPolicies.length, 15);
    assert.equal(/to public/i.test(nonComment), false);

    assert.match(nonComment, /file_size_limit\s*=\s*26214400/i);
    assert.match(nonComment, /allowed_mime_types\s*=/i);
    assert.equal(/'image\/svg\+xml'/i.test(nonComment), false);
    assert.equal(/'text\/html'/i.test(nonComment), false);
    assert.equal(/'application\/xhtml\+xml'/i.test(nonComment), false);
    assert.equal(/'application\/xml'/i.test(nonComment), false);
    assert.equal(/'text\/xml'/i.test(nonComment), false);
    assert.match(nonComment, /bucket = 'steal-assets'/i);
    assert.match(
      nonComment,
      /starts_with\(storage_path,\s*\(select auth\.jwt\(\) ->> 'sub'\)\s*\|\|\s*'\/'\s*\|\|\s*reference_id::text\s*\|\|\s*'\/'\)/i,
    );
    assert.match(
      nonComment,
      /coalesce\(array_length\(storage\.foldername\(name\),\s*1\),\s*0\)\s*=\s*2/i,
    );
    assert.match(nonComment, /name !~ '\(\^\|\/\)/i);
  });
});
