import { connection, NextResponse } from "next/server";
import {
  ensureUnsortedCollection,
  getPreferences,
  listCollections,
  listReferences,
} from "@/lib/db/repository";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export async function GET() {
  await connection();
  if (!isSupabaseConfigured()) {
    return NextResponse.json({
      mode: "local",
      authenticated: false,
      userEmail: null,
    });
  }

  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json({
      mode: "local",
      authenticated: false,
      userEmail: null,
    });
  }

  let user = null;
  try {
    const res = await supabase.auth.getUser();
    user = res.error ? null : res.data.user;
  } catch {
    return NextResponse.json(
      { error: "Authentication service unavailable" },
      { status: 503 },
    );
  }

  if (!user) {
    return NextResponse.json({
      mode: "supabase",
      authenticated: false,
      userEmail: null,
    });
  }

  try {
    const unsorted = await ensureUnsortedCollection(supabase, user.id);
    const [collections, items, preferences] = await Promise.all([
      listCollections(supabase, user.id),
      listReferences(supabase, user.id, unsorted.id),
      getPreferences(supabase, user.id),
    ]);
    return NextResponse.json({
      mode: "supabase",
      authenticated: true,
      userEmail: user.email ?? null,
      collections,
      items,
      preferences,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
