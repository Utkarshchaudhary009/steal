import { NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export async function GET(request: Request) {
  const requestUrl = new URL(request.url);
  const { searchParams } = requestUrl;
  const configuredOrigin = process.env.NEXT_PUBLIC_APP_URL?.trim();
  const origin =
    configuredOrigin && /^https?:\/\//i.test(configuredOrigin)
      ? configuredOrigin.replace(/\/$/, "")
      : requestUrl.origin;

  const authError = searchParams.get("error");
  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type");
  const next = searchParams.get("next") ?? "/";
  // Prevent open redirects — reject scheme-relative, backslash, overly long, and control-char paths.
  const hasControl = [...next].some((ch) => ch.charCodeAt(0) < 32);
  const safeNext =
    next.length <= 512 &&
    next.startsWith("/") &&
    !next.startsWith("//") &&
    !next.startsWith("/\\") &&
    !hasControl
      ? next
      : "/";

  if (authError) {
    return NextResponse.redirect(`${origin}/?auth=error`);
  }

  const supabase = await createSupabaseServerClient();
  if (supabase) {
    if (code) {
      const { error } = await supabase.auth.exchangeCodeForSession(code);
      if (error) {
        return NextResponse.redirect(`${origin}/?auth=error`);
      }
    } else if (tokenHash && type) {
      const { error } = await supabase.auth.verifyOtp({
        token_hash: tokenHash,
        type: type as "email" | "magiclink" | "signup" | "recovery" | "invite",
      });
      if (error) {
        return NextResponse.redirect(`${origin}/?auth=error`);
      }
    }
  }

  return NextResponse.redirect(`${origin}${safeNext}`);
}
