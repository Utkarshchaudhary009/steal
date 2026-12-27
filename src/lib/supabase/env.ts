export function getSupabasePublicEnv(): {
  url: string;
  anonKey: string;
} | null {
  const url =
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ||
    process.env.SUPABASE_URL?.trim() ||
    "";
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() || "";
  if (!url || !anonKey) return null;
  if (url.includes("your-project-ref") || anonKey === "your-anon-key") {
    return null;
  }
  return { url, anonKey };
}

export function isSupabaseConfigured(): boolean {
  return getSupabasePublicEnv() !== null;
}

export function getSupabaseServiceRoleEnv(): {
  url: string;
  serviceRoleKey: string;
} | null {
  if (typeof window !== "undefined") {
    throw new Error(
      "Service-role credentials must never be accessed in client code.",
    );
  }
  const url =
    process.env.SUPABASE_URL?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ||
    "";
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || "";
  if (!url || !serviceRoleKey) return null;
  if (
    url.includes("your-project-ref") ||
    serviceRoleKey === "your-service-role-key"
  ) {
    return null;
  }
  return { url, serviceRoleKey };
}
