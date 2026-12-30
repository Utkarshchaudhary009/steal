import { callMcpTool, listToolsForAuth, type McpAuthContext } from "./tools.ts";

export const SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-06-18",
  "2025-03-26",
] as const;

export const DEFAULT_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

export const MAX_MCP_BODY_BYTES = 256 * 1024;

export const JSON_RPC_ERRORS = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  FORBIDDEN: -32003,
} as const;

export type JsonRpcId = string | number;

export type JsonRpcErrorResponse = {
  jsonrpc: "2.0";
  id: JsonRpcId | null;
  error: {
    code: number;
    message: string;
  };
};

export type JsonRpcSuccessResponse = {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result: Record<string, unknown>;
};

export type McpHttpOutcome =
  | { status: 202; body: null; protocolVersion?: string }
  | {
      status: 200 | 400 | 403 | 500;
      body: JsonRpcSuccessResponse | JsonRpcErrorResponse;
      protocolVersion?: string;
    };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isValidRequestId(value: unknown): value is JsonRpcId {
  if (typeof value === "string") return true;
  return typeof value === "number" && Number.isFinite(value);
}

export function isSupportedProtocolVersion(version: string): boolean {
  return (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(version);
}

export function jsonRpcError(
  id: JsonRpcId | null,
  code: number,
  message: string,
): JsonRpcErrorResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: { code, message },
  };
}

export function negotiateProtocolVersion(requested?: string): string {
  if (requested && isSupportedProtocolVersion(requested)) {
    return requested;
  }
  return DEFAULT_PROTOCOL_VERSION;
}

/**
 * Checks whether an HTTP Origin header is safe for a stateless MCP endpoint.
 * Non-browser clients omitting Origin are permitted; browser requests with an
 * Origin header must match the server's own origin.
 */
export function isAllowedMcpOrigin(request: Request): boolean {
  const originHeader = request.headers.get("origin");
  if (!originHeader) return true;
  const trimmedOrigin = originHeader.trim();
  if (!trimmedOrigin || trimmedOrigin.toLowerCase() === "null") return false;

  let originUrl: URL;
  try {
    originUrl = new URL(trimmedOrigin);
  } catch {
    return false;
  }
  if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") {
    return false;
  }

  let requestUrl: URL;
  try {
    requestUrl = new URL(request.url);
  } catch {
    return false;
  }
  if (originUrl.origin === requestUrl.origin) return true;

  const forwardedHost = request.headers
    .get("x-forwarded-host")
    ?.split(",")[0]
    ?.trim();
  const rawHost = forwardedHost || request.headers.get("host")?.trim();
  if (!rawHost || /\s/.test(rawHost)) return false;

  const forwardedProto = request.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  const proto =
    forwardedProto === "http" || forwardedProto === "https"
      ? `${forwardedProto}:`
      : requestUrl.protocol;

  try {
    const derived = new URL(`${proto}//${rawHost}`);
    const normalizedRawHost = rawHost
      .toLowerCase()
      .replace(proto === "https:" ? /:443$/ : /:80$/, "");
    if (derived.host !== normalizedRawHost) return false;
    return originUrl.origin === derived.origin;
  } catch {
    return false;
  }
}

