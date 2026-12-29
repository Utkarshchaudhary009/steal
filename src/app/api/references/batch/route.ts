import { NextResponse } from "next/server";
import { deleteReferences } from "@/lib/db/repository";
import { requireAuthenticatedSupabase } from "@/lib/supabase/api-auth";
import { isUuid } from "@/lib/validation";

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
  const rawIds = Array.isArray(b?.ids) ? b.ids : [];
  if (action !== "delete" || rawIds.length === 0 || rawIds.length > 100) {
    return NextResponse.json(
      { error: "Provide action='delete' and 1–100 valid UUID ids" },
      { status: 400 },
    );
  }
  const uniqueIds = [...new Set(rawIds)];
  if (!uniqueIds.every((id): id is string => isUuid(id))) {
    return NextResponse.json(
      { error: "All ids must be valid UUIDs" },
      { status: 400 },
    );
  }
  const ids = uniqueIds;

  try {
    await deleteReferences(auth.supabase, auth.userId, ids);
    return NextResponse.json({ ok: true, count: ids.length });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
