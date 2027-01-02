import { auth } from "@clerk/nextjs/server";
import { connection, NextResponse } from "next/server";
import {
  getClerkSupabaseTokenTemplate,
  isClerkConfigured,
} from "@/lib/clerk/env";
import {
  getPreferences,
  listCollections,
  listReferences,
} from "@/lib/db/repository";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export async function GET() {
  await connection();
  if (!isSupabaseConfigured() || !isClerkConfigured()) {
    return NextResponse.json({
      mode: "local",
      authenticated: false,
      userEmail: null,
    });
  }

  let userId: string | null = null;
  let token: string | null = null;
  let getToken: (() => Promise<string | null>) | null = null;
  try {
    const session = await auth();
    userId = session.userId;
    if (userId) {
      const template = getClerkSupabaseTokenTemplate();
      getToken = () =>
        template ? session.getToken({ template }) : session.getToken();
      token = await getToken();
    }
  } catch {
    return NextResponse.json(
      { error: "Authentication service unavailable" },
      { status: 503 },
    );
  }

  if (!userId || !token || !getToken) {
    return NextResponse.json({
      mode: "supabase",
      authenticated: false,
      userEmail: null,
    });
  }

  const capturedGetToken = getToken;
  const supabase = createSupabaseServerClient(() => capturedGetToken());
  if (!supabase) {
    return NextResponse.json({
      mode: "local",
      authenticated: false,
      userEmail: null,
    });
  }

  try {
    // listCollections ensures the Unsorted collection once; reuse it instead of calling ensure twice.
    const [collections, preferences] = await Promise.all([
      listCollections(supabase, userId),
      getPreferences(supabase, userId),
    ]);
    const unsorted = collections.find((c) => c.isSystem);
    if (!unsorted) {
      throw new Error("Unsorted collection missing");
    }
    const items = await listReferences(supabase, userId, unsorted.id);
    return NextResponse.json({
      mode: "supabase",
      authenticated: true,
      userEmail: null,
      collections,
      items,
      preferences,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
