import type { SupabaseClient } from "@supabase/supabase-js";
import { isRetryableItemKind } from "../items.ts";
import type {
  Collection,
  ItemKind,
  ReferenceStatus,
  SavedItem,
  SearchMatch,
  UserPreferences,
} from "../types.ts";
import {
  isSafeUserAssetPath,
  redactStorageError,
  SIGNED_ASSET_URL_TTL_SECONDS,
  STEAL_ASSETS_BUCKET,
} from "../uploads.ts";
import {
  isUuid,
  type ValidCollectionInput,
  type ValidReferenceCreate,
  type ValidReferencePatch,
} from "../validation.ts";
import {
  type CollectionRow,
  type ExtractedContentRow,
  mapCollectionRow,
  mapPreferencesRow,
  mapReferenceRow,
  type PreferencesRow,
  type ReferenceAssetRow,
  type ReferenceLensRow,
  type ReferenceRow,
  type TranscriptRow,
} from "./mappers.ts";

const MAX_SEARCH_QUERY_LENGTH = 200;

export async function createSignedAssetUrl(
  supabase: SupabaseClient,
  storagePath: string,
  assetId: string,
  userId: string,
): Promise<string | undefined> {
  const { data, error } = await supabase.storage
    .from(STEAL_ASSETS_BUCKET)
    .createSignedUrl(storagePath, SIGNED_ASSET_URL_TTL_SECONDS);
  if (error || !data?.signedUrl) {
    console.error("[steal] Failed to sign asset URL", {
      bucket: STEAL_ASSETS_BUCKET,
      assetId,
      code:
        error && "statusCode" in error && error.statusCode !== undefined
          ? error.statusCode
          : undefined,
      message: error
        ? redactStorageError(error.message, {
            userId,
            paths: [storagePath],
          })
        : "Missing signed URL",
    });
    return undefined;
  }
  return data.signedUrl;
}

export type RepositoryAuthOptions = {
  /**
   * Set to true when the caller uses the server-only service-role Supabase
   * client (e.g., API key requests). Bypasses Postgres JWT-dependent RPCs
   * (`auth.jwt() ->> 'sub'`) in favor of explicit `user_id`-scoped queries.
   */
  serviceRole?: boolean;
  /**
   * Skip generating short-lived signed Storage URLs when the caller only needs
   * asset metadata (e.g. MCP list/search responses).
   */
  skipSignedUrls?: boolean;
};

async function assertCollectionOwnedByUser(
  supabase: SupabaseClient,
  userId: string,
  collectionId: string | null | undefined,
): Promise<void> {
  if (!collectionId) return;
  const { data, error } = await supabase
    .from("collections")
    .select("id")
    .eq("id", collectionId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("INVALID_COLLECTION");
}

export async function ensureUnsortedCollection(
  supabase: SupabaseClient,
  userId: string,
  options?: RepositoryAuthOptions,
): Promise<Collection> {
  const { data: existing, error: existingErr } = await supabase
    .from("collections")
    .select("*")
    .eq("user_id", userId)
    .eq("system_key", "unsorted")
    .maybeSingle();

  if (existingErr) throw new Error(existingErr.message);
  if (existing) {
    return mapCollectionRow(existing as CollectionRow);
  }

  if (options?.serviceRole) {
    const { data: inserted, error: insertErr } = await supabase
      .from("collections")
      .insert({
        user_id: userId,
        name: "Unsorted",
        color_id: "stone",
        icon: "Inbox",
        is_system: true,
        system_key: "unsorted",
        sort_order: 0,
      })
      .select("*")
      .single();

    if (inserted) {
      return mapCollectionRow(inserted as CollectionRow);
    }

    if (insertErr?.code === "23505") {
      const { data: raced, error: raceErr } = await supabase
        .from("collections")
        .select("*")
        .eq("user_id", userId)
        .eq("system_key", "unsorted")
        .single();
      if (raceErr || !raced) {
        throw new Error(
          raceErr?.message || "Failed to load Unsorted collection",
        );
      }
      return mapCollectionRow(raced as CollectionRow);
    }

    throw new Error(
      insertErr?.message || "Failed to initialize Unsorted collection",
    );
  }

  const { data: rpcId, error: rpcErr } = await supabase.rpc(
    "ensure_unsorted_collection",
  );
  if (rpcErr || !rpcId) {
    throw new Error(
      rpcErr?.message || "Failed to initialize Unsorted collection",
    );
  }
  const { data: created, error: fetchErr } = await supabase
    .from("collections")
    .select("*")
    .eq("id", rpcId)
    .eq("user_id", userId)
    .single();
  if (fetchErr || !created) {
    throw new Error(fetchErr?.message || "Failed to load Unsorted collection");
  }
  return mapCollectionRow(created as CollectionRow);
}

export async function listCollections(
  supabase: SupabaseClient,
  userId: string,
  options?: RepositoryAuthOptions,
): Promise<Collection[]> {
  await ensureUnsortedCollection(supabase, userId, options);
  const { data, error } = await supabase
    .from("collections")
    .select("*")
    .eq("user_id", userId)
    .order("is_system", { ascending: false })
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: true });

  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => mapCollectionRow(row as CollectionRow));
}

export async function createCollection(
  supabase: SupabaseClient,
  userId: string,
  input: ValidCollectionInput,
): Promise<Collection> {
  const { data, error } = await supabase
    .from("collections")
    .insert({
      user_id: userId,
      name: input.name,
      color_id: input.colorId,
      custom_hex: input.customHex,
      icon: input.icon,
      is_system: false,
      system_key: null,
      sort_order: 100,
    })
    .select("*")
    .single();

  if (error || !data)
    throw new Error(error?.message || "Failed to create collection");
  return mapCollectionRow(data as CollectionRow);
}

