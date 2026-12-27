import { NextResponse } from "next/server";
import {
  createReference,
  ensureUnsortedCollection,
  listReferences,
} from "@/lib/db/repository";
import { requireAuthenticatedSupabase } from "@/lib/supabase/api-auth";
import { parseReferenceCreate } from "@/lib/validation";

export async function GET(request: Request) {
  const auth = await requireAuthenticatedSupabase();
  if (!auth.ok) return auth.response;

  const { searchParams } = new URL(request.url);
  const limitRaw = Number.parseInt(searchParams.get("limit") ?? "100", 10);
  const limit = Number.isFinite(limitRaw) ? limitRaw : 100;

  try {
    const unsorted = await ensureUnsortedCollection(
      auth.supabase,
      auth.user.id,
    );
    const items = await listReferences(
      auth.supabase,
      auth.user.id,
      unsorted.id,
      limit,
    );
    return NextResponse.json({ items });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const auth = await requireAuthenticatedSupabase();
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = parseReferenceCreate(body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  try {
    const unsorted = await ensureUnsortedCollection(
      auth.supabase,
      auth.user.id,
    );
    const item = await createReference(
      auth.supabase,
      auth.user.id,
      parsed.data,
      unsorted.id,
    );
    return NextResponse.json({ item }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
