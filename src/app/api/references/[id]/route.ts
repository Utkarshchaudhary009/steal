import { NextResponse } from "next/server";
import {
  deleteReferences,
  ensureUnsortedCollection,
  getReferenceById,
  updateReference,
} from "@/lib/db/repository";
import { requireAuthenticatedSupabase } from "@/lib/supabase/api-auth";
import { isUuid, parseReferencePatch } from "@/lib/validation";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuthenticatedSupabase({
    requiredScope: "references:read",
  });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  if (!isUuid(id)) {
    return NextResponse.json(
      { error: "Invalid reference ID" },
      { status: 400 },
    );
  }

  try {
    const unsorted = await ensureUnsortedCollection(
      auth.supabase,
      auth.userId,
      {
        serviceRole: auth.authMethod === "api_key",
      },
    );
    const item = await getReferenceById(
      auth.supabase,
      auth.userId,
      id,
      unsorted.id,
    );
    if (!item) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    return NextResponse.json({ item });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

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
      { error: "Invalid reference ID" },
      { status: 400 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = parseReferencePatch(body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  try {
    const unsorted = await ensureUnsortedCollection(
      auth.supabase,
      auth.userId,
      {
        serviceRole: auth.authMethod === "api_key",
      },
    );
    const item = await updateReference(
      auth.supabase,
      auth.userId,
      id,
      parsed.data,
      unsorted.id,
    );
    return NextResponse.json({ item });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database error";
    if (message === "INVALID_COLLECTION") {
      return NextResponse.json(
        { error: "Collection not found" },
        { status: 400 },
      );
    }
    if (message === "NOT_FOUND") {
      return NextResponse.json(
        { error: "Reference not found" },
        { status: 404 },
      );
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
      { error: "Invalid reference ID" },
      { status: 400 },
    );
  }

  try {
    await deleteReferences(auth.supabase, auth.userId, [id]);
    return NextResponse.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
