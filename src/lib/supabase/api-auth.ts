import type { SupabaseClient, User } from "@supabase/supabase-js";
import { connection, NextResponse } from "next/server";
import { isSupabaseConfigured } from "./env.ts";
import { createSupabaseServerClient } from "./server.ts";

export type AuthContext =
  | { ok: true; supabase: SupabaseClient; user: User }
  | { ok: false; response: NextResponse };

export async function requireAuthenticatedSupabase(): Promise<AuthContext> {
  await connection();
  if (!isSupabaseConfigured()) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Supabase is not configured", mode: "local" },
        { status: 503 },
      ),
    };
  }
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Supabase client unavailable", mode: "local" },
        { status: 503 },
      ),
    };
  }
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();
  if (error || !user) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }
  return { ok: true, supabase, user };
}
