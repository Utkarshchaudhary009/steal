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
  let user = null;
  try {
    const res = await supabase.auth.getUser();
    if (res.error) {
      return {
        ok: false,
        response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
      };
    }
    user = res.data.user;
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Authentication service unavailable" },
        { status: 503 },
      ),
    };
  }
  if (!user) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }
  return { ok: true, supabase, user };
}
