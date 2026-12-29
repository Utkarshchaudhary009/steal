import { NextResponse } from "next/server";
import { getPreferences, updatePreferences } from "@/lib/db/repository";
import { requireAuthenticatedSupabase } from "@/lib/supabase/api-auth";
import { parsePreferencesPatch } from "@/lib/validation";

export async function GET() {
  const auth = await requireAuthenticatedSupabase({
    requiredScope: "references:read",
  });
  if (!auth.ok) return auth.response;

  try {
    const preferences = await getPreferences(auth.supabase, auth.userId);
    return NextResponse.json({ preferences });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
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

  const parsed = parsePreferencesPatch(body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  try {
    const preferences = await updatePreferences(
      auth.supabase,
      auth.userId,
      parsed.data,
    );
    return NextResponse.json({ preferences });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
