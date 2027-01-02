import { after } from "next/server";
import { runScheduledProcessing } from "@/lib/ai/processor";
import {
  handleMcpHttpRequest,
  mcpMethodNotAllowedResponse,
} from "@/lib/mcp/http";
import { requireAuthenticatedSupabase } from "@/lib/supabase/api-auth";

export const maxDuration = 300;

export async function POST(request: Request) {
  return handleMcpHttpRequest(
    request,
    () =>
      requireAuthenticatedSupabase({
        requiredAnyScope: ["references:read", "references:write"],
      }),
    {
      onJobQueued: (job) => {
        after(() => runScheduledProcessing(job));
      },
    },
  );
}

export function GET() {
  return mcpMethodNotAllowedResponse();
}

export function DELETE() {
  return mcpMethodNotAllowedResponse();
}