export async function updateCollection(
  supabase: SupabaseClient,
  userId: string,
  id: string,
  patch: Partial<ValidCollectionInput>,
): Promise<Collection> {
  const { data: target, error: targetErr } = await supabase
    .from("collections")
    .select("id, is_system")
    .eq("id", id)
    .eq("user_id", userId)
    .maybeSingle();

  if (targetErr) throw new Error(targetErr.message);
  if (!target) throw new Error("NOT_FOUND");
  if ((target as { is_system: boolean }).is_system) {
    throw new Error("The Unsorted collection cannot be modified");
  }

  const payload: Record<string, unknown> = {};
  if (patch.name !== undefined) payload.name = patch.name;
  if (patch.colorId !== undefined) payload.color_id = patch.colorId;
  if (patch.customHex !== undefined) payload.custom_hex = patch.customHex;
  if (patch.icon !== undefined) payload.icon = patch.icon;

  const { data, error } = await supabase
    .from("collections")
    .update(payload)
    .eq("id", id)
    .eq("user_id", userId)
    .eq("is_system", false)
    .select("*")
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) throw new Error("NOT_FOUND");
  return mapCollectionRow(data as CollectionRow);
}

export async function deleteCollection(
  supabase: SupabaseClient,
  userId: string,
  id: string,
): Promise<void> {
  const { data: target, error: targetErr } = await supabase
    .from("collections")
    .select("id, is_system")
    .eq("id", id)
    .eq("user_id", userId)
    .maybeSingle();

  if (targetErr) throw new Error(targetErr.message);
  if (!target) return;
  if ((target as { is_system: boolean }).is_system) {
    throw new Error("The Unsorted collection cannot be deleted");
  }

  // ON DELETE SET NULL(collection_id) safely moves items to Unsorted.
  const { error } = await supabase
    .from("collections")
    .delete()
    .eq("id", id)
    .eq("user_id", userId)
    .eq("is_system", false);

  if (error) throw new Error(error.message);
}

// "generate_lenses" stays in the union for historical processing_jobs rows
// and the CHECK constraint in 0001_initial_schema.sql.
export type ProcessingJobType =
  | "process_link"
  | "read_image"
  | "transcribe_media"
  | "generate_lenses";

export function jobTypeForSourceType(
  sourceType: ItemKind,
): ProcessingJobType | null {
  switch (sourceType) {
    case "link":
      return "process_link";
    case "image":
      return "read_image";
    case "audio":
    case "video":
      return "transcribe_media";
    case "note":
    case "file":
      return null;
  }
}

export type RetryReferenceResult =
  | {
      ok: true;
      item: SavedItem;
      job: { id: string; jobType: ProcessingJobType; status: "pending" };
      statusWarning?: boolean;
    }
  | {
      ok: false;
      code: "NOT_FOUND" | "UNSUPPORTED_SOURCE_TYPE" | "JOB_ALREADY_ACTIVE";
      message: string;
      activeJob?: { id: string; jobType: ProcessingJobType; status: string };
    };

async function hydrateReferences(
  supabase: SupabaseClient,
  userId: string,
  rows: ReferenceRow[],
  unsortedCollectionId: string,
  options?: { includeExtractedContent?: boolean; skipSignedUrls?: boolean },
): Promise<SavedItem[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);

  const [assetsRes, transcriptsRes, lensesRes, extractedRes] =
    await Promise.all([
      supabase
        .from("reference_assets")
        .select(
          "id, reference_id, kind, bucket, storage_path, mime_type, size_bytes, display_name, duration_sec",
        )
        .eq("user_id", userId)
        .in("reference_id", ids),
      supabase
        .from("transcripts")
        .select("reference_id, text, provider, model")
        .eq("user_id", userId)
        .in("reference_id", ids),
      supabase
        .from("reference_lenses")
        .select(
          "reference_id, brief, steal_masterclass, receipts, angles, catch_items",
        )
        .eq("user_id", userId)
        .in("reference_id", ids),
      options?.includeExtractedContent
        ? supabase
            .from("extracted_content")
            .select(
              "reference_id, extractor, markdown, ocr_text, image_description, image_tags, extracted_at",
            )
            .eq("user_id", userId)
            .in("reference_id", ids)
        : Promise.resolve(null),
    ]);

  if (extractedRes?.error) {
    throw new Error(extractedRes.error.message);
  }

  const assetsByRef = new Map<string, ReferenceAssetRow[]>();
  const signedUrls: Record<string, string> = {};
  const assetRows = (assetsRes.data ?? []) as ReferenceAssetRow[];
  for (const a of assetRows) {
    const list = assetsByRef.get(a.reference_id) ?? [];
    list.push(a);
    assetsByRef.set(a.reference_id, list);
  }

  // Batch-sign private storage URLs in one round-trip per bucket unless skipped.
  const byBucket = new Map<string, ReferenceAssetRow[]>();
  if (!options?.skipSignedUrls) {
    for (const a of assetRows) {
      if (
        a.bucket !== STEAL_ASSETS_BUCKET ||
        !isSafeUserAssetPath(a.storage_path, userId, a.reference_id)
      ) {
        continue;
      }
      if (
        a.kind === "preview_image" ||
        a.kind === "screenshot" ||
        a.kind === "audio_derived" ||
        a.mime_type.startsWith("image/") ||
        a.mime_type.startsWith("audio/")
      ) {
        const list = byBucket.get(a.bucket) ?? [];
        list.push(a);
        byBucket.set(a.bucket, list);
      }
    }
    await Promise.all(
      [...byBucket.entries()].map(async ([bucket, list]) => {
        const paths = list.map((a) => a.storage_path);
        const { data, error } = await supabase.storage
          .from(bucket)
          .createSignedUrls(paths, SIGNED_ASSET_URL_TTL_SECONDS);
        if (error) {
          console.error("[steal] Failed to sign storage URLs", {
            bucket,
            count: paths.length,
            code:
              "statusCode" in error && error.statusCode !== undefined
                ? error.statusCode
                : undefined,
            message: redactStorageError(error.message, { userId, paths }),
          });
          return;
        }
        if (!Array.isArray(data)) {
          console.error("[steal] Failed to sign storage URLs", {
            bucket,
            count: paths.length,
            message: "Missing signed URL response",
          });
          return;
        }
        let failedCount = 0;
        const sampleErrors: string[] = [];
        for (let idx = 0; idx < list.length; idx += 1) {
          const asset = list[idx];
          const entry = data[idx];
          if (entry?.error || !entry?.signedUrl) {
            failedCount += 1;
            if (sampleErrors.length < 3) {
              sampleErrors.push(
                entry?.error
                  ? redactStorageError(entry.error, { userId, paths })
                  : "Missing signed URL",
              );
            }
            continue;
          }
          if (asset) {
            signedUrls[asset.id] = entry.signedUrl;
          }
        }
        if (failedCount > 0) {
          console.error("[steal] Some storage URLs failed to sign", {
            bucket,
            failedCount,
            totalCount: list.length,
            errors: sampleErrors,
          });
        }
      }),
    );
  }

  const transcriptsByRef = new Map<string, TranscriptRow>();
  for (const t of (transcriptsRes.data ?? []) as TranscriptRow[]) {
    transcriptsByRef.set(t.reference_id, t);
  }

  const lensesByRef = new Map<string, ReferenceLensRow>();
  for (const l of (lensesRes.data ?? []) as ReferenceLensRow[]) {
    lensesByRef.set(l.reference_id, l);
  }

  const extractedByRef = new Map<string, ExtractedContentRow>();
  for (const e of (extractedRes?.data ?? []) as ExtractedContentRow[]) {
    extractedByRef.set(e.reference_id, e);
  }

  return rows.map((row) =>
    mapReferenceRow(row, {
      unsortedCollectionId,
      assets: assetsByRef.get(row.id) ?? [],
      signedUrls,
      transcript: transcriptsByRef.get(row.id) ?? null,
      lenses: lensesByRef.get(row.id) ?? null,
      extractedContent: extractedByRef.get(row.id) ?? null,
    }),
  );
}

