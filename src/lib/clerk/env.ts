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
