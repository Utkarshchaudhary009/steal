import { auth } from "@clerk/nextjs/server";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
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

async function AuthenticatedApiKeys() {
  await connection();
  if (!isClerkConfigured() || !isSupabaseConfigured()) {
    notFound();
  }

  let userId: string | null = null;
  try {
    const session = await auth();
    userId = session.userId;
  } catch {
    notFound();
  }

  if (!userId) {
    notFound();
  }

  return (
    <ApiKeysView serviceRoleEnabled={getSupabaseServiceRoleEnv() !== null} />
  );
}

export default function ApiKeysPage() {
  return (
    <Suspense fallback={null}>
      <AuthenticatedApiKeys />
    </Suspense>
  );
}
