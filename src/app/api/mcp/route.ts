import {
  handleMcpHttpRequest,
  mcpMethodNotAllowedResponse,
} from "@/lib/mcp/http";
import { requireAuthenticatedSupabase } from "@/lib/supabase/api-auth";

export async function POST(request: Request) {
  return handleMcpHttpRequest(request, () =>
    requireAuthenticatedSupabase({
      requiredAnyScope: ["references:read", "references:write"],
    }),
  );
}

export function GET() {
  return mcpMethodNotAllowedResponse();
}

export function DELETE() {
  return mcpMethodNotAllowedResponse();
}
