import "server-only";
import { getAiEnvStatus } from "@/lib/ai/env";
import {
  AI_PROVIDER_ORDER,
  type AiProviderEnvStatus,
  type AiProviderName,
} from "@/lib/ai/types";

export interface AiReadinessResponseDto {
  ok: true;
  mode: "config_only";
  note: string;
  fallbackOrder: readonly AiProviderName[];
  configuredCount: number;
  hasAnyProvider: boolean;
  providers: Record<AiProviderName, AiProviderEnvStatus>;
  checkedAt: string;
}

/**
 * Builds a safe, non-secret AI readiness payload strictly from server-side
 * environment presence (`getAiEnvStatus()`).
 *
 * Never calls external AI providers, never mutates env vars, and never claims
 * that `configured: true` guarantees API key validity or live provider uptime.
 */
export function buildAiReadinessResponse(
  checkedAt: string = new Date().toISOString()
): AiReadinessResponseDto {
  const envStatus = getAiEnvStatus();

  return {
    ok: true,
    mode: "config_only",
    note: "Status hanya memeriksa keberadaan konfigurasi environment server-side, bukan validitas API key maupun ketersediaan live provider.",
    fallbackOrder: AI_PROVIDER_ORDER,
    configuredCount: envStatus.configuredCount,
    hasAnyProvider: envStatus.hasAnyProvider,
    providers: envStatus.providers,
    checkedAt,
  };
}
