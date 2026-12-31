export const STEAL_ASSETS_BUCKET = "steal-assets";
export const MAX_ASSET_BYTES = 25 * 1024 * 1024;
export const SIGNED_ASSET_URL_TTL_SECONDS = 60 * 15;

export const ALLOWED_ASSET_MIME_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
  "image/heic",
  "image/heif",
  "image/bmp",
  "image/tiff",
  "audio/webm",
  "audio/mpeg",
  "audio/mp4",
  "audio/x-m4a",
  "audio/m4a",
  "audio/ogg",
  "audio/wav",
  "audio/x-wav",
  "audio/wave",
  "audio/flac",
  "audio/aac",
  "audio/opus",
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/ogg",
  "application/pdf",
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
  "application/zip",
  "application/x-zip-compressed",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/msword",
  "application/vnd.ms-excel",
  "application/vnd.ms-powerpoint",
  "application/rtf",
  "text/rtf",
  "application/octet-stream",
]);

const ACTIVE_MARKUP_MIMES: ReadonlySet<string> = new Set([
  "image/svg+xml",
  "text/html",
  "application/xhtml+xml",
  "application/xml",
  "text/xml",
]);

const MAX_INT32 = 2_147_483_647;
const SAFE_FILENAME_SEGMENT_RE = /^[a-zA-Z0-9._-]+$/;

export type AssetKind = "preview_image" | "audio_derived" | "attachment";

export type NormalizedAssetMime = {
  mimeType: string;
  isActiveMarkup: boolean;
  isImage: boolean;
  isAudio: boolean;
  kind: AssetKind;
};

export function stripMimeParameters(
  rawType: string | null | undefined,
): string {
  if (!rawType || typeof rawType !== "string") return "";
  return rawType.split(";")[0]?.trim().toLowerCase() ?? "";
}

export function normalizeAssetMime(
  rawType: string | null | undefined,
): NormalizedAssetMime {
  const base = stripMimeParameters(rawType) || "application/octet-stream";
  const isActiveMarkup = ACTIVE_MARKUP_MIMES.has(base);
  const mimeType =
    isActiveMarkup || !ALLOWED_ASSET_MIME_TYPES.has(base)
      ? "application/octet-stream"
      : base;
  const isImage = !isActiveMarkup && mimeType.startsWith("image/");
  const isAudio = !isActiveMarkup && mimeType.startsWith("audio/");
  const kind: AssetKind = isAudio
    ? "audio_derived"
    : isImage
      ? "preview_image"
      : "attachment";
  return { mimeType, isActiveMarkup, isImage, isAudio, kind };
}

export function sanitizeAssetFilename(name: string): string {
  const cleaned = name
    .replace(/\.{2,}/g, ".")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 80);
  return cleaned || "asset";
}

