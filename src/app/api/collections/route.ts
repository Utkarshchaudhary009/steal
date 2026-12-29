import { NextResponse } from "next/server";
import { createCollection, listCollections } from "@/lib/db/repository";
import { requireAuthenticatedSupabase } from "@/lib/supabase/api-auth";
import { parseCollectionCreate } from "@/lib/validation";

export async function GET() {
  const auth = await requireAuthenticatedSupabase({
    requiredScope: "references:read",
  });
  if (!auth.ok) return auth.response;

  try {
    const collections = await listCollections(auth.supabase, auth.userId, {
      serviceRole: auth.authMethod === "api_key",
    });
    return NextResponse.json({ collections });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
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

  const parsed = parseCollectionCreate(body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  try {
    const collection = await createCollection(
      auth.supabase,
      auth.userId,
      parsed.data,
    );
    return NextResponse.json({ collection }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
