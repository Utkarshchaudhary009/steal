import { NextResponse } from "next/server";
import { deleteReferences } from "@/lib/db/repository";
import { requireAuthenticatedSupabase } from "@/lib/supabase/api-auth";
import { isUuid } from "@/lib/validation";

export async function POST(request: Request) {
  const auth = await requireAuthenticatedSupabase();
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
  const ids = rawIds.filter((id): id is string => isUuid(id)).slice(0, 100);

  if (action !== "delete" || ids.length === 0) {
    return NextResponse.json(
      { error: "Provide action='delete' and valid UUID ids" },
      { status: 400 },
    );
  }

  try {
    await deleteReferences(auth.supabase, auth.user.id, ids);
    return NextResponse.json({ ok: true, count: ids.length });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
