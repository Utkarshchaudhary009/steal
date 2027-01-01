import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { isPublicIpAddress, validateSafeHttpUrl } from "../validation.ts";
import { clipText, MAX_SOURCE_CHARS } from "./schemas.ts";

export { isPublicIpAddress };

type ResolvedAddress = {
  address: string;
  family: 4 | 6;
};

const MAX_REDIRECT_HOPS = 5;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const ALLOWED_CONTENT_TYPES = new Set([
  "text/html",
  "application/xhtml+xml",
  "text/plain",
  "text/markdown",
  "application/json",
]);
const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);

export type FetchedPage = {
  ok: true;
  finalUrl: string;
  contentType: string;
  title: string | null;
  description: string | null;
  siteName: string | null;
  canonicalUrl: string | null;
  previewImageUrl: string | null;
  markdown: string;
};

export type FetchPageError = {
  ok: false;
  error: string;
  terminal: boolean;
};

export async function validatePublicUrlWithDns(
  rawUrl: string,
  lookupFn: typeof lookup = lookup,
): Promise<
  | { ok: true; url: string; addresses: ResolvedAddress[] }
  | { ok: false; error: string }
> {
  const safe = validateSafeHttpUrl(rawUrl);
  if (!safe) {
    return { ok: false, error: "url_blocked_or_invalid" };
  }
  const parsed = new URL(safe);
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  const ipVersion = isIP(host);
  if (ipVersion !== 0) {
    return isPublicIpAddress(host)
      ? {
          ok: true,
          url: safe,
          addresses: [{ address: host, family: ipVersion === 6 ? 6 : 4 }],
        }
      : { ok: false, error: "url_blocked_ip" };
  }

  let addresses: Array<{ address: string; family?: number }>;
  try {
    addresses = await lookupFn(host, { all: true });
  } catch {
    return { ok: false, error: "dns_lookup_failed" };
  }
  if (!addresses.length) {
    return { ok: false, error: "dns_lookup_failed" };
  }
  const resolved: ResolvedAddress[] = [];
  for (const entry of addresses) {
    if (!isPublicIpAddress(entry.address)) {
      return { ok: false, error: "url_blocked_ip" };
    }
    const family =
      entry.family === 6 || isIP(entry.address) === 6
        ? (6 as const)
        : (4 as const);
    resolved.push({ address: entry.address, family });
  }
  return { ok: true, url: safe, addresses: resolved };
}

function decodeHtmlEntities(input: string): string {
  return input
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&apos;", "'")
    .replaceAll("&nbsp;", " ")
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : " ";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : " ";
    });
}

function extractMetaContent(
  html: string,
  keys: readonly string[],
): string | null {
  const keySet = new Set(keys.map((k) => k.toLowerCase()));
  const metaRe = /<meta\s+([^>]*?)>/gi;
  for (const match of html.matchAll(metaRe)) {
    const attrs = match[1] ?? "";
    const nameMatch = attrs.match(
      /\b(?:property|name)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i,
    );
    const key = (nameMatch?.[1] ?? nameMatch?.[2] ?? nameMatch?.[3] ?? "")
      .trim()
      .toLowerCase();
    if (!keySet.has(key)) continue;
    const contentMatch = attrs.match(
      /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i,
    );
    const raw = (
      contentMatch?.[1] ??
      contentMatch?.[2] ??
      contentMatch?.[3] ??
      ""
    ).trim();
    if (raw) {
      return decodeHtmlEntities(raw).replace(/\s+/g, " ").trim();
    }
  }
  return null;
}

function extractCanonicalUrl(html: string, baseUrl: string): string | null {
  const linkRe = /<link\s+([^>]*?)>/gi;
  for (const match of html.matchAll(linkRe)) {
    const attrs = match[1] ?? "";
    if (!/\brel\s*=\s*(?:"canonical"|'canonical'|canonical\b)/i.test(attrs)) {
      continue;
    }
    const hrefMatch = attrs.match(
      /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i,
    );
    const href = (
      hrefMatch?.[1] ??
      hrefMatch?.[2] ??
      hrefMatch?.[3] ??
      ""
    ).trim();
    if (!href) continue;
    try {
      const resolved = new URL(decodeHtmlEntities(href), baseUrl).toString();
      return validateSafeHttpUrl(resolved);
    } catch {
      return null;
    }
  }
  return null;
}

const STRIP_BLOCK_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "svg",
  "iframe",
  "object",
]);

