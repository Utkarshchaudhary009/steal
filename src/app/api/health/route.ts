import { connection, NextResponse } from "next/server";
import { isSupabaseConfigured } from "@/lib/supabase/env";

export async function GET() {
  await connection();
  return NextResponse.json({
    ok: true,
    mode: isSupabaseConfigured() ? "supabase" : "local",
  });
}
