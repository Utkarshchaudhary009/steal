import { connection, NextResponse } from "next/server";
import { isClerkConfigured } from "@/lib/clerk/env";
import { isSupabaseConfigured } from "@/lib/supabase/env";

export async function GET() {
  await connection();
  return NextResponse.json({
    ok: true,
    mode: isSupabaseConfigured() && isClerkConfigured() ? "supabase" : "local",
  });
}
