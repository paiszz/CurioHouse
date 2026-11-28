import "server-only";
import {
  AI_PROVIDER_ORDER,
  type AiEnvStatus,
  type AiProviderEnvStatus,
  type AiProviderName,
} from "@/lib/ai/types";

/**
 * Verified default model IDs per provider (overridable via optional env vars):
 * - Gemini: `gemini-2.5-flash` (official Gemini REST generateContent model)
 * - Groq: `llama-3.3-70b-versatile` (official Groq OpenAI-compatible JSON mode model)
 * - OpenRouter: `openrouter/free` (official OpenRouter zero-cost free models router)
 */
export const DEFAULT_AI_MODELS: Record<AiProviderName, string> = {
  gemini: "gemini-2.5-flash",
  groq: "llama-3.3-70b-versatile",
  openrouter: "openrouter/free",
};

const PROVIDER_ENV_KEYS: Record<
  AiProviderName,
  { apiKeyVar: string; modelVar: string }
> = {
  gemini: { apiKeyVar: "GEMINI_API_KEY", modelVar: "GEMINI_MODEL" },
  groq: { apiKeyVar: "GROQ_API_KEY", modelVar: "GROQ_MODEL" },
  openrouter: {
    apiKeyVar: "OPENROUTER_API_KEY",
    modelVar: "OPENROUTER_MODEL",
  },
};

function assertServerOnly(callerName: string): void {
  if (typeof window !== "undefined") {
    throw new Error(`${callerName} may only be invoked on the server.`);
  }
}

function readTrimmedEnv(name: string): string | null {
  const value = process.env[name]?.trim();
  return value && value.length > 0 ? value : null;
}

export interface ResolvedAiProviderConfig {
  provider: AiProviderName;
  apiKey: string | null;
  model: string;
}

/**
 * Resolves server-only API key and model ID for a single AI provider.
 * Callers MUST NEVER log, serialize, or return `apiKey` to clients.
 */
export function getAiProviderConfig(
  provider: AiProviderName
): ResolvedAiProviderConfig {
  assertServerOnly("getAiProviderConfig");
  const { apiKeyVar, modelVar } = PROVIDER_ENV_KEYS[provider];
  const apiKey = readTrimmedEnv(apiKeyVar);
  const model = readTrimmedEnv(modelVar) ?? DEFAULT_AI_MODELS[provider];

  return { provider, apiKey, model };
}

/**
 * Non-sensitive boolean presence check for all 3 AI providers.
 * Never returns or logs API key values.
 */
export function getAiEnvStatus(): AiEnvStatus {
  assertServerOnly("getAiEnvStatus");

  const providers = {} as Record<AiProviderName, AiProviderEnvStatus>;
  let configuredCount = 0;

  for (const provider of AI_PROVIDER_ORDER) {
    const cfg = getAiProviderConfig(provider);
    const configured = cfg.apiKey !== null;
    if (configured) configuredCount += 1;
    providers[provider] = {
      provider,
      configured,
      model: cfg.model,
    };
  }

  return {
    providers,
    configuredCount,
    hasAnyProvider: configuredCount > 0,
  };
}
