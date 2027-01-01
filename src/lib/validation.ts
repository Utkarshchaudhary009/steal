import type { FolderColorId, ItemKind, WinkfoldPack } from "./types.ts";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

export const VALID_COLORS: ReadonlySet<FolderColorId> = new Set([
  "stone",
  "yellow",
  "blue",
  "orange",
  "lavender",
  "coral",
  "mint",
]);

export const VALID_ITEM_KINDS: ReadonlySet<ItemKind> = new Set([
  "link",
  "note",
  "image",
  "file",
  "audio",
  "video",
]);

export const VALID_AVATAR_PACKS: ReadonlySet<WinkfoldPack> = new Set([
  "blots",
  "bauhaus",
  "blocks",
  "stamps",
  "doodles",
]);

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export function isHexColor(value: unknown): value is string {
  return typeof value === "string" && HEX_COLOR_RE.test(value);
}

function isPublicIpv4Octets(a: number, b: number, c: number): boolean {
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

function parseIpv4Octets(raw: string): [number, number, number, number] | null {
  const parts = raw.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0, nums[3] ?? 0];
}

function expandIpv6Hextets(raw: string): number[] | null {
  if (!raw || raw.includes("%")) return null;
  let working = raw.toLowerCase();

  // Convert trailing embedded IPv4 dotted-quad into two 16-bit hextets.
  const lastColon = working.lastIndexOf(":");
  if (lastColon !== -1 && working.includes(".", lastColon)) {
    const tail = working.slice(lastColon + 1);
    const v4 = parseIpv4Octets(tail);
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    working = `${working.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleParts = working.split("::");
  if (doubleParts.length > 2) return null;

  const parseGroups = (segment: string): number[] | null => {
    if (!segment) return [];
    const groups = segment.split(":");
    const out: number[] = [];
    for (const g of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(Number.parseInt(g, 16));
    }
    return out;
  };

  const left = parseGroups(doubleParts[0] ?? "");
  const right =
    doubleParts.length === 2 ? parseGroups(doubleParts[1] ?? "") : [];
  if (!left || !right) return null;

  if (doubleParts.length === 1) {
    return left.length === 8 ? left : null;
  }
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isPublicIpv6Hextets(h: number[]): boolean {
  const h0 = h[0] ?? 0;
  const h1 = h[1] ?? 0;
  const h2 = h[2] ?? 0;
  const h3 = h[3] ?? 0;
  const h4 = h[4] ?? 0;
  const h5 = h[5] ?? 0;
  const h6 = h[6] ?? 0;
  const h7 = h[7] ?? 0;

  // Unspecified (::/128), loopback (::1/128), deprecated IPv4-compatible (::/96)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    return false;
  }
  // IPv4-mapped (::ffff:0:0/96)
  if (
    h0 === 0 &&
    h1 === 0 &&
    h2 === 0 &&
    h3 === 0 &&
    h4 === 0 &&
    h5 === 0xffff
  ) {
    return isPublicIpv4Octets((h6 >> 8) & 255, h6 & 255, (h7 >> 8) & 255);
  }
  // IPv4-translated (::ffff:0:0:0/96)
  if (
    h0 === 0 &&
    h1 === 0 &&
    h2 === 0 &&
    h3 === 0 &&
    h4 === 0xffff &&
    h5 === 0
  ) {
    return isPublicIpv4Octets((h6 >> 8) & 255, h6 & 255, (h7 >> 8) & 255);
  }
  // NAT64 well-known (64:ff9b::/96) and local-use (64:ff9b:1::/48)
  if (h0 === 0x0064 && h1 === 0xff9b) {
    if (h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) return false;
    if (h2 === 1) return false;
  }
  // Discard-only (100::/64)
  if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) return false;
  // Teredo (2001::/32) and documentation (2001:db8::/32)
  if (h0 === 0x2001 && (h1 === 0 || h1 === 0x0db8)) return false;
  // 6to4 (2002::/16) — can embed arbitrary private/loopback IPv4
  if (h0 === 0x2002) return false;
  // ULA (fc00::/7), link-local (fe80::/10), deprecated site-local (fec0::/10), multicast (ff00::/8)
  if ((h0 & 0xfe00) === 0xfc00) return false;
  if ((h0 & 0xffc0) === 0xfe80) return false;
  if ((h0 & 0xffc0) === 0xfec0) return false;
  if ((h0 & 0xff00) === 0xff00) return false;
  return true;
}

/**
 * Returns true only for publicly routable IPv4/IPv6 literals.
 * Canonicalizes IPv6 hextets and blocks embedded/reserved/private ranges.
 */
export function isPublicIpAddress(rawIp: string): boolean {
  const ip = rawIp
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (!ip) return false;
  if (ip.includes(":")) {
    const hextets = expandIpv6Hextets(ip);
    return hextets ? isPublicIpv6Hextets(hextets) : false;
  }
  const v4 = parseIpv4Octets(ip);
  if (!v4) return false;
  return isPublicIpv4Octets(v4[0], v4[1], v4[2]);
}

function isPrivateOrDisallowedHost(hostname: string): boolean {
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  if (
    host === "localhost" ||
    host === "0.0.0.0" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "::1" ||
    host === "::"
  ) {
    return true;
  }
  if (host.includes(":") || parseIpv4Octets(host) !== null) {
    return !isPublicIpAddress(host);
  }
  return false;
}

/**
 * Validates user-supplied URLs for storage and safe outbound processing.
 * Rejects javascript:, data:, file:, embedded credentials, and private/metadata hosts.
 */
export function validateSafeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  if (isPrivateOrDisallowedHost(parsed.hostname)) return null;
  return parsed.toString();
}

export type ValidCollectionInput = {
  name: string;
  colorId: FolderColorId;
  customHex: string | null;
  icon: string;
};

export function parseCollectionCreate(
  body: unknown,
): { ok: true; data: ValidCollectionInput } | { ok: false; error: string } {
  if (!body || typeof body !== "object") {
    return { ok: false, error: "Invalid request body" };
  }
  const b = body as Record<string, unknown>;
  const name = typeof b.name === "string" ? b.name.trim() : "";
  if (!name || name.length > 80) {
    return { ok: false, error: "Collection name must be 1–80 characters" };
  }
  const colorRaw = typeof b.colorId === "string" ? b.colorId : "coral";
  const colorId: FolderColorId = VALID_COLORS.has(colorRaw as FolderColorId)
    ? (colorRaw as FolderColorId)
    : "coral";
  let customHex: string | null = null;
  if (b.customHex !== undefined && b.customHex !== null && b.customHex !== "") {
    if (!isHexColor(b.customHex)) {
      return { ok: false, error: "Custom color must be a valid #RRGGBB hex" };
    }
    customHex = b.customHex.toLowerCase();
  }
  const icon =
    typeof b.icon === "string" && b.icon.trim().length > 0
      ? b.icon.trim().slice(0, 48)
      : "Compass";
  return { ok: true, data: { name, colorId, customHex, icon } };
}

export function parseCollectionPatch(body: unknown):
  | {
      ok: true;
      data: Partial<ValidCollectionInput>;
    }
  | { ok: false; error: string } {
  if (!body || typeof body !== "object") {
    return { ok: false, error: "Invalid request body" };
  }
  const b = body as Record<string, unknown>;
  const out: Partial<ValidCollectionInput> = {};

  if (b.name !== undefined) {
    const name = typeof b.name === "string" ? b.name.trim() : "";
    if (!name || name.length > 80) {
      return { ok: false, error: "Collection name must be 1–80 characters" };
    }
    out.name = name;
  }
  if (b.colorId !== undefined) {
    if (
      typeof b.colorId !== "string" ||
      !VALID_COLORS.has(b.colorId as FolderColorId)
    ) {
      return { ok: false, error: "Invalid collection color" };
    }
    out.colorId = b.colorId as FolderColorId;
  }
  if (b.customHex !== undefined) {
    if (b.customHex === null || b.customHex === "") {
      out.customHex = null;
    } else if (!isHexColor(b.customHex)) {
      return { ok: false, error: "Custom color must be a valid #RRGGBB hex" };
    } else {
      out.customHex = b.customHex.toLowerCase();
    }
  }
  if (b.icon !== undefined) {
    if (typeof b.icon !== "string" || b.icon.trim().length === 0) {
      return { ok: false, error: "Invalid icon name" };
    }
    out.icon = b.icon.trim().slice(0, 48);
  }
  if (Object.keys(out).length === 0) {
    return { ok: false, error: "No valid collection fields provided" };
  }
  return { ok: true, data: out };
}

export type ValidReferenceFilterQuery = {
  kind: ItemKind | "all";
  collectionId: string | null;
};

export function parseReferenceFilterQuery(
  searchParams: URLSearchParams,
):
  | { ok: true; data: ValidReferenceFilterQuery }
  | { ok: false; error: string } {
  const rawKind = searchParams.get("kind");
  const kindValue =
    rawKind === null || rawKind === "" ? "all" : rawKind.toLowerCase();
  if (kindValue !== "all" && !VALID_ITEM_KINDS.has(kindValue as ItemKind)) {
    return { ok: false, error: "Invalid kind filter" };
  }
  const kind = kindValue as ItemKind | "all";

  const rawCol = searchParams.get("collectionId");
  if (rawCol && !isUuid(rawCol)) {
    return { ok: false, error: "Invalid collectionId" };
  }
  const collectionId = rawCol ? rawCol.toLowerCase() : null;

  return { ok: true, data: { kind, collectionId } };
}

export type ValidReferenceListQuery = ValidReferenceFilterQuery & {
  limit: number;
  offset: number;
};

export function parseReferenceListQuery(
  searchParams: URLSearchParams,
): { ok: true; data: ValidReferenceListQuery } | { ok: false; error: string } {
  const filters = parseReferenceFilterQuery(searchParams);
  if (!filters.ok) {
    return filters;
  }

  const limitRaw = Number.parseInt(searchParams.get("limit") ?? "100", 10);
  const limit = Number.isFinite(limitRaw)
    ? Math.max(1, Math.min(limitRaw, 200))
    : 100;

  const rawOffset = searchParams.get("offset");
  let offset = 0;
  if (rawOffset !== null && rawOffset !== "") {
    if (!/^\d+$/.test(rawOffset)) {
      return { ok: false, error: "Invalid offset" };
    }
    const parsedOffset = Number.parseInt(rawOffset, 10);
    if (!Number.isSafeInteger(parsedOffset) || parsedOffset > 10000) {
      return { ok: false, error: "Invalid offset" };
    }
    offset = parsedOffset;
  }

  return {
    ok: true,
    data: {
      kind: filters.data.kind,
      collectionId: filters.data.collectionId,
      limit,
      offset,
    },
  };
}

export type ValidReferenceCreate = {
  sourceType: ItemKind;
  collectionId: string | null;
  title: string;
  userNote: string;
  why: string;
  sourceUrl: string | null;
  siteName: string | null;
};

export function parseReferenceCreate(
  body: unknown,
): { ok: true; data: ValidReferenceCreate } | { ok: false; error: string } {
  if (!body || typeof body !== "object") {
    return { ok: false, error: "Invalid request body" };
  }
  const b = body as Record<string, unknown>;
  const rawKind = typeof b.kind === "string" ? b.kind : "note";
  if (!VALID_ITEM_KINDS.has(rawKind as ItemKind)) {
    return { ok: false, error: "Invalid reference kind" };
  }
  const sourceType = rawKind as ItemKind;
  const title = typeof b.title === "string" ? b.title.trim().slice(0, 240) : "";
  const userNote =
    typeof b.note === "string" ? b.note.trim().slice(0, 20000) : "";
  const why = typeof b.why === "string" ? b.why.trim().slice(0, 2000) : "";

  let sourceUrl: string | null = null;
  let siteName: string | null = null;
  if (b.url !== undefined && b.url !== null && String(b.url).trim() !== "") {
    const safe = validateSafeHttpUrl(b.url);
    if (!safe) {
      return {
        ok: false,
        error: "URL must be a public http:// or https:// address",
      };
    }
    sourceUrl = safe;
    try {
      siteName = new URL(safe).hostname.replace(/^www\./, "");
    } catch {
      siteName = null;
    }
  }

  if (sourceType === "link" && !sourceUrl) {
    return { ok: false, error: "Links require a valid URL" };
  }
  if (sourceType === "note" && !title && !userNote) {
    return { ok: false, error: "Notes cannot be empty" };
  }

  let collectionId: string | null = null;
  if (
    typeof b.collectionId === "string" &&
    b.collectionId !== "unsorted" &&
    isUuid(b.collectionId)
  ) {
    collectionId = b.collectionId;
  }

  return {
    ok: true,
    data: {
      sourceType,
      collectionId,
      title,
      userNote,
      why,
      sourceUrl,
      siteName,
    },
  };
}

export type ValidReferencePatch = {
  title?: string;
  userNote?: string;
  why?: string;
  sourceQuote?: string | null;
  collectionId?: string | null;
  sourceUrl?: string | null;
  siteName?: string | null;
};

export function parseReferencePatch(
  body: unknown,
): { ok: true; data: ValidReferencePatch } | { ok: false; error: string } {
  if (!body || typeof body !== "object") {
    return { ok: false, error: "Invalid request body" };
  }
  const b = body as Record<string, unknown>;
  const out: ValidReferencePatch = {};

  if (b.title !== undefined) {
    if (typeof b.title !== "string") {
      return { ok: false, error: "Title must be text" };
    }
    out.title = b.title.slice(0, 240);
  }
  if (b.note !== undefined) {
    if (typeof b.note !== "string") {
      return { ok: false, error: "Note must be text" };
    }
    out.userNote = b.note.slice(0, 20000);
  }
  if (b.why !== undefined) {
    if (typeof b.why !== "string") {
      return { ok: false, error: "Why must be text" };
    }
    out.why = b.why.slice(0, 2000);
  }
  if (b.sourceQuote !== undefined) {
    if (b.sourceQuote === null) {
      out.sourceQuote = null;
    } else if (typeof b.sourceQuote === "string") {
      out.sourceQuote = b.sourceQuote.slice(0, 10000);
    } else {
      return { ok: false, error: "Source quote must be text" };
    }
  }
  if (b.collectionId !== undefined) {
    if (
      b.collectionId === null ||
      b.collectionId === "" ||
      b.collectionId === "unsorted"
    ) {
      out.collectionId = null;
    } else if (isUuid(b.collectionId)) {
      out.collectionId = b.collectionId;
    } else {
      return { ok: false, error: "Invalid collection ID" };
    }
  }
  if (b.url !== undefined) {
    if (b.url === null || String(b.url).trim() === "") {
      out.sourceUrl = null;
      out.siteName = null;
    } else {
      const safe = validateSafeHttpUrl(b.url);
      if (!safe) {
        return {
          ok: false,
          error: "URL must be a public http:// or https:// address",
        };
      }
      out.sourceUrl = safe;
      try {
        out.siteName = new URL(safe).hostname.replace(/^www\./, "");
      } catch {
        out.siteName = null;
      }
    }
  }
  if (Object.keys(out).length === 0) {
    return { ok: false, error: "No valid reference fields provided" };
  }
  return { ok: true, data: out };
}

export function parsePreferencesPatch(body: unknown):
  | {
      ok: true;
      data: { soundEnabled?: boolean; avatarPack?: WinkfoldPack };
    }
  | { ok: false; error: string } {
  if (!body || typeof body !== "object") {
    return { ok: false, error: "Invalid request body" };
  }
  const b = body as Record<string, unknown>;
  const out: { soundEnabled?: boolean; avatarPack?: WinkfoldPack } = {};
  if (b.soundEnabled !== undefined) {
    if (typeof b.soundEnabled !== "boolean") {
      return { ok: false, error: "soundEnabled must be a boolean" };
    }
    out.soundEnabled = b.soundEnabled;
  }
  if (b.avatarPack !== undefined) {
    if (
      typeof b.avatarPack !== "string" ||
      !VALID_AVATAR_PACKS.has(b.avatarPack as WinkfoldPack)
    ) {
      return { ok: false, error: "Invalid avatar pack" };
    }
    out.avatarPack = b.avatarPack as WinkfoldPack;
  }
  if (Object.keys(out).length === 0) {
    return { ok: false, error: "No valid preference fields provided" };
  }
  return { ok: true, data: out };
}
