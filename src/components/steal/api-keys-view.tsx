"use client";

import { APIKeys, useClerk, useUser } from "@clerk/nextjs";
import { ArrowLeft, Check, Copy, KeyRound, Terminal } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { API_KEY_SCOPES } from "@/lib/supabase/api-auth-core";

const DEFAULT_ORIGIN = "https://steal.utkarshchaudhary.space";

function buildCliSnippet(origin: string): string {
  return `export STEAL_API_KEY="YOUR_API_KEY"
curl -H "Authorization: Bearer $STEAL_API_KEY" \\
  "${origin}/api/references"`;
}

const CLERK_APPEARANCE = {
  variables: {
    colorPrimary: "#181614",
    colorPrimaryForeground: "#fbf8f2",
    colorBackground: "#fbf8f2",
    colorForeground: "#181614",
    colorMuted: "#f3ecde",
    colorMutedForeground: "#575045",
    colorInput: "#ffffff",
    colorInputForeground: "#181614",
    colorBorder: "#e6dfd1",
    colorRing: "#d6b22d",
    colorNeutral: "#181614",
    borderRadius: "1rem",
  },
  elements: {
    rootBox: "w-full",
    cardBox:
      "w-full shadow-[0_12px_36px_-22px_rgba(24,20,14,0.28)] border border-[#e6dfd1] rounded-[24px] bg-[#fbf8f2]",
    card: "w-full bg-[#fbf8f2] shadow-none",
    headerTitle: "text-[#181614] font-semibold tracking-tight",
    headerSubtitle: "text-[#575045]",
    button:
      "min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#181614]/30",
    formFieldInput:
      "min-h-[44px] border-[#e6dfd1] bg-white text-[#181614] focus-visible:ring-[#d6b22d]",
    tableHead: "text-[#575045]",
  },
} as const;

