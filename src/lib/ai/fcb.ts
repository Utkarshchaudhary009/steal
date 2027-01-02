import { validateSafeHttpUrl } from "../validation.ts";
import { isAllowedServiceBaseUrl } from "./provider.ts";
import { clipText, MAX_SOURCE_CHARS } from "./schemas.ts";

export const DEFAULT_FCB_TIMEOUT_MS = 20_000;
const MAX_FCB_TIMEOUT_MS = 60_000;
const MAX_FCB_RESPONSE_BYTES = 4 * 1024 * 1024;
const SAFE_ERROR_CODE_RE = /^[a-z0-9_.:-]{1,64}$/;

export type FcbConfig = {
  baseURL: string;
  apiKey?: string;
};

export type FcbScrapedPage = {
  ok: true;
  finalUrl: string;
  title: string | null;
  description: string | null;
  siteName: string | null;
  canonicalUrl: string | null;
  previewImageUrl: string | null;
  markdown: string;
};

export type FcbScrapeError = {
  ok: false;
  error: string;
};

export function getFcbConfig(
  env: Record<string, string | undefined> = process.env,
): FcbConfig | null {
  const rawBaseUrl = env.FCB_BASE_URL ?? "";
  const baseURL = isAllowedServiceBaseUrl(rawBaseUrl);
  if (!baseURL) return null;

  let apiKey = (env.FCB_API_KEY ?? "").trim() || undefined;
  if (!apiKey) {
    const ollamaKey = (env.OLLAMA_API_KEY ?? "").trim();
    const ollamaBaseUrl = isAllowedServiceBaseUrl(env.OLLAMA_BASE_URL ?? "");
    if (
      ollamaKey &&
      ollamaBaseUrl &&
      new URL(baseURL).origin === new URL(ollamaBaseUrl).origin
    ) {
      apiKey = ollamaKey;
    }
  }
  return {
    baseURL,
    ...(apiKey ? { apiKey } : {}),
  };
}

export function sanitizeErrorCode(
  raw: unknown,
  fallback = "processing_failed",
): string {
  if (typeof raw !== "string") return fallback;
  const cleaned = raw.trim().toLowerCase().replaceAll(" ", "_");
  return SAFE_ERROR_CODE_RE.test(cleaned) ? cleaned : fallback;
}

function readMetaString(
  meta: Record<string, unknown>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const val = meta[key];
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (trimmed) return trimmed;
    } else if (Array.isArray(val)) {
      for (const entry of val) {
        if (typeof entry === "string") {
          const trimmed = entry.trim();
          if (trimmed) return trimmed;
        }
      }
    }
  }
  return null;
}

function readSafeMetaUrl(
  meta: Record<string, unknown>,
  keys: readonly string[],
): string | null {
  const raw = readMetaString(meta, keys);
  if (!raw) return null;
  return validateSafeHttpUrl(raw);
}

async function readBoundedText(
  res: Response,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const contentLengthHeader = res.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => {});
      return { ok: false, error: "response_too_large" };
    }
  }

  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      return { ok: false, error: "response_too_large" };
    }
    return { ok: true, text };
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, error: "response_too_large" };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder("utf-8").decode(merged) };
}

export async function scrapeWithFcb(
  rawUrl: string,
  options: {
    config?: FcbConfig | null;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  } = {},
): Promise<FcbScrapedPage | FcbScrapeError> {
  const safeUrl = validateSafeHttpUrl(rawUrl);
  if (!safeUrl) {
    return { ok: false, error: "url_blocked_or_invalid" };
  }

  const config = options.config !== undefined ? options.config : getFcbConfig();
  if (!config) {
    return { ok: false, error: "fcb_not_configured" };
  }

  const timeoutMs = Math.min(
    MAX_FCB_TIMEOUT_MS,
    Math.max(100, Math.floor(options.timeoutMs ?? DEFAULT_FCB_TIMEOUT_MS)),
  );
  const fetchFn = options.fetchImpl ?? fetch;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (config.apiKey) {
    headers.Authorization = `Bearer ${config.apiKey}`;
  }

  let res: Response;
  try {
    res = await fetchFn(`${config.baseURL}/v2/scrape`, {
      method: "POST",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        url: safeUrl,
        formats: ["markdown"],
        onlyMainContent: true,
        timeout: timeoutMs,
      }),
    });
  } catch (err) {
    if (
      err instanceof Error &&
      (err.name === "TimeoutError" || err.name === "AbortError")
    ) {
      return { ok: false, error: "fcb_timeout" };
    }
    return { ok: false, error: "fcb_unreachable" };
  }

  const body = await readBoundedText(res, MAX_FCB_RESPONSE_BYTES).catch(
    (err: unknown) => {
      if (
        err instanceof Error &&
        (err.name === "TimeoutError" || err.name === "AbortError")
      ) {
        return { ok: false as const, error: "fcb_timeout" };
      }
      return { ok: false as const, error: "fcb_invalid_response" };
    },
  );
  if (!body.ok) return body;

  let json: unknown;
  try {
    json = JSON.parse(body.text);
  } catch {
    return {
      ok: false,
      error: res.ok ? "fcb_invalid_response" : `fcb_http_${res.status}`,
    };
  }

  const record =
    json && typeof json === "object" && !Array.isArray(json)
      ? (json as Record<string, unknown>)
      : null;

  if (!res.ok || !record || record.success === false) {
    const fallback = res.ok ? "fcb_scrape_failed" : `fcb_http_${res.status}`;
    const code = record ? sanitizeErrorCode(record.code, fallback) : fallback;
    return { ok: false, error: code };
  }

  const data =
    record.data &&
    typeof record.data === "object" &&
    !Array.isArray(record.data)
      ? (record.data as Record<string, unknown>)
      : null;
  if (!data) {
    return { ok: false, error: "fcb_invalid_response" };
  }

  const metadata =
    data.metadata &&
    typeof data.metadata === "object" &&
    !Array.isArray(data.metadata)
      ? (data.metadata as Record<string, unknown>)
      : {};

  if (data.blocked === true) {
    return { ok: false, error: "blocked_target" };
  }
  if (
    typeof metadata.statusCode === "number" &&
    Number.isFinite(metadata.statusCode) &&
    (metadata.statusCode < 200 || metadata.statusCode >= 300)
  ) {
    return {
      ok: false,
      error: `target_http_${Math.trunc(metadata.statusCode)}`,
    };
  }

  const markdownRaw = typeof data.markdown === "string" ? data.markdown : "";

  const finalUrl = readSafeMetaUrl(metadata, ["url", "sourceURL"]) ?? safeUrl;
  const canonicalUrl = readSafeMetaUrl(metadata, [
    "canonical",
    "ogUrl",
    "og:url",
    "url",
    "sourceURL",
  ]);
  const previewImageUrl = readSafeMetaUrl(metadata, [
    "ogImage",
    "og:image",
    "twitter:image",
  ]);

  return {
    ok: true,
    finalUrl,
    title: readMetaString(metadata, ["title", "ogTitle", "og:title"]),
    description: readMetaString(metadata, [
      "description",
      "ogDescription",
      "og:description",
    ]),
    siteName: readMetaString(metadata, ["ogSiteName", "og:site_name"]),
    canonicalUrl,
    previewImageUrl,
    markdown: clipText(markdownRaw, MAX_SOURCE_CHARS),
  };
}
