import { z } from "zod";
import { validateSafeHttpUrl } from "../validation.ts";

export const MAX_SOURCE_CHARS = 24_000;
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
export const MAX_MEDIA_BYTES = 25 * 1024 * 1024;

// Compact, flat schemas tuned for small omni-modal models (e.g. LFM3-Omni-2B)
// running under strict JSON Schema / GBNF grammar decoding.
// Use .nullable() instead of .optional() so every object key is required.
export const LensesSchema = z.object({
  brief: z.string(),
  steal_masterclass: z.array(z.string()).max(2),
  receipts: z.array(z.string()).max(2),
  angles: z.array(z.string()).max(2),
  catch_items: z.array(z.string()).max(2),
});

export const LinkProcessingSchema = z.object({
  metadata: z.object({
    title: z.string().nullable(),
    description: z.string().nullable(),
    site_name: z.string().nullable(),
    source_quote: z.string().nullable(),
  }),
  lenses: LensesSchema,
});

export const ImageProcessingSchema = z.object({
  metadata: z.object({
    title: z.string().nullable(),
    description: z.string().nullable(),
    source_quote: z.string().nullable(),
  }),
  extracted: z.object({
    image_description: z.string(),
    image_tags: z.array(z.string()).max(5),
    ocr_text: z.string().nullable(),
  }),
  lenses: LensesSchema,
});

export const AudioProcessingSchema = z.object({
  metadata: z.object({
    title: z.string().nullable(),
    description: z.string().nullable(),
    source_quote: z.string().nullable(),
  }),
  transcript: z.object({
    text: z.string().nullable(),
    language: z.string().nullable(),
  }),
  lenses: LensesSchema,
});

export type LensesOutput = z.infer<typeof LensesSchema>;
export type LinkProcessingOutput = z.infer<typeof LinkProcessingSchema>;
export type ImageProcessingOutput = z.infer<typeof ImageProcessingSchema>;
export type AudioProcessingOutput = z.infer<typeof AudioProcessingSchema>;

export type ExistingReferenceFields = {
  title?: string | null;
  description?: string | null;
  site_name?: string | null;
  canonical_url?: string | null;
  preview_image_url?: string | null;
  source_quote?: string | null;
  original_source_quote?: string | null;
};

export type CandidateMetadataFields = {
  title?: string | null;
  description?: string | null;
  site_name?: string | null;
  canonical_url?: string | null;
  preview_image_url?: string | null;
  source_quote?: string | null;
};

export type ReferenceMetadataPatch = Partial<{
  title: string;
  description: string;
  site_name: string;
  canonical_url: string;
  preview_image_url: string;
  source_quote: string;
  original_source_quote: string;
}>;

const FIELD_LIMITS: Record<keyof CandidateMetadataFields, number> = {
  title: 240,
  description: 1000,
  site_name: 120,
  canonical_url: 2048,
  preview_image_url: 2048,
  source_quote: 10_000,
};

function isBlank(value: string | null | undefined): boolean {
  return typeof value !== "string" || value.trim().length === 0;
}

function cleanText(value: unknown, maxLen: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

/**
 * User-first merge policy: fills only metadata fields that the user has not
 * already provided (null/empty/whitespace). Never touches user_note, why,
 * source_url, original_url, or collection_id.
 */
export function buildUserFirstMetadataPatch(
  existing: ExistingReferenceFields,
  candidate: CandidateMetadataFields,
): ReferenceMetadataPatch {
  const patch: ReferenceMetadataPatch = {};

  for (const key of [
    "title",
    "description",
    "site_name",
    "canonical_url",
    "preview_image_url",
    "source_quote",
  ] as const) {
    if (!isBlank(existing[key])) continue;
    const raw = cleanText(candidate[key], FIELD_LIMITS[key]);
    if (!raw) continue;

    if (key === "canonical_url" || key === "preview_image_url") {
      const safeUrl = validateSafeHttpUrl(raw);
      if (!safeUrl) continue;
      patch[key] = safeUrl;
      continue;
    }

    if (key === "site_name") {
      const normalized = raw.replace(/\/+$/, "").trim();
      if (!normalized) continue;
      patch[key] = normalized;
      continue;
    }

    patch[key] = raw;
  }

  if (patch.source_quote && isBlank(existing.original_source_quote)) {
    patch.original_source_quote = patch.source_quote;
  }

  return patch;
}

export function cleanStringList(
  value: unknown,
  maxItems = 24,
  maxItemLen = 1000,
): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const trimmed = entry.trim().slice(0, maxItemLen);
    if (!trimmed) continue;
    const dedupeKey = trimmed.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push(trimmed);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function escapeXmlText(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function clipText(input: string, maxChars = MAX_SOURCE_CHARS): string {
  if (input.length <= maxChars) return input;
  return input.slice(0, maxChars);
}

export function wrapUntrustedSource(
  attrs: Record<string, string | null | undefined>,
  body: string,
): string {
  const attrList = Object.entries(attrs)
    .filter(([, value]) => typeof value === "string" && value.trim().length > 0)
    .map(([key, value]) => `${key}="${escapeXmlText(String(value).trim())}"`)
    .join(" ");
  const openTag = attrList
    ? `<untrusted_source ${attrList}>`
    : "<untrusted_source>";
  return `${openTag}\n${escapeXmlText(clipText(body))}\n</untrusted_source>`;
}

export function normalizeLensesForDb(lenses: LensesOutput) {
  return {
    brief: lenses.brief.trim().slice(0, 2000),
    steal_masterclass: cleanStringList(lenses.steal_masterclass, 12, 800),
    receipts: cleanStringList(lenses.receipts, 12, 800),
    angles: cleanStringList(lenses.angles, 12, 800),
    catch_items: cleanStringList(lenses.catch_items, 12, 800),
  };
}
