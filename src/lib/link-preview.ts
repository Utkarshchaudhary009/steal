import { lookup } from "node:dns/promises";
import type { IncomingMessage } from "node:http";
import http from "node:http";
import https from "node:https";
import { isPublicIpAddress, validateSafeHttpUrl } from "./validation.ts";

export const MAX_REDIRECTS = 3;
export const MAX_HTML_BYTES = 256 * 1024;
export const FETCH_TIMEOUT_MS = 4500;

export type LinkPreviewData = {
  url: string;
  title: string | null;
  description: string | null;
  siteName: string | null;
  imageUrl: string | null;
  faviconUrl: string | null;
};

export type DnsRecord = { address: string; family: 4 | 6 };
export type LookupFn = (host: string) => Promise<DnsRecord[]>;

const defaultLookup: LookupFn = async (host) => {
  const records = await lookup(host, { all: true, verbatim: true });
  return records.map((r) => ({
    address: r.address,
    family: r.family === 6 ? 6 : 4,
  }));
};

export function decodeHtmlEntities(input: string): string {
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

export function extractLinkPreviewMeta(
  html: string,
  pageUrl: string,
): LinkPreviewData {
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

/**
 * Resolves a URL's hostname exactly once and rejects any response containing
 * non-public IP addresses. Returning the pinned record lets the caller connect
 * straight to the validated IP (preventing DNS-rebinding TOCTOU).
 */
export async function resolveAndPinPublicHost(
  urlStr: string,
  lookupFn: LookupFn = defaultLookup,
  signal?: AbortSignal,
): Promise<DnsRecord | null> {
  if (signal?.aborted) return null;
  const { hostname } = new URL(urlStr);
  const bare = hostname.replace(/^\[|\]$/g, "");
  if (isPublicIpAddress(bare)) {
    return { address: bare, family: bare.includes(":") ? 6 : 4 };
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(bare) || bare.includes(":")) {
    return null;
  }
  try {
    const records = await new Promise<DnsRecord[]>((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason ?? new Error("Aborted"));
        return;
      }
      const onAbort = () => reject(signal?.reason ?? new Error("Aborted"));
      signal?.addEventListener("abort", onAbort, { once: true });
      lookupFn(bare).then(
        (res) => {
          signal?.removeEventListener("abort", onAbort);
          resolve(res);
        },
        (err) => {
          signal?.removeEventListener("abort", onAbort);
          reject(err);
        },
      );
    });
    if (!records || records.length === 0) return null;
    if (!records.every((rec) => isPublicIpAddress(rec.address))) return null;
    return records[0];
  } catch {
    return null;
  }
}

export type PinnedFetchResult =
  | {
      kind: "ok";
      finalUrl: string;
      html: string;
    }
  | {
      kind: "blocked";
      reason: string;
    }
  | {
      kind: "unavailable";
    };

function requestPinnedOnce(
  parsed: URL,
  pinned: DnsRecord,
  signal: AbortSignal,
): Promise<IncomingMessage> {
  const isHttps = parsed.protocol === "https:";
  const bareHost = parsed.hostname.replace(/^\[|\]$/g, "");
  const transport = isHttps ? https : http;

  return new Promise((resolve, reject) => {
    const req = transport.request(
      {
        protocol: parsed.protocol,
        hostname: bareHost,
        port: parsed.port ? Number(parsed.port) : isHttps ? 443 : 80,
        path: `${parsed.pathname}${parsed.search}`,
        method: "GET",
        signal,
        servername: isHttps ? bareHost : undefined,
        headers: {
          Host: parsed.host,
          "User-Agent": "StealLinkPreview/1.0",
          Accept: "text/html,application/xhtml+xml;q=0.9",
          "Accept-Encoding": "identity",
        },
        lookup: (_host, opts, cb) => {
          if (opts?.all) {
            cb(null, [{ address: pinned.address, family: pinned.family }]);
          } else {
            cb(null, pinned.address, pinned.family);
          }
        },
      },
      resolve,
    );
    req.on("error", reject);
    req.end();
  });
}

