import { lookup } from "node:dns/promises";
import { NextResponse } from "next/server";
import { isPublicIpAddress, validateSafeHttpUrl } from "@/lib/validation";

const MAX_REDIRECTS = 3;
const MAX_HTML_BYTES = 256 * 1024;
const FETCH_TIMEOUT_MS = 4500;
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX_ENTRIES = 200;

export type LinkPreviewData = {
  url: string;
  title: string | null;
  description: string | null;
  siteName: string | null;
  imageUrl: string | null;
  faviconUrl: string | null;
};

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

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code < 0x110000
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code < 0x110000
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/\s+/g, " ")
    .trim();
}

function getAttr(tag: string, attrName: string): string | null {
  const re = new RegExp(
    `\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`,
    "i",
  );
  const m = re.exec(tag);
  const val = m?.[1] ?? m?.[2] ?? m?.[3] ?? "";
  const cleaned = decodeHtmlEntities(val);
  return cleaned || null;
}

function extractMeta(html: string, pageUrl: string): LinkPreviewData {
  const headSlice = html.slice(0, 120_000);
  const metaMap = new Map<string, string>();
  const metaRe = /<meta\b[^>]*>/gi;
  let m: RegExpExecArray | null = metaRe.exec(headSlice);
  while (m !== null) {
    const tag = m[0];
    const key = (getAttr(tag, "property") ?? getAttr(tag, "name") ?? "")
      .toLowerCase()
      .trim();
    const content = getAttr(tag, "content");
    if (key && content && !metaMap.has(key)) {
      metaMap.set(key, content);
    }
    m = metaRe.exec(headSlice);
  }

  const titleTagMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(headSlice);
  const rawTitle =
    metaMap.get("og:title") ??
    metaMap.get("twitter:title") ??
    (titleTagMatch?.[1] ? decodeHtmlEntities(titleTagMatch[1]) : null);
  const rawDesc =
    metaMap.get("og:description") ??
    metaMap.get("twitter:description") ??
    metaMap.get("description") ??
    null;
  const siteName = metaMap.get("og:site_name") ?? null;

  const resolveSafe = (raw: string | null | undefined): string | null => {
    if (!raw) return null;
    try {
      const abs = new URL(raw, pageUrl).href;
      return validateSafeHttpUrl(abs);
    } catch {
      return null;
    }
  };

  const imageUrl = resolveSafe(
    metaMap.get("og:image") ??
      metaMap.get("og:image:url") ??
      metaMap.get("twitter:image"),
  );

  let faviconUrl: string | null = null;
  const linkRe = /<link\b[^>]*>/gi;
  let lm: RegExpExecArray | null = linkRe.exec(headSlice);
  while (lm !== null) {
    const tag = lm[0];
    const rel = (getAttr(tag, "rel") ?? "").toLowerCase();
    if (rel.includes("icon")) {
      const href = resolveSafe(getAttr(tag, "href"));
      if (href) {
        faviconUrl = href;
        break;
      }
    }
    lm = linkRe.exec(headSlice);
  }

  return {
    url: pageUrl,
    title: rawTitle ? rawTitle.slice(0, 160) : null,
    description: rawDesc ? rawDesc.slice(0, 260) : null,
    siteName: siteName ? siteName.slice(0, 64) : null,
    imageUrl,
    faviconUrl,
  };
}

async function assertHostResolvesPublic(urlStr: string): Promise<boolean> {
  const { hostname } = new URL(urlStr);
  const bare = hostname.replace(/^\[|\]$/g, "");
  if (isPublicIpAddress(bare)) return true;
  // If it looks like a literal IP that wasn't public, block immediately.
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(bare) || bare.includes(":")) {
    return false;
  }
  try {
    const records = await lookup(bare, { all: true, verbatim: true });
    if (!records || records.length === 0) return false;
    return records.every((rec) => isPublicIpAddress(rec.address));
  } catch {
    return false;
  }
}

async function readBoundedHtml(res: Response): Promise<string | null> {
  const contentLength = res.headers.get("content-length");
  if (contentLength) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > MAX_HTML_BYTES * 4) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
  }
  if (!res.body) {
    const text = await res.text();
    return text.slice(0, MAX_HTML_BYTES);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < MAX_HTML_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const take = Math.min(value.byteLength, MAX_HTML_BYTES - total);
      chunks.push(take === value.byteLength ? value : value.slice(0, take));
      total += take;
      if (total >= MAX_HTML_BYTES) {
        await reader.cancel().catch(() => {});
        break;
      }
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
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
}

export async function GET(request: Request) {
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

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    let currentUrl = safeInitial;
    let res: Response | null = null;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      if (!(await assertHostResolvesPublic(currentUrl))) {
        return NextResponse.json(
          { error: "URL host is not reachable or blocked" },
          { status: 400 },
        );
      }

      res = await fetch(currentUrl, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "User-Agent": "StealLinkPreview/1.0 (+https://example.com)",
          Accept: "text/html,application/xhtml+xml;q=0.9",
        },
      });

      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        await res.body?.cancel().catch(() => {});
        if (!loc || hop === MAX_REDIRECTS) {
          res = null;
          break;
        }
        const nextUrl = validateSafeHttpUrl(new URL(loc, currentUrl).href);
        if (!nextUrl) {
          return NextResponse.json(
            { error: "Redirect blocked" },
            { status: 400 },
          );
        }
        currentUrl = nextUrl;
        continue;
      }
      break;
    }

    if (!res || !res.ok) {
      const empty: LinkPreviewData = {
        url: safeInitial,
        title: null,
        description: null,
        siteName: null,
        imageUrl: null,
        faviconUrl: null,
      };
      setCache(safeInitial, empty);
      return NextResponse.json(empty, {
        headers: { "Cache-Control": "private, max-age=120" },
      });
    }

    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    if (
      !contentType.includes("text/html") &&
      !contentType.includes("application/xhtml+xml")
    ) {
      await res.body?.cancel().catch(() => {});
      const empty: LinkPreviewData = {
        url: currentUrl,
        title: null,
        description: null,
        siteName: null,
        imageUrl: null,
        faviconUrl: null,
      };
      setCache(safeInitial, empty);
      return NextResponse.json(empty);
    }

    const html = await readBoundedHtml(res);
    const data = html
      ? extractMeta(html, currentUrl)
      : {
          url: currentUrl,
          title: null,
          description: null,
          siteName: null,
          imageUrl: null,
          faviconUrl: null,
        };
    setCache(safeInitial, data);
    return NextResponse.json(data, {
      headers: { "Cache-Control": "private, max-age=600" },
    });
  } catch {
    const empty: LinkPreviewData = {
      url: safeInitial,
      title: null,
      description: null,
      siteName: null,
      imageUrl: null,
      faviconUrl: null,
    };
    setCache(safeInitial, empty);
    return NextResponse.json(empty);
  } finally {
    clearTimeout(timer);
  }
}
