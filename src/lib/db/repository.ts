import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  Collection,
  ItemKind,
  SavedItem,
  SearchMatch,
  UserPreferences,
} from "../types.ts";
import type {
  ValidCollectionInput,
  ValidReferenceCreate,
  ValidReferencePatch,
} from "../validation.ts";
import {
  type CollectionRow,
  mapCollectionRow,
  mapPreferencesRow,
  mapReferenceRow,
  type PreferencesRow,
  type ReferenceAssetRow,
  type ReferenceLensRow,
  type ReferenceRow,
  type TranscriptRow,
} from "./mappers.ts";

const SIGNED_URL_TTL_SECONDS = 60 * 15;

export async function ensureUnsortedCollection(
  supabase: SupabaseClient,
  userId: string,
): Promise<Collection> {
  const { data: existing } = await supabase
    .from("collections")
    .select("*")
    .eq("user_id", userId)
    .eq("system_key", "unsorted")
    .maybeSingle();

  if (existing) {
    return mapCollectionRow(existing as CollectionRow);
  }

  const { data: inserted, error } = await supabase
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

  if (error || !inserted) {
    // Handle concurrent creation race by re-selecting.
    const { data: retry, error: retryErr } = await supabase
      .from("collections")
      .select("*")
      .eq("user_id", userId)
      .eq("system_key", "unsorted")
      .single();
    if (retryErr || !retry) {
      throw new Error(
        error?.message || "Failed to initialize Unsorted collection",
      );
    }
    return mapCollectionRow(retry as CollectionRow);
  }
  return mapCollectionRow(inserted as CollectionRow);
}

export async function listCollections(
  supabase: SupabaseClient,
  userId: string,
): Promise<Collection[]> {
  await ensureUnsortedCollection(supabase, userId);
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
  const { data: target } = await supabase
    .from("collections")
    .select("id, is_system")
    .eq("id", id)
    .eq("user_id", userId)
    .maybeSingle();

  if (!target) return;
  if ((target as { is_system: boolean }).is_system) {
    throw new Error("The Unsorted collection cannot be deleted");
  }

  // ON DELETE SET NULL(collection_id) safely moves items to Unsorted.
  const { error } = await supabase
    .from("collections")
    .delete()
    .eq("id", id)
    .eq("user_id", userId);

  if (error) throw new Error(error.message);
}

async function hydrateReferences(
  supabase: SupabaseClient,
  userId: string,
  rows: ReferenceRow[],
  unsortedCollectionId: string,
): Promise<SavedItem[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);

  const [assetsRes, transcriptsRes, lensesRes] = await Promise.all([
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
  ]);

  const assetsByRef = new Map<string, ReferenceAssetRow[]>();
  const signedUrls: Record<string, string> = {};
  const assetRows = (assetsRes.data ?? []) as ReferenceAssetRow[];
  for (const a of assetRows) {
    const list = assetsByRef.get(a.reference_id) ?? [];
    list.push(a);
    assetsByRef.set(a.reference_id, list);
  }

  // Batch-sign private storage URLs in one round-trip per bucket.
  const byBucket = new Map<string, ReferenceAssetRow[]>();
  for (const a of assetRows) {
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
      const { data } = await supabase.storage
        .from(bucket)
        .createSignedUrls(paths, SIGNED_URL_TTL_SECONDS);
      if (!data) return;
      data.forEach((entry, idx) => {
        if (entry.signedUrl && list[idx]) {
          signedUrls[list[idx].id] = entry.signedUrl;
        }
      });
    }),
  );

  const transcriptsByRef = new Map<string, TranscriptRow>();
  for (const t of (transcriptsRes.data ?? []) as TranscriptRow[]) {
    transcriptsByRef.set(t.reference_id, t);
  }

  const lensesByRef = new Map<string, ReferenceLensRow>();
  for (const l of (lensesRes.data ?? []) as ReferenceLensRow[]) {
    lensesByRef.set(l.reference_id, l);
  }

  return rows.map((row) =>
    mapReferenceRow(row, {
      unsortedCollectionId,
      assets: assetsByRef.get(row.id) ?? [],
      signedUrls,
      transcript: transcriptsByRef.get(row.id) ?? null,
      lenses: lensesByRef.get(row.id) ?? null,
    }),
  );
}

export async function listReferences(
  supabase: SupabaseClient,
  userId: string,
  unsortedCollectionId: string,
  limit = 100,
): Promise<SavedItem[]> {
  const { data, error } = await supabase
    .from("references")
    .select("*")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(Math.max(1, Math.min(limit, 200)));

  if (error) throw new Error(error.message);
  return hydrateReferences(
    supabase,
    userId,
    (data ?? []) as ReferenceRow[],
    unsortedCollectionId,
  );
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
  );
  return hydrated[0] ?? null;
}

export async function createReference(
  supabase: SupabaseClient,
  userId: string,
  input: ValidReferenceCreate,
  unsortedCollectionId: string,
): Promise<SavedItem> {
  const initialStatus = input.sourceType === "note" ? "completed" : "pending";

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

  // Save-before-processing invariant: enqueue durable async job for non-note captures.
  if (input.sourceType !== "note") {
    const jobType =
      input.sourceType === "link"
        ? "process_link"
        : input.sourceType === "image"
          ? "read_image"
          : input.sourceType === "audio" || input.sourceType === "video"
            ? "transcribe_media"
            : "generate_lenses";
    const { error: jobError } = await supabase.from("processing_jobs").insert({
      reference_id: row.id,
      user_id: userId,
      job_type: jobType,
      status: "pending",
      attempts: 0,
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
  if (patch.collectionId !== undefined)
    payload.collection_id = patch.collectionId;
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

export async function deleteReferences(
  supabase: SupabaseClient,
  userId: string,
  ids: string[],
): Promise<void> {
  if (ids.length === 0) return;
  // Clean up private Storage objects before removing reference rows so files are not orphaned.
  const { data: assets } = await supabase
    .from("reference_assets")
    .select("bucket, storage_path")
    .eq("user_id", userId)
    .in("reference_id", ids);
  const byBucket = new Map<string, string[]>();
  for (const a of (assets ?? []) as {
    bucket: string;
    storage_path: string;
  }[]) {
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
): Promise<SearchMatch[]> {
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