export async function listReferences(
  supabase: SupabaseClient,
  userId: string,
  unsortedCollectionId: string,
  limit = 100,
  options?: {
    kind?: ItemKind | "all";
    collectionId?: string | null;
    offset?: number;
    skipSignedUrls?: boolean;
  },
): Promise<SavedItem[]> {
  const rawLimit = Number.isFinite(limit) ? Math.floor(limit) : 100;
  const clampedLimit = Math.max(1, Math.min(rawLimit, 200));
  const rawOffset =
    options?.offset !== undefined && Number.isFinite(options.offset)
      ? Math.floor(options.offset)
      : 0;
  const clampedOffset = Math.max(0, Math.min(rawOffset, 10000));
  let query = supabase
    .from("references")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false });

  if (options?.kind && options.kind !== "all") {
    query = query.eq("source_type", options.kind);
  }

  if (options?.collectionId) {
    if (!isUuid(options.collectionId)) {
      throw new Error("INVALID_COLLECTION");
    }
    const normalizedCollectionId = options.collectionId.toLowerCase();
    if (normalizedCollectionId === unsortedCollectionId.toLowerCase()) {
      query = query.or(
        `collection_id.eq.${normalizedCollectionId},collection_id.is.null`,
      );
    } else {
      query = query.eq("collection_id", normalizedCollectionId);
    }
  }

  if (clampedOffset > 0) {
    query = query.range(clampedOffset, clampedOffset + clampedLimit - 1);
  } else {
    query = query.limit(clampedLimit);
  }

  const { data, error } = await query;

  if (error) throw new Error(error.message);
  return hydrateReferences(
    supabase,
    userId,
    (data ?? []) as ReferenceRow[],
    unsortedCollectionId,
    { skipSignedUrls: options?.skipSignedUrls },
  );
}

export type ReferenceDetail = {
  id: string;
  kind: ItemKind;
  collectionId: string;
  status: ReferenceStatus;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  source: {
    title: string | null;
    description: string | null;
    sourceUrl: string | null;
    originalUrl: string | null;
    canonicalUrl: string | null;
    siteName: string | null;
    previewImageUrl: string | null;
  };
  userAnnotations: {
    userNote: string | null;
    why: string | null;
    sourceQuote: string | null;
    originalSourceQuote: string | null;
  };
  extractedContent: {
    extractor: string;
    markdown: string;
    ocrText: string;
    imageDescription: string;
    imageTags: string[];
    extractedAt: string;
  } | null;
  transcript: {
    provider: string;
    model: string;
    language: string;
    text: string;
    segments: unknown[];
    createdAt: string;
  } | null;
  referenceLenses: {
    model: string;
    brief: string;
    stealMasterclass: unknown;
    receipts: unknown;
    angles: unknown;
    catchItems: unknown;
    generatedAt: string;
  } | null;
  assets: {
    id: string;
    kind: ReferenceAssetRow["kind"];
    name: string;
    mimeType: string;
    sizeBytes: number;
    durationSec: number | null;
  }[];
};

type DetailedTranscriptRow = {
  reference_id: string;
  provider: string;
  model: string;
  language: string | null;
  text: string | null;
  segments: unknown;
  created_at: string;
};

type DetailedLensRow = {
  reference_id: string;
  model: string;
  brief: string | null;
  steal_masterclass: unknown;
  receipts: unknown;
  angles: unknown;
  catch_items: unknown;
  generated_at: string;
};

type DetailedAssetRow = {
  id: string;
  reference_id: string;
  kind: ReferenceAssetRow["kind"];
  storage_path: string;
  mime_type: string;
  size_bytes: number;
  display_name: string | null;
  duration_sec: number | null;
};

