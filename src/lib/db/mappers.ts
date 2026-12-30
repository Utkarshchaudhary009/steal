import { formatRelativeTime, getDomain } from "../items.ts";
import type {
  Attachment,
  Collection,
  ExtractedContent,
  FolderColorId,
  ItemKind,
  LensItem,
  ReferenceStatus,
  SavedItem,
  Transcript,
  UserPreferences,
  VoiceMemo,
  WinkfoldPack,
} from "../types.ts";

export type CollectionRow = {
  id: string;
  user_id: string;
  name: string;
  color_id: string;
  custom_hex: string | null;
  icon: string;
  is_system: boolean;
  system_key: string | null;
  sort_order: number;
};

export type ReferenceAssetRow = {
  id: string;
  reference_id: string;
  kind:
    | "original"
    | "preview_image"
    | "screenshot"
    | "audio_derived"
    | "attachment";
  bucket: string;
  storage_path: string;
  mime_type: string;
  size_bytes: number;
  display_name?: string | null;
  duration_sec?: number | null;
};

export type TranscriptRow = {
  reference_id: string;
  text: string;
  provider?: string;
  model?: string;
};

export type ExtractedContentRow = {
  reference_id: string;
  extractor: string;
  markdown: string | null;
  ocr_text: string | null;
  image_description: string | null;
  image_tags: string[] | null;
  extracted_at: string;
};

export type ReferenceLensRow = {
  reference_id: string;
  brief: string;
  steal_masterclass: unknown;
  receipts: unknown;
  angles: unknown;
  catch_items: unknown;
};

export type ReferenceRow = {
  id: string;
  user_id: string;
  collection_id: string | null;
  source_type: ItemKind;
  source_url: string | null;
  original_url?: string | null;
  canonical_url: string | null;
  title: string | null;
  description: string | null;
  site_name: string | null;
  preview_image_url: string | null;
  user_note: string | null;
  why?: string | null;
  source_quote?: string | null;
  original_source_quote?: string | null;
  status: ReferenceStatus;
  last_error: string | null;
  created_at: string;
  updated_at: string;
};

export type PreferencesRow = {
  sound_enabled: boolean;
  avatar_pack: string;
};

function stringifyLensPayload(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) {
    return value
      .map((entry) =>
        typeof entry === "string"
          ? entry.trim()
          : entry && typeof entry === "object"
            ? String((entry as Record<string, unknown>).text ?? "")
            : "",
      )
      .filter(Boolean)
      .join(" ");
  }
  return "";
}

export function mapCollectionRow(row: CollectionRow): Collection {
  return {
    id: row.id,
    name: row.name,
    colorId: (row.color_id as FolderColorId) || "stone",
    customHex: row.custom_hex ?? undefined,
    icon: row.icon || "Inbox",
    isSystem: row.is_system || undefined,
    systemKey: row.system_key === "unsorted" ? "unsorted" : undefined,
    sortOrder: row.sort_order,
  };
}

export function mapStatusToUi(status: ReferenceStatus): SavedItem["status"] {
  if (status === "failed") return "failed";
  if (status === "pending" || status === "processing") return "queued";
  return "ready";
}

export function mapExtractedContentRow(
  row?: ExtractedContentRow | null,
): ExtractedContent | undefined {
  if (!row) return undefined;
  const imageTags = Array.isArray(row.image_tags)
    ? [
        ...new Set(
          row.image_tags
            .filter((tag): tag is string => typeof tag === "string")
            .map((tag) => tag.trim())
            .filter(Boolean),
        ),
      ]
    : [];
  return {
    extractor: row.extractor ?? "",
    markdown: row.markdown ?? "",
    ocrText: row.ocr_text ?? "",
    imageDescription: row.image_description ?? "",
    imageTags,
    extractedAt: row.extracted_at ?? "",
  };
}