export async function handleMcpPayload(
  payload: unknown,
  auth: McpAuthContext,
): Promise<McpHttpOutcome> {
  if (!isPlainObject(payload)) {
    return {
      status: 400,
      body: jsonRpcError(
        null,
        JSON_RPC_ERRORS.INVALID_REQUEST,
        "Request body must be a JSON-RPC 2.0 object",
      ),
    };
  }

  if (payload.jsonrpc !== "2.0") {
    return {
      status: 400,
      body: jsonRpcError(
        null,
        JSON_RPC_ERRORS.INVALID_REQUEST,
        'jsonrpc must be "2.0"',
      ),
    };
  }

  const hasId = Object.hasOwn(payload, "id");
  if (hasId && !isValidRequestId(payload.id)) {
    return {
      status: 400,
      body: jsonRpcError(
        null,
        JSON_RPC_ERRORS.INVALID_REQUEST,
        "id must be a string or finite number",
      ),
    };
  }

  const requestId = hasId ? (payload.id as JsonRpcId) : null;

  if (
    typeof payload.method !== "string" ||
    payload.method.trim().length === 0
  ) {
    return {
      status: 400,
      body: jsonRpcError(
        requestId,
        JSON_RPC_ERRORS.INVALID_REQUEST,
        "method must be a non-empty string",
      ),
    };
  }

  const method = payload.method;

  if (!hasId) {
    // Notifications receive 202 Accepted with no body per Streamable HTTP spec.
    if (payload.params !== undefined && !isPlainObject(payload.params)) {
      return {
        status: 400,
        body: jsonRpcError(
          null,
          JSON_RPC_ERRORS.INVALID_PARAMS,
          "params must be an object",
        ),
      };
    }
    return { status: 202, body: null };
  }

  const id = payload.id as JsonRpcId;
  if (payload.params !== undefined && !isPlainObject(payload.params)) {
    return {
      status: 200,
      body: jsonRpcError(
        id,
        JSON_RPC_ERRORS.INVALID_PARAMS,
        "params must be an object",
      ),
    };
  }
  const params = (payload.params ?? {}) as Record<string, unknown>;

  if (method === "initialize") {
    if (
      params.protocolVersion !== undefined &&
      typeof params.protocolVersion !== "string"
    ) {
      return {
        status: 200,
        body: jsonRpcError(
          id,
          JSON_RPC_ERRORS.INVALID_PARAMS,
          "protocolVersion must be a string",
        ),
      };
    }
    const protocolVersion = negotiateProtocolVersion(
      typeof params.protocolVersion === "string"
        ? params.protocolVersion
        : undefined,
    );
    return {
      status: 200,
      protocolVersion,
      body: {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: "steal",
            version: "0.1.0",
          },
          instructions:
            "Steal personal inspiration library. Source fields, user annotations, extracted content, transcripts, and AI-generated lenses are kept separate. Always cite source URLs and evidence rather than treating AI summaries as source material.",
        },
      },
    };
  }

  if (method === "ping") {
    return {
      status: 200,
      body: {
        jsonrpc: "2.0",
        id,
        result: {},
      },
    };
  }

  if (method === "tools/list") {
    return {
      status: 200,
      body: {
        jsonrpc: "2.0",
        id,
        result: {
          tools: listToolsForAuth(auth),
        },
      },
    };
  }

  if (method === "tools/call") {
    const toolName = params.name;
    if (typeof toolName !== "string" || toolName.trim().length === 0) {
      return {
        status: 200,
        body: jsonRpcError(
          id,
          JSON_RPC_ERRORS.INVALID_PARAMS,
          "tools/call requires a non-empty string name",
        ),
      };
    }
    const toolArgs = params.arguments;
    if (toolArgs !== undefined && !isPlainObject(toolArgs)) {
      return {
        status: 200,
        body: jsonRpcError(
          id,
          JSON_RPC_ERRORS.INVALID_PARAMS,
          "tools/call arguments must be an object",
        ),
      };
    }

    try {
      const outcome = await callMcpTool(auth, toolName, toolArgs ?? {});
      if (outcome.kind === "invalid_params") {
        return {
          status: 200,
          body: jsonRpcError(
            id,
            JSON_RPC_ERRORS.INVALID_PARAMS,
            outcome.message,
          ),
        };
      }
      if (outcome.kind === "forbidden") {
        return {
          status: 403,
          body: jsonRpcError(id, JSON_RPC_ERRORS.FORBIDDEN, outcome.message),
        };
      }
      return {
        status: 200,
        body: {
          jsonrpc: "2.0",
          id,
          result: outcome.result,
        },
      };
    } catch {
      return {
        status: 200,
        body: jsonRpcError(
          id,
          JSON_RPC_ERRORS.INTERNAL_ERROR,
          "Internal server error",
        ),
      };
    }
  }

  return {
    status: 200,
    body: jsonRpcError(
      id,
      JSON_RPC_ERRORS.METHOD_NOT_FOUND,
      `Method not found: ${method}`,
    ),
  };
}
