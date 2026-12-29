import { NextResponse } from "next/server";
import { deleteCollection, updateCollection } from "@/lib/db/repository";
import { requireAuthenticatedSupabase } from "@/lib/supabase/api-auth";
import { isUuid, parseCollectionPatch } from "@/lib/validation";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuthenticatedSupabase({
    requiredScope: "references:write",
  });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  if (!isUuid(id)) {
    return NextResponse.json(
      { error: "Invalid collection ID" },
      { status: 400 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = parseCollectionPatch(body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  try {
    const collection = await updateCollection(
      auth.supabase,
      auth.userId,
      id,
      parsed.data,
    );
    return NextResponse.json({ collection });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database error";
    if (message === "NOT_FOUND") {
      return NextResponse.json(
        { error: "Collection not found" },
        { status: 404 },
      );
    }
    if (message.includes("cannot be modified")) {
      return NextResponse.json({ error: message }, { status: 400 });
    }
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuthenticatedSupabase({
    requiredScope: "references:delete",
  });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  if (!isUuid(id)) {
    return NextResponse.json(
      { error: "Invalid collection ID" },
      { status: 400 },
    );
  }

  try {
    await deleteCollection(auth.supabase, auth.userId, id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database error";
    const status = message.includes("cannot be deleted") ? 400 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
