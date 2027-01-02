import type {
  Collection,
  ItemKind,
  SavedItem,
  SearchMatch,
  WinkfoldPack,
} from "./types.ts";

export const WHY_CHIPS = ["Layout", "Copy", "Motion", "Palette"] as const;

export const RETRYABLE_ITEM_KINDS = new Set<ItemKind>([
  "link",
  "image",
  "audio",
  "video",
]);

export function isRetryableItemKind(kind: ItemKind): boolean {
  return RETRYABLE_ITEM_KINDS.has(kind);
}

export function winkfoldUrl(
  pack: WinkfoldPack,
  seed: string,
  size = 72,
): string {
  return `https://winkfold.dev/api/avatar?name=${encodeURIComponent(
    seed,
  )}&variant=${pack}&size=${size}&motion=auto`;
}

const URL_TOKEN_RE = /https?:\/\/[^\s,<>"]+/gi;
const URL_TRAILING_PUNCT_RE = /[),.;!?'"\]}]+$/;

function splitUrlToken(raw: string): { cleaned: string; trailing: string } {
  const cleaned = raw.replace(URL_TRAILING_PUNCT_RE, "");
  return { cleaned, trailing: raw.slice(cleaned.length) };
}

export function extractAllUrls(text: string): string[] {
  const matches = text.match(URL_TOKEN_RE);
  if (!matches) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of matches) {
    const { cleaned } = splitUrlToken(raw);
    if (!/^https?:\/\/[^/\s]+/i.test(cleaned)) continue;
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
      if (!seen.has(cleaned)) {
        seen.add(cleaned);
        out.push(cleaned);
      }
    } catch {
      // Skip malformed URL-like tokens.
    }
  }
  return out;
}

export function extractFirstUrl(text: string): string | undefined {
  return extractAllUrls(text)[0];
}

export function replaceUrlToken(
  text: string,
  targetUrl: string,
  replacement: string,
): string {
  if (!targetUrl) return text;
  return text.replace(URL_TOKEN_RE, (raw) => {
    const { cleaned, trailing } = splitUrlToken(raw);
    return cleaned === targetUrl ? `${replacement}${trailing}` : raw;
  });
}

