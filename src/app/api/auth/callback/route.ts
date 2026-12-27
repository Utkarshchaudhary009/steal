import { NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const next = searchParams.get("next") ?? "/";
  // Prevent open redirects — reject scheme-relative, backslash, and control-char paths.
  const hasControl = [...next].some((ch) => ch.charCodeAt(0) < 32);
  const safeNext =
    next.startsWith("/") &&
    !next.startsWith("//") &&
    !next.startsWith("/\\") &&
    !hasControl
      ? next
      : "/";

  if (code) {
    const supabase = await createSupabaseServerClient();
    if (supabase) {
      const { error } = await supabase.auth.exchangeCodeForSession(code);
      if (error) {
        return NextResponse.redirect(`${origin}/?auth=error`);
      }
    }
  }

  return NextResponse.redirect(`${origin}${safeNext}`);
}