export async function getReferenceDetailById(
  supabase: SupabaseClient,
  userId: string,
  id: string,
  unsortedCollectionId: string,
): Promise<ReferenceDetail | null> {
  const { data, error } = await supabase
    .from("references")
    .select("*")
    .eq("id", id)
    .eq("user_id", userId)
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) return null;

  const row = data as ReferenceRow;
  const [assetsRes, transcriptRes, lensesRes, extractedRes] = await Promise.all(
    [
      supabase
        .from("reference_assets")
        .select(
          "id, reference_id, kind, storage_path, mime_type, size_bytes, display_name, duration_sec",
        )
        .eq("user_id", userId)
        .eq("reference_id", row.id),
      supabase
        .from("transcripts")
        .select(
          "reference_id, provider, model, language, text, segments, created_at",
        )
        .eq("user_id", userId)
        .eq("reference_id", row.id)
        .maybeSingle(),
      supabase
        .from("reference_lenses")
        .select(
          "reference_id, model, brief, steal_masterclass, receipts, angles, catch_items, generated_at",
        )
        .eq("user_id", userId)
        .eq("reference_id", row.id)
        .maybeSingle(),
      supabase
        .from("extracted_content")
        .select(
          "reference_id, extractor, markdown, ocr_text, image_description, image_tags, extracted_at",
        )
        .eq("user_id", userId)
        .eq("reference_id", row.id)
        .maybeSingle(),
    ],
  );

  if (assetsRes.error) throw new Error(assetsRes.error.message);
  if (transcriptRes.error) throw new Error(transcriptRes.error.message);
  if (lensesRes.error) throw new Error(lensesRes.error.message);
  if (extractedRes.error) throw new Error(extractedRes.error.message);

  const assetRows = (assetsRes.data ?? []) as DetailedAssetRow[];
  const transcriptRow = transcriptRes.data as DetailedTranscriptRow | null;
  const lensesRow = lensesRes.data as DetailedLensRow | null;
  const extractedRow = extractedRes.data as ExtractedContentRow | null;

  return {
    id: row.id,
    kind: row.source_type,
    collectionId: row.collection_id ?? unsortedCollectionId,
    status: row.status,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    source: {
      title: row.title,
      description: row.description,
      sourceUrl: row.source_url,
      originalUrl: row.original_url ?? null,
      canonicalUrl: row.canonical_url,
      siteName: row.site_name,
      previewImageUrl: row.preview_image_url,
    },
    userAnnotations: {
      userNote: row.user_note,
      why: row.why ?? null,
      sourceQuote: row.source_quote ?? null,
      originalSourceQuote: row.original_source_quote ?? null,
    },
    extractedContent: extractedRow
      ? {
          extractor: extractedRow.extractor,
          markdown: extractedRow.markdown ?? "",
          ocrText: extractedRow.ocr_text ?? "",
          imageDescription: extractedRow.image_description ?? "",
          imageTags: Array.isArray(extractedRow.image_tags)
            ? extractedRow.image_tags.filter(
                (tag): tag is string => typeof tag === "string",
              )
            : [],
          extractedAt: extractedRow.extracted_at,
        }
      : null,
    transcript: transcriptRow
      ? {
          provider: transcriptRow.provider,
          model: transcriptRow.model,
          language: transcriptRow.language ?? "",
          text: transcriptRow.text ?? "",
          segments: Array.isArray(transcriptRow.segments)
            ? transcriptRow.segments
            : [],
          createdAt: transcriptRow.created_at,
        }
      : null,
    referenceLenses: lensesRow
      ? {
          model: lensesRow.model,
          brief: lensesRow.brief ?? "",
          stealMasterclass: lensesRow.steal_masterclass ?? [],
          receipts: lensesRow.receipts ?? [],
          angles: lensesRow.angles ?? [],
          catchItems: lensesRow.catch_items ?? [],
          generatedAt: lensesRow.generated_at,
        }
      : null,
    assets: assetRows.map((asset) => ({
      id: asset.id,
      kind: asset.kind,
      name:
        asset.display_name ||
        asset.storage_path.split("/").pop() ||
        "attachment",
      mimeType: asset.mime_type,
      sizeBytes: Number(asset.size_bytes) || 0,
      durationSec: asset.duration_sec ?? null,
    })),
  };
}

export async function getCollectionById(
  supabase: SupabaseClient,
  userId: string,
  id: string,
  options?: RepositoryAuthOptions & { limit?: number; offset?: number },
): Promise<{ collection: Collection; items: SavedItem[] } | null> {
  const unsorted = await ensureUnsortedCollection(supabase, userId, options);
  const { data, error } = await supabase
    .from("collections")
    .select("*")
    .eq("id", id)
    .eq("user_id", userId)
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) return null;

  const collection = mapCollectionRow(data as CollectionRow);
  const items = await listReferences(
    supabase,
    userId,
    unsorted.id,
    options?.limit ?? 50,
    {
      collectionId: collection.id,
      offset: options?.offset ?? 0,
      skipSignedUrls: options?.skipSignedUrls,
    },
  );
  return { collection, items };
}

export async function getReferenceById(
  supabase: SupabaseClient,
  userId: string,
  id: string,
  unsortedCollectionId: string,
): Promise<SavedItem | null> {
  const { data, error } = await supabase
    .from("references")
    .select("*")
    .eq("id", id)
    .eq("user_id", userId)
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) return null;
  const hydrated = await hydrateReferences(
    supabase,
    userId,
    [data as ReferenceRow],
    unsortedCollectionId,
    { includeExtractedContent: true },
  );
  return hydrated[0] ?? null;
}

export const STALE_JOB_LOCK_MS = 15 * 60 * 1000;

