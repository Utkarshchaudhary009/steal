import { NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const ALLOWED_OTP_TYPES = new Set([
  "email",
  "magiclink",
  "signup",
  "recovery",
  "invite",
] as const);

type AllowedOtpType = "email" | "magiclink" | "signup" | "recovery" | "invite";

function safeRedirect(path: string): NextResponse {
  const configuredOrigin = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configuredOrigin && /^https?:\/\//i.test(configuredOrigin)) {
    return NextResponse.redirect(
      `${configuredOrigin.replace(/\/$/, "")}${path}`,
    );
  }
  // Use a relative Location header so a forged Host header can never trigger an open redirect.
  return new NextResponse(null, {
    status: 302,
    headers: { Location: path },
  });
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const authError = searchParams.get("error");
  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type");
  const next = searchParams.get("next") ?? "/";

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
    return safeRedirect("/?auth=error");
  }

  const supabase = await createSupabaseServerClient();
  if (supabase) {
    if (code) {
      const { error } = await supabase.auth.exchangeCodeForSession(code);
      if (error) {
        return safeRedirect("/?auth=error");
      }
    } else if (
      tokenHash &&
      type &&
      ALLOWED_OTP_TYPES.has(type as AllowedOtpType)
    ) {
      const { error } = await supabase.auth.verifyOtp({
        token_hash: tokenHash,
        type: type as AllowedOtpType,
      });
      if (error) {
        return safeRedirect("/?auth=error");
      }
    } else if (tokenHash || type) {
      return safeRedirect("/?auth=error");
    }
  }

  return safeRedirect(safeNext);
}