function asciiLower(input: string): string {
  // ASCII-only lowercase keeps UTF-16 offsets 1:1 with `input` (e.g. `İ` expands under `.toLowerCase()`).
  return input.replace(/[A-Z]/g, (c) =>
    String.fromCharCode(c.charCodeAt(0) + 32),
  );
}

function isTagNameChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (code >= 97 && code <= 122) || (code >= 48 && code <= 57);
}

function isHtmlTagBoundary(ch: string): boolean {
  return (
    ch === ">" ||
    ch === "/" ||
    ch === " " ||
    ch === "\t" ||
    ch === "\n" ||
    ch === "\r" ||
    ch === "\f"
  );
}

/** Linear-time replacement for `<[^>]+>` to prevent CWE-1333 ReDoS on repeated `<`. */
function stripHtmlTags(input: string): string {
  const out: string[] = [];
  let i = 0;
  while (i < input.length) {
    const lt = input.indexOf("<", i);
    if (lt === -1) {
      out.push(input.slice(i));
      break;
    }
    if (lt > i) out.push(input.slice(i, lt));
    const gt = input.indexOf(">", lt + 1);
    if (gt === -1) {
      // Unclosed `<` — emit literally so we don't rescan remaining suffix.
      out.push("<");
      i = lt + 1;
      continue;
    }
    out.push(" ");
    i = gt + 1;
  }
  return out.join("");
}

/** Linear-time `<title>...</title>` extractor to avoid ReDoS on unclosed `<title>`. */
function extractTitleTag(html: string): string | null {
  const lower = asciiLower(html);
  let pos = 0;
  while (pos < lower.length) {
    const lt = lower.indexOf("<title", pos);
    if (lt === -1) return null;
    const after = lower[lt + 6] ?? "";
    if (!isHtmlTagBoundary(after)) {
      pos = lt + 6;
      continue;
    }
    const openEnd = lower.indexOf(">", lt + 6);
    if (openEnd === -1) return null;
    const closeIdx = lower.indexOf("</title", openEnd + 1);
    if (closeIdx === -1) return null;
    const closeAfter = lower[closeIdx + 7] ?? "";
    if (closeAfter && !isHtmlTagBoundary(closeAfter)) {
      pos = closeIdx + 7;
      continue;
    }
    const raw = html.slice(openEnd + 1, closeIdx);
    const cleaned = decodeHtmlEntities(stripHtmlTags(raw))
      .replace(/\s+/g, " ")
      .trim();
    return cleaned || null;
  }
  return null;
}

/**
 * Linear-time strip for HTML comments and non-content block elements.
 * Avoids quadratic regex backtracking on unclosed `<script>` or `<!--`.
 */
function stripHtmlCommentsAndBlocks(html: string): string {
  const lower = asciiLower(html);
  const out: string[] = [];
  let i = 0;

  while (i < html.length) {
    const lt = lower.indexOf("<", i);
    if (lt === -1) {
      out.push(html.slice(i));
      break;
    }
    if (lt > i) {
      out.push(html.slice(i, lt));
    }

    if (lower.startsWith("<!--", lt)) {
      const endComment = lower.indexOf("-->", lt + 4);
      out.push(" ");
      if (endComment === -1) break;
      i = endComment + 3;
      continue;
    }

    let nameEnd = lt + 1;
    while (nameEnd < lower.length && isTagNameChar(lower[nameEnd] ?? "")) {
      nameEnd += 1;
    }
    const tag = lower.slice(lt + 1, nameEnd);
    const nextChar = lower[nameEnd] ?? "";
    const isBoundary =
      nameEnd > lt + 1 &&
      (nextChar === ">" ||
        nextChar === "/" ||
        nextChar === " " ||
        nextChar === "\t" ||
        nextChar === "\n" ||
        nextChar === "\r" ||
        nextChar === "\f");

    if (isBoundary && STRIP_BLOCK_TAGS.has(tag)) {
      const openEnd = lower.indexOf(">", nameEnd);
      if (openEnd === -1) break;
      if (lower[openEnd - 1] === "/") {
        out.push(" ");
        i = openEnd + 1;
        continue;
      }
      const closeNeedle = `</${tag}`;
      let searchFrom = openEnd + 1;
      let closedAt = -1;
      while (searchFrom < lower.length) {
        const candidate = lower.indexOf(closeNeedle, searchFrom);
        if (candidate === -1) break;
        const after = lower[candidate + closeNeedle.length] ?? "";
        if (
          after === ">" ||
          after === " " ||
          after === "\t" ||
          after === "\n" ||
          after === "\r" ||
          after === "\f"
        ) {
          const closeEnd = lower.indexOf(">", candidate + closeNeedle.length);
          closedAt = closeEnd === -1 ? html.length : closeEnd + 1;
          break;
        }
        searchFrom = candidate + closeNeedle.length;
      }
      out.push(" ");
      if (closedAt === -1) break;
      i = closedAt;
      continue;
    }

    out.push("<");
    i = lt + 1;
  }

  return out.join("");
}

