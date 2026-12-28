# Steal — Product Requirements Document

**Status:** Discovery and design  
**Version:** 1.1  
**Product:** Web app first, with API, MCP and CLI access planned

## 1. Product vision

Steal is a personal library for things worth keeping: websites, interfaces, posts, videos, audio, images, documents, code and quick thoughts.

Users capture things with minimal effort. Steal preserves the source, extracts useful content and metadata, and makes the collection searchable. Later, the user—or an authorised AI agent—can retrieve a reference and use it as context or inspiration while working.

**Core promise:** Save anything. Find it later. Use it anywhere.

The library is the product. AI helps process and retrieve it; AI summaries must never replace the original source.

## 2. How we will build Steal

Do not jump straight into implementation. The first work is research, followed by wireframes and fast UI experiments. The product owner is learning product design and should be involved in decisions throughout.

### Phase 1 — Research

Before designing screens:

1. Study relevant products and patterns for capture, bookmarking, visual libraries, read-it-later tools, search and agent-accessible knowledge. Examples to investigate may include Raindrop.io, Are.na, Pinterest, Eagle, Readwise Reader and other relevant products.
2. Examine real user flows, not just marketing pages: how a person saves a link or image, finds it later, views a saved item, organises it and shares it with a tool.
3. Identify what works, where friction appears and what Steal should deliberately do differently. Do not copy another product's interface.
4. Separate observed facts, design interpretations and assumptions. Cite the references used in the research.
5. Present concise findings, opportunities, trade-offs and unresolved questions to the product owner.

**Deliverable:** A short research brief and proposed core user journeys. Do not start production UI implementation until the product owner has reviewed the findings.

### Phase 2 — Wireframes and UI exploration

Define the information hierarchy and key user flows before polishing visuals. Start with low-fidelity wireframes for:

- Capture / quick add.
- Inbox and all references.
- Reference detail view.
- Search results and filters.
- Collections.
- Agent-oriented reference retrieval, where it affects the human UX.

Keep the first exploration focused on the most important flow: a user saves an interesting website and can find and inspect it later.

#### Required: use UI Lab for rapid UI experiments

The product owner has an existing project for fast UI iteration:

- Repository: https://github.com/Utkarshchaudhary009/ui-lab
- Hosted gallery: https://ui-lab-psi.vercel.app
- UI Lab README and CLI documentation: https://github.com/Utkarshchaudhary009/ui-lab#readme

Use UI Lab to create and compare disposable React component previews before implementing selected UI in Steal.

Agent instructions:

1. Inspect the UI Lab README and current CLI instructions first; do not assume commands or behaviour from memory.
2. Check whether `uilab` is available. If it is not, follow the documented installation steps. Do not invent or request that a token be committed to the repository. Use an already configured `UI_LAB_TOKEN`; if authentication is unavailable, create local previews only when the UI Lab supports that workflow and report the blocker.
3. Build small, focused previews rather than a complete application. Explore meaningfully different layout options when a decision is uncertain.
4. Publish previews with clear titles and tags using the documented `uilab publish` command. Include the resulting preview URLs in the handoff.
5. Inspect each preview at mobile (390px), tablet (768px) and desktop (1280px) widths using UI Lab's viewport controls.
6. Ask the product owner to review the options. Record the selected direction and feedback before translating it into production components.
7. Clean up obsolete experiments when they are no longer useful. Do not modify the UI Lab product itself as part of Steal work.

**Deliverable:** Reviewed wireframes and UI Lab preview links, with a recorded design decision. UI Lab previews are experiments, not production code.

### Phase 3 — Validate the first experience

Walk through the proposed design using realistic examples:

- Save a website with no required tags or notes.
- Save a screenshot or image.
- Add a quick text thought.
- Open a saved reference and understand what Steal captured.
- Find the reference again using search.

Check loading, success, empty, error and mobile states. Remove unnecessary steps before implementation.

**Deliverable:** Product-owner-approved MVP flow and a small set of UI decisions.

### Phase 4 — Technical design and implementation

Only after the initial flows are understood, define the minimum database schema and implementation plan. Treat early schema decisions as hypotheses that can evolve through explicit migrations—not as a complete final schema.

Implement in small vertical slices. Each slice should work end-to-end, be tested and be reviewed before expanding scope.

## 3. Primary user and jobs to be done

The initial user is a curious person who frequently encounters useful or inspiring material while browsing, watching, reading or working, and wants to reuse it later.

Key jobs:

- Capture something immediately without deciding where it belongs.
- Preserve enough of the original source to make it useful later.
- Find an item even when the user has forgotten its exact title or URL.
- Give an AI agent access to selected saved references while coding, researching or creating.

## 4. Core product principles

- **Capture first, organise later:** tags, collections and notes are optional at capture time.
- **Preserve provenance:** retain the original URL or uploaded file and distinguish it from extracted or AI-generated data.
- **Make everything retrievable:** search titles, metadata, extracted text, transcripts and—when useful—semantic meaning.
- **One library, multiple interfaces:** web app, API, MCP and CLI use the same underlying reference records and permissions.
- **User control:** agents may search and read by default; edits, deletes and reorganising require explicit authorisation.
- **Honest processing:** unavailable content, unsupported sources and failed extraction must be visible; never fabricate transcripts or metadata.

