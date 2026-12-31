import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { requireAuthenticatedSupabase } from "@/lib/supabase/api-auth";
import {
  buildAssetStoragePath,
  isSafeUserAssetPath,
  MAX_ASSET_BYTES,
  normalizeAssetMime,
  parseAssetCompleteBody,
  parseAssetPrepareBody,
  parseDurationSec,
  SIGNED_ASSET_URL_TTL_SECONDS,
  STEAL_ASSETS_BUCKET,
  sanitizeAssetFilename,
  sanitizeStorageError,
} from "@/lib/uploads";
import { isUuid } from "@/lib/validation";

type InsertedAsset = {
  id: string;
  kind: string;
  bucket: string;
  storage_path: string;
  mime_type: string;
  size_bytes: number;
  display_name: string | null;
  duration_sec: number | null;
};

async function formatAssetResponse(
  supabase: SupabaseClient,
  row: InsertedAsset,
  safeName: string,
  status: number,
) {
  const normalized = normalizeAssetMime(row.mime_type);
  let signedUrl: string | undefined;
  if (normalized.isImage || normalized.isAudio) {
    const { data: signed, error: signErr } = await supabase.storage
      .from(STEAL_ASSETS_BUCKET)
      .createSignedUrl(row.storage_path, SIGNED_ASSET_URL_TTL_SECONDS);
    if (signErr || !signed?.signedUrl) {
      console.warn("Failed to create signed storage URL", {
        bucket: STEAL_ASSETS_BUCKET,
        error: signErr
          ? sanitizeStorageError(signErr, [row.storage_path])
          : "Missing signed URL",
      });
    } else {
      signedUrl = signed.signedUrl;
    }
  }

  return NextResponse.json(
    {
      attachment: {
        id: row.id,
        name: row.display_name || safeName,
        size: Number(row.size_bytes),
        mime: row.mime_type,
        kind: normalized.isImage ? "image" : "file",
        previewUrl: normalized.isImage ? signedUrl : undefined,
        audioUrl: normalized.isAudio ? signedUrl : undefined,
        bucket: row.bucket,
        storagePath: row.storage_path,
      },
    },
    { status },
  );
}