function readBoundedStream(
  res: IncomingMessage,
  maxBytes: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, total).toString("utf8"));
    };

    res.on("data", (chunk: Buffer) => {
      if (settled) return;
      const take = Math.min(chunk.byteLength, maxBytes - total);
      chunks.push(take === chunk.byteLength ? chunk : chunk.subarray(0, take));
      total += take;
      if (total >= maxBytes) {
        res.destroy();
        finish();
      }
    });
    res.on("end", finish);
    res.on("close", finish);
    res.on("error", (err) => {
      if (settled) return;
      if (total > 0) {
        finish();
      } else {
        settled = true;
        reject(err);
      }
    });
  });
}

export async function fetchPinnedHtml(
  initialUrl: string,
  options: {
    signal: AbortSignal;
    lookupFn?: LookupFn;
    maxRedirects?: number;
    maxBytes?: number;
  },
): Promise<PinnedFetchResult> {
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS;
  const maxBytes = options.maxBytes ?? MAX_HTML_BYTES;
  const lookupFn = options.lookupFn ?? defaultLookup;

  let currentUrl = validateSafeHttpUrl(initialUrl);
  if (!currentUrl) return { kind: "blocked", reason: "Invalid or blocked URL" };

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const pinned = await resolveAndPinPublicHost(
      currentUrl,
      lookupFn,
      options.signal,
    );
    if (options.signal.aborted) {
      return { kind: "unavailable" };
    }
    if (!pinned) {
      return {
        kind: "blocked",
        reason: "URL host is not reachable or blocked",
      };
    }

    const parsed = new URL(currentUrl);
    const res = await requestPinnedOnce(parsed, pinned, options.signal);
    const status = res.statusCode ?? 0;

    if (status >= 300 && status < 400) {
      const loc = res.headers.location;
      res.destroy();
      if (!loc || hop === maxRedirects) {
        return { kind: "unavailable" };
      }
      let nextRaw: string;
      try {
        nextRaw = new URL(loc, currentUrl).href;
      } catch {
        return { kind: "blocked", reason: "Invalid redirect URL" };
      }
      const nextUrl = validateSafeHttpUrl(nextRaw);
      if (!nextUrl) {
        return { kind: "blocked", reason: "Redirect blocked" };
      }
      currentUrl = nextUrl;
      continue;
    }

    if (status < 200 || status >= 300) {
      res.destroy();
      return { kind: "unavailable" };
    }

    const contentType = String(res.headers["content-type"] ?? "").toLowerCase();
    if (
      !contentType.includes("text/html") &&
      !contentType.includes("application/xhtml+xml")
    ) {
      res.destroy();
      return { kind: "unavailable" };
    }

    const contentEncoding = String(res.headers["content-encoding"] ?? "")
      .trim()
      .toLowerCase();
    if (contentEncoding && contentEncoding !== "identity") {
      res.destroy();
      return { kind: "unavailable" };
    }

    const html = await readBoundedStream(res, maxBytes);
    return { kind: "ok", finalUrl: currentUrl, html };
  }

  return { kind: "unavailable" };
}

const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_REQUESTS = 60;
const RATE_MAX_KEYS = 500;
const rateBuckets = new Map<string, { resetAt: number; count: number }>();

export function consumePreviewRateLimit(
  key: string,
  now = Date.now(),
  maxRequests = RATE_MAX_REQUESTS,
): boolean {
  const existing = rateBuckets.get(key);
  if (!existing || existing.resetAt <= now) {
    if (rateBuckets.size >= RATE_MAX_KEYS) {
      const oldest = rateBuckets.keys().next().value;
      if (oldest) rateBuckets.delete(oldest);
    }
    rateBuckets.set(key, { resetAt: now + RATE_WINDOW_MS, count: 1 });
    return true;
  }
  if (existing.count >= maxRequests) return false;
  existing.count += 1;
  return true;
}

export function resetPreviewRateLimitForTests() {
  rateBuckets.clear();
}
