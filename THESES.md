# Steal — Theses

The working beliefs behind Steal. Each thesis states what the product optimises for and what it refuses to compromise.

## 1. The library is the product

AI is a way to process, search and use the library—not a replacement for the original material. Every feature is judged by whether it makes saving, finding or reusing a reference better.

## 2. Capture first, organise later

Saving must be immediate. Tags, collections and notes are optional at capture time. A reference must be saved and visible before background processing finishes.

## 3. Preserve the source

Original URLs and uploaded files are kept intact. Source data, extracted content, user annotations and AI-generated enrichment stay distinguishable. Embeddings and summaries are derived data: regenerable, never the sole copy.

## 4. One reference, many interfaces

The web app, API, MCP server and CLI operate on the same canonical reference ID and the same permissions. The library is portable across every interface a user or agent uses.

## 5. Retrieval must show its evidence

Search results link back to the original reference and identify why they matched. An agent receives source URLs, excerpts and provenance—not just a summary.

## 6. Private by default, user control always

User data is owned by the user and protected at the database and server boundaries, not by UI filtering. Agents may search and read by default; overwriting, deleting or reorganising requires explicit authorisation.

## 7. Honest processing

Never invent metadata, transcripts, timestamps or source content. Unavailable, unsupported or failed extraction is represented explicitly, and processing is asynchronous, retryable and idempotent.

## 8. Learn before building

Research real user flows, prototype in UI Lab, and validate the save → inspect → find-again journey before production implementation. Low-fidelity wireframes and small disposable experiments beat premature scaffolding.

## 9. Smallest stack that preserves the invariants

Supabase PostgreSQL, Storage and Row Level Security come first. PostgreSQL full-text search and `pgvector` come before another search service. Add infrastructure only when evidence shows the current stack cannot meet the requirement.

## 10. Improve in vertical slices

Each change should work end-to-end, be tested, be reviewed and preserve every invariant above. Treat schema and migrations as contracts; keep the diff as small as possible.