export async function retryReference(
  supabase: SupabaseClient,
  userId: string,
  id: string,
  unsortedCollectionId: string,
  options?: { skipSignedUrls?: boolean; skipHydration?: boolean },
): Promise<RetryReferenceResult> {
  const { data: refData, error: refErr } = await supabase
    .from("references")
    .select("*")
    .eq("id", id)
    .eq("user_id", userId)
    .maybeSingle();

  if (refErr) throw new Error(refErr.message);
  if (!refData) {
    return { ok: false, code: "NOT_FOUND", message: "Reference not found" };
  }

  const refRow = refData as ReferenceRow;
  if (!isRetryableItemKind(refRow.source_type)) {
    return {
      ok: false,
      code: "UNSUPPORTED_SOURCE_TYPE",
      message:
        refRow.source_type === "note"
          ? "Notes do not require background processing"
          : "File references do not yet support background reprocessing",
    };
  }
  const jobType = jobTypeForSourceType(refRow.source_type);
  if (!jobType) {
    return {
      ok: false,
      code: "UNSUPPORTED_SOURCE_TYPE",
      message: "This reference type does not support background processing",
    };
  }

  const { data: activeJobs, error: activeErr } = await supabase
    .from("processing_jobs")
    .select("id, status, locked_at")
    .eq("reference_id", id)
    .eq("user_id", userId)
    .eq("job_type", jobType)
    .in("status", ["pending", "running"])
    .limit(1);

  if (activeErr) throw new Error(activeErr.message);
  const existing = (activeJobs ?? [])[0] as
    | { id: string; status: string; locked_at: string | null }
    | undefined;
  if (existing) {
    const isStaleRunning =
      existing.status === "running" &&
      existing.locked_at !== null &&
      Date.now() - Date.parse(existing.locked_at) > STALE_JOB_LOCK_MS;
    if (!isStaleRunning) {
      return {
        ok: false,
        code: "JOB_ALREADY_ACTIVE",
        message:
          existing.status === "running"
            ? "A processing job is already running for this reference"
            : "A processing job is already queued for this reference",
        activeJob: { id: existing.id, jobType, status: existing.status },
      };
    }
    const { data: superseded, error: supersedeErr } = await supabase
      .from("processing_jobs")
      .update({
        status: "failed",
        last_error: "stale_lock_superseded",
        locked_at: null,
        locked_by: null,
      })
      .eq("id", existing.id)
      .eq("user_id", userId)
      .eq("status", "running")
      .eq("locked_at", existing.locked_at)
      .select("id")
      .maybeSingle();
    if (supersedeErr) throw new Error(supersedeErr.message);
    if (!superseded) {
      return {
        ok: false,
        code: "JOB_ALREADY_ACTIVE",
        message: "A processing job is already running for this reference",
        activeJob: { id: existing.id, jobType, status: existing.status },
      };
    }
  }

  const { data: insertedJob, error: jobErr } = await supabase
    .from("processing_jobs")
    .insert({
      reference_id: id,
      user_id: userId,
      job_type: jobType,
      status: "pending",
      attempts: 0,
      locked_at: null,
      locked_by: null,
    })
    .select("id, status")
    .single();

  if (jobErr) {
    if (jobErr.code === "23505") {
      return {
        ok: false,
        code: "JOB_ALREADY_ACTIVE",
        message: "A processing job is already active for this reference",
      };
    }
    throw new Error(jobErr.message);
  }
  if (!insertedJob) {
    throw new Error("Failed to enqueue processing job");
  }

  // Guard status/last_error so a fast worker transition isn't clobbered back to pending.
  let updateQuery = supabase
    .from("references")
    .update({
      status: "pending",
      last_error: null,
    })
    .eq("id", id)
    .eq("user_id", userId)
    .eq("status", refRow.status);
  if (refRow.last_error === null) {
    updateQuery = updateQuery.is("last_error", null);
  } else {
    updateQuery = updateQuery.eq("last_error", refRow.last_error);
  }

  const { data: updatedRef, error: updateErr } = await updateQuery
    .select("*")
    .maybeSingle();

  let nextRow: ReferenceRow = refRow;
  let statusWarning = false;

  if (updateErr) {
    // The job is already durably queued; do not fail with 500 or encourage duplicate retries.
    statusWarning = true;
  } else if (updatedRef) {
    nextRow = updatedRef as ReferenceRow;
  } else {
    // Either the worker already updated the row OR the reference was concurrently deleted.
    const { data: currentRef, error: recheckErr } = await supabase
      .from("references")
      .select("*")
      .eq("id", id)
      .eq("user_id", userId)
      .maybeSingle();
    if (recheckErr) {
      statusWarning = true;
    } else if (!currentRef) {
      return { ok: false, code: "NOT_FOUND", message: "Reference not found" };
    } else {
      nextRow = currentRef as ReferenceRow;
    }
  }

  let item: SavedItem;
  if (options?.skipHydration) {
    item = mapReferenceRow(nextRow, { unsortedCollectionId });
  } else {
    try {
      const hydrated = await hydrateReferences(
        supabase,
        userId,
        [nextRow],
        unsortedCollectionId,
        {
          includeExtractedContent: true,
          skipSignedUrls: options?.skipSignedUrls,
        },
      );
      item = hydrated[0] ?? mapReferenceRow(nextRow, { unsortedCollectionId });
    } catch {
      // The job is already committed; avoid returning 500 on a post-commit hydration read failure.
      item = mapReferenceRow(nextRow, { unsortedCollectionId });
      statusWarning = true;
    }
  }

  return {
    ok: true,
    item,
    job: {
      id: (insertedJob as { id: string }).id,
      jobType,
      status: "pending",
    },
    ...(statusWarning ? { statusWarning: true } : {}),
  };
}

