import "server-only";
import { getAiProviderConfig } from "@/lib/ai/env";
import { callGeminiProvider } from "@/lib/ai/providers/gemini";
import { callGroqProvider } from "@/lib/ai/providers/groq";
import { callOpenRouterProvider } from "@/lib/ai/providers/openrouter";
import {
  AI_PROVIDER_ORDER,
  type AiGenerationConfig,
  type AiProviderAttempt,
  type AiProviderCallInput,
  type AiProviderCallResult,
  type AiProviderName,
  type AiRouterResult,
  type GenerateStructuredJsonOptions,
} from "@/lib/ai/types";

export const DEFAULT_AI_TIMEOUT_MS = 15_000;
const DEFAULT_TEMPERATURE = 0.7;
const DEFAULT_MAX_OUTPUT_TOKENS = 2048;

const PROVIDER_ADAPTERS: Record<
  AiProviderName,
  (input: AiProviderCallInput) => Promise<AiProviderCallResult>
> = {
  gemini: callGeminiProvider,
  groq: callGroqProvider,
  openrouter: callOpenRouterProvider,
};

/**
 * Parses JSON text from an LLM response in strict order:
 * 1. Direct `JSON.parse()` on the full trimmed response.
 * 2. If direct parse fails, extracts fenced markdown code blocks (preferring
 *    explicit ```json fences before generic ``` fences), even when surrounded
 *    by leading/trailing prose, and parses the extracted block.
 * 3. Returns `{ ok: false }` (`invalid_json`) if no valid JSON is found.
 *
 * Caller's `validate()` function still enforces the final output schema.
 */
export function parseJsonFromModelText(
  rawText: string
): { ok: true; value: unknown } | { ok: false } {
  const trimmed = rawText.trim();
  if (!trimmed) return { ok: false };

  // 1. Direct parse first
  try {
    return { ok: true, value: JSON.parse(trimmed) as unknown };
  } catch {
    // Fall through to fenced block extraction
  }

  // 2. Extract fenced JSON blocks (prefer explicit ```json fences over generic ```)
  const fenceRegex = /```(json)?[ \t]*\r?\n([\s\S]*?)\r?\n?[ \t]*```/gi;
  const jsonFences: string[] = [];
  const genericFences: string[] = [];

  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(trimmed)) !== null) {
    const isJsonTagged = Boolean(match[1]);
    const inner = (match[2] ?? "").trim();
    if (!inner) continue;
    if (isJsonTagged) {
      jsonFences.push(inner);
    } else {
      genericFences.push(inner);
    }
  }

  for (const candidate of [...jsonFences, ...genericFences]) {
    try {
      return { ok: true, value: JSON.parse(candidate) as unknown };
    } catch {
      // Try next fenced candidate
    }
  }

  return { ok: false };
}

function resolveProviderSequence(
  requested?: readonly AiProviderName[]
): AiProviderName[] {
  if (!requested || requested.length === 0) {
    return [...AI_PROVIDER_ORDER];
  }
  const seen = new Set<AiProviderName>();
  const ordered: AiProviderName[] = [];
  for (const p of requested) {
    if (p in PROVIDER_ADAPTERS && !seen.has(p)) {
      seen.add(p);
      ordered.push(p);
    }
  }
  return ordered;
}

function resolveGenerationConfig(
  cfg?: AiGenerationConfig
): Required<AiGenerationConfig> {
  return {
    temperature:
      typeof cfg?.temperature === "number" && Number.isFinite(cfg.temperature)
        ? Math.min(2, Math.max(0, cfg.temperature))
        : DEFAULT_TEMPERATURE,
    maxOutputTokens:
      typeof cfg?.maxOutputTokens === "number" &&
      Number.isInteger(cfg.maxOutputTokens) &&
      cfg.maxOutputTokens > 0
        ? cfg.maxOutputTokens
        : DEFAULT_MAX_OUTPUT_TOKENS,
  };
}

/**
 * Unified 3-Tier Server-Side AI Router (Gemini -> Groq -> OpenRouter).
 *
 * Automatically falls back to the next configured tier on:
 * - missing API key
 * - HTTP 429, HTTP 5xx, auth/request provider errors
 * - timeout or network error
 * - unreadable body, invalid JSON, or caller validator rejection
 *
 * Does NOT fall back on internal caller input errors (empty prompts,
 * invalid timeout, missing validator, or uncaught exception inside validator).
 * Never exposes API keys, prompts, or raw provider bodies in errors/metadata.
 */
