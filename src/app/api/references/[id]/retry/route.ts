import { after, NextResponse } from "next/server";
import { runScheduledProcessing } from "@/lib/ai/processor";
import { ensureUnsortedCollection, retryReference } from "@/lib/db/repository";
import { requireAuthenticatedSupabase } from "@/lib/supabase/api-auth";
import { isUuid } from "@/lib/validation";

export const maxDuration = 300;

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuthenticatedSupabase({
    requiredScope: "references:write",
  });
  if (!auth.ok) return auth.response;

  const { id: rawId } = await context.params;
  if (!isUuid(rawId)) {
    return NextResponse.json(
      { error: "Invalid reference ID" },
      { status: 400 },
    );
  }
  const id = rawId.toLowerCase();

  try {
    const unsorted = await ensureUnsortedCollection(
      auth.supabase,
      auth.userId,
      {
        serviceRole: auth.authMethod === "api_key",
      },
    );
    const result = await retryReference(
      auth.supabase,
      auth.userId,
      id,
      unsorted.id,
    );
    if (!result.ok) {
      if (result.code === "NOT_FOUND") {
        return NextResponse.json({ error: result.message }, { status: 404 });
      }
      if (result.code === "UNSUPPORTED_SOURCE_TYPE") {
        return NextResponse.json({ error: result.message }, { status: 400 });
      }
      return NextResponse.json(
        {
          error: result.message,
          code: result.code,
          ...(result.activeJob ? { job: result.activeJob } : {}),
        },
        { status: 409 },
      );
    }

    after(() =>
      runScheduledProcessing({
        referenceId: id,
        userId: auth.userId,
        jobId: result.job.id,
      }),
    );

    return NextResponse.json(
      {
        item: result.item,
        job: result.job,
        ...(result.statusWarning ? { statusWarning: true } : {}),
      },
      { status: 202 },
    );
  } catch {
    return NextResponse.json(
      { error: "Failed to queue retry" },
      { status: 500 },
    );
  }
}
