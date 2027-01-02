import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";

export const DEFAULT_OLLAMA_MODEL = "lfm3-omni-2b";

export type OllamaConfig = {
  baseURL: string;
  model: string;
  apiKey?: string;
  supportsStructuredOutputs: boolean;
};

export function isAllowedServiceBaseUrl(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed || trimmed.length > 2048) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const isLoopback =
    host === "127.0.0.1" || host === "localhost" || host === "::1";
  if (
    parsed.protocol === "https:" ||
    (parsed.protocol === "http:" && isLoopback)
  ) {
    return trimmed;
  }
  return null;
}

export function getOllamaConfig(
  env: Record<string, string | undefined> = process.env,
): OllamaConfig | null {
  const rawBaseUrl = env.OLLAMA_BASE_URL ?? "";
  const baseURL = isAllowedServiceBaseUrl(rawBaseUrl);
  if (!baseURL) return null;

  const model = (env.OLLAMA_MODEL ?? "").trim() || DEFAULT_OLLAMA_MODEL;
  const apiKey = (env.OLLAMA_API_KEY ?? "").trim() || undefined;
  const supportsStructuredOutputs =
    (env.OLLAMA_SUPPORTS_STRUCTURED_OUTPUTS ?? "").trim().toLowerCase() !==
    "false";

  return {
    baseURL,
    model,
    ...(apiKey ? { apiKey } : {}),
    supportsStructuredOutputs,
  };
}

export function createProcessingModel(
  env: Record<string, string | undefined> = process.env,
): { model: LanguageModel; modelId: string; providerName: string } | null {
  const config = getOllamaConfig(env);
  if (!config) return null;

  const providerName = "steal-ollama";
  const provider = createOpenAICompatible({
    name: providerName,
    baseURL: config.baseURL,
    ...(config.apiKey ? { apiKey: config.apiKey } : {}),
    supportsStructuredOutputs: config.supportsStructuredOutputs,
    includeUsage: true,
  });

  return {
    model: provider.chatModel(config.model),
    modelId: config.model,
    providerName,
  };
}
