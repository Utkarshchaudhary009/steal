import { verifyWebhook } from "@clerk/nextjs/webhooks";
import { type NextRequest, NextResponse } from "next/server";
import {
  deleteClerkUserData,
  getClerkWebhookSigningSecret,
  STORAGE_LIST_PAGE_SIZE,
  type UserCleanupClient,
} from "@/lib/clerk/webhook-cleanup";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

function buildCleanupClient(
  supabase: NonNullable<ReturnType<typeof createSupabaseServiceRoleClient>>,
): UserCleanupClient {
  return {
    listAssetRows: async (userId) => {
      const rows: { bucket: string; path: string }[] = [];
      let from = 0;
      const pageSize = 500;
      for (;;) {
        const { data, error } = await supabase
          .from("reference_assets")
          .select("bucket, storage_path")
          .eq("user_id", userId)
          .order("id", { ascending: true })
          .range(from, from + pageSize - 1);
        if (error) throw new Error(error.message);
        const batch = (data ?? []) as {
          bucket: string;
          storage_path: string;
        }[];
        for (const r of batch) {
          rows.push({ bucket: r.bucket, path: r.storage_path });
        }
        if (batch.length < pageSize) break;
        from += batch.length;
      }
      return rows;
    },
    listStoragePrefix: async (bucket, prefix, offset) => {
      const { data, error } = await supabase.storage
        .from(bucket)
        .list(prefix, { limit: STORAGE_LIST_PAGE_SIZE, offset });
      if (error) throw new Error(error.message);
      return (data ?? []).map((entry) => ({
        name: entry.name,
        id: entry.id,
      }));
    },
    removeStorageObjects: async (bucket, paths) => {
      const { error } = await supabase.storage.from(bucket).remove(paths);
      if (error) throw new Error(error.message);
    },
    deleteReferences: async (userId) => {
      const { error } = await supabase
        .from("references")
        .delete()
        .eq("user_id", userId);
      if (error) throw new Error(error.message);
    },
    deleteCollections: async (userId) => {
      const { error } = await supabase
        .from("collections")
        .delete()
        .eq("user_id", userId);
      if (error) throw new Error(error.message);
    },
    deletePreferences: async (userId) => {
      const { error } = await supabase
        .from("user_preferences")
        .delete()
        .eq("user_id", userId);
      if (error) throw new Error(error.message);
    },
  };
}

export async function POST(request: NextRequest) {
  const signingSecret = getClerkWebhookSigningSecret();
  if (!signingSecret) {
    return NextResponse.json(
      {
        error:
          "Webhook endpoint is disabled: CLERK_WEBHOOK_SIGNING_SECRET is not configured",
      },
      { status: 503 },
    );
  }

  let event: Awaited<ReturnType<typeof verifyWebhook>>;
  try {
    event = await verifyWebhook(request, { signingSecret });
  } catch {
    return NextResponse.json(
      { error: "Invalid webhook signature" },
      { status: 400 },
    );
  }

  if (event.type !== "user.deleted") {
    return NextResponse.json({ ok: true, ignored: true });
  }

  const userId = event.data?.id;
  if (!userId || typeof userId !== "string") {
    return NextResponse.json(
      { error: "Missing user ID in webhook payload" },
      { status: 400 },
    );
  }

  const supabase = createSupabaseServiceRoleClient();
  if (!supabase) {
    return NextResponse.json(
      { error: "Database service credentials are not configured" },
      { status: 503 },
    );
  }

  try {
    const result = await deleteClerkUserData(
      buildCleanupClient(supabase),
      userId,
    );
    return NextResponse.json({ ok: true, ...result });
  } catch {
    return NextResponse.json(
      { error: "Failed to clean up deleted user data" },
      { status: 500 },
    );
  }
}
