import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getSupabasePublicEnv } from "./env.ts";

export function createSupabaseServerClient(
  getAccessToken: () => Promise<string | null>,
): SupabaseClient | null {
  const env = getSupabasePublicEnv();
  if (!env) return null;
  return createClient(env.url, env.anonKey, {
    accessToken: getAccessToken,
  });
}
