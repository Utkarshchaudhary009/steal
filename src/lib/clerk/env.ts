export function isClerkConfigured(): boolean {
  const publishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.trim();
  const secretKey = process.env.CLERK_SECRET_KEY?.trim();
  if (!publishableKey || !secretKey) return false;
  if (
    publishableKey.includes("your-publishable-key") ||
    secretKey.includes("your-secret-key")
  ) {
    return false;
  }
  return true;
}

// Optional JWT template name for Supabase tokens. Native Clerk/Supabase
// integration injects `role: authenticated` into session tokens; local or
// self-hosted instances without that integration can use a JWT template that
// adds the claim instead.
export function getClerkSupabaseTokenTemplate(): string | undefined {
  const template = process.env.CLERK_SUPABASE_JWT_TEMPLATE?.trim();
  return template || undefined;
}