export function extractHtmlDocument(
  html: string,
  finalUrl: string,
): Omit<FetchedPage, "ok" | "finalUrl" | "contentType"> {
  const titleTag = extractTitleTag(html);

  const title =
    extractMetaContent(html, ["og:title", "twitter:title"]) || titleTag || null;
  const description = extractMetaContent(html, [
    "og:description",
    "description",
    "twitter:description",
  ]);
  const siteName =
    extractMetaContent(html, ["og:site_name"]) ||
    new URL(finalUrl).hostname.replace(/^www\./, "");
  const canonicalUrl = extractCanonicalUrl(html, finalUrl);
  const rawImage = extractMetaContent(html, ["og:image", "twitter:image"]);
  let previewImageUrl: string | null = null;
  if (rawImage) {
    try {
      previewImageUrl = validateSafeHttpUrl(
        new URL(rawImage, finalUrl).toString(),
      );
    } catch {
      previewImageUrl = null;
    }
  }

  // Strip non-content blocks before converting HTML to readable plain text/markdown.
  const stripped = stripHtmlTags(
    stripHtmlCommentsAndBlocks(html)
      .replace(/<(br|hr)\s*\/?>/gi, "\n")
      .replace(
        /<\/(p|div|section|article|main|li|h[1-6]|tr|blockquote|pre)>/gi,
        "\n",
      )
      .replace(
        /<h([1-6])\b[^>]*>/gi,
        (_m, lvl: string) => `\n${"#".repeat(Number(lvl))} `,
      )
      .replace(/<li\b[^>]*>/gi, "\n- "),
  );

  const markdown = clipText(
    decodeHtmlEntities(stripped)
      .replace(/[ \t\f\v]+/g, " ")
      .replace(/ *\n */g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
    MAX_SOURCE_CHARS,
  );

  return {
    title: title ? title.slice(0, 240) : null,
    description: description ? description.slice(0, 1000) : null,
    siteName: siteName ? siteName.slice(0, 120) : null,
    canonicalUrl,
    previewImageUrl,
    markdown,
  };
}

async function readBodyBounded(
  response: Response,
  maxBytes: number,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; error: string }> {
  const lenHeader = response.headers.get("content-length");
  if (lenHeader && /^\d+$/.test(lenHeader.trim())) {
    const declared = Number.parseInt(lenHeader.trim(), 10);
    if (declared > maxBytes) {
      await response.body?.cancel().catch(() => {});
      return { ok: false, error: "response_too_large" };
    }
  }
  if (!response.body) {
    return { ok: true, bytes: new Uint8Array(0) };
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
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
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes: out };
}

const DEFAULT_REQUEST_HEADERS = {
  "User-Agent": "StealBot/1.0 (+reference-capture)",
  Accept:
    "text/html,application/xhtml+xml,text/plain,text/markdown,application/json;q=0.9",
  "Accept-Encoding": "identity",
};

function parseContentTypeHeader(header: string): {
  contentType: string;
  charset: string | null;
} {
  const parts = header.split(";");
  const contentType = parts[0]?.trim().toLowerCase() ?? "";
  let charset: string | null = null;
  for (let i = 1; i < parts.length; i += 1) {
    const match = parts[i]?.trim().match(/^charset\s*=\s*"?([^";\s]+)"?$/i);
    if (match?.[1]) {
      charset = match[1].trim().toLowerCase();
      break;
    }
  }
  return { contentType, charset };
}

type HopResponse = {
  status: number;
  location: string | null;
  contentType: string;
  charset: string | null;
  contentEncoding: string;
  readBounded: (
    maxBytes: number,
  ) => Promise<{ ok: true; bytes: Uint8Array } | { ok: false; error: string }>;
  cancel: () => Promise<void>;
};

/**
 * Performs a single GET pinned to the already-validated DNS address(es) so
 * connect-time resolution cannot rebind to a private/metadata IP.
 */
