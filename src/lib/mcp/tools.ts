import type { SupabaseClient } from "@supabase/supabase-js";
import {
  createReference,
  ensureUnsortedCollection,
  getCollectionById,
  getReferenceDetailById,
  listCollections,
  listReferences,
  retryReference,
  searchReferences,
} from "../db/repository.ts";
import {
  type ApiKeyScope,
  type AuthMethod,
  hasApiKeyScope,
} from "../supabase/api-auth-core.ts";
import type { ItemKind, SavedItem } from "../types.ts";
import {
  isUuid,
  parseReferenceCreate,
  VALID_ITEM_KINDS,
} from "../validation.ts";

export type McpAuthContext = {
  supabase: SupabaseClient;
  userId: string;
  authMethod: AuthMethod;
  scopes: string[] | null;
  onJobQueued?: (job: {
    referenceId: string;
    userId: string;
    jobId?: string;
  }) => void;
};

export type McpToolAnnotations = {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint?: boolean;
};

export type McpToolDefinition = {
  name: string;
  description: string;
  requiredScope: ApiKeyScope;
  inputSchema: Record<string, unknown>;
  annotations: McpToolAnnotations;
};

export type McpToolCallResult = {
  content: [{ type: "text"; text: string }];
  structuredContent: Record<string, unknown>;
  isError?: boolean;
};

export type ToolExecutionOutcome =
  | { kind: "result"; result: McpToolCallResult }
  | { kind: "invalid_params"; message: string }
  | { kind: "forbidden"; message: string };

const ITEM_KIND_FILTERS = [
  "all",
  "link",
  "note",
  "image",
  "file",
  "audio",
  "video",
] as const;

const CREATE_KINDS = ["link", "note"] as const;

export const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "search_references",
    description:
      "Search the authenticated user's Steal library by keyword, kind, or collection. Returns canonical reference IDs, source URLs, evidence tags, snippets, and separate user notes.",
    requiredScope: "references:read",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        query: {
          type: "string",
          maxLength: 200,
          description:
            "Search keywords (max 200 characters). Omit or leave empty to filter recent references.",
        },
        kind: {
          type: "string",
          enum: [...ITEM_KIND_FILTERS],
          description: "Optional reference kind filter.",
        },
        collectionId: {
          type: "string",
          format: "uuid",
          description: "Optional collection UUID filter.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 50,
          default: 20,
          description: "Maximum number of matches to return (1-50).",
        },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
  },
  {
    name: "list_references",
    description:
      "List the authenticated user's saved references in reverse chronological order with optional kind/collection filters and pagination.",
    requiredScope: "references:read",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        kind: {
          type: "string",
          enum: [...ITEM_KIND_FILTERS],
          description: "Optional reference kind filter.",
        },
        collectionId: {
          type: "string",
          format: "uuid",
          description: "Optional collection UUID filter.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          default: 25,
          description: "Maximum number of references to return (1-100).",
        },
        offset: {
          type: "integer",
          minimum: 0,
          maximum: 10000,
          default: 0,
          description: "Pagination offset (0-10000).",
        },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
  },
  {
    name: "get_reference",
    description:
      "Retrieve one saved reference by canonical UUID with strictly separated source metadata, user annotations, extracted content, transcript, AI lenses, and asset metadata.",
    requiredScope: "references:read",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id"],
      properties: {
        id: {
          type: "string",
          format: "uuid",
          description: "Canonical reference UUID.",
        },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
  },
  {
    name: "list_collections",
    description:
      "List all collections owned by the authenticated user, including the system Unsorted collection.",
    requiredScope: "references:read",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
  },
  {
    name: "get_collection",
    description:
      "Retrieve a single user-owned collection by UUID along with a paginated list of references inside it.",
    requiredScope: "references:read",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id"],
      properties: {
        id: {
          type: "string",
          format: "uuid",
          description: "Collection UUID.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          default: 50,
          description: "Maximum number of references to return (1-100).",
        },
        offset: {
          type: "integer",
          minimum: 0,
          maximum: 10000,
          default: 0,
          description: "Pagination offset (0-10000).",
        },
      },
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    },
  },
  {
    name: "add_reference",
    description:
      "Save a new link or note reference to the authenticated user's Steal library. References are saved before background processing completes.",
    requiredScope: "references:write",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["kind"],
      properties: {
        kind: {
          type: "string",
          enum: [...CREATE_KINDS],
          description: "Reference type to create (link or note).",
        },
        url: {
          type: "string",
          maxLength: 2048,
          description:
            "Public http:// or https:// URL. Required when kind is link.",
        },
        title: {
          type: "string",
          maxLength: 240,
          description: "Optional display title (max 240 characters).",
        },
        note: {
          type: "string",
          maxLength: 20000,
          description:
            "Optional user note. Notes require a non-empty title or note.",
        },
        why: {
          type: "string",
          maxLength: 2000,
          description: "Optional reason the user saved this reference.",
        },
        collectionId: {
          type: "string",
          format: "uuid",
          description:
            "Optional collection UUID owned by the authenticated user.",
        },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
    },
  },
  {
    name: "retry_reference",
    description:
      "Queue a background reprocessing job for an eligible owned reference (link, image, audio, or video).",
    requiredScope: "references:write",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id"],
      properties: {
        id: {
          type: "string",
          format: "uuid",
          description: "Canonical reference UUID to retry/reprocess.",
        },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
    },
  },
];