## 5. Core functionality

### Capture

Initial capture methods to evaluate for the MVP:

- Paste a URL.
- Add a text note.
- Upload an image or screenshot.
- Upload a document.

Browser extension, mobile share sheet, voice capture and broader platform integrations are future capture methods unless research shows one is essential to the first release.

Saving must create the reference record promptly. Processing can continue in the background.

### Content processing

Use type-specific processors that create structured metadata and searchable content while preserving the source.

- **Websites:** title, description, canonical URL, Open Graph data, favicon, readable page content, headings, capture timestamp and—where appropriate—a screenshot.
- **Video:** title, platform/source metadata, description, thumbnail, duration and transcript with timestamps when accessible or supplied by a permitted transcription workflow.
- **Audio:** transcript, timestamps and detected language when available.
- **Images:** original image, OCR text and optional visual description.
- **Documents:** original file, extracted text, headings and page references where supported.
- **Text notes:** original user-entered text and creation time.

Processing must be asynchronous, retryable and safe to repeat. Respect platform terms, access controls, copyright and rate limits. Do not bypass paywalls or authentication.

### Library

The first library experience should make it easy to see recent captures, browse all references, open a reference, search and create simple collections. Do not force a complex folder or tagging system before user behaviour justifies it.

### Search

Plan for a combination of:

- Keyword search across titles, metadata and extracted text.
- Filters such as content type, date, tags and collection.
- Semantic search when there is enough content and a demonstrated use case.

Search results must show why an item matched and link to the saved reference and original source.

### Agent access

Expose the same user-owned library through authenticated API endpoints and an MCP server. The CLI can follow once the API is stable.

Candidate MCP capabilities:

- Search references.
- Get reference metadata.
- Get extracted content.
- Get transcript segments.
- Get image/screenshot asset information.
- List and read collections.
- Add a reference or note, subject to user-granted permissions.

An agent should receive source URLs, useful excerpts and provenance—not just an AI summary. Scope and permissions must be explicit.

## 6. Technical direction

These are current preferences, not a reason to over-engineer before research and prototyping:

- **Web application:** Next.js (confirm the version and project setup when scaffolding).
- **Database:** Supabase PostgreSQL.
- **File storage:** Supabase Storage.
- **Authentication:** Clerk (provisioned via Vercel Integrations) with native Supabase Third-Party Auth so PostgreSQL RLS enforces ownership via the verified session JWT `sub` claim.
- **Search:** PostgreSQL full-text search first; `pgvector` for semantic search when needed.
- **Agent access:** API first, then MCP on the same service layer.
- **CLI:** later, using the same API.
- **Background processing:** a queue/worker approach selected based on hosting constraints and processing needs.

Do not add another database, search service or microservice without evidence that Supabase/PostgreSQL cannot meet the requirement.

## 7. Data model direction — provisional

Do not lock the complete schema before the capture and retrieval flows are validated. Start with the smallest model that supports the first vertical slice.

Likely concepts:

- **references:** canonical user-owned item, type, source URL, title, notes, status and timestamps.
- **reference_assets:** original uploads and derived assets stored in Supabase Storage, with storage paths and metadata in PostgreSQL.
- **extracted_content:** readable page/document text and structured extraction, separated from source data.
- **transcripts:** timestamped segments associated with a video or audio reference.
- **collections** and **collection_references:** optional user-created grouping.
- **tags** and **reference_tags:** optional labels if the UX validates their value.
- **processing_jobs:** status, attempts and safe retry information.
- **search_chunks / embeddings:** derived, regenerable data added when semantic retrieval is implemented.

All user-owned rows must be protected with Supabase Row Level Security. Store large binary files in Storage, not database rows. Keep original source material, user annotations and AI-generated enrichment distinguishable.

## 8. MVP success criteria

The MVP should prove the complete core loop, not the entire long-term vision:

1. A user can save a URL, text note and image or document with minimal friction.
2. The item appears in the library before background processing finishes.
3. Website metadata and readable content are extracted when accessible.
4. Original sources and uploaded files remain preserved.
5. A user can browse and find saved items again.
6. Processing state and failures are understandable and retryable.
7. User data is private and access-controlled.

Video/audio transcription, semantic search, browser extension, native mobile app, MCP and CLI should be prioritised after the initial research and first end-to-end capture/search experience. The product vision includes them, but they should not delay proving the foundation.

## 9. Definition of done for each task

- The scope and expected behaviour are clear.
- Relevant UI has been prototyped in UI Lab when it changes a user-facing flow.
- The product owner has reviewed material design decisions.
- Tests cover changed behaviour.
- Relevant lint, typecheck, tests and build commands have run.
- The changed flow has been checked directly, including mobile and failure states where relevant.
- No secrets, private user content or unverified claims are committed.

## 10. The immediate next task

**Do research first. Do not scaffold the full application yet.**

Produce a concise research brief on capture, personal reference libraries, search and agent-accessible context. Recommend the first user journey to prototype. Then create low-fidelity wireframes and UI Lab previews for the save-website → inspect-reference → find-it-again flow. Present the findings and preview links to the product owner for review before production implementation.
