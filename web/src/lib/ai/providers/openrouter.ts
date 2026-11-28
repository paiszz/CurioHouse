import "server-only";
import type { AiProviderCallInput, AiProviderCallResult } from "@/lib/ai/types";

const OPENROUTER_CHAT_COMPLETIONS_URL =
  "https://openrouter.ai/api/v1/chat/completions";
const CURIOHOUSE_APP_REFERER = "https://curiohouse.ridwanfaiz.web.id";
const CURIOHOUSE_APP_TITLE = "CurioHouse";

interface OpenRouterResponse {
  choices?: Array<{
    message?: {
      content?: unknown;
    };
  }>;
}

function classifyHttpStatus(
  status: number
): Exclude<
  Extract<AiProviderCallResult, { ok: false }>["reason"],
  "timeout" | "network_error" | "unreadable_response"
> {
  if (status === 429) return "rate_limit";
  if (status >= 500) return "server_error";
  if (status === 401 || status === 403) return "auth_error";
  return "bad_request";
}

function isAbortLikeError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = "name" in err ? String(err.name) : "";
  return name === "AbortError" || name === "TimeoutError";
}

/**
 * Tier 3 — OpenRouter OpenAI-compatible `chat/completions` adapter using native `fetch`.
 * Includes official OpenRouter application identification headers (`HTTP-Referer`, `X-Title`).
 */
export async function callOpenRouterProvider(
  input: AiProviderCallInput
): Promise<AiProviderCallResult> {
  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => {
    controller.abort(new Error("AI_PROVIDER_TIMEOUT"));
  }, input.timeoutMs);

  try {
    const response = await input.fetchImpl(OPENROUTER_CHAT_COMPLETIONS_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${input.apiKey}`,
        "HTTP-Referer": CURIOHOUSE_APP_REFERER,
        "X-Title": CURIOHOUSE_APP_TITLE,
      },
      body: JSON.stringify({
        model: input.model,
        messages: [
          { role: "system", content: input.systemPrompt },
          { role: "user", content: input.userPrompt },
        ],
        temperature: input.generation.temperature,
        max_tokens: input.generation.maxOutputTokens,
        response_format: { type: "json_object" },
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      return {
        ok: false,
        reason: classifyHttpStatus(response.status),
        statusCode: response.status,
      };
    }

    let payload: OpenRouterResponse;
    try {
      payload = (await response.json()) as OpenRouterResponse;
    } catch {
      return {
        ok: false,
        reason: "unreadable_response",
        statusCode: response.status,
      };
    }

    const content = payload?.choices?.[0]?.message?.content;
    const text = typeof content === "string" ? content.trim() : "";

    if (!text) {
      return {
        ok: false,
        reason: "unreadable_response",
        statusCode: response.status,
      };
    }

    return {
      ok: true,
      rawText: text,
      statusCode: response.status,
    };
  } catch (err) {
    if (controller.signal.aborted || isAbortLikeError(err)) {
      return { ok: false, reason: "timeout" };
    }
    return { ok: false, reason: "network_error" };
  } finally {
    clearTimeout(timeoutHandle);
  }
}
