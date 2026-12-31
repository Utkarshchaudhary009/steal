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

function isDisallowedIpv4(a: number, b: number): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

function isPrivateOrDisallowedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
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
  // IPv4 literal checks (canonical dotted quad)
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    return isDisallowedIpv4(Number(ipv4[1]), Number(ipv4[2]));
  }
  // IPv6 literal checks: ULA (fc00::/7), link-local (fe80::/10), multicast (ff00::/8), IPv4-mapped (::ffff:...)
  if (host.includes(":")) {
    if (
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      /^fe[89ab]/i.test(host) ||
      host.startsWith("ff")
    ) {
      return true;
    }
    const mappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) {
      const hi = Number.parseInt(mappedHex[1], 16);
      return isDisallowedIpv4((hi >> 8) & 255, hi & 255);
    }
    const mappedQuad = host.match(
      /^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/,
    );
    if (mappedQuad) {
      return isDisallowedIpv4(Number(mappedQuad[1]), Number(mappedQuad[2]));
    }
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
