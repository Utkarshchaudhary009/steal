import type { Metadata } from "next";
import { ApiKeysView } from "@/components/steal/api-keys-view";
import { isClerkConfigured } from "@/lib/clerk/env";
import {
  getSupabaseServiceRoleEnv,
  isSupabaseConfigured,
} from "@/lib/supabase/env";

export const metadata: Metadata = {
  title: "API keys · Steal",
  description: "Manage personal API keys for the Steal CLI and AI agents.",
};

export default function ApiKeysPage() {
  return (
    <ApiKeysView
      clerkEnabled={isClerkConfigured()}
      supabaseEnabled={isSupabaseConfigured()}
      serviceRoleEnabled={getSupabaseServiceRoleEnv() !== null}
    />
  );
}