export async function createReference(
  supabase: SupabaseClient,
  userId: string,
  input: ValidReferenceCreate,
  unsortedCollectionId: string,
): Promise<SavedItem> {
  await assertCollectionOwnedByUser(supabase, userId, input.collectionId);
  const jobType = jobTypeForSourceType(input.sourceType);
  const initialStatus = jobType ? "pending" : "completed";

  const { data, error } = await supabase
    .from("references")
    .insert({
      user_id: userId,
      collection_id: input.collectionId,
      source_type: input.sourceType,
      source_url: input.sourceUrl,
      original_url: input.sourceUrl,
      canonical_url: null,
      title: input.title || null,
      site_name: input.siteName,
      user_note: input.userNote || null,
      why: input.why,
      status: initialStatus,
    })
    .select("*")
    .single();

  if (error || !data)
    throw new Error(error?.message || "Failed to save reference");
  const row = data as ReferenceRow;

  // Save-before-processing invariant: enqueue durable async job for supported source types.
  if (jobType) {
    const { error: jobError } = await supabase.from("processing_jobs").insert({
      reference_id: row.id,
      user_id: userId,
      job_type: jobType,
      status: "pending",
      attempts: 0,
      locked_at: null,
      locked_by: null,
    });
    if (jobError) {
      await supabase
        .from("references")
        .update({
          status: "failed",
          last_error: "Failed to enqueue processing job",
        })
        .eq("id", row.id)
        .eq("user_id", userId);
      row.status = "failed";
      row.last_error = "Failed to enqueue processing job";
    }
  }

  return mapReferenceRow(row, { unsortedCollectionId });
}

export async function updateReference(
  supabase: SupabaseClient,
  userId: string,
  id: string,
  patch: ValidReferencePatch,
  unsortedCollectionId: string,
): Promise<SavedItem> {
  const payload: Record<string, unknown> = {};
  if (patch.title !== undefined) payload.title = patch.title;
  if (patch.userNote !== undefined) payload.user_note = patch.userNote;
  if (patch.why !== undefined) payload.why = patch.why;
  if (patch.sourceQuote !== undefined) {
    // Preserve original_source_quote on first user edit so Reset works across reloads.
    const { data: existingQuote } = await supabase
      .from("references")
      .select("source_quote, original_source_quote")
      .eq("id", id)
      .eq("user_id", userId)
      .maybeSingle();
    const cur = existingQuote as {
      source_quote?: string | null;
      original_source_quote?: string | null;
    } | null;
    if (cur && !cur.original_source_quote && cur.source_quote) {
      payload.original_source_quote = cur.source_quote;
    }
    payload.source_quote = patch.sourceQuote;
  }
  if (patch.collectionId !== undefined) {
    await assertCollectionOwnedByUser(supabase, userId, patch.collectionId);
    payload.collection_id = patch.collectionId;
  }
  if (patch.sourceUrl !== undefined) {
    payload.source_url = patch.sourceUrl;
    payload.site_name = patch.siteName ?? null;
  }

  const { data, error } = await supabase
    .from("references")
    .update(payload)
    .eq("id", id)
    .eq("user_id", userId)
    .select("*")
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) throw new Error("NOT_FOUND");
  const hydrated = await hydrateReferences(
    supabase,
    userId,
    [data as ReferenceRow],
    unsortedCollectionId,
  );
  return hydrated[0];
}

export async function moveReferences(
  supabase: SupabaseClient,
  userId: string,
  ids: string[],
  collectionId: string,
): Promise<number> {
  if (ids.length === 0) return 0;
  await assertCollectionOwnedByUser(supabase, userId, collectionId);
  const { data, error } = await supabase
    .from("references")
    .update({ collection_id: collectionId })
    .eq("user_id", userId)
    .in("id", ids)
    .select("id");
  if (error) throw new Error(error.message);
  return Array.isArray(data) ? data.length : 0;
}

export async function deleteReferences(
  supabase: SupabaseClient,
  userId: string,
  ids: string[],
): Promise<void> {
  if (ids.length === 0) return;
  // Clean up private Storage objects before removing reference rows so files are not orphaned.
  const { data: assets } = await supabase
    .from("reference_assets")
    .select("reference_id, bucket, storage_path")
    .eq("user_id", userId)
    .in("reference_id", ids);
  const byBucket = new Map<string, string[]>();
  for (const a of (assets ?? []) as {
    reference_id: string;
    bucket: string;
    storage_path: string;
  }[]) {
    if (
      a.bucket !== STEAL_ASSETS_BUCKET ||
      !isSafeUserAssetPath(a.storage_path, userId, a.reference_id)
    ) {
      continue;
    }
    const list = byBucket.get(a.bucket) ?? [];
    list.push(a.storage_path);
    byBucket.set(a.bucket, list);
  }
  await Promise.all(
    [...byBucket.entries()].map(async ([bucket, paths]) => {
      const { error: rmErr } = await supabase.storage
        .from(bucket)
        .remove(paths);
      if (rmErr) throw new Error(rmErr.message);
    }),
  );

  const { error } = await supabase
    .from("references")
    .delete()
    .eq("user_id", userId)
    .in("id", ids);
  if (error) throw new Error(error.message);
}

const IN_FILTER_CHUNK_SIZE = 100;

function chunkArray<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

function collectJsonStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) {
      collectJsonStrings(item, out);
    }
  } else if (value && typeof value === "object") {
    for (const v of Object.values(value as Record<string, unknown>)) {
      collectJsonStrings(v, out);
    }
  }
}

function includesInsensitive(
  value: string | null | undefined,
  needle: string,
): boolean {
  if (!value) return false;
  return value.toLowerCase().includes(needle);
}

