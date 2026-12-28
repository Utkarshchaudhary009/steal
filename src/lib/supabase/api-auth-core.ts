export type ResolvedAuthResult<TClient> =
  | { ok: true; supabase: TClient; userId: string }
  | { ok: false; status: 401 | 503; error: string; mode?: "local" };

export type AuthDeps<TClient> = {
  isSupabaseConfigured: () => boolean;
  isClerkConfigured: () => boolean;
  getClerkAuth: () => Promise<{
    userId: string | null;
    getToken: () => Promise<string | null>;
  }>;
  createClient: (
    getAccessToken: () => Promise<string | null>,
  ) => TClient | null;
};

export async function resolveAuthenticatedSupabase<TClient>(
  deps: AuthDeps<TClient>,
): Promise<ResolvedAuthResult<TClient>> {
  if (!deps.isSupabaseConfigured() || !deps.isClerkConfigured()) {
    return {
      ok: false,
      status: 503,
      error: "Supabase and Clerk authentication are not configured",
      mode: "local",
    };
  }

  let userId: string | null = null;
  let token: string | null = null;
  let getToken: (() => Promise<string | null>) | null = null;
  try {
    const clerkAuth = await deps.getClerkAuth();
    userId = clerkAuth.userId;
    if (userId) {
      getToken = clerkAuth.getToken;
      token = await getToken();
    }
  } catch {
    return {
      ok: false,
      status: 503,
      error: "Authentication service unavailable",
    };
  }

  if (!userId || !token || !getToken) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }

  const capturedGetToken = getToken;
  const supabase = deps.createClient(() => capturedGetToken());
  if (!supabase) {
    return {
      ok: false,
      status: 503,
      error: "Supabase client unavailable",
      mode: "local",
    };
  }

  return { ok: true, supabase, userId };
}
