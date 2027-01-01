import {
  DEFAULT_PROTOCOL_VERSION,
  handleMcpPayload,
  isAllowedMcpOrigin,
  isSupportedProtocolVersion,
  JSON_RPC_ERRORS,
  jsonRpcError,
  MAX_MCP_BODY_BYTES,
  SUPPORTED_PROTOCOL_VERSIONS,
} from "./server.ts";
import type { McpAuthContext } from "./tools.ts";

export const MCP_NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
} as const;

export type McpHttpAuthResult =
  | ({ ok: true } & McpAuthContext)
  | { ok: false; response: Response };

export function mcpMethodNotAllowedResponse(): Response {
  return new Response(null, {
    status: 405,
    headers: {
      Allow: "POST",
      ...MCP_NO_STORE_HEADERS,
    },
  });
}

function jsonRpcResponse(
  body: unknown,
  status: number,
  protocolVersion?: string,
): Response {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    ...MCP_NO_STORE_HEADERS,
  };
  if (protocolVersion) {
    headers["MCP-Protocol-Version"] = protocolVersion;
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function hasJsonContentType(request: Request): boolean {
  const contentType = request.headers.get("content-type");
  if (!contentType) return true;
  const mediaType = contentType.split(";")[0]?.trim().toLowerCase();
  return mediaType === "application/json";
}

async function readBodyWithLimit(
  request: Request,
  maxBytes: number,
): Promise<
  | { ok: true; text: string }
  | { ok: false; reason: "too_large" | "invalid_utf8" }
> {
  const contentLengthRaw = request.headers.get("content-length");
  if (contentLengthRaw) {
    const contentLength = Number.parseInt(contentLengthRaw, 10);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      return { ok: false, reason: "too_large" };
    }
  }

  const decoder = new TextDecoder("utf-8", { fatal: true });

  if (!request.body) {
    const buf = await request.arrayBuffer();
    if (buf.byteLength > maxBytes) {
      return { ok: false, reason: "too_large" };
    }
    try {
      return { ok: true, text: decoder.decode(buf) };
    } catch {
      return { ok: false, reason: "invalid_utf8" };
    }
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        return { ok: false, reason: "too_large" };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return {
      ok: true,
      text: decoder.decode(merged),
    };
  } catch {
    return { ok: false, reason: "invalid_utf8" };
  }
}

export async function handleMcpHttpRequest(
  request: Request,
  authenticate: () => Promise<McpHttpAuthResult>,
  options?: { onJobQueued?: McpAuthContext["onJobQueued"] },
): Promise<Response> {
  if (!isAllowedMcpOrigin(request)) {
    return jsonRpcResponse(
      jsonRpcError(null, JSON_RPC_ERRORS.FORBIDDEN, "Origin not allowed"),
      403,
    );
  }

  const auth = await authenticate();
  if (!auth.ok) {
    auth.response.headers.set(
      "Cache-Control",
      MCP_NO_STORE_HEADERS["Cache-Control"],
    );
    return auth.response;
  }

  const hasProtocolHeader = request.headers.has("mcp-protocol-version");
  const protocolHeader = request.headers.get("mcp-protocol-version")?.trim();
  if (
    hasProtocolHeader &&
    (!protocolHeader || !isSupportedProtocolVersion(protocolHeader))
  ) {
    return jsonRpcResponse(
      jsonRpcError(
        null,
        JSON_RPC_ERRORS.INVALID_REQUEST,
        `Unsupported MCP-Protocol-Version. Supported: ${SUPPORTED_PROTOCOL_VERSIONS.join(", ")}`,
      ),
      400,
    );
  }

  if (!hasJsonContentType(request)) {
    return jsonRpcResponse(
      jsonRpcError(
        null,
        JSON_RPC_ERRORS.INVALID_REQUEST,
        "Content-Type must be application/json",
      ),
      415,
    );
  }

  const rawBody = await readBodyWithLimit(request, MAX_MCP_BODY_BYTES);
  if (!rawBody.ok) {
    if (rawBody.reason === "invalid_utf8") {
      return jsonRpcResponse(
        jsonRpcError(null, JSON_RPC_ERRORS.PARSE_ERROR, "Parse error"),
        400,
      );
    }
    return jsonRpcResponse(
      jsonRpcError(
        null,
        JSON_RPC_ERRORS.INVALID_REQUEST,
        `Request body exceeds ${MAX_MCP_BODY_BYTES} bytes`,
      ),
      413,
    );
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody.text);
  } catch {
    return jsonRpcResponse(
      jsonRpcError(null, JSON_RPC_ERRORS.PARSE_ERROR, "Parse error"),
      400,
    );
  }

  const outcome = await handleMcpPayload(payload, {
    supabase: auth.supabase,
    userId: auth.userId,
    authMethod: auth.authMethod,
    scopes: auth.scopes,
    onJobQueued: options?.onJobQueued ?? auth.onJobQueued,
  });

  if (outcome.status === 202) {
    return new Response(null, {
      status: 202,
      headers: {
        ...MCP_NO_STORE_HEADERS,
        "MCP-Protocol-Version": protocolHeader || DEFAULT_PROTOCOL_VERSION,
      },
    });
  }

  return jsonRpcResponse(
    outcome.body,
    outcome.status,
    outcome.protocolVersion ?? (protocolHeader || DEFAULT_PROTOCOL_VERSION),
  );
}
