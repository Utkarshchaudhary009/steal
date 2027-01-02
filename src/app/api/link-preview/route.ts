import { NextResponse } from "next/server";
import { isClerkConfigured } from "@/lib/clerk/env";
import {
  consumePreviewRateLimit,
  extractLinkPreviewMeta,
  FETCH_TIMEOUT_MS,
  fetchPinnedHtml,
  type LinkPreviewData,
} from "@/lib/link-preview";
import { requireAuthenticatedSupabase } from "@/lib/supabase/api-auth";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { validateSafeHttpUrl } from "@/lib/validation";

const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX_ENTRIES = 200;

const previewCache = new Map<
  string,
  { expiresAt: number; data: LinkPreviewData }
>();

function setCache(key: string, data: LinkPreviewData) {
  if (previewCache.size >= CACHE_MAX_ENTRIES) {
    const oldest = previewCache.keys().next().value;
    if (oldest) previewCache.delete(oldest);
  }
  previewCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, data });
}

function emptyPreview(url: string): LinkPreviewData {
  return {
    url,
    title: null,
    description: null,
    siteName: null,
    imageUrl: null,
    faviconUrl: null,
  };
}

export async function GET(request: Request) {
  let rateKey: string;
  if (isSupabaseConfigured() && isClerkConfigured()) {
    const auth = await requireAuthenticatedSupabase({
      requiredScope: "references:read",
    });
    if (!auth.ok) return auth.response;
    rateKey = `user:${auth.userId}`;
  } else {
    const forwarded = request.headers.get("x-forwarded-for");
    const ip = forwarded?.split(",")[0]?.trim() || "local";
    rateKey = `ip:${ip}`;
  }

  if (!consumePreviewRateLimit(rateKey)) {
    return NextResponse.json(
      { error: "Too many link preview requests" },
      { status: 429 },
    );
  }

  const reqUrl = new URL(request.url);
  const rawTarget = reqUrl.searchParams.get("url")?.trim() ?? "";
  const safeInitial = validateSafeHttpUrl(rawTarget);
  if (!safeInitial) {
    return NextResponse.json(
      { error: "Invalid or blocked URL" },
      { status: 400 },
    );
  }

  const cached = previewCache.get(safeInitial);
  if (cached && cached.expiresAt > Date.now()) {
    return NextResponse.json(cached.data, {
      headers: { "Cache-Control": "private, max-age=600" },
    });
  }

  const signal = AbortSignal.any([
    request.signal,
    AbortSignal.timeout(FETCH_TIMEOUT_MS),
  ]);

  try {
    const result = await fetchPinnedHtml(safeInitial, { signal });
    if (result.kind === "blocked") {
      return NextResponse.json({ error: result.reason }, { status: 400 });
    }
    if (result.kind === "unavailable") {
      return NextResponse.json(emptyPreview(safeInitial), {
        headers: { "Cache-Control": "no-store" },
      });
    }
    const data = extractLinkPreviewMeta(result.html, result.finalUrl);
    if (data.title || data.description || data.imageUrl) {
      setCache(safeInitial, data);
      return NextResponse.json(data, {
        headers: { "Cache-Control": "private, max-age=600" },
      });
    }
    return NextResponse.json(data, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return NextResponse.json(emptyPreview(safeInitial), {
      headers: { "Cache-Control": "no-store" },
    });
  }
}
