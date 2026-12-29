"use client";

import { useClerk, useUser } from "@clerk/nextjs";
import { Cloud, KeyRound, LogOut } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef } from "react";

/**
 * Keeps StealApp synced with Clerk session transitions (sign-in, cross-tab
 * sign-out/expiry, and account switch) and supplies the user's primary email
 * client-side without an extra server round-trip to api.clerk.com.
 */
export function ClerkSessionSync({
  onSessionChange,
  onEmailChange,
}: {
  onSessionChange: () => void;
  onEmailChange: (email: string | null) => void;
}) {
  const { isLoaded, user } = useUser();
  const prevUserIdRef = useRef<string | null | undefined>(undefined);
  const email = user?.primaryEmailAddress?.emailAddress ?? null;

  useEffect(() => {
    if (!isLoaded) return;
    onEmailChange(email);
  }, [isLoaded, email, onEmailChange]);

  useEffect(() => {
    if (!isLoaded) return;
    const currentUserId = user?.id ?? null;
    const prevUserId = prevUserIdRef.current;
    prevUserIdRef.current = currentUserId;
    if (prevUserId === undefined) return;
    if (prevUserId !== currentUserId) {
      onSessionChange();
    }
  }, [isLoaded, user?.id, onSessionChange]);

  return null;
}

export function ClerkAuthControls({
  authenticated,
  onCloseMenu,
  onSignedOut,
  onError,
}: {
  authenticated: boolean;
  onCloseMenu?: () => void;
  onSignedOut: () => void;
  onError: (msg: string) => void;
}) {
  const clerk = useClerk();

  if (authenticated) {
    return (
      <div className="space-y-1">
        <div className="flex min-h-[32px] w-full items-center gap-1.5 px-2.5 text-xs font-medium text-[#575045]">
          <Cloud className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
          Synced
        </div>
        <Link
          href="/api-keys"
          onClick={() => onCloseMenu?.()}
          className="flex min-h-[44px] w-full items-center justify-between rounded-xl px-2.5 text-xs font-medium text-[#575045] hover:bg-[#f0e9db] hover:text-[#181614] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#181614]/30"
        >
          <span>API keys</span>
          <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
        <button
          type="button"
          aria-label="Sign out"
          onClick={async () => {
            try {
              await clerk.signOut();
              onSignedOut();
            } catch (err) {
              onError(
                err instanceof Error ? err.message : "Failed to sign out",
              );
            }
          }}
          className="flex min-h-[44px] w-full items-center justify-between rounded-xl px-2.5 text-xs font-medium text-[#575045] hover:bg-[#f0e9db] hover:text-[#181614]"
        >
          <span>Sign out</span>
          <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => {
        onCloseMenu?.();
        clerk.openSignIn();
      }}
      className="flex min-h-[44px] w-full items-center justify-center rounded-full bg-[#181614] px-3 text-xs font-semibold text-white transition-transform hover:opacity-95 active:scale-[0.98]"
    >
      Sign in to sync
    </button>
  );
}
