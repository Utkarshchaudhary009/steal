"use client";

import { APIKeys, useUser } from "@clerk/nextjs";
import { ArrowLeft, Bot, Check, Copy, Sparkles, Terminal } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

const DEFAULT_ORIGIN = "https://steal.utkarshchaudhary.space";

function buildAgentPrompt(origin: string): string {
  return `Set up Steal: ${origin}/SKILL.md`;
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

function AgentPromptSetup() {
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

  const prompt = buildAgentPrompt(origin);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(prompt);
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
      aria-label="Agent setup"
      className="flex flex-col items-start gap-2"
    >
      <div className="flex w-full items-center gap-3 rounded-[24px] border border-[#e6dfd1] bg-[#fbf8f2] py-1.5 pr-1.5 pl-2.5 shadow-[0_8px_24px_-18px_rgba(24,20,14,0.22)] sm:rounded-full">
        <span
          aria-hidden="true"
          className="flex shrink-0 items-center -space-x-1.5"
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[#d97757] text-[#fbf8f2] ring-2 ring-[#fbf8f2]">
            <Sparkles className="h-3.5 w-3.5" />
          </span>
          <span className="flex h-7 w-7 items-center justify-center rounded-full border border-[#e6dfd1] bg-white text-[#181614] ring-2 ring-[#fbf8f2]">
            <Bot className="h-3.5 w-3.5" />
          </span>
          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-[#181614] text-[#fbf8f2] ring-2 ring-[#fbf8f2]">
            <Terminal className="h-3.5 w-3.5" />
          </span>
        </span>

        <code className="min-w-0 flex-1 break-words font-mono text-[12px] leading-snug text-[#181614] sm:overflow-x-auto sm:whitespace-nowrap sm:text-[13px]">
          {prompt}
        </code>

        <button
          type="button"
          onClick={handleCopy}
          aria-label={copied ? "Copied" : "Copy prompt"}
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[#575045] transition-colors hover:bg-[#efe8da] hover:text-[#181614] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#181614] focus-visible:ring-offset-2 focus-visible:ring-offset-[#fbf8f2]"
        >
          {copied ? (
            <Check className="h-4 w-4 text-emerald-700" aria-hidden="true" />
          ) : (
            <Copy className="h-4 w-4" aria-hidden="true" />
          )}
        </button>
      </div>

      {copyError && (
        <p className="px-3 text-xs text-red-700" role="alert">
          Could not copy automatically. Select and copy the prompt above.
        </p>
      )}
      <output className="sr-only" aria-live="polite">
        {copied ? "Agent prompt copied to clipboard." : ""}
      </output>
    </section>
  );
}

function ClerkApiKeysPanel() {
  const { isLoaded, isSignedIn } = useUser();
  const router = useRouter();

  useEffect(() => {
    if (isLoaded && !isSignedIn) {
      router.replace("/");
    }
  }, [isLoaded, isSignedIn, router]);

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
    return null;
  }

  return (
    <div className="space-y-6">
      <div className="w-full">
        <APIKeys showDescription appearance={CLERK_APPEARANCE} />
      </div>
      <AgentPromptSetup />
    </div>
  );
}

export function ApiKeysView({
  serviceRoleEnabled,
}: {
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

        {!serviceRoleEnabled ? (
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
            <AgentPromptSetup />
          </div>
        ) : (
          <ClerkApiKeysPanel />
        )}
      </main>
    </div>
  );
}
