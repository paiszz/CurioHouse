import "server-only";
import type { AiProviderCallResult } from "@/lib/ai/types";

export type HttpFailureReason = Exclude<
  Extract<AiProviderCallResult, { ok: false }>["reason"],
  "timeout" | "network_error" | "unreadable_response"
>;

/**
 * Classifies non-2xx HTTP status codes uniformly across all AI providers.
 */
export function classifyHttpStatus(status: number): HttpFailureReason {
  if (status === 429) return "rate_limit";
  if (status >= 500) return "server_error";
  if (status === 401 || status === 403) return "auth_error";
  return "bad_request";
}

/**
 * Detects AbortController / Fetch timeout abort errors safely.
 */
export function isAbortLikeError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = "name" in err ? String(err.name) : "";
  return name === "AbortError" || name === "TimeoutError";
}

/**
 * Cancels an unconsumed HTTP response body safely so undici/Node.js sockets
 * are released promptly without ever masking the primary provider error.
 */
export async function cancelResponseBodySafely(
  response: Response
): Promise<void> {
  try {
    if (response.body && !response.bodyUsed) {
      await response.body.cancel();
    }
  } catch {
    // Intentionally ignored so body-cancel failure never masks primary error
  }
}

/**
 * Extracts text from an OpenAI-compatible `choices[0].message.content` field.
 * Supports:
 * - plain `string`
 * - array of structured text parts `{ type: "text", text: "..." }`
 *
 * Rejects unknown/non-text shapes instead of coercing arbitrary objects to string.
 */
export function extractOpenAiMessageText(content: unknown): string | null {
  if (typeof content === "string") {
    const trimmed = content.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  if (Array.isArray(content)) {
    const chunks: string[] = [];
    for (const part of content) {
      if (
        part &&
        typeof part === "object" &&
        !Array.isArray(part) &&
        (part as Record<string, unknown>).type === "text" &&
        typeof (part as Record<string, unknown>).text === "string"
      ) {
        chunks.push((part as { text: string }).text);
      }
    }
    const joined = chunks.join("").trim();
    return joined.length > 0 ? joined : null;
  }

  return null;
}

/**
 * Ensures the system prompt mentions JSON (required by Groq JSON Object Mode)
 * without destructively altering the caller's prompt or touching the user prompt.
 */
export function ensureJsonInstructionInSystemPrompt(
  systemPrompt: string
): string {
  if (/\bjson\b/i.test(systemPrompt)) {
    return systemPrompt;
  }
  return `${systemPrompt}\n\nRespond strictly in valid JSON format.`;
}