function pinnedHttpGet(
  urlStr: string,
  addresses: ResolvedAddress[],
  remainingMs: number,
): Promise<HopResponse> {
  const parsed = new URL(urlStr);
  const isHttps = parsed.protocol === "https:";
  const transport = isHttps ? https : http;
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");

  return new Promise<HopResponse>((resolve, reject) => {
    const req = transport.request(
      {
        protocol: parsed.protocol,
        hostname,
        port: parsed.port || undefined,
        path: `${parsed.pathname}${parsed.search}`,
        method: "GET",
        headers: DEFAULT_REQUEST_HEADERS,
        signal: AbortSignal.timeout(remainingMs),
        ...(isHttps && isIP(hostname) === 0 ? { servername: hostname } : {}),
        lookup: (
          _host: string,
          opts: { all?: boolean },
          cb: (
            err: NodeJS.ErrnoException | null,
            address: string | ResolvedAddress[],
            family?: number,
          ) => void,
        ) => {
          const first = addresses[0];
          if (!first) {
            cb(new Error("dns_lookup_failed"), "");
            return;
          }
          if (opts?.all) {
            cb(null, addresses);
            return;
          }
          cb(null, first.address, first.family);
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const rawLocation = res.headers.location;
        const location = Array.isArray(rawLocation)
          ? (rawLocation[0] ?? null)
          : (rawLocation ?? null);
        const rawContentType = res.headers["content-type"];
        const contentTypeHeader = Array.isArray(rawContentType)
          ? (rawContentType[0] ?? "")
          : (rawContentType ?? "");
        const { contentType, charset } =
          parseContentTypeHeader(contentTypeHeader);
        const rawEncoding = res.headers["content-encoding"];
        const encodingHeader = Array.isArray(rawEncoding)
          ? (rawEncoding[0] ?? "")
          : (rawEncoding ?? "");
        const contentEncoding = encodingHeader.trim().toLowerCase();

        resolve({
          status,
          location,
          contentType,
          charset,
          contentEncoding,
          cancel: async () => {
            res.destroy();
            req.destroy();
          },
          readBounded: (maxBytes: number) =>
            new Promise((resolveBody) => {
              const rawLen = res.headers["content-length"];
              const lenHeader = Array.isArray(rawLen) ? rawLen[0] : rawLen;
              if (lenHeader && /^\d+$/.test(lenHeader.trim())) {
                if (Number.parseInt(lenHeader.trim(), 10) > maxBytes) {
                  res.destroy();
                  req.destroy();
                  resolveBody({ ok: false, error: "response_too_large" });
                  return;
                }
              }
              const chunks: Buffer[] = [];
              let total = 0;
              let settled = false;
              const finish = (
                result:
                  | { ok: true; bytes: Uint8Array }
                  | { ok: false; error: string },
              ) => {
                if (settled) return;
                settled = true;
                resolveBody(result);
              };
              res.on("data", (chunk: Buffer | string) => {
                if (settled) return;
                const buf =
                  typeof chunk === "string" ? Buffer.from(chunk) : chunk;
                total += buf.byteLength;
                if (total > maxBytes) {
                  res.destroy();
                  req.destroy();
                  finish({ ok: false, error: "response_too_large" });
                  return;
                }
                chunks.push(buf);
              });
              res.on("end", () => {
                if (settled) return;
                const merged = Buffer.concat(chunks, total);
                finish({
                  ok: true,
                  bytes: new Uint8Array(
                    merged.buffer,
                    merged.byteOffset,
                    merged.byteLength,
                  ),
                });
              });
              res.on("error", () => {
                finish({ ok: false, error: "fetch_failed" });
              });
              res.on("close", () => {
                if (!settled && !res.readableEnded) {
                  finish({ ok: false, error: "fetch_failed" });
                }
              });
            }),
        });
      },
    );

    req.on("error", (err) => {
      reject(err);
    });
    req.end();
  });
}

export async function fetchSafePage(
  rawUrl: string,
  options?: {
    fetchImpl?: typeof fetch;
    lookupFn?: typeof lookup;
    maxRedirects?: number;
    timeoutMs?: number;
    maxBytes?: number;
  },
): Promise<FetchedPage | FetchPageError> {
  const fetchImpl = options?.fetchImpl;
  const lookupFn = options?.lookupFn ?? lookup;
  const maxRedirects = options?.maxRedirects ?? MAX_REDIRECT_HOPS;
  const timeoutMs = options?.timeoutMs ?? FETCH_TIMEOUT_MS;
  const maxBytes = options?.maxBytes ?? MAX_RESPONSE_BYTES;

  let currentUrl = rawUrl.trim();
  const visited = new Set<string>();
  const deadline = Date.now() + timeoutMs;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const dnsRemainingMs = deadline - Date.now();
    if (dnsRemainingMs <= 0) {
      return { ok: false, error: "fetch_timeout", terminal: false };
    }
    let dnsTimer: ReturnType<typeof setTimeout> | undefined;
    const check = await Promise.race([
      validatePublicUrlWithDns(currentUrl, lookupFn),
      new Promise<"timeout">((resolve) => {
        dnsTimer = setTimeout(() => resolve("timeout"), dnsRemainingMs);
      }),
    ]);
    if (dnsTimer) clearTimeout(dnsTimer);
    if (check === "timeout") {
      return { ok: false, error: "fetch_timeout", terminal: false };
    }
    if (!check.ok) {
      return {
        ok: false,
        error: check.error,
        terminal: check.error !== "dns_lookup_failed",
      };
    }
    if (visited.has(check.url)) {
      return { ok: false, error: "url_redirect_loop", terminal: true };
    }
    visited.add(check.url);

    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      return { ok: false, error: "fetch_timeout", terminal: false };
    }

    let hopRes: HopResponse;
    try {
      if (fetchImpl) {
        const response = await fetchImpl(check.url, {
          method: "GET",
          redirect: "manual",
          signal: AbortSignal.timeout(remainingMs),
          headers: DEFAULT_REQUEST_HEADERS,
        });
        const parsedCt = parseContentTypeHeader(
          response.headers.get("content-type") ?? "",
        );
        hopRes = {
          status: response.status,
          location: response.headers.get("location"),
          contentType: parsedCt.contentType,
          charset: parsedCt.charset,
          // Standard fetch() transparently decompresses while preserving content-encoding.
          contentEncoding: "",
          readBounded: (limit) => readBodyBounded(response, limit),
          cancel: async () => {
            await response.body?.cancel().catch(() => {});
          },
        };
      } else {
        hopRes = await pinnedHttpGet(check.url, check.addresses, remainingMs);
      }
    } catch {
      return { ok: false, error: "fetch_failed", terminal: false };
    }

    if (REDIRECT_STATUS_CODES.has(hopRes.status)) {
      const location = hopRes.location;
      await hopRes.cancel();
      if (!location || !location.trim()) {
        return { ok: false, error: "url_invalid_redirect", terminal: true };
      }
      if (hop >= maxRedirects) {
        return { ok: false, error: "url_too_many_redirects", terminal: true };
      }
      try {
        currentUrl = new URL(location.trim(), check.url).toString();
      } catch {
        return { ok: false, error: "url_invalid_redirect", terminal: true };
      }
      continue;
    }

    if (hopRes.status < 200 || hopRes.status >= 300) {
      await hopRes.cancel();
      const terminal =
        hopRes.status >= 400 && hopRes.status < 500 && hopRes.status !== 429;
      return {
        ok: false,
        error: `fetch_http_${hopRes.status}`,
        terminal,
      };
    }

    const contentType = hopRes.contentType;
    if (!contentType || !ALLOWED_CONTENT_TYPES.has(contentType)) {
      await hopRes.cancel();
      return {
        ok: false,
        error: "unsupported_content_type",
        terminal: true,
      };
    }

    if (hopRes.contentEncoding && hopRes.contentEncoding !== "identity") {
      await hopRes.cancel();
      return {
        ok: false,
        error: "unsupported_content_encoding",
        terminal: true,
      };
    }

    const bodyRes = await hopRes.readBounded(maxBytes);
    if (!bodyRes.ok) {
      return { ok: false, error: bodyRes.error, terminal: true };
    }
    let decoder: TextDecoder;
    try {
      decoder = new TextDecoder(hopRes.charset || "utf-8", { fatal: false });
    } catch {
      return { ok: false, error: "unsupported_charset", terminal: true };
    }
    const text = decoder.decode(bodyRes.bytes);

    if (
      contentType === "text/html" ||
      contentType === "application/xhtml+xml"
    ) {
      const extracted = extractHtmlDocument(text, check.url);
      return {
        ok: true,
        finalUrl: check.url,
        contentType,
        ...extracted,
      };
    }

    return {
      ok: true,
      finalUrl: check.url,
      contentType,
      title: null,
      description: null,
      siteName: new URL(check.url).hostname.replace(/^www\./, ""),
      canonicalUrl: check.url,
      previewImageUrl: null,
      markdown: clipText(text.trim(), MAX_SOURCE_CHARS),
    };
  }

  return { ok: false, error: "url_too_many_redirects", terminal: true };
}