const TOOLS_BY_NAME = new Map<string, McpToolDefinition>(
  MCP_TOOLS.map((tool) => [tool.name, tool]),
);

export function canAccessScope(
  auth: McpAuthContext,
  requiredScope: ApiKeyScope,
): boolean {
  if (auth.authMethod === "session_token") return true;
  return hasApiKeyScope(auth.scopes, requiredScope);
}

export function listToolsForAuth(auth: McpAuthContext) {
  return MCP_TOOLS.filter((tool) =>
    canAccessScope(auth, tool.requiredScope),
  ).map(({ name, description, inputSchema, annotations }) => ({
    name,
    description,
    inputSchema,
    annotations,
  }));
}

function okResult(
  structuredContent: Record<string, unknown>,
): McpToolCallResult {
  return {
    content: [
      { type: "text", text: JSON.stringify(structuredContent, null, 2) },
    ],
    structuredContent,
  };
}

function errorResult(message: string, code?: string): McpToolCallResult {
  const structured: Record<string, unknown> = code
    ? { error: message, code }
    : { error: message };
  return {
    content: [{ type: "text", text: message }],
    structuredContent: structured,
    isError: true,
  };
}

function hasUnexpectedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): string | null {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return key;
  }
  return null;
}

function parseOptionalInt(
  value: unknown,
  field: string,
  min: number,
  max: number,
  fallback: number,
): { ok: true; value: number } | { ok: false; message: string } {
  if (value === undefined) return { ok: true, value: fallback };
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    return {
      ok: false,
      message: `${field} must be an integer between ${min} and ${max}`,
    };
  }
  return { ok: true, value };
}

function parseKindFilter(
  value: unknown,
): { ok: true; value: ItemKind | "all" } | { ok: false; message: string } {
  if (value === undefined) return { ok: true, value: "all" };
  if (typeof value !== "string") {
    return { ok: false, message: "kind must be a string" };
  }
  const normalized = value.toLowerCase();
  if (normalized !== "all" && !VALID_ITEM_KINDS.has(normalized as ItemKind)) {
    return { ok: false, message: "Invalid kind filter" };
  }
  return { ok: true, value: normalized as ItemKind | "all" };
}

function summarizeReference(item: SavedItem) {
  return {
    id: item.id,
    kind: item.kind,
    collectionId: item.collectionId,
    source: {
      title: item.title,
      sourceUrl: item.url ?? null,
      originalUrl: item.originalUrl ?? null,
      domain: item.domain ?? null,
    },
    userAnnotations: {
      userNote: item.note || null,
      why: item.why ?? null,
    },
    status: item.status,
    rawStatus: item.rawStatus ?? null,
    lastError: item.lastError ?? null,
    createdAtIso: item.createdAtIso ?? null,
    assetCount:
      (item.attachments?.length ?? 0) + (item.voiceMemo?.assetId ? 1 : 0),
    hasTranscript: Boolean(
      item.transcript?.text.trim() || item.voiceMemo?.note?.trim(),
    ),
    hasLenses: Boolean(item.lenses?.length),
  };
}