export function mapReferenceRow(
  row: ReferenceRow,
  options: {
    unsortedCollectionId: string;
    assets?: ReferenceAssetRow[];
    signedUrls?: Record<string, string>;
    transcript?: TranscriptRow | null;
    lenses?: ReferenceLensRow | null;
    extractedContent?: ExtractedContentRow | null;
  },
): SavedItem {
  const {
    unsortedCollectionId,
    assets = [],
    signedUrls = {},
    transcript,
    lenses,
    extractedContent,
  } = options;

  const transcriptText = transcript?.text?.trim() ? transcript.text : undefined;
  const mappedTranscript: Transcript | undefined = transcriptText
    ? {
        text: transcriptText,
        ...(transcript?.provider?.trim()
          ? { provider: transcript.provider.trim() }
          : {}),
        ...(transcript?.model?.trim()
          ? { model: transcript.model.trim() }
          : {}),
      }
    : undefined;

  const attachments: Attachment[] = [];
  let voiceMemo: VoiceMemo | undefined;

  for (const asset of assets) {
    const signedUrl = signedUrls[asset.id];
    const isAudio =
      asset.kind === "audio_derived" || asset.mime_type.startsWith("audio/");
    if (isAudio) {
      voiceMemo = {
        durationSec: asset.duration_sec ?? 0,
        audioUrl: signedUrl,
        transcriptStatus: transcriptText
          ? "ready"
          : row.status === "failed"
            ? "unavailable"
            : "pending",
        note: transcriptText,
        assetId: asset.id,
      };
      continue;
    }

    const isImg =
      asset.kind === "preview_image" ||
      asset.kind === "screenshot" ||
      asset.mime_type.startsWith("image/");
    attachments.push({
      id: asset.id,
      name:
        asset.display_name ||
        asset.storage_path.split("/").pop() ||
        "attachment",
      size: Number(asset.size_bytes) || 0,
      mime: asset.mime_type,
      kind: isImg ? "image" : "file",
      previewUrl: isImg ? signedUrl : undefined,
      bucket: asset.bucket,
      storagePath: asset.storage_path,
    });
  }

  if (row.source_type === "audio" && !voiceMemo) {
    voiceMemo = {
      durationSec: 0,
      transcriptStatus: transcriptText
        ? "ready"
        : row.status === "failed"
          ? "unavailable"
          : "pending",
      note: transcriptText,
    };
  }

  const mappedLenses: LensItem[] = [];
  if (row.source_quote?.trim()) {
    mappedLenses.push({
      key: "receipts",
      label: "Receipts",
      dot: "bg-emerald-500",
      kind: "evidence",
      body: row.source_quote,
      originalBody: row.original_source_quote?.trim() || row.source_quote,
    });
  } else if (lenses) {
    const receiptText = stringifyLensPayload(lenses.receipts);
    if (receiptText) {
      mappedLenses.push({
        key: "receipts",
        label: "Receipts",
        dot: "bg-emerald-500",
        kind: "evidence",
        body: receiptText,
        originalBody: receiptText,
      });
    }
  }

  if (lenses) {
    const brief = stringifyLensPayload(lenses.brief);
    const masterclass = stringifyLensPayload(lenses.steal_masterclass);
    const angles = stringifyLensPayload(lenses.angles);
    const catchText = stringifyLensPayload(lenses.catch_items);
    if (brief) {
      mappedLenses.push({
        key: "brief",
        label: "The Brief",
        dot: "bg-sky-500",
        kind: "ai",
        body: brief,
        originalBody: brief,
      });
    }
    if (masterclass) {
      mappedLenses.push({
        key: "masterclass",
        label: "Steal Masterclass",
        dot: "bg-amber-500",
        kind: "ai",
        body: masterclass,
        originalBody: masterclass,
      });
    }
    if (angles) {
      mappedLenses.push({
        key: "angles",
        label: "Angles",
        dot: "bg-violet-500",
        kind: "ai",
        body: angles,
        originalBody: angles,
      });
    }
    if (catchText) {
      mappedLenses.push({
        key: "catch",
        label: "The Catch",
        dot: "bg-rose-500",
        kind: "ai",
        body: catchText,
        originalBody: catchText,
      });
    }
  }

  const activeUrl = row.source_url ?? row.canonical_url ?? undefined;
  const origUrl = row.original_url ?? row.source_url ?? undefined;

  const mappedExtracted = mapExtractedContentRow(extractedContent);

  return {
    id: row.id,
    kind: row.source_type,
    collectionId: row.collection_id ?? unsortedCollectionId,
    title: row.title || (activeUrl ? getDomain(activeUrl) : "Untitled"),
    note: row.user_note ?? "",
    why: row.why ?? undefined,
    url: activeUrl,
    originalUrl: origUrl,
    domain:
      row.site_name ||
      (activeUrl && /^https?:\/\//i.test(activeUrl)
        ? getDomain(activeUrl)
        : undefined),
    createdAt: formatRelativeTime(row.created_at),
    createdAtIso: row.created_at,
    status: mapStatusToUi(row.status),
    rawStatus: row.status,
    lastError: row.last_error,
    voiceMemo,
    attachments: attachments.length > 0 ? attachments : undefined,
    extractedContent: mappedExtracted,
    transcript: mappedTranscript,
    lenses: mappedLenses.length > 0 ? mappedLenses : undefined,
  };
}

export function mapPreferencesRow(
  row?: PreferencesRow | null,
): UserPreferences {
  const validPack = new Set<WinkfoldPack>([
    "blots",
    "bauhaus",
    "blocks",
    "stamps",
    "doodles",
  ]);
  const pack =
    row && validPack.has(row.avatar_pack as WinkfoldPack)
      ? (row.avatar_pack as WinkfoldPack)
      : "blots";
  return {
    soundEnabled: Boolean(row?.sound_enabled),
    avatarPack: pack,
  };
}