async function searchReferencesForServiceRole(
  supabase: SupabaseClient,
  userId: string,
  unsortedCollectionId: string,
  params: {
    query: string;
    kind: ItemKind | "all";
    collectionId?: string | null;
    limit?: number;
  },
  options?: RepositoryAuthOptions,
): Promise<SearchMatch[]> {
  const limit = Math.max(1, Math.min(params.limit ?? 50, 100));
  const trimmedQuery = params.query
    .trim()
    .slice(0, MAX_SEARCH_QUERY_LENGTH)
    .trim();
  const needle = trimmedQuery.toLowerCase();

  let refQuery = supabase
    .from("references")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: false });

  if (params.kind !== "all") {
    refQuery = refQuery.eq("source_type", params.kind);
  }

  if (params.collectionId) {
    if (!isUuid(params.collectionId)) {
      throw new Error("INVALID_COLLECTION");
    }
    const normalizedCollectionId = params.collectionId.toLowerCase();
    if (normalizedCollectionId === unsortedCollectionId.toLowerCase()) {
      refQuery = refQuery.or(
        `collection_id.eq.${normalizedCollectionId},collection_id.is.null`,
      );
    } else {
      refQuery = refQuery.eq("collection_id", normalizedCollectionId);
    }
  }

  // Stage 1 limit: scans up to 500 newest rows per user with substring matching
  // (no live migration required); replace with a service-role-only SQL RPC for full FTS.
  refQuery = refQuery.limit(needle ? 500 : limit);

  const { data: refData, error: refErr } = await refQuery;
  if (refErr) throw new Error(refErr.message);

  const refRows = (refData ?? []) as ReferenceRow[];
  if (refRows.length === 0) return [];

  if (!needle) {
    const hydrated = await hydrateReferences(
      supabase,
      userId,
      refRows,
      unsortedCollectionId,
      { skipSignedUrls: options?.skipSignedUrls },
    );
    return hydrated.map((item) => ({
      item,
      evidence: [],
      snippet: item.note || undefined,
    }));
  }

  const idChunks = chunkArray(
    refRows.map((r) => r.id),
    IN_FILTER_CHUNK_SIZE,
  );
  const [collectionsRes, extractedChunks, transcriptChunks, lensChunks] =
    await Promise.all([
      supabase.from("collections").select("id, name").eq("user_id", userId),
      Promise.all(
        idChunks.map((chunk) =>
          supabase
            .from("extracted_content")
            .select(
              "reference_id, markdown, ocr_text, image_description, image_tags",
            )
            .eq("user_id", userId)
            .in("reference_id", chunk),
        ),
      ),
      Promise.all(
        idChunks.map((chunk) =>
          supabase
            .from("transcripts")
            .select("reference_id, text")
            .eq("user_id", userId)
            .in("reference_id", chunk),
        ),
      ),
      Promise.all(
        idChunks.map((chunk) =>
          supabase
            .from("reference_lenses")
            .select(
              "reference_id, brief, steal_masterclass, receipts, angles, catch_items",
            )
            .eq("user_id", userId)
            .in("reference_id", chunk),
        ),
      ),
    ]);

  if (collectionsRes.error) throw new Error(collectionsRes.error.message);
  for (const res of extractedChunks) {
    if (res.error) throw new Error(res.error.message);
  }
  for (const res of transcriptChunks) {
    if (res.error) throw new Error(res.error.message);
  }
  for (const res of lensChunks) {
    if (res.error) throw new Error(res.error.message);
  }

  const collectionNames = new Map<string, string>();
  for (const c of (collectionsRes.data ?? []) as {
    id: string;
    name: string;
  }[]) {
    collectionNames.set(c.id, c.name);
  }
  const extractedByRef = new Map<
    string,
    {
      reference_id: string;
      markdown: string | null;
      ocr_text: string | null;
      image_description: string | null;
      image_tags: string[] | null;
    }
  >();
  for (const res of extractedChunks) {
    for (const e of (res.data ?? []) as {
      reference_id: string;
      markdown: string | null;
      ocr_text: string | null;
      image_description: string | null;
      image_tags: string[] | null;
    }[]) {
      extractedByRef.set(e.reference_id, e);
    }
  }
  const transcriptByRef = new Map<string, string>();
  for (const res of transcriptChunks) {
    for (const t of (res.data ?? []) as {
      reference_id: string;
      text: string | null;
    }[]) {
      if (t.text) transcriptByRef.set(t.reference_id, t.text);
    }
  }
  const lensByRef = new Map<
    string,
    {
      reference_id: string;
      brief: string | null;
      steal_masterclass: unknown;
      receipts: unknown;
      angles: unknown;
      catch_items: unknown;
    }
  >();
  for (const res of lensChunks) {
    for (const l of (res.data ?? []) as {
      reference_id: string;
      brief: string | null;
      steal_masterclass: unknown;
      receipts: unknown;
      angles: unknown;
      catch_items: unknown;
    }[]) {
      lensByRef.set(l.reference_id, l);
    }
  }

  const matched: {
    row: ReferenceRow;
    evidence: string[];
    snippet?: string;
  }[] = [];

  for (const r of refRows) {
    const colName =
      (r.collection_id ? collectionNames.get(r.collection_id) : undefined) ??
      "Unsorted";
    const ec = extractedByRef.get(r.id);
    const transcript = transcriptByRef.get(r.id);
    const lens = lensByRef.get(r.id);
    const lensStrings: string[] = [];
    if (lens) {
      if (lens.brief) lensStrings.push(lens.brief);
      collectJsonStrings(lens.steal_masterclass, lensStrings);
      collectJsonStrings(lens.receipts, lensStrings);
      collectJsonStrings(lens.angles, lensStrings);
      collectJsonStrings(lens.catch_items, lensStrings);
    }
    const lensText = lensStrings.join(" ");

    const evidence: string[] = [];
    if (
      includesInsensitive(r.title, needle) ||
      includesInsensitive(r.description, needle)
    ) {
      evidence.push("Title");
    }
    if (
      includesInsensitive(r.site_name, needle) ||
      includesInsensitive(r.source_url, needle) ||
      includesInsensitive(r.original_url, needle)
    ) {
      evidence.push("Link");
    }
    if (includesInsensitive(r.user_note, needle)) evidence.push("Note");
    if (includesInsensitive(r.why, needle)) evidence.push("Why");
    if (
      includesInsensitive(r.source_quote, needle) ||
      includesInsensitive(r.original_source_quote, needle)
    ) {
      evidence.push("Quote");
    }
    if (includesInsensitive(colName, needle)) evidence.push("Collection");
    if (includesInsensitive(r.source_type, needle)) evidence.push("Type");

    const extractedTags = Array.isArray(ec?.image_tags)
      ? ec.image_tags
          .filter((t): t is string => typeof t === "string")
          .join(" ")
      : "";
    const extractedMatched =
      ec !== undefined &&
      (includesInsensitive(ec.markdown, needle) ||
        includesInsensitive(ec.ocr_text, needle) ||
        includesInsensitive(ec.image_description, needle) ||
        includesInsensitive(extractedTags, needle));
    if (extractedMatched) evidence.push("Extracted");

    const transcriptMatched = includesInsensitive(transcript, needle);
    if (transcriptMatched) evidence.push("Transcript");

    const lensMatched =
      lens !== undefined && includesInsensitive(lensText, needle);
    if (lensMatched) evidence.push("Lens");

    if (evidence.length === 0) continue;

    let snippet: string | undefined;
    if (includesInsensitive(r.user_note, needle) && r.user_note) {
      snippet = r.user_note;
    } else if (includesInsensitive(r.why, needle) && r.why) {
      snippet = r.why;
    } else if (includesInsensitive(r.source_quote, needle) && r.source_quote) {
      snippet = r.source_quote;
    } else if (transcriptMatched && transcript) {
      snippet = transcript.slice(0, 220);
    } else if (extractedMatched && ec) {
      const source = includesInsensitive(ec.image_description, needle)
        ? ec.image_description
        : includesInsensitive(ec.ocr_text, needle)
          ? ec.ocr_text
          : includesInsensitive(ec.markdown, needle)
            ? ec.markdown
            : includesInsensitive(extractedTags, needle)
              ? extractedTags
              : ec.markdown ||
                ec.image_description ||
                ec.ocr_text ||
                extractedTags;
      snippet = source?.slice(0, 220) || undefined;
    } else if (lensMatched && lens?.brief) {
      snippet = lens.brief;
    } else if (r.user_note) {
      snippet = r.user_note;
    }

    matched.push({ row: r, evidence, snippet });
    if (matched.length >= limit) break;
  }

  if (matched.length === 0) return [];

  const hydrated = await hydrateReferences(
    supabase,
    userId,
    matched.map((m) => m.row),
    unsortedCollectionId,
    { skipSignedUrls: options?.skipSignedUrls },
  );
  const byId = new Map(hydrated.map((it) => [it.id, it]));

  const out: SearchMatch[] = [];
  for (const m of matched) {
    const item = byId.get(m.row.id);
    if (!item) continue;
    out.push({
      item,
      evidence: m.evidence,
      snippet: m.snippet,
    });
  }
  return out;
}