function CliSetupSnippet() {
  const [origin, setOrigin] = useState(DEFAULT_ORIGIN);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const resetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setOrigin(window.location.origin);
    return () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const snippet = buildCliSnippet(origin);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(snippet);
      setCopyError(false);
      setCopied(true);
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
      resetTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        resetTimerRef.current = null;
      }, 2000);
    } catch {
      setCopyError(true);
    }
  }

  return (
    <section
      aria-labelledby="cli-setup-heading"
      className="rounded-[24px] border border-[#e6dfd1] bg-[#fbf8f2] p-5 shadow-[0_10px_28px_-22px_rgba(24,20,14,0.25)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Terminal className="h-4 w-4 text-[#575045]" aria-hidden="true" />
          <h2
            id="cli-setup-heading"
            className="text-sm font-semibold text-[#181614]"
          >
            CLI &amp; agent setup
          </h2>
        </div>
        <button
          type="button"
          onClick={handleCopy}
          aria-label={copied ? "Copied CLI snippet" : "Copy CLI snippet"}
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-[#e2d9c8] bg-white px-3.5 text-xs font-medium text-[#181614] transition-colors hover:bg-[#f3ecde] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#181614]/30"
        >
          {copied ? (
            <>
              <Check
                className="h-3.5 w-3.5 text-emerald-700"
                aria-hidden="true"
              />
              Copied
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              Copy snippet
            </>
          )}
        </button>
      </div>

      {copyError && (
        <p className="mt-2 text-xs text-red-700" role="alert">
          Could not copy automatically. Select and copy the snippet below.
        </p>
      )}

      <pre className="mt-3 overflow-x-auto rounded-2xl border border-[#e6dfd1] bg-[#181614] p-4 font-mono text-xs leading-relaxed text-[#fbf8f2]">
        <code>{snippet}</code>
      </pre>

      <div className="mt-4 space-y-2 border-t border-[#ece5d7] pt-3.5">
        <p className="text-xs font-medium text-[#181614]">
          Required API scopes
        </p>
        <ul className="flex flex-wrap gap-2" aria-label="API key scopes">
          {API_KEY_SCOPES.map((scope) => (
            <li
              key={scope}
              className="rounded-full border border-[#e6dfd1] bg-[#f3ecde] px-2.5 py-1 font-mono text-[11px] font-medium text-[#181614]"
            >
              {scope}
            </li>
          ))}
        </ul>
        <p className="text-xs leading-relaxed text-[#575045]">
          Keys created with the API keys UI start with no scopes until assigned
          in Clerk (or via the Clerk Backend API). API routes fail closed with{" "}
          <span className="font-mono text-[#181614]">403</span> if a required
          scope is missing.
        </p>
      </div>
    </section>
  );
}

function ClerkApiKeysPanel() {
  const { isLoaded, isSignedIn } = useUser();
  const clerk = useClerk();

  if (!isLoaded) {
    return (
      <output
        aria-live="polite"
        className="block rounded-[24px] border border-[#e6dfd1] bg-[#fbf8f2] p-6"
      >
        <p className="text-sm text-[#575045]">Loading API keys…</p>
      </output>
    );
  }

  if (!isSignedIn) {
    return (
      <section
        aria-label="Sign in required"
        className="rounded-[24px] border border-[#e6dfd1] bg-[#fbf8f2] p-6 text-center sm:p-8"
      >
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full border border-[#e6dfd1] bg-[#f3ecde] text-[#181614]">
          <KeyRound className="h-5 w-5" aria-hidden="true" />
        </div>
        <h2 className="mt-4 text-base font-semibold text-[#181614]">
          Sign in to manage API keys
        </h2>
        <p className="mx-auto mt-1.5 max-w-sm text-sm text-[#575045]">
          API keys are scoped to your personal Steal account and can be revoked
          at any time.
        </p>
        <button
          type="button"
          onClick={() => clerk.openSignIn()}
          className="mt-5 inline-flex min-h-[44px] items-center justify-center rounded-full bg-[#181614] px-5 text-sm font-semibold text-[#fbf8f2] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#181614]/40 focus-visible:ring-offset-2 focus-visible:ring-offset-[#fbf8f2]"
        >
          Sign in
        </button>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      <div className="w-full">
        <APIKeys showDescription appearance={CLERK_APPEARANCE} />
      </div>
      <CliSetupSnippet />
    </div>
  );
}

export function ApiKeysView({
  clerkEnabled,
  supabaseEnabled,
  serviceRoleEnabled,
}: {
  clerkEnabled: boolean;
  supabaseEnabled: boolean;
  serviceRoleEnabled: boolean;
}) {
  return (
    <div className="min-h-screen bg-[#f6f2ea] text-[#181614]">
      <header className="mx-auto flex max-w-3xl items-center justify-between px-5 pt-6 pb-4">
        <Link
          href="/"
          className="inline-flex min-h-[44px] items-center gap-2 rounded-full border border-[#e6dfd1] bg-[#fbf8f2] px-4 text-sm font-medium text-[#181614] transition-colors hover:bg-[#f0e9db] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#181614]/30"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Steal</span>
        </Link>
      </header>

      <main className="mx-auto max-w-3xl px-5 pb-16">
        <div className="mb-6">
          <h1 className="text-2xl font-bold tracking-tight text-[#181614] sm:text-3xl">
            API keys
          </h1>
          <p className="mt-1.5 text-sm text-[#575045]">
            Keys authenticate the CLI and agents—shown once on creation and
            revocable anytime.
          </p>
        </div>

        {!clerkEnabled || !supabaseEnabled ? (
          <div className="space-y-6">
            <section
              aria-label="Local mode notice"
              className="rounded-[24px] border border-[#e6dfd1] bg-[#fbf8f2] p-6"
            >
              <div className="flex items-start gap-3">
                <span
                  aria-hidden="true"
                  className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-[#d6b22d]"
                />
                <div className="space-y-1.5">
                  <h2 className="text-sm font-semibold text-[#181614]">
                    Local mode is active
                  </h2>
                  <p className="text-sm text-[#575045]">
                    Configure Clerk and Supabase environment variables to enable
                    account sign-in and personal API keys.
                  </p>
                </div>
              </div>
              <Link
                href="/"
                className="mt-5 inline-flex min-h-[44px] items-center justify-center rounded-full border border-[#e2d9c8] bg-white px-4 text-sm font-medium text-[#181614] hover:bg-[#f3ecde] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#181614]/30"
              >
                Back to library
              </Link>
            </section>
            <CliSetupSnippet />
          </div>
        ) : !serviceRoleEnabled ? (
          <div className="space-y-6">
            <section
              aria-label="Server configuration notice"
              className="rounded-[24px] border border-[#e6dfd1] bg-[#fbf8f2] p-6"
            >
              <div className="flex items-start gap-3">
                <span
                  aria-hidden="true"
                  className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-[#d6b22d]"
                />
                <div className="space-y-1.5">
                  <h2 className="text-sm font-semibold text-[#181614]">
                    API key auth is not configured
                  </h2>
                  <p className="text-sm text-[#575045]">
                    Add{" "}
                    <span className="font-mono text-[#181614]">
                      SUPABASE_SERVICE_ROLE_KEY
                    </span>{" "}
                    on the server to enable API key requests.
                  </p>
                </div>
              </div>
              <Link
                href="/"
                className="mt-5 inline-flex min-h-[44px] items-center justify-center rounded-full border border-[#e2d9c8] bg-white px-4 text-sm font-medium text-[#181614] hover:bg-[#f3ecde] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#181614]/30"
              >
                Back to library
              </Link>
            </section>
            <CliSetupSnippet />
          </div>
        ) : (
          <ClerkApiKeysPanel />
        )}
      </main>
    </div>
  );
}
