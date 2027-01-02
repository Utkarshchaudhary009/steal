import { after, NextResponse } from "next/server";
import { runScheduledProcessing } from "@/lib/ai/processor";
import {
  createReference,
  ensureUnsortedCollection,
  listReferences,
} from "@/lib/db/repository";
import { requireAuthenticatedSupabase } from "@/lib/supabase/api-auth";
import {
  parseReferenceCreate,
  parseReferenceListQuery,
} from "@/lib/validation";

export const maxDuration = 300;

export async function GET(request: Request) {
  const auth = await requireAuthenticatedSupabase({
    requiredScope: "references:read",
  });
  if (!auth.ok) return auth.response;

  const { searchParams } = new URL(request.url);
  const parsed = parseReferenceListQuery(searchParams);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  try {
    const unsorted = await ensureUnsortedCollection(
      auth.supabase,
      auth.userId,
      {
        serviceRole: auth.authMethod === "api_key",
      },
    );
    const items = await listReferences(
      auth.supabase,
      auth.userId,
      unsorted.id,
      parsed.data.limit,
      {
        kind: parsed.data.kind,
        collectionId: parsed.data.collectionId,
        offset: parsed.data.offset,
      },
    );
    return NextResponse.json({ items });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database error";
    if (message === "INVALID_COLLECTION") {
      return NextResponse.json(
        { error: "Collection not found" },
        { status: 400 },
      );
    }
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const auth = await requireAuthenticatedSupabase({
    requiredScope: "references:write",
  });
  if (!auth.ok) return auth.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = parseReferenceCreate(body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  try {
    const unsorted = await ensureUnsortedCollection(
      auth.supabase,
      auth.userId,
      {
        serviceRole: auth.authMethod === "api_key",
      },
    );
    const item = await createReference(
      auth.supabase,
      auth.userId,
      parsed.data,
      unsorted.id,
    );
    if (item.kind === "link" && item.status === "queued") {
      after(() =>
        runScheduledProcessing({
          referenceId: item.id,
          userId: auth.userId,
        }),
      );
    }
    return NextResponse.json({ item }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database error";
    if (message === "INVALID_COLLECTION") {
      return NextResponse.json(
        { error: "Collection not found" },
        { status: 400 },
      );
    }
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