export function stripUrls(text: string, urls: readonly string[]): string {
  if (urls.length === 0) return text.trim();
  const removeSet = new Set(urls);
  const out = text.replace(URL_TOKEN_RE, (raw) => {
    const { cleaned, trailing } = splitUrlToken(raw);
    return removeSet.has(cleaned) ? trailing : raw;
  });
  return out
    .split("\n")
    .map((line) =>
      line
        .replace(/[ \t]*,[ \t]*(?:,[ \t]*)+/g, ", ")
        .replace(/^[ \t,]+|[ \t,]+$/g, "")
        .replace(/[ \t]{2,}/g, " "),
    )
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function stripFirstUrl(text: string, url?: string): string {
  if (!url) return text.trim();
  return text
    .replace(url, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function getAllItemUrls(item: {
  url?: string;
  extraUrls?: string[];
  note?: string;
}): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const fromNote = item.url && item.note ? extractAllUrls(item.note) : [];
  for (const candidate of [item.url, ...(item.extraUrls ?? []), ...fromNote]) {
    if (!candidate) continue;
    const trimmed = candidate.trim();
    if (!/^https?:\/\//i.test(trimmed)) continue;
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

export function getDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatTimer(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function pluralize(
  count: number,
  singular: string,
  plural = `${singular}s`,
): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function formatRelativeTime(isoOrLabel: string): string {
  if (!isoOrLabel) return "Just now";
  const ts = Date.parse(isoOrLabel);
  if (Number.isNaN(ts)) return isoOrLabel;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return "Just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay === 1) return "Yesterday";
  if (diffDay < 7) return `${diffDay}d ago`;
  return new Date(ts).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
}

export function deriveTitle(
  note: string,
  url?: string,
  kind?: ItemKind,
  count = 0,
): string {
  const clean = note.split(/\n/)[0]?.trim();
  if (clean) return clean.length > 54 ? `${clean.slice(0, 52).trim()}…` : clean;
  if (url) return getDomain(url);
  if (kind === "image")
    return count > 1 ? `${count} saved images` : "Saved image";
  if (kind === "file") return count > 1 ? `${count} saved files` : "Saved file";
  if (kind === "audio") return "Voice memo";
  if (kind === "video") return "Saved video";
  return "Untitled note";
}

export function toggleWhyChip(current: string, chip: string): string {
  const re = new RegExp(`(^|[,\\s]+)${chip}(?=$|[,\\s.!?;:])`, "i");
  if (re.test(current)) {
    return current
      .replace(new RegExp(`^\\s*${chip}\\s*(?:[,;:]\\s*|[.!?]\\s+)?`, "i"), "")
      .replace(new RegExp(`\\s*,?\\s*${chip}(?=$|[,\\s.!?;:])`, "i"), "")
      .replace(/([.!?]),\s*/g, "$1 ")
      .replace(/^[,\s]+|[,\s]+$/g, "")
      .trim();
  }
  const clean = current.trim();
  if (!clean) return chip;
  const sep = /[.!?]$/.test(clean) ? " " : ", ";
  return `${clean}${sep}${chip}`;
}

export function hasWhyChip(current: string, chip: string): boolean {
  return new RegExp(`(^|[,\\s]+)${chip}(?=$|[,\\s.!?;:])`, "i").test(current);
}

const SPARK_STOP_WORDS = new Set([
  "from",
  "with",
  "that",
  "this",
  "into",
  "over",
  "behind",
  "their",
  "your",
  "when",
  "more",
  "than",
  "check",
  "test",
  "make",
  "just",
  "keep",
  "note",
  "very",
  "also",
  "have",
  "what",
  "will",
  "about",
  "after",
  "under",
  "across",
  "single",
  "saved",
  "using",
]);

export function generateSparks(items: SavedItem[], limit = 6): string[] {
  const freq = new Map<string, number>();
  for (const it of items) {
    const words = `${it.title} ${it.why ?? ""}`
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter(
        (w) => w.length >= 4 && !SPARK_STOP_WORDS.has(w) && !/^\d+$/.test(w),
      );
    const seen = new Set(words);
    for (const w of seen) {
      freq.set(w, (freq.get(w) ?? 0) + 1);
    }
  }
  return [...freq.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)
    .slice(0, limit)
    .map(([w]) => w);
}

export function buildAgentCopy(
  item: SavedItem,
  collectionName: string,
): string {
  const lenses = (item.lenses ?? [])
    .map((lens) => `- ${lens.label}: ${lens.body}`)
    .join("\n");
  const attachmentNames = (item.attachments ?? [])
    .map((att) => att.name)
    .join(", ");
  const transcriptText = item.transcript?.text.trim()
    ? item.transcript.text
    : item.voiceMemo?.note?.trim()
      ? item.voiceMemo.note
      : undefined;
  return [
    `ref_id: ${item.id}`,
    `kind: ${item.kind}`,
    `collection: ${collectionName}`,
    `title: ${item.title}`,
    item.url ? `url: ${item.url}` : null,
    item.why ? `why_saved: ${item.why}` : null,
    item.voiceMemo ? `duration_sec: ${item.voiceMemo.durationSec}` : null,
    transcriptText ? `transcript: ${transcriptText}` : null,
    item.note ? `note: ${item.note}` : null,
    lenses ? `lenses:\n${lenses}` : null,
    attachmentNames ? `attachments: ${attachmentNames}` : null,
  ]
    .filter(Boolean)
    .join("\n");
}

export function searchItemsLocal(
  items: SavedItem[],
  collectionMap: Record<string, Collection | undefined>,
  query: string,
  kind: ItemKind | "all" = "all",
): SearchMatch[] {
  const q = query.trim().toLowerCase();
  return items
    .filter((it) => kind === "all" || it.kind === kind)
    .map((it) => {
      if (!q) return { item: it, evidence: [] };
      const evidence: string[] = [];
      let snippet: string | undefined;
      if (it.title.toLowerCase().includes(q)) evidence.push("Title");
      if (
        it.domain?.toLowerCase().includes(q) ||
        it.url?.toLowerCase().includes(q) ||
        it.originalUrl?.toLowerCase().includes(q)
      ) {
        evidence.push("Link");
      }
      if (it.note.toLowerCase().includes(q)) {
        evidence.push("Note");
        snippet = it.note;
      }
      if (it.why?.toLowerCase().includes(q)) {
        evidence.push("Why");
        if (!snippet) snippet = it.why;
      }
      const lensHit = it.lenses?.find(
        (l) =>
          l.body.toLowerCase().includes(q) || l.label.toLowerCase().includes(q),
      );
      if (lensHit) {
        evidence.push(lensHit.kind === "evidence" ? "Quote" : "Lens");
        if (!snippet) snippet = `${lensHit.label}: ${lensHit.body}`;
      }
      if (collectionMap[it.collectionId]?.name.toLowerCase().includes(q)) {
        evidence.push("Collection");
      }
      if (it.kind.toLowerCase().includes(q)) evidence.push("Type");
      return { item: it, evidence, snippet };
    })
    .filter((m) => !q || m.evidence.length > 0);
}