async function recordAssetAndRespond(
  supabase: SupabaseClient,
  params: {
    referenceId: string;
    userId: string;
    storagePath: string;
    displayName: string;
    sizeBytes: number;
    rawMime: string;
    durationSec: number | null;
    cleanupOnError: boolean;
  },
) {
  const normalized = normalizeAssetMime(params.rawMime);
  const safeName = sanitizeAssetFilename(params.displayName);

  const { data: asset, error: insertErr } = await supabase
    .from("reference_assets")
    .insert({
      reference_id: params.referenceId,
      user_id: params.userId,
      kind: normalized.kind,
      bucket: STEAL_ASSETS_BUCKET,
      storage_path: params.storagePath,
      mime_type: normalized.mimeType,
      size_bytes: params.sizeBytes,
      display_name: params.displayName.slice(0, 160),
      duration_sec: params.durationSec,
    })
    .select(
      "id, kind, bucket, storage_path, mime_type, size_bytes, display_name, duration_sec",
    )
    .single();

  if (insertErr || !asset) {
    if (insertErr?.code === "23505") {
      const { data: existing } = await supabase
        .from("reference_assets")
        .select(
          "id, kind, bucket, storage_path, mime_type, size_bytes, display_name, duration_sec",
        )
        .eq("user_id", params.userId)
        .eq("reference_id", params.referenceId)
        .eq("bucket", STEAL_ASSETS_BUCKET)
        .eq("storage_path", params.storagePath)
        .maybeSingle();
      if (existing) {
        return formatAssetResponse(
          supabase,
          existing as InsertedAsset,
          safeName,
          200,
        );
      }
      return NextResponse.json(
        { error: "Asset already recorded" },
        { status: 409 },
      );
    }

    if (params.cleanupOnError) {
      try {
        await supabase.storage
          .from(STEAL_ASSETS_BUCKET)
          .remove([params.storagePath]);
      } catch {
        // Best-effort cleanup; preserve original insert error response.
      }
    }
    return NextResponse.json(
      { error: insertErr?.message || "Failed to record asset" },
      { status: 500 },
    );
  }

  return formatAssetResponse(supabase, asset as InsertedAsset, safeName, 201);
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuthenticatedSupabase({
    requiredScope: "references:write",
  });
  if (!auth.ok) return auth.response;

  const { id: rawId } = await context.params;
  if (!isUuid(rawId)) {
    return NextResponse.json(
      { error: "Invalid reference ID" },
      { status: 400 },
    );
  }
  const id = rawId.toLowerCase();

  // Verify ownership before writing to Storage.
  let refRow: { id: string } | null = null;
  try {
    const { data, error: ownErr } = await auth.supabase
      .from("references")
      .select("id")
      .eq("id", id)
      .eq("user_id", auth.userId)
      .maybeSingle();
    if (ownErr) {
      return NextResponse.json({ error: ownErr.message }, { status: 500 });
    }
    refRow = data as { id: string } | null;
  } catch {
    return NextResponse.json(
      { error: "Database unavailable" },
      { status: 503 },
    );
  }

  if (!refRow) {
    return NextResponse.json({ error: "Reference not found" }, { status: 404 });
  }

  const requestContentType = (
    request.headers.get("content-type") ?? ""
  ).toLowerCase();

  if (requestContentType.includes("application/json")) {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
    const action =
      body && typeof body === "object"
        ? (body as Record<string, unknown>).action
        : null;

    if (action === "prepare") {
      const parsed = parseAssetPrepareBody(body);
      if (!parsed.ok) {
        return NextResponse.json({ error: parsed.error }, { status: 400 });
      }
      const normalized = normalizeAssetMime(parsed.data.mimeType);
      let storagePath: string;
      try {
        storagePath = buildAssetStoragePath(
          auth.userId,
          id,
          parsed.data.name,
          randomUUID(),
        );
      } catch {
        return NextResponse.json(
          { error: "Invalid storage path" },
          { status: 400 },
        );
      }
      const { data: signed, error: signErr } = await auth.supabase.storage
        .from(STEAL_ASSETS_BUCKET)
        .createSignedUploadUrl(storagePath);
      if (signErr || !signed) {
        return NextResponse.json(
          { error: signErr?.message || "Failed to prepare upload" },
          { status: 500 },
        );
      }
      return NextResponse.json({
        bucket: STEAL_ASSETS_BUCKET,
        storagePath: signed.path,
        token: signed.token,
        signedUrl: signed.signedUrl,
        mimeType: normalized.mimeType,
        kind: normalized.kind,
        displayName: parsed.data.name,
        durationSec: parsed.data.durationSec,
      });
    }

    if (action === "complete") {
      const parsed = parseAssetCompleteBody(body);
      if (!parsed.ok) {
        return NextResponse.json({ error: parsed.error }, { status: 400 });
      }
      if (!isSafeUserAssetPath(parsed.data.storagePath, auth.userId, id)) {
        return NextResponse.json(
          { error: "Invalid storage path" },
          { status: 400 },
        );
      }
      const { data: info, error: infoErr } = await auth.supabase.storage
        .from(STEAL_ASSETS_BUCKET)
        .info(parsed.data.storagePath);
      if (infoErr || !info) {
        return NextResponse.json(
          { error: "Uploaded file not found in storage" },
          { status: 400 },
        );
      }
      const storedSize = Number(info.size ?? 0);
      if (
        !Number.isFinite(storedSize) ||
        storedSize <= 0 ||
        storedSize > MAX_ASSET_BYTES
      ) {
        try {
          await auth.supabase.storage
            .from(STEAL_ASSETS_BUCKET)
            .remove([parsed.data.storagePath]);
        } catch {
          // Best-effort cleanup of invalid object.
        }
        return NextResponse.json(
          { error: "File must be between 1 byte and 25 MB" },
          { status: 400 },
        );
      }
      return recordAssetAndRespond(auth.supabase, {
        referenceId: id,
        userId: auth.userId,
        storagePath: parsed.data.storagePath,
        displayName: parsed.data.name,
        sizeBytes: storedSize,
        rawMime: info.contentType || parsed.data.mimeType,
        durationSec: parsed.data.durationSec,
        cleanupOnError: false,
      });
    }

    return NextResponse.json(
      { error: "Invalid upload action" },
      { status: 400 },
    );
  }

  // Direct multipart upload fallback (small files & legacy API callers).
  const contentLength = Number.parseInt(
    request.headers.get("content-length") ?? "0",
    10,
  );
  if (
    Number.isFinite(contentLength) &&
    contentLength > MAX_ASSET_BYTES + 1024 * 1024
  ) {
    return NextResponse.json(
      { error: "Upload exceeds 25 MB limit" },
      { status: 413 },
    );
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json(
      { error: "Invalid multipart form data" },
      { status: 400 },
    );
  }

  const file = formData.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "Missing file field" }, { status: 400 });
  }
  if (file.size <= 0 || file.size > MAX_ASSET_BYTES) {
    return NextResponse.json(
      { error: "File must be between 1 byte and 25 MB" },
      { status: 400 },
    );
  }

  const durationSec = parseDurationSec(formData.get("durationSec"));
  let storagePath: string;
  try {
    storagePath = buildAssetStoragePath(
      auth.userId,
      id,
      file.name,
      randomUUID(),
    );
  } catch {
    return NextResponse.json(
      { error: "Invalid storage path" },
      { status: 400 },
    );
  }

  const normalized = normalizeAssetMime(file.type);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const { error: uploadErr } = await auth.supabase.storage
    .from(STEAL_ASSETS_BUCKET)
    .upload(storagePath, bytes, {
      contentType: normalized.mimeType,
      upsert: false,
    });

  if (uploadErr) {
    return NextResponse.json({ error: uploadErr.message }, { status: 500 });
  }

  return recordAssetAndRespond(auth.supabase, {
    referenceId: id,
    userId: auth.userId,
    storagePath,
    displayName: file.name,
    sizeBytes: file.size,
    rawMime: normalized.mimeType,
    durationSec,
    cleanupOnError: true,
  });
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuthenticatedSupabase({
    requiredScope: "references:delete",
  });
  if (!auth.ok) return auth.response;

  const { id: rawId } = await context.params;
  const { searchParams } = new URL(request.url);
  const assetId = searchParams.get("assetId");

  if (!isUuid(rawId) || !isUuid(assetId)) {
    return NextResponse.json({ error: "Invalid ID" }, { status: 400 });
  }
  const id = rawId.toLowerCase();

  const { data: asset } = await auth.supabase
    .from("reference_assets")
    .select("id, bucket, storage_path")
    .eq("id", assetId)
    .eq("reference_id", id)
    .eq("user_id", auth.userId)
    .maybeSingle();

  if (!asset) {
    return NextResponse.json({ error: "Asset not found" }, { status: 404 });
  }

  const row = asset as { id: string; bucket: string; storage_path: string };
  if (
    row.bucket !== STEAL_ASSETS_BUCKET ||
    !isSafeUserAssetPath(row.storage_path, auth.userId, id)
  ) {
    return NextResponse.json(
      { error: "Invalid storage path" },
      { status: 400 },
    );
  }
  const { error: rmErr } = await auth.supabase.storage
    .from(row.bucket)
    .remove([row.storage_path]);
  if (rmErr) {
    return NextResponse.json({ error: rmErr.message }, { status: 500 });
  }
  const { error } = await auth.supabase
    .from("reference_assets")
    .delete()
    .eq("id", row.id)
    .eq("user_id", auth.userId);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