export function isSafeStorageSegment(segment: string): boolean {
  if (!segment || segment.length > 200) return false;
  if (segment === "." || segment === "..") return false;
  if (segment.includes("/") || segment.includes("\\")) return false;
  if (/[?#%\s]/.test(segment)) return false;
  for (let i = 0; i < segment.length; i += 1) {
    const code = segment.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

export function isSafeUserAssetPath(
  storagePath: string,
  userId: string,
  referenceId: string,
): boolean {
  if (!isSafeStorageSegment(userId) || !isSafeStorageSegment(referenceId)) {
    return false;
  }
  if (!storagePath || storagePath.startsWith("/")) return false;
  if (storagePath.includes("\\") || storagePath.includes("//")) return false;
  if (/(^|\/)\.\.?(\/|$)/.test(storagePath)) return false;
  const expectedPrefix = `${userId}/${referenceId}/`;
  if (!storagePath.startsWith(expectedPrefix)) return false;
  const rest = storagePath.slice(expectedPrefix.length);
  return (
    isSafeStorageSegment(rest) &&
    SAFE_FILENAME_SEGMENT_RE.test(rest) &&
    !rest.includes("..")
  );
}

export function buildAssetStoragePath(
  userId: string,
  referenceId: string,
  fileName: string,
  uniqueId: string,
): string {
  if (!isSafeStorageSegment(userId) || !isSafeStorageSegment(referenceId)) {
    throw new Error("Invalid storage path segment");
  }
  const safeName = sanitizeAssetFilename(fileName);
  const path = `${userId}/${referenceId}/${uniqueId}-${safeName}`;
  if (!isSafeUserAssetPath(path, userId, referenceId)) {
    throw new Error("Constructed unsafe storage path");
  }
  return path;
}

export function parseDurationSec(raw: unknown): number | null {
  if (
    typeof raw === "number" &&
    Number.isInteger(raw) &&
    raw >= 0 &&
    raw <= MAX_INT32
  ) {
    return raw;
  }
  if (typeof raw === "string" && /^\d+$/.test(raw)) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= MAX_INT32) {
      return parsed;
    }
  }
  return null;
}

export function parseAssetPrepareBody(body: unknown):
  | {
      ok: true;
      data: {
        name: string;
        size: number;
        mimeType: string;
        durationSec: number | null;
      };
    }
  | { ok: false; error: string } {
  if (!body || typeof body !== "object") {
    return { ok: false, error: "Invalid request body" };
  }
  const b = body as Record<string, unknown>;
  const name = typeof b.name === "string" ? b.name.trim().slice(0, 160) : "";
  if (!name) {
    return { ok: false, error: "Missing file name" };
  }
  const size = typeof b.size === "number" ? b.size : Number.NaN;
  if (!Number.isInteger(size) || size <= 0 || size > MAX_ASSET_BYTES) {
    return { ok: false, error: "File must be between 1 byte and 25 MB" };
  }
  const mimeType =
    typeof b.mimeType === "string" ? b.mimeType : "application/octet-stream";
  const durationSec = parseDurationSec(b.durationSec);
  return { ok: true, data: { name, size, mimeType, durationSec } };
}

export function parseAssetCompleteBody(body: unknown):
  | {
      ok: true;
      data: {
        storagePath: string;
        name: string;
        mimeType: string;
        durationSec: number | null;
      };
    }
  | { ok: false; error: string } {
  if (!body || typeof body !== "object") {
    return { ok: false, error: "Invalid request body" };
  }
  const b = body as Record<string, unknown>;
  const storagePath = typeof b.storagePath === "string" ? b.storagePath : "";
  if (!storagePath) {
    return { ok: false, error: "Missing storagePath" };
  }
  const name =
    typeof b.name === "string" && b.name.trim()
      ? b.name.trim().slice(0, 160)
      : "asset";
  const mimeType =
    typeof b.mimeType === "string" ? b.mimeType : "application/octet-stream";
  const durationSec = parseDurationSec(b.durationSec);
  return { ok: true, data: { storagePath, name, mimeType, durationSec } };
}

export function sanitizeStorageError(
  error: unknown,
  redactedPaths: readonly string[] = [],
): string {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : error &&
            typeof error === "object" &&
            "message" in error &&
            typeof (error as { message: unknown }).message === "string"
          ? (error as { message: string }).message
          : "";
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (!normalized) return "Unknown storage error";

  let cleaned = normalized
    .replace(/https?:\/\/\S+/gi, "[redacted-url]")
    .replace(/\/storage\/v1\/\S+/gi, "[redacted-url]");

  const candidates = new Set<string>();
  for (const path of redactedPaths) {
    if (!path) continue;
    candidates.add(path);
    candidates.add(encodeURIComponent(path));
    candidates.add(
      path
        .split("/")
        .map((segment) => encodeURIComponent(segment))
        .join("/"),
    );
  }
  const sortedCandidates = [...candidates].sort((a, b) => b.length - a.length);
  for (const candidate of sortedCandidates) {
    cleaned = cleaned.replaceAll(candidate, "[redacted-path]");
  }

  cleaned = cleaned.replace(
    /(["']?)\b(token|signature|sig|apikey|x-amz-[a-z-]+)\1(\s*[:=]\s*)(?:(["'])(?:\\.|(?!\4).)*\4|[^\s&;,}]+)/gi,
    "$1$2$1$3[redacted]",
  );

  return cleaned.slice(0, 160);
}