export async function searchReferences(
  supabase: SupabaseClient,
  userId: string,
  unsortedCollectionId: string,
  params: {
    query: string;
    kind: ItemKind | "all";
    collectionId?: string | null;
    limit?: number;
  },
  options?: RepositoryAuthOptions,
): Promise<SearchMatch[]> {
  if (options?.serviceRole) {
    return searchReferencesForServiceRole(
      supabase,
      userId,
      unsortedCollectionId,
      params,
      options,
    );
  }

  const { data, error } = await supabase.rpc("search_references", {
    p_query: params.query,
    p_kind: params.kind,
    p_collection_id: params.collectionId ?? null,
    p_limit: params.limit ?? 50,
  });

  if (error) throw new Error(error.message);
  const rows = (data ?? []) as {
    reference_id: string;
    evidence: string[];
    snippet: string | null;
    rank: number;
  }[];
  if (rows.length === 0) return [];

  const ids = rows.map((r) => r.reference_id);
  const { data: refRows, error: refErr } = await supabase
    .from("references")
    .select("*")
    .eq("user_id", userId)
    .in("id", ids);
  if (refErr) throw new Error(refErr.message);

  const hydrated = await hydrateReferences(
    supabase,
    userId,
    (refRows ?? []) as ReferenceRow[],
    unsortedCollectionId,
    { skipSignedUrls: options?.skipSignedUrls },
  );
  const byId = new Map(hydrated.map((it) => [it.id, it]));

  const out: SearchMatch[] = [];
  for (const r of rows) {
    const item = byId.get(r.reference_id);
    if (!item) continue;
    out.push({
      item,
      evidence: r.evidence ?? [],
      snippet: r.snippet ?? undefined,
    });
  }
  return out;
}

export async function getPreferences(
  supabase: SupabaseClient,
  userId: string,
): Promise<UserPreferences> {
  const { data } = await supabase
    .from("user_preferences")
    .select("sound_enabled, avatar_pack")
    .eq("user_id", userId)
    .maybeSingle();

  return mapPreferencesRow(data as PreferencesRow | null);
}

export async function updatePreferences(
  supabase: SupabaseClient,
  userId: string,
  patch: { soundEnabled?: boolean; avatarPack?: UserPreferences["avatarPack"] },
): Promise<UserPreferences> {
  const current = await getPreferences(supabase, userId);
  const next: UserPreferences = {
    soundEnabled: patch.soundEnabled ?? current.soundEnabled,
    avatarPack: patch.avatarPack ?? current.avatarPack,
  };
  const { error } = await supabase.from("user_preferences").upsert({
    user_id: userId,
    sound_enabled: next.soundEnabled,
    avatar_pack: next.avatarPack,
  });
  if (error) throw new Error(error.message);
  return next;
}
