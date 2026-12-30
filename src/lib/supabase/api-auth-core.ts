export const API_KEY_SCOPES = [
  "references:read",
  "references:write",
  "references:delete",
] as const;

export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export type AuthMethod = "session_token" | "api_key";

export type ClerkAuthSnapshot =
  | {
      tokenType: "session_token";
      isAuthenticated: true;
      userId: string | null;
      getToken: () => Promise<string | null>;
    }
  | {
      tokenType: "api_key";
      isAuthenticated: true;
      userId: string | null;
      scopes: string[] | null;
    }
  | {
      tokenType: string | null;
      isAuthenticated: false;
    };

export type ResolvedAuthResult<TClient> =
  | {
      ok: true;
      supabase: TClient;
      userId: string;
      authMethod: AuthMethod;
      scopes: string[] | null;
    }
  | { ok: false; status: 401 | 403 | 503; error: string; mode?: "local" };

export type AuthDeps<TClient> = {
  isSupabaseConfigured: () => boolean;
  isClerkConfigured: () => boolean;
  requiredScope?: ApiKeyScope;
  requiredAnyScope?: readonly ApiKeyScope[];
  getClerkAuth: () => Promise<ClerkAuthSnapshot>;
  createClient: (
    getAccessToken: () => Promise<string | null>,
  ) => TClient | null;
  createServiceRoleClient: () => TClient | null;
};

/**
 * Checks whether an API key's granted scopes satisfy `requiredScope`.
 * Fails closed: empty, missing, or malformed scope lists never grant access.
 * Supports exact matches (`references:read`), namespace wildcards (`references:*`),
 * and the global wildcard (`*`).
 */
export function hasApiKeyScope(
  scopes: readonly string[] | null | undefined,
  requiredScope: ApiKeyScope,
): boolean {
  if (!Array.isArray(scopes) || scopes.length === 0) return false;
  const [namespace] = requiredScope.split(":");
  const namespaceWildcard = `${namespace}:*`;
  return scopes.some((raw) => {
    if (typeof raw !== "string") return false;
    const scope = raw.trim();
    if (!scope) return false;
    return (
      scope === requiredScope || scope === "*" || scope === namespaceWildcard
    );
  });
}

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

  let clerkAuth: ClerkAuthSnapshot;
  try {
    clerkAuth = await deps.getClerkAuth();
  } catch {
    return {
      ok: false,
      status: 503,
      error: "Authentication service unavailable",
    };
  }

  if (!clerkAuth.isAuthenticated) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }

  if (clerkAuth.tokenType === "api_key") {
    const userId = clerkAuth.userId?.trim() || null;
    if (!userId || !userId.startsWith("user_")) {
      return {
        ok: false,
        status: 403,
        error: "User-scoped API key required",
      };
    }

    const hasSingleRequirement = deps.requiredScope !== undefined;
    const hasAnyRequirement = Array.isArray(deps.requiredAnyScope);
    if (!hasSingleRequirement && !hasAnyRequirement) {
      return { ok: false, status: 403, error: "Forbidden" };
    }
    if (
      deps.requiredScope !== undefined &&
      !hasApiKeyScope(clerkAuth.scopes, deps.requiredScope)
    ) {
      return {
        ok: false,
        status: 403,
        error: `Missing required scope: ${deps.requiredScope}`,
      };
    }
    if (hasAnyRequirement) {
      const anyScopes = deps.requiredAnyScope ?? [];
      if (
        anyScopes.length === 0 ||
        !anyScopes.some((scope) => hasApiKeyScope(clerkAuth.scopes, scope))
      ) {
        return {
          ok: false,
          status: 403,
          error:
            anyScopes.length > 0
              ? `Missing required scope: ${anyScopes.join(" or ")}`
              : "Forbidden",
        };
      }
    }

    const supabase = deps.createServiceRoleClient();
    if (!supabase) {
      return {
        ok: false,
        status: 503,
        error: "Service-role database client is not configured",
      };
    }

    const scopes = Array.isArray(clerkAuth.scopes) ? [...clerkAuth.scopes] : [];
    return {
      ok: true,
      supabase,
      userId,
      authMethod: "api_key",
      scopes,
    };
  }

  if (clerkAuth.tokenType === "session_token") {
    const userId = clerkAuth.userId;
    if (!userId) {
      return { ok: false, status: 401, error: "Unauthorized" };
    }

    let token: string | null = null;
    try {
      token = await clerkAuth.getToken();
    } catch {
      return {
        ok: false,
        status: 503,
        error: "Authentication service unavailable",
      };
    }
    if (!token) {
      return { ok: false, status: 401, error: "Unauthorized" };
    }

    const capturedGetToken = clerkAuth.getToken;
    const supabase = deps.createClient(() => capturedGetToken());
    if (!supabase) {
      return {
        ok: false,
        status: 503,
        error: "Supabase client unavailable",
        mode: "local",
      };
    }

    return {
      ok: true,
      supabase,
      userId,
      authMethod: "session_token",
      scopes: null,
    };
  }

  return { ok: false, status: 401, error: "Unauthorized" };
}
