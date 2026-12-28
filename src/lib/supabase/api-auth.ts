import { auth } from "@clerk/nextjs/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { connection, NextResponse } from "next/server";
import { isClerkConfigured } from "../clerk/env.ts";
import { resolveAuthenticatedSupabase } from "./api-auth-core.ts";
import { isSupabaseConfigured } from "./env.ts";
import { createSupabaseServerClient } from "./server.ts";

export type AuthContext =
  | { ok: true; supabase: SupabaseClient; userId: string }
  | { ok: false; response: NextResponse };

export async function requireAuthenticatedSupabase(): Promise<AuthContext> {
  await connection();
  const result = await resolveAuthenticatedSupabase({
    isSupabaseConfigured,
    isClerkConfigured,
    getClerkAuth: async () => {
      const session = await auth();
      return {
        userId: session.userId,
        getToken: () => session.getToken(),
      };
    },
    createClient: createSupabaseServerClient,
  });

  if (!result.ok) {
    return {
      ok: false,
      response: NextResponse.json(
        result.mode
          ? { error: result.error, mode: result.mode }
          : { error: result.error },
        { status: result.status },
      ),
    };
  }

  return result;
}
