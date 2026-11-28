export type AiProviderName = "gemini" | "groq" | "openrouter";

export const AI_PROVIDER_ORDER: readonly AiProviderName[] = [
  "gemini",
  "groq",
  "openrouter",
] as const;

export type AiAttemptErrorReason =
  | "missing_api_key"
  | "rate_limit"
  | "server_error"
  | "timeout"
  | "network_error"
  | "auth_error"
  | "bad_request"
  | "unreadable_response"
  | "invalid_json"
  | "validation_failed";

/**
 * Non-secret telemetry record for a single provider attempt.
 * Never stores prompts, raw provider bodies, or API keys.
 */
export interface AiProviderAttempt {
  provider: AiProviderName;
  model: string;
  ok: boolean;
  statusCode?: number;
  reason?: AiAttemptErrorReason;
  latencyMs: number;
}

export interface AiGenerationConfig {
  temperature?: number;
  maxOutputTokens?: number;
}

export type AiValidationResult<T> =
  | { valid: true; value: T }
  | { valid: false; reason?: string };

export type AiOutputValidator<T> = (parsed: unknown) => AiValidationResult<T>;

export interface GenerateStructuredJsonOptions<T> {
  systemPrompt: string;
  userPrompt: string;
  validate: AiOutputValidator<T>;
  generation?: AiGenerationConfig;
  timeoutMs?: number;
  providers?: readonly AiProviderName[];
  /** Optional fetch implementation for deterministic unit tests (defaults to global fetch). */
  fetchImpl?: typeof fetch;
}

export interface AiRouterMetadata {
  providerUsed: AiProviderName | null;
  modelUsed: string | null;
  attempts: AiProviderAttempt[];
  fallbackUsed: boolean;
  latencyMs: number;
}

export interface AiRouterSuccess<T> {
  ok: true;
  data: T;
  metadata: AiRouterMetadata;
}

export type AiRouterFailureCode =
  | "INVALID_ROUTER_INPUT"
  | "NO_PROVIDERS_CONFIGURED"
  | "ALL_PROVIDERS_FAILED";

export interface AiRouterFailure {
  ok: false;
  code: AiRouterFailureCode;
  error: string;
  metadata: AiRouterMetadata;
}

export type AiRouterResult<T> = AiRouterSuccess<T> | AiRouterFailure;

export interface AiProviderCallInput {
  apiKey: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  generation: Required<AiGenerationConfig>;
  timeoutMs: number;
  fetchImpl: typeof fetch;
}

export type AiProviderCallResult =
  | {
      ok: true;
      rawText: string;
      statusCode: number;
    }
  | {
      ok: false;
      reason: Exclude<
        AiAttemptErrorReason,
        "missing_api_key" | "invalid_json" | "validation_failed"
      >;
      statusCode?: number;
    };

export interface AiProviderEnvStatus {
  provider: AiProviderName;
  configured: boolean;
  model: string;
}

export interface AiEnvStatus {
  providers: Record<AiProviderName, AiProviderEnvStatus>;
  configuredCount: number;
  hasAnyProvider: boolean;
}