export async function generateStructuredJson<T>(
  options: GenerateStructuredJsonOptions<T>
): Promise<AiRouterResult<T>> {
  const startedAt = Date.now();
  const attempts: AiProviderAttempt[] = [];

  const systemPrompt =
    typeof options?.systemPrompt === "string" ? options.systemPrompt.trim() : "";
  const userPrompt =
    typeof options?.userPrompt === "string" ? options.userPrompt.trim() : "";
  const timeoutMs = options?.timeoutMs ?? DEFAULT_AI_TIMEOUT_MS;

  if (
    !systemPrompt ||
    !userPrompt ||
    typeof options?.validate !== "function" ||
    typeof timeoutMs !== "number" ||
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0
  ) {
    return {
      ok: false,
      code: "INVALID_ROUTER_INPUT",
      error: "Parameter permintaan AI internal tidak valid.",
      metadata: {
        providerUsed: null,
        modelUsed: null,
        attempts,
        fallbackUsed: false,
        latencyMs: Date.now() - startedAt,
      },
    };
  }

  const sequence = resolveProviderSequence(options.providers);
  if (sequence.length === 0) {
    return {
      ok: false,
      code: "INVALID_ROUTER_INPUT",
      error: "Daftar provider AI tidak valid.",
      metadata: {
        providerUsed: null,
        modelUsed: null,
        attempts,
        fallbackUsed: false,
        latencyMs: Date.now() - startedAt,
      },
    };
  }

  const generation = resolveGenerationConfig(options.generation);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  for (let i = 0; i < sequence.length; i += 1) {
    const provider = sequence[i];
    const config = getAiProviderConfig(provider);

    if (!config.apiKey) {
      attempts.push({
        provider,
        model: config.model,
        ok: false,
        reason: "missing_api_key",
        latencyMs: 0,
      });
      continue;
    }

    const attemptStart = Date.now();
    const adapter = PROVIDER_ADAPTERS[provider];
    const callRes = await adapter({
      apiKey: config.apiKey,
      model: config.model,
      systemPrompt,
      userPrompt,
      generation,
      timeoutMs,
      fetchImpl,
    });
    const attemptLatencyMs = Date.now() - attemptStart;

    if (!callRes.ok) {
      attempts.push({
        provider,
        model: config.model,
        ok: false,
        statusCode: callRes.statusCode,
        reason: callRes.reason,
        latencyMs: attemptLatencyMs,
      });
      continue;
    }

    const parsed = parseJsonFromModelText(callRes.rawText);
    if (!parsed.ok) {
      attempts.push({
        provider,
        model: config.model,
        ok: false,
        statusCode: callRes.statusCode,
        reason: "invalid_json",
        latencyMs: attemptLatencyMs,
      });
      continue;
    }

    let validation;
    try {
      validation = options.validate(parsed.value);
    } catch {
      // Caller validator threw an internal exception — do NOT mask by falling back
      return {
        ok: false,
        code: "INVALID_ROUTER_INPUT",
        error: "Terjadi kesalahan internal saat memvalidasi output AI.",
        metadata: {
          providerUsed: null,
          modelUsed: null,
          attempts,
          fallbackUsed: attempts.length > 0,
          latencyMs: Date.now() - startedAt,
        },
      };
    }

    if (!validation || validation.valid !== true) {
      attempts.push({
        provider,
        model: config.model,
        ok: false,
        statusCode: callRes.statusCode,
        reason: "validation_failed",
        latencyMs: attemptLatencyMs,
      });
      continue;
    }

    attempts.push({
      provider,
      model: config.model,
      ok: true,
      statusCode: callRes.statusCode,
      latencyMs: attemptLatencyMs,
    });

    return {
      ok: true,
      data: validation.value,
      metadata: {
        providerUsed: provider,
        modelUsed: config.model,
        attempts,
        fallbackUsed: i > 0,
        latencyMs: Date.now() - startedAt,
      },
    };
  }

  const allMissingKeys =
    attempts.length > 0 &&
    attempts.every((a) => a.reason === "missing_api_key");

  return {
    ok: false,
    code: allMissingKeys ? "NO_PROVIDERS_CONFIGURED" : "ALL_PROVIDERS_FAILED",
    error: allMissingKeys
      ? "Konfigurasi API key AI belum tersedia di server."
      : "Layanan AI sedang sibuk atau tidak dapat menghasilkan output valid. Silakan coba lagi beberapa saat lagi.",
    metadata: {
      providerUsed: null,
      modelUsed: null,
      attempts,
      fallbackUsed: attempts.length > 1,
      latencyMs: Date.now() - startedAt,
    },
  };
}
