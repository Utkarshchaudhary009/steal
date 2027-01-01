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

const STRIP_BLOCK_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "svg",
  "iframe",
  "object",
]);

const NEWLINE_CLOSE_TAGS = new Set([
  "p",
  "div",
  "section",
  "article",
  "main",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "tr",
  "blockquote",
  "pre",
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

function isHtmlWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
}

function parseTagAttributes(rawAttrs: string): Map<string, string> {
  const attrs = new Map<string, string>();
  let i = 0;
  const len = rawAttrs.length;
  while (i < len) {
    while (
      i < len &&
      (isHtmlWhitespace(rawAttrs[i] ?? "") || rawAttrs[i] === "/")
    ) {
      i += 1;
    }
    if (i >= len) break;
    const nameStart = i;
    while (i < len) {
      const ch = rawAttrs[i] ?? "";
      if (ch === "=" || ch === "/" || isHtmlWhitespace(ch)) break;
      i += 1;
    }
    if (i === nameStart) {
      i += 1;
      continue;
    }
    const name = asciiLower(rawAttrs.slice(nameStart, i));
    while (i < len && isHtmlWhitespace(rawAttrs[i] ?? "")) i += 1;
    if (rawAttrs[i] !== "=") {
      if (!attrs.has(name)) attrs.set(name, "");
      continue;
    }
    i += 1; // skip '='
    while (i < len && isHtmlWhitespace(rawAttrs[i] ?? "")) i += 1;
    let value = "";
    const quote = rawAttrs[i];
    if (quote === '"' || quote === "'") {
      i += 1;
      const valStart = i;
      const endQuote = rawAttrs.indexOf(quote, valStart);
      if (endQuote === -1) {
        value = rawAttrs.slice(valStart);
        i = len;
      } else {
        value = rawAttrs.slice(valStart, endQuote);
        i = endQuote + 1;
      }
    } else {
      const valStart = i;
      while (i < len && !isHtmlWhitespace(rawAttrs[i] ?? "")) i += 1;
      value = rawAttrs.slice(valStart, i);
    }
    if (!attrs.has(name)) attrs.set(name, value);
  }
  return attrs;
}

function findClosingTagEnd(
  lower: string,
  tag: string,
  fromIndex: number,
): number {
  const closeNeedle = `</${tag}`;
  let searchFrom = fromIndex;
  while (searchFrom < lower.length) {
    const candidate = lower.indexOf(closeNeedle, searchFrom);
    if (candidate === -1) return -1;
    const after = lower[candidate + closeNeedle.length] ?? "";
    if (!after || isHtmlTagBoundary(after)) {
      const closeEnd = lower.indexOf(">", candidate + closeNeedle.length);
      return closeEnd === -1 ? lower.length : closeEnd + 1;
    }
    searchFrom = candidate + closeNeedle.length;
  }
  return -1;
}

/**
 * Single-pass linear-time HTML metadata extractor and markdown-ish text stripper.
 * Avoids CWE-1333 quadratic backtracking on unclosed `<`, `<meta`, `<link`, `<title`, `<h1>`, `<li>`, `<!--`, `<script>`.
 */
export function extractHtmlDocument(
  html: string,
  finalUrl: string,
): Omit<FetchedPage, "ok" | "finalUrl" | "contentType"> {
  const lower = asciiLower(html);
  const metaValues = new Map<string, string>();
  let titleTag: string | null = null;
  let titleScanExhausted = false;
  let canonicalUrl: string | null = null;
  const textChunks: string[] = [];

  let i = 0;
  const len = html.length;
  while (i < len) {
    const lt = lower.indexOf("<", i);
    if (lt === -1) {
      textChunks.push(html.slice(i));
      break;
    }
    if (lt > i) {
      textChunks.push(html.slice(i, lt));
    }

    if (lower.startsWith("<!--", lt)) {
      const endComment = lower.indexOf("-->", lt + 4);
      textChunks.push(" ");
      if (endComment === -1) break;
      i = endComment + 3;
      continue;
    }

    let nameStart = lt + 1;
    const isClosing = lower[nameStart] === "/";
    if (isClosing) nameStart += 1;
    let nameEnd = nameStart;
    while (nameEnd < len && isTagNameChar(lower[nameEnd] ?? "")) {
      nameEnd += 1;
    }
    const nextChar = lower[nameEnd] ?? "";
    if (nameEnd === nameStart || (nextChar && !isHtmlTagBoundary(nextChar))) {
      textChunks.push("<");
      i = lt + 1;
      continue;
    }

    const gt = lower.indexOf(">", nameEnd);
    if (gt === -1) {
      // No closing `>` exists anywhere in the remaining document; flush and stop.
      textChunks.push(html.slice(lt));
      break;
    }

    const tag = lower.slice(nameStart, nameEnd);
    const selfClosing = lower[gt - 1] === "/";

    if (!isClosing && STRIP_BLOCK_TAGS.has(tag)) {
      textChunks.push(" ");
      if (selfClosing) {
        i = gt + 1;
        continue;
      }
      const closedAt = findClosingTagEnd(lower, tag, gt + 1);
      if (closedAt === -1) break;
      i = closedAt;
      continue;
    }

    if (
      !isClosing &&
      tag === "title" &&
      titleTag === null &&
      !titleScanExhausted
    ) {
      textChunks.push(" ");
      if (selfClosing) {
        i = gt + 1;
        continue;
      }
      let closeSearch = gt + 1;
      let closeStart = -1;
      let closeEnd = -1;
      while (closeSearch < len) {
        const candidate = lower.indexOf("</title", closeSearch);
        if (candidate === -1) break;
        const after = lower[candidate + 7] ?? "";
        if (!after || isHtmlTagBoundary(after)) {
          const endGt = lower.indexOf(">", candidate + 7);
          closeStart = candidate;
          closeEnd = endGt === -1 ? len : endGt + 1;
          break;
        }
        closeSearch = candidate + 7;
      }
      if (closeStart === -1) {
        titleScanExhausted = true;
        i = gt + 1;
        continue;
      }
      const inner = html.slice(gt + 1, closeStart);
      const cleanedTitle = decodeHtmlEntities(stripInnerTags(inner))
        .replace(/\s+/g, " ")
        .trim();
      if (cleanedTitle) titleTag = cleanedTitle;
      i = closeEnd;
      continue;
    }

    if (!isClosing && tag === "meta") {
      const attrs = parseTagAttributes(html.slice(nameEnd, gt));
      const key = (attrs.get("property") ?? attrs.get("name") ?? "")
        .trim()
        .toLowerCase();
      const rawContent = (attrs.get("content") ?? "").trim();
      if (key && rawContent && !metaValues.has(key)) {
        const cleaned = decodeHtmlEntities(rawContent)
          .replace(/\s+/g, " ")
          .trim();
        if (cleaned) metaValues.set(key, cleaned);
      }
      textChunks.push(" ");
      i = gt + 1;
      continue;
    }

    if (!isClosing && tag === "link" && canonicalUrl === null) {
      const attrs = parseTagAttributes(html.slice(nameEnd, gt));
      const rel = (attrs.get("rel") ?? "").toLowerCase();
      const href = (attrs.get("href") ?? "").trim();
      if (href && rel.split(/\s+/).includes("canonical")) {
        try {
          const resolved = new URL(
            decodeHtmlEntities(href),
            finalUrl,
          ).toString();
          canonicalUrl = validateSafeHttpUrl(resolved);
        } catch {
          canonicalUrl = null;
        }
      }
      textChunks.push(" ");
      i = gt + 1;
      continue;
    }

    if (tag === "br" || tag === "hr") {
      textChunks.push("\n");
    } else if (isClosing && NEWLINE_CLOSE_TAGS.has(tag)) {
      textChunks.push("\n");
    } else if (
      !isClosing &&
      tag.length === 2 &&
      tag[0] === "h" &&
      (tag[1] ?? "") >= "1" &&
      (tag[1] ?? "") <= "6"
    ) {
      textChunks.push(`\n${"#".repeat(Number(tag[1]))} `);
    } else if (!isClosing && tag === "li") {
      textChunks.push("\n- ");
    } else {
      textChunks.push(" ");
    }
    i = gt + 1;
  }

  const title =
    metaValues.get("og:title") ??
    metaValues.get("twitter:title") ??
    titleTag ??
    null;
  const description =
    metaValues.get("og:description") ??
    metaValues.get("description") ??
    metaValues.get("twitter:description") ??
    null;
  const siteName =
    metaValues.get("og:site_name") ??
    new URL(finalUrl).hostname.replace(/^www\./, "");
  const rawImage =
    metaValues.get("og:image") ?? metaValues.get("twitter:image") ?? null;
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

  const markdown = clipText(
    decodeHtmlEntities(textChunks.join(""))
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

function stripInnerTags(input: string): string {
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
      out.push(input.slice(lt));
      break;
    }
    out.push(" ");
    i = gt + 1;
  }
  return out.join("");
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
      return { ok: false, error: "fetch_timeout" };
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
      return { ok: false, error: "fetch_timeout" };
    }
    if (!check.ok) {
      return {
        ok: false,
        error: check.error,
      };
    }
    if (visited.has(check.url)) {
      return { ok: false, error: "url_redirect_loop" };
    }
    visited.add(check.url);

    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      return { ok: false, error: "fetch_timeout" };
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
      return { ok: false, error: "fetch_failed" };
    }

    if (REDIRECT_STATUS_CODES.has(hopRes.status)) {
      const location = hopRes.location;
      await hopRes.cancel();
      if (!location || !location.trim()) {
        return { ok: false, error: "url_invalid_redirect" };
      }
      if (hop >= maxRedirects) {
        return { ok: false, error: "url_too_many_redirects" };
      }
      try {
        currentUrl = new URL(location.trim(), check.url).toString();
      } catch {
        return { ok: false, error: "url_invalid_redirect" };
      }
      continue;
    }

    if (hopRes.status < 200 || hopRes.status >= 300) {
      await hopRes.cancel();
      return {
        ok: false,
        error: `fetch_http_${hopRes.status}`,
      };
    }

    const contentType = hopRes.contentType;
    if (!contentType || !ALLOWED_CONTENT_TYPES.has(contentType)) {
      await hopRes.cancel();
      return {
        ok: false,
        error: "unsupported_content_type",
      };
    }

    if (hopRes.contentEncoding && hopRes.contentEncoding !== "identity") {
      await hopRes.cancel();
      return {
        ok: false,
        error: "unsupported_content_encoding",
      };
    }

    const bodyRes = await hopRes.readBounded(maxBytes);
    if (!bodyRes.ok) {
      return { ok: false, error: bodyRes.error };
    }
    let decoder: TextDecoder;
    try {
      decoder = new TextDecoder(hopRes.charset || "utf-8", { fatal: false });
    } catch {
      return { ok: false, error: "unsupported_charset" };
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

  return { ok: false, error: "url_too_many_redirects" };
}
