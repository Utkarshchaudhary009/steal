# AGENTS.md — Steal

Instructions for coding agents working in this repository. Read this file before changing code. Follow the user's current task; this file supplies project context and engineering constraints, not permission to expand scope.

## Product

Steal is a personal inspiration library for humans and AI agents. Users capture references (URLs, websites, social posts, videos, audio, images, documents, code and notes), then search and retrieve them later through the application, API, MCP server or CLI.

The core flow is:

`capture → process → index → search/retrieve → use`

The library is the product. AI is a way to process, search and use the library—not a replacement for the original material.

## Core invariants

- Preserve original URLs and uploaded files. Never replace source material with an AI summary.
- Keep source data, extracted content, user annotations and AI-generated enrichment distinguishable.
- Use one canonical reference ID across the web app, API, MCP and CLI.
- A reference must be saved and visible before background processing finishes.
- Processing must be asynchronous, retryable and safe to run more than once.
- Search results must link back to the original reference and identify the evidence used.
- User data is private by default. Enforce ownership at the database and server boundaries.
- Do not let an agent silently overwrite, delete or reorganise a user's saved references.

## Working rules

1. Inspect the existing implementation, relevant docs, migrations, tests and package scripts before editing. Do not guess the framework version or available commands.
2. State the smallest useful plan for non-trivial changes. Implement only the requested scope; avoid drive-by refactors and speculative abstractions.
3. Prefer the simplest solution that preserves the invariants above. Add dependencies only when the current stack cannot reasonably solve the problem.
4. Treat the database schema and migrations as contracts. Make schema changes explicit, reversible where practical, and covered by tests.
5. Keep provider-specific AI, transcription and extraction code behind narrow interfaces so providers can be changed without rewriting the product.
6. Never invent extracted metadata, transcript text, timestamps or source content. Represent unavailable or failed extraction explicitly.
7. Do not log secrets, private user content or signed storage URLs. Never expose service-role credentials in client code.
8. If requirements are ambiguous in a way that changes data safety, user-visible behaviour or architecture, ask before making an irreversible decision. Otherwise choose the smallest reversible default and document it.

## Supabase and data

- Supabase PostgreSQL is the primary database; Supabase Storage is the primary file store.
- Use Row Level Security for user-owned data. Do not rely on UI filtering for access control.
- Keep large binary assets in Storage, not PostgreSQL rows. Store their bucket/path and metadata in the database.
- Use private buckets by default and issue short-lived signed URLs only after checking access.
- Keep original assets, extracted text, transcripts, screenshots, embeddings and AI summaries logically separate.
- Treat embeddings and summaries as derived data: they can be regenerated and must never be the sole copy of a reference.
- Add indexes based on actual query patterns. Prefer PostgreSQL full-text search and `pgvector` before introducing another search service.
- External URL fetching must defend against SSRF, private-network access, redirects to disallowed hosts, oversized responses and unsupported content types.
- Respect website access controls, platform terms, copyright and rate limits. Do not bypass authentication or paywalls.

## UX and accessibility

Before implementing a UI, define the information hierarchy, primary action, and loading, empty, error and mobile states.

- Make capture fast; do not require tags, collections or notes to save an item.
- Prefer clear labels, familiar patterns and useful defaults over extra controls.
- Give immediate feedback and make reversible actions easy to undo.
- Keep the interface uncluttered and responsive.
- Support keyboard navigation, visible focus, accessible labels, sufficient contrast, reduced motion and usable touch targets.
- Do not add decorative complexity that makes saving, finding or opening a reference slower.

## Verification before completion

1. Add or update tests for every behaviour change.
2. Run the relevant tests and the repository's available lint, typecheck and build commands. Discover exact commands from the package manifest; do not claim a gate ran if it did not.
3. Verify the changed behaviour directly. For UI work, run the app and inspect the relevant screen at desktop and mobile sizes when possible.
4. Review the diff for unrelated changes, unsafe data access, leaked secrets, missing error states and regressions.
5. When a separate read-only reviewer/subagent is available, use it to inspect the diff for bugs. Independently verify findings; fix real issues and record why a finding is not applicable. If no reviewer is available, perform and report a self-review.
6. Never report success for checks that were not run. State blockers and unverified areas plainly.

## Git and pull requests

- Work on a focused feature branch; do not commit directly to `main` unless the user explicitly requests it.
- Keep one task per branch/PR and keep the diff as small as possible.
- Before opening a PR, sync with the current base branch and run the verification gates.
- A PR description should state the problem, the change and a `Verification` section with the exact checks performed.
- Do not merge or push unverified work.

## Secrets and generated files

- Never commit `.env` files, tokens, service-role keys, credentials or real user data.
- Keep `.env.example` limited to variable names and safe placeholders.
- Do not edit generated files by hand when the source configuration or generator should be changed instead.
- Do not modify lockfiles manually; use the repository's selected package manager.

## Toolchain

- First inspect `package.json` and the lockfile to identify the selected package manager and actual scripts.
- Use the existing package manager consistently; do not mix npm, pnpm, Yarn or Bun.
- Check the installed Next.js documentation in the project dependencies before using unfamiliar or version-sensitive APIs.
- If setup, lint, typecheck, test or build commands are not yet defined, say so rather than inventing them.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
