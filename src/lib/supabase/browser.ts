import { createBrowserClient } from "@supabase/ssr";
import { getSupabasePublicEnv } from "./env.ts";

export function createSupabaseBrowserClient() {
  const env = getSupabasePublicEnv();
  if (!env) return null;
  return createBrowserClient(env.url, env.anonKey);
}
