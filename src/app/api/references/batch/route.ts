import { NextResponse } from "next/server";
import { deleteReferences, moveReferences } from "@/lib/db/repository";
import { requireAuthenticatedSupabase } from "@/lib/supabase/api-auth";
import { isUuid } from "@/lib/validation";

function parseUniqueUuids(raw: unknown): string[] | null {
  const rawIds = Array.isArray(raw) ? raw : [];
  if (rawIds.length === 0 || rawIds.length > 100) return null;
  const uniqueIds = [...new Set(rawIds)];
  if (!uniqueIds.every((id): id is string => isUuid(id))) return null;
  return uniqueIds;
}

export async function PATCH(request: Request) {
  const auth = await requireAuthenticatedSupabase({
    requiredScope: "references:write",
  });
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const b = body as Record<string, unknown>;
  const ids = parseUniqueUuids(b?.ids);
  const collectionId = b?.collectionId;
  if (b?.action !== "move" || !ids || !isUuid(collectionId)) {
    return NextResponse.json(
      {
        error:
          "Provide action='move', a valid UUID collectionId, and 1–100 valid UUID ids",
      },
      { status: 400 },
    );
  }

  try {
    const movedCount = await moveReferences(
      auth.supabase,
      auth.userId,
      ids,
      collectionId,
    );
    return NextResponse.json({ ok: true, count: movedCount, collectionId });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database error";
    if (message === "INVALID_COLLECTION") {
      return NextResponse.json(
        { error: "Target collection not found" },
        { status: 404 },
      );
    }
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const auth = await requireAuthenticatedSupabase({
    requiredScope: "references:delete",
  });
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const b = body as Record<string, unknown>;
  const action = b?.action;
  const ids = parseUniqueUuids(b?.ids);
  if (action !== "delete" || !ids) {
    return NextResponse.json(
      { error: "Provide action='delete' and 1–100 valid UUID ids" },
      { status: 400 },
    );
  }

  try {
    await deleteReferences(auth.supabase, auth.userId, ids);
    return NextResponse.json({ ok: true, count: ids.length });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
