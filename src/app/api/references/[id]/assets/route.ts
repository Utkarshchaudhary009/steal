import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { requireAuthenticatedSupabase } from "@/lib/supabase/api-auth";
import { isUuid } from "@/lib/validation";

const BUCKET = "steal-assets";
const MAX_BYTES = 25 * 1024 * 1024;
const SIGNED_URL_TTL_SECONDS = 60 * 15;

function sanitizeFilename(name: string): string {
  const cleaned = name
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return cleaned || "asset";
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuthenticatedSupabase();
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  if (!isUuid(id)) {
    return NextResponse.json(
      { error: "Invalid reference ID" },
      { status: 400 },
    );
  }

  // Verify ownership before writing to Storage.
  let refRow: { id: string } | null = null;
  try {
    const { data, error: ownErr } = await auth.supabase
      .from("references")
      .select("id")
      .eq("id", id)
      .eq("user_id", auth.user.id)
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

  const contentLength = Number.parseInt(
    request.headers.get("content-length") ?? "0",
    10,
  );
  if (
    Number.isFinite(contentLength) &&
    contentLength > MAX_BYTES + 1024 * 1024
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
  if (file.size <= 0 || file.size > MAX_BYTES) {
    return NextResponse.json(
      { error: "File must be between 1 byte and 25 MB" },
      { status: 400 },
    );
  }

  const rawDuration = formData.get("durationSec");
  const durationSec =
    typeof rawDuration === "string" && /^\d+$/.test(rawDuration)
      ? Number.parseInt(rawDuration, 10)
      : null;

  const safeName = sanitizeFilename(file.name);
  const storagePath = `${auth.user.id}/${id}/${randomUUID()}-${safeName}`;
  const rawMime = (file.type || "application/octet-stream").toLowerCase();
  const isActiveMarkup =
    rawMime === "image/svg+xml" ||
    rawMime === "text/html" ||
    rawMime === "application/xhtml+xml";
  const mimeType = isActiveMarkup ? "application/octet-stream" : rawMime;
  const isImage = !isActiveMarkup && mimeType.startsWith("image/");
  const isAudio = !isActiveMarkup && mimeType.startsWith("audio/");
  const kind = isAudio
    ? "audio_derived"
    : isImage
      ? "preview_image"
      : "attachment";

  const bytes = new Uint8Array(await file.arrayBuffer());
  const { error: uploadErr } = await auth.supabase.storage
    .from(BUCKET)
    .upload(storagePath, bytes, { contentType: mimeType, upsert: false });

  if (uploadErr) {
    return NextResponse.json({ error: uploadErr.message }, { status: 500 });
  }

  const { data: asset, error: insertErr } = await auth.supabase
    .from("reference_assets")
    .insert({
      reference_id: id,
      user_id: auth.user.id,
      kind,
      bucket: BUCKET,
      storage_path: storagePath,
      mime_type: mimeType,
      size_bytes: file.size,
      display_name: file.name.slice(0, 160),
      duration_sec: durationSec,
    })
    .select(
      "id, kind, bucket, storage_path, mime_type, size_bytes, display_name, duration_sec",
    )
    .single();

  if (insertErr || !asset) {
    try {
      await auth.supabase.storage.from(BUCKET).remove([storagePath]);
    } catch {
      // Best-effort cleanup; preserve original insert error response.
    }
    return NextResponse.json(
      { error: insertErr?.message || "Failed to record asset" },
      { status: 500 },
    );
  }

  let signedUrl: string | undefined;
  if (isImage || isAudio) {
    const { data: signed } = await auth.supabase.storage
      .from(BUCKET)
      .createSignedUrl(storagePath, SIGNED_URL_TTL_SECONDS);
    signedUrl = signed?.signedUrl;
  }

  return NextResponse.json(
    {
      attachment: {
        id: asset.id,
        name: asset.display_name || safeName,
        size: Number(asset.size_bytes),
        mime: asset.mime_type,
        kind: isImage ? "image" : "file",
        previewUrl: isImage ? signedUrl : undefined,
        audioUrl: isAudio ? signedUrl : undefined,
        bucket: asset.bucket,
        storagePath: asset.storage_path,
      },
    },
    { status: 201 },
  );
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuthenticatedSupabase();
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const { searchParams } = new URL(request.url);
  const assetId = searchParams.get("assetId");

  if (!isUuid(id) || !isUuid(assetId)) {
    return NextResponse.json({ error: "Invalid ID" }, { status: 400 });
  }

  const { data: asset } = await auth.supabase
    .from("reference_assets")
    .select("id, bucket, storage_path")
    .eq("id", assetId)
    .eq("reference_id", id)
    .eq("user_id", auth.user.id)
    .maybeSingle();

  if (!asset) {
    return NextResponse.json({ error: "Asset not found" }, { status: 404 });
  }

  const row = asset as { id: string; bucket: string; storage_path: string };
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
    .eq("user_id", auth.user.id);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
