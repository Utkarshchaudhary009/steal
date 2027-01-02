import { auth } from "@clerk/nextjs/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { connection, NextResponse } from "next/server";
import {
  getClerkSupabaseTokenTemplate,
  isClerkConfigured,
} from "../clerk/env.ts";
import {
  type ApiKeyScope,
  type AuthMethod,
  type ClerkAuthSnapshot,
  resolveAuthenticatedSupabase,
} from "./api-auth-core.ts";
import { isSupabaseConfigured } from "./env.ts";
import {
  createSupabaseServerClient,
  createSupabaseServiceRoleClient,
} from "./server.ts";

export type { ApiKeyScope, AuthMethod };

export type AuthContext =
  | {
      ok: true;
      supabase: SupabaseClient;
      userId: string;
      authMethod: AuthMethod;
      scopes: string[] | null;
    }
  | { ok: false; response: NextResponse };

export type RequireAuthOptions =
  | { requiredScope: ApiKeyScope; requiredAnyScope?: never }
  | { requiredScope?: never; requiredAnyScope: readonly ApiKeyScope[] };

export async function requireAuthenticatedSupabase(
  options: RequireAuthOptions,
): Promise<AuthContext> {
  await connection();
  const result = await resolveAuthenticatedSupabase({
    isSupabaseConfigured,
    isClerkConfigured,
    requiredScope: options.requiredScope,
    requiredAnyScope: options.requiredAnyScope,
    getClerkAuth: async (): Promise<ClerkAuthSnapshot> => {
      const authObject = await auth({
        acceptsToken: ["session_token", "api_key"],
      });

      if (!authObject.isAuthenticated) {
        return {
          tokenType: authObject.tokenType,
          isAuthenticated: false,
        };
      }

      if (authObject.tokenType === "api_key") {
        return {
          tokenType: "api_key",
          isAuthenticated: true,
          userId: authObject.userId,
          scopes: Array.isArray(authObject.scopes) ? authObject.scopes : null,
        };
      }

      const template = getClerkSupabaseTokenTemplate();
      return {
        tokenType: "session_token",
        isAuthenticated: true,
        userId: authObject.userId,
        getToken: () =>
          template ? authObject.getToken({ template }) : authObject.getToken(),
      };
    },
    createClient: createSupabaseServerClient,
    createServiceRoleClient: createSupabaseServiceRoleClient,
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
