# Steal

**A personal inspiration library for humans and AI agents.**

Save the things you find interesting—websites, social posts, videos, audio, images, documents, code and quick thoughts. Steal preserves the source, extracts useful metadata and content, and makes your collection searchable and accessible through the web app, API, MCP server and CLI.

## Product principles

- **Capture first, organise later.** Saving should be quick and should not require categorisation.
- **Preserve the source.** Keep original URLs and uploaded files separate from extracted or AI-generated data.
- **Make references retrievable.** Search across titles, metadata, extracted text, transcripts and meaning.
- **Keep the library portable.** The same user-owned references should be available through the UI and agent interfaces.
- **Keep users in control.** AI can suggest and retrieve; destructive or workspace-changing actions require clear authorisation.

## Planned foundation

- **Application:** Next.js
- **Backend:** Supabase
- **Database:** Supabase PostgreSQL
- **File storage:** Supabase Storage
- **Search:** PostgreSQL full-text search and `pgvector`
- **Agent access:** MCP server and API
- **Developer access:** CLI

The implementation is being built incrementally. Check the code and migrations for the current source of truth; this README describes the product direction, not a claim that every component is already implemented.

## MCP Server

Steal exposes a stateless Streamable HTTP MCP endpoint at `POST /api/mcp` (`GET` and `DELETE` return `405 Method Not Allowed`).

- **Authentication:** Pass a user-scoped Clerk API key in `Authorization: Bearer <STEAL_API_KEY>` (or use an authenticated browser session). Unauthenticated requests return `401`.
- **Protocol versions:** `2025-06-18` (default) and `2025-03-26`.
- **Scopes:**
  - `references:read` — `search_references`, `list_references`, `get_reference`, `list_collections`, `get_collection`
  - `references:write` — `add_reference` (links and notes), `retry_reference`
  - Destructive delete, bulk overwrite, and collection reorganization tools are intentionally not exposed via MCP.
- **Provenance:** Tool outputs keep `source`, `userAnnotations`, `extractedContent`, `transcript`, `referenceLenses`, and asset metadata separate so agents always have canonical UUIDs, source URLs, and evidence rather than only AI summaries.

## Product requirements

Read [`docs/PRODUCT-PRD.md`](./docs/PRODUCT-PRD.md) for the research-first process, UI Lab workflow, product scope and provisional technical direction.

## Development

Development setup and commands will be documented here as the application scaffold is established. Read [`AGENTS.md`](./AGENTS.md) before making changes.
