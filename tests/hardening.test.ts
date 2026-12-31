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
  redactStorageError,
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

describe("redactStorageError", () => {
  it("collapses whitespace and falls back on empty or whitespace-only messages", () => {
    assert.equal(redactStorageError(""), "Unknown storage error");
    assert.equal(redactStorageError("   \n\t\r\n  "), "Unknown storage error");
    assert.equal(
      redactStorageError("  Upload\n\tfailed   for   asset  "),
      "Upload failed for asset",
    );
  });

  it("caps output length to 160 characters after redaction", () => {
    const long = `Storage error: ${"x".repeat(220)}`;
    const out = redactStorageError(long);
    assert.equal(out.length, 160);
    assert.equal(out, long.slice(0, 160));

    const longSecret = `{"token":"${"s".repeat(250)}"}`;
    const redactedSecret = redactStorageError(longSecret);
    assert.equal(redactedSecret, '{"token":[redacted]}');
    assert.equal(redactedSecret.includes("sss"), false);

    const straddling = `${"x".repeat(150)} token=supersecretvalue`;
    const redactedStraddling = redactStorageError(straddling);
    assert.equal(redactedStraddling, `${"x".repeat(150)} token=[re`);
    assert.equal(redactedStraddling.includes("supersecret"), false);
  });

  it("redacts absolute URLs, /object/sign/ paths, and /storage/v1/ relative paths", () => {
    const out = redactStorageError(
      "Failed https://example.com/a?x=1 and /object/sign/bucket/a.png?t=1 and /storage/v1/object/sign/bucket/b.png?t=2",
    );
    assert.equal(
      out,
      "Failed [redacted-url] and [redacted-url] and [redacted-url]",
    );
  });

  it("redacts raw, percent-encoded, and segment-encoded paths longest-first before URLs and userId", () => {
    const prefix = "user_1/ref/my doc";
    const longer = "user_1/ref/my doc/version-2.png";
    const multiSpace = "user_1/ref/a  b.png";
    const out = redactStorageError(
      [
        `longer=${longer}`,
        `prefix=${prefix}`,
        `enc=${encodeURIComponent(longer)}`,
        `seg=${longer.split("/").map(encodeURIComponent).join("/")}`,
        `multi=${multiSpace}`,
        `owner=user_1`,
      ].join(" "),
      { paths: ["", prefix, longer, multiSpace], userId: "user_1" },
    );
    assert.equal(
      out,
      "longer=[redacted-path] prefix=[redacted-path] enc=[redacted-path] seg=[redacted-path] multi=[redacted-path] owner=[redacted-user]",
    );
    assert.equal(out.includes("version-2.png"), false);
    assert.equal(out.includes("user_1"), false);

    const spacePathInUrl = redactStorageError(
      `Failed https://example.com/bucket/${longer}?token=secret and /storage/v1/object/sign/bucket/${longer}?token=secret`,
      { paths: [longer] },
    );
    assert.equal(spacePathInUrl, "Failed [redacted-url] and [redacted-url]");
    assert.equal(spacePathInUrl.includes("version-2.png"), false);
  });

  it("redacts userId while preserving surrounding text", () => {
    const out = redactStorageError("Denied for owner user_owner_42 in bucket", {
      userId: "user_owner_42",
    });
    assert.equal(out, "Denied for owner [redacted-user] in bucket");
  });

  it("redacts credential assignments across JSON, escaped JSON, quotes, colons, spaces, and escaped quotes", () => {
    assert.equal(
      redactStorageError(
        '{"token":"abc123","x-amz-signature":"aws\\"escaped"}',
      ),
      '{"token":[redacted],"x-amz-signature":[redacted]}',
    );
    assert.equal(
      redactStorageError(
        'Failed: "{\\"token\\":\\"eyJsecret\\",\\"signature\\":\\"deadbeef\\"}"',
      ),
      'Failed: "{\\"token\\":[redacted],\\"signature\\":[redacted]}"',
    );
    assert.equal(
      redactStorageError(
        '{\\\\"token\\\\":\\\\"abc\\\\",\\\\"sig\\\\":\\\\"xyz\\\\"}',
      ),
      '{\\\\"token\\\\":[redacted],\\\\"sig\\\\":[redacted]}',
    );
    assert.equal(
      redactStorageError(
        'Failed: "{\\"token\\":\\"a\\\\\\"b\\",\\"signature\\":\\"c\\\\\\\\\\"}"',
      ),
      'Failed: "{\\"token\\":[redacted],\\"signature\\":[redacted]}"',
    );
    assert.equal(redactStorageError("token = eyJsecret"), "token = [redacted]");
    assert.equal(redactStorageError("sig: deadbeef"), "sig: [redacted]");
    assert.equal(
      redactStorageError("'apikey': 'sk_live_secret'"),
      "'apikey': [redacted]",
    );
    assert.equal(
      redactStorageError('signature = "sig with space"'),
      "signature = [redacted]",
    );
    assert.equal(
      redactStorageError("X-Amz-Security-Token=tok123&ok=1"),
      "X-Amz-Security-Token=[redacted]&ok=1",
    );
    assert.equal(
      redactStorageError("token='it\\'s secret'"),
      "token=[redacted]",
    );
    assert.equal(
      redactStorageError('signature="unclosed secret value'),
      "signature=[redacted]",
    );
    assert.equal(redactStorageError('token="secret\\'), "token=[redacted]");
    assert.equal(
      redactStorageError("token=https://example.com/a"),
      "token=[redacted-url]",
    );
    assert.equal(
      redactStorageError("token=[redacted]mysecret"),
      "token=[redacted]",
    );
    assert.equal(
      redactStorageError(redactStorageError('{"token":"abc"}')),
      '{"token":[redacted]}',
    );
    assert.equal(
      redactStorageError("design: clean assign=value"),
      "design: clean assign=value",
    );
    const start = performance.now();
    redactStorageError("x-amz-".repeat(10_000));
    assert.ok(performance.now() - start < 200);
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

    const userId = "user_del";
    const ignoredOtherBucketPath = `${userId}/ref-1/ignored-other-bucket.png`;
    const ignoredOtherUserPath = "user_other/ref-1/ignored-other-user.png";
    const ignoredTraversalPath = `${userId}/../user_other/ignored-traversal.png`;

    const client: UserCleanupClient = {
      listAssetRows: async (uid) => {
        ops.push(`listAssetRows:${uid}`);
        return [
          {
            bucket: "steal-assets",
            path: `${uid}/ref-1/file-0.png`,
          },
          {
            bucket: "steal-assets",
            path: `${uid}/ref-1/db-only.png`,
          },
          {
            bucket: "other-bucket",
            path: ignoredOtherBucketPath,
          },
          {
            bucket: "steal-assets",
            path: ignoredOtherUserPath,
          },
          {
            bucket: "steal-assets",
            path: ignoredTraversalPath,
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
    // Ensure ignored cross-bucket / cross-user / traversal rows were never removed.
    assert.equal(
      removed.every((r) => r.bucket === "steal-assets"),
      true,
    );
    const allRemoved = removed.flatMap((r) => r.paths);
    assert.equal(allRemoved.includes(ignoredOtherBucketPath), false);
    assert.equal(allRemoved.includes(ignoredOtherUserPath), false);
    assert.equal(allRemoved.includes(ignoredTraversalPath), false);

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