export async function callMcpTool(
  auth: McpAuthContext,
  name: string,
  rawArgs: Record<string, unknown>,
): Promise<ToolExecutionOutcome> {
  const tool = TOOLS_BY_NAME.get(name);
  if (!tool) {
    return { kind: "invalid_params", message: `Unknown tool: ${name}` };
  }

  if (!canAccessScope(auth, tool.requiredScope)) {
    return {
      kind: "forbidden",
      message: `Missing required scope: ${tool.requiredScope}`,
    };
  }

  const repoOptions = {
    serviceRole: auth.authMethod === "api_key",
    skipSignedUrls: true,
  };

  if (name === "search_references") {
    const unexpected = hasUnexpectedKeys(
      rawArgs,
      new Set(["query", "kind", "collectionId", "limit"]),
    );
    if (unexpected) {
      return {
        kind: "invalid_params",
        message: `Unexpected argument: ${unexpected}`,
      };
    }

    if (rawArgs.query !== undefined && typeof rawArgs.query !== "string") {
      return { kind: "invalid_params", message: "query must be a string" };
    }
    const query = rawArgs.query ?? "";
    if (query.length > 200) {
      return {
        kind: "invalid_params",
        message: "query must be at most 200 characters",
      };
    }

    const kindParsed = parseKindFilter(rawArgs.kind);
    if (!kindParsed.ok) {
      return { kind: "invalid_params", message: kindParsed.message };
    }

    let collectionId: string | null = null;
    if (rawArgs.collectionId !== undefined) {
      if (!isUuid(rawArgs.collectionId)) {
        return {
          kind: "invalid_params",
          message: "collectionId must be a valid UUID",
        };
      }
      collectionId = rawArgs.collectionId.toLowerCase();
    }

    const limitParsed = parseOptionalInt(rawArgs.limit, "limit", 1, 50, 20);
    if (!limitParsed.ok) {
      return { kind: "invalid_params", message: limitParsed.message };
    }

    const unsorted = await ensureUnsortedCollection(
      auth.supabase,
      auth.userId,
      repoOptions,
    );
    const matches = await searchReferences(
      auth.supabase,
      auth.userId,
      unsorted.id,
      {
        query,
        kind: kindParsed.value,
        collectionId,
        limit: limitParsed.value,
      },
      repoOptions,
    );

    return {
      kind: "result",
      result: okResult({
        count: matches.length,
        matches: matches.map((match) => ({
          ...summarizeReference(match.item),
          evidence: match.evidence,
          snippet: match.snippet ?? null,
        })),
      }),
    };
  }

  if (name === "list_references") {
    const unexpected = hasUnexpectedKeys(
      rawArgs,
      new Set(["kind", "collectionId", "limit", "offset"]),
    );
    if (unexpected) {
      return {
        kind: "invalid_params",
        message: `Unexpected argument: ${unexpected}`,
      };
    }

    const kindParsed = parseKindFilter(rawArgs.kind);
    if (!kindParsed.ok) {
      return { kind: "invalid_params", message: kindParsed.message };
    }

    let collectionId: string | null = null;
    if (rawArgs.collectionId !== undefined) {
      if (!isUuid(rawArgs.collectionId)) {
        return {
          kind: "invalid_params",
          message: "collectionId must be a valid UUID",
        };
      }
      collectionId = rawArgs.collectionId.toLowerCase();
    }

    const limitParsed = parseOptionalInt(rawArgs.limit, "limit", 1, 100, 25);
    if (!limitParsed.ok) {
      return { kind: "invalid_params", message: limitParsed.message };
    }

    const offsetParsed = parseOptionalInt(
      rawArgs.offset,
      "offset",
      0,
      10000,
      0,
    );
    if (!offsetParsed.ok) {
      return { kind: "invalid_params", message: offsetParsed.message };
    }

    const unsorted = await ensureUnsortedCollection(
      auth.supabase,
      auth.userId,
      repoOptions,
    );
    const items = await listReferences(
      auth.supabase,
      auth.userId,
      unsorted.id,
      limitParsed.value,
      {
        kind: kindParsed.value,
        collectionId,
        offset: offsetParsed.value,
        skipSignedUrls: repoOptions.skipSignedUrls,
      },
    );

    return {
      kind: "result",
      result: okResult({
        count: items.length,
        limit: limitParsed.value,
        offset: offsetParsed.value,
        items: items.map(summarizeReference),
      }),
    };
  }

  if (name === "get_reference") {
    const unexpected = hasUnexpectedKeys(rawArgs, new Set(["id"]));
    if (unexpected) {
      return {
        kind: "invalid_params",
        message: `Unexpected argument: ${unexpected}`,
      };
    }

    if (!isUuid(rawArgs.id)) {
      return {
        kind: "invalid_params",
        message: "id must be a valid UUID",
      };
    }

    const unsorted = await ensureUnsortedCollection(
      auth.supabase,
      auth.userId,
      repoOptions,
    );
    const reference = await getReferenceDetailById(
      auth.supabase,
      auth.userId,
      rawArgs.id.toLowerCase(),
      unsorted.id,
    );

    if (!reference) {
      return {
        kind: "result",
        result: errorResult("Reference not found", "NOT_FOUND"),
      };
    }

    return {
      kind: "result",
      result: okResult({ reference }),
    };
  }

  if (name === "list_collections") {
    const unexpected = hasUnexpectedKeys(rawArgs, new Set());
    if (unexpected) {
      return {
        kind: "invalid_params",
        message: `Unexpected argument: ${unexpected}`,
      };
    }

    const collections = await listCollections(
      auth.supabase,
      auth.userId,
      repoOptions,
    );

    return {
      kind: "result",
      result: okResult({
        count: collections.length,
        collections: collections.map((col) => ({
          id: col.id,
          name: col.name,
          colorId: col.colorId,
          customHex: col.customHex ?? null,
          icon: col.icon,
          isSystem: Boolean(col.isSystem),
          systemKey: col.systemKey ?? null,
          sortOrder: col.sortOrder ?? 0,
        })),
      }),
    };
  }

  if (name === "get_collection") {
    const unexpected = hasUnexpectedKeys(
      rawArgs,
      new Set(["id", "limit", "offset"]),
    );
    if (unexpected) {
      return {
        kind: "invalid_params",
        message: `Unexpected argument: ${unexpected}`,
      };
    }

    if (!isUuid(rawArgs.id)) {
      return {
        kind: "invalid_params",
        message: "id must be a valid UUID",
      };
    }

    const limitParsed = parseOptionalInt(rawArgs.limit, "limit", 1, 100, 50);
    if (!limitParsed.ok) {
      return { kind: "invalid_params", message: limitParsed.message };
    }

    const offsetParsed = parseOptionalInt(
      rawArgs.offset,
      "offset",
      0,
      10000,
      0,
    );
    if (!offsetParsed.ok) {
      return { kind: "invalid_params", message: offsetParsed.message };
    }

    const found = await getCollectionById(
      auth.supabase,
      auth.userId,
      rawArgs.id.toLowerCase(),
      {
        ...repoOptions,
        limit: limitParsed.value,
        offset: offsetParsed.value,
      },
    );

    if (!found) {
      return {
        kind: "result",
        result: errorResult("Collection not found", "NOT_FOUND"),
      };
    }

    return {
      kind: "result",
      result: okResult({
        collection: {
          id: found.collection.id,
          name: found.collection.name,
          colorId: found.collection.colorId,
          customHex: found.collection.customHex ?? null,
          icon: found.collection.icon,
          isSystem: Boolean(found.collection.isSystem),
          systemKey: found.collection.systemKey ?? null,
          sortOrder: found.collection.sortOrder ?? 0,
        },
        itemCount: found.items.length,
        limit: limitParsed.value,
        offset: offsetParsed.value,
        items: found.items.map(summarizeReference),
      }),
    };
  }

  if (name === "add_reference") {
    const unexpected = hasUnexpectedKeys(
      rawArgs,
      new Set(["kind", "url", "title", "note", "why", "collectionId"]),
    );
    if (unexpected) {
      return {
        kind: "invalid_params",
        message: `Unexpected argument: ${unexpected}`,
      };
    }

    if (
      typeof rawArgs.kind !== "string" ||
      !CREATE_KINDS.includes(rawArgs.kind as (typeof CREATE_KINDS)[number])
    ) {
      return {
        kind: "invalid_params",
        message: "kind must be 'link' or 'note'",
      };
    }

    if (rawArgs.url !== undefined && typeof rawArgs.url !== "string") {
      return { kind: "invalid_params", message: "url must be a string" };
    }
    if (typeof rawArgs.url === "string" && rawArgs.url.length > 2048) {
      return {
        kind: "invalid_params",
        message: "url must be at most 2048 characters",
      };
    }
    if (rawArgs.title !== undefined && typeof rawArgs.title !== "string") {
      return { kind: "invalid_params", message: "title must be a string" };
    }
    if (typeof rawArgs.title === "string" && rawArgs.title.length > 240) {
      return {
        kind: "invalid_params",
        message: "title must be at most 240 characters",
      };
    }
    if (rawArgs.note !== undefined && typeof rawArgs.note !== "string") {
      return { kind: "invalid_params", message: "note must be a string" };
    }
    if (typeof rawArgs.note === "string" && rawArgs.note.length > 20000) {
      return {
        kind: "invalid_params",
        message: "note must be at most 20000 characters",
      };
    }
    if (rawArgs.why !== undefined && typeof rawArgs.why !== "string") {
      return { kind: "invalid_params", message: "why must be a string" };
    }
    if (typeof rawArgs.why === "string" && rawArgs.why.length > 2000) {
      return {
        kind: "invalid_params",
        message: "why must be at most 2000 characters",
      };
    }
    if (rawArgs.collectionId !== undefined) {
      if (!isUuid(rawArgs.collectionId)) {
        return {
          kind: "invalid_params",
          message: "collectionId must be a valid UUID",
        };
      }
    }

    const parsed = parseReferenceCreate({
      kind: rawArgs.kind,
      url: rawArgs.url,
      title: rawArgs.title,
      note: rawArgs.note,
      why: rawArgs.why,
      collectionId:
        typeof rawArgs.collectionId === "string"
          ? rawArgs.collectionId.toLowerCase()
          : undefined,
    });
    if (!parsed.ok) {
      return { kind: "invalid_params", message: parsed.error };
    }

    const unsorted = await ensureUnsortedCollection(
      auth.supabase,
      auth.userId,
      repoOptions,
    );

    try {
      const item = await createReference(
        auth.supabase,
        auth.userId,
        parsed.data,
        unsorted.id,
      );
      if (item.kind === "link" && item.status === "queued") {
        auth.onJobQueued?.({ referenceId: item.id, userId: auth.userId });
      }
      return {
        kind: "result",
        result: okResult({
          item: summarizeReference(item),
        }),
      };
    } catch (err) {
      if (err instanceof Error && err.message === "INVALID_COLLECTION") {
        return {
          kind: "result",
          result: errorResult("Collection not found", "INVALID_COLLECTION"),
        };
      }
      throw err;
    }
  }

  if (name === "retry_reference") {
    const unexpected = hasUnexpectedKeys(rawArgs, new Set(["id"]));
    if (unexpected) {
      return {
        kind: "invalid_params",
        message: `Unexpected argument: ${unexpected}`,
      };
    }

    if (!isUuid(rawArgs.id)) {
      return {
        kind: "invalid_params",
        message: "id must be a valid UUID",
      };
    }

    const unsorted = await ensureUnsortedCollection(
      auth.supabase,
      auth.userId,
      repoOptions,
    );
    const result = await retryReference(
      auth.supabase,
      auth.userId,
      rawArgs.id.toLowerCase(),
      unsorted.id,
      { skipSignedUrls: true, skipHydration: true },
    );

    if (!result.ok) {
      return {
        kind: "result",
        result: {
          content: [{ type: "text", text: result.message }],
          structuredContent: {
            error: result.message,
            code: result.code,
            ...(result.activeJob ? { job: result.activeJob } : {}),
          },
          isError: true,
        },
      };
    }

    auth.onJobQueued?.({
      referenceId: result.item.id,
      userId: auth.userId,
      jobId: result.job.id,
    });

    // Return minimal write confirmation so write-only API keys cannot read stored content.
    return {
      kind: "result",
      result: okResult({
        id: result.item.id,
        kind: result.item.kind,
        status: result.item.status,
        rawStatus: result.item.rawStatus ?? null,
        job: result.job,
        ...(result.statusWarning ? { statusWarning: true } : {}),
      }),
    };
  }

  return { kind: "invalid_params", message: `Unknown tool: ${name}` };
}
