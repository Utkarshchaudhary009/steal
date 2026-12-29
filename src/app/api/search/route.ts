import { NextResponse } from "next/server";
import {
  ensureUnsortedCollection,
  searchReferences,
} from "@/lib/db/repository";
import { requireAuthenticatedSupabase } from "@/lib/supabase/api-auth";
import type { ItemKind } from "@/lib/types";
import { isUuid, VALID_ITEM_KINDS } from "@/lib/validation";

export async function GET(request: Request) {
  const auth = await requireAuthenticatedSupabase({
    requiredScope: "references:read",
  });
  if (!auth.ok) return auth.response;

  const { searchParams } = new URL(request.url);
  const query = (searchParams.get("q") ?? "").slice(0, 200);
  const rawKind = (searchParams.get("kind") ?? "all").toLowerCase();
  if (rawKind !== "all" && !VALID_ITEM_KINDS.has(rawKind as ItemKind)) {
    return NextResponse.json({ error: "Invalid kind filter" }, { status: 400 });
  }
  const kind: ItemKind | "all" = rawKind as ItemKind | "all";
  const rawCol = searchParams.get("collectionId");
  if (rawCol && !isUuid(rawCol)) {
    return NextResponse.json(
      { error: "Invalid collectionId" },
      { status: 400 },
    );
  }
  const collectionId = rawCol ? rawCol.toLowerCase() : null;

  try {
    const repoOptions = { serviceRole: auth.authMethod === "api_key" };
    const unsorted = await ensureUnsortedCollection(
      auth.supabase,
      auth.userId,
      repoOptions,
    );
    const matches = await searchReferences(
      auth.supabase,
      auth.userId,
      unsorted.id,
      { query, kind, collectionId, limit: 50 },
      repoOptions,
    );
    return NextResponse.json({ matches });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
