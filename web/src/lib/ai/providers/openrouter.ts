import "server-only";
import {
  cancelResponseBodySafely,
  classifyHttpStatus,
  ensureJsonInstructionInSystemPrompt,
  extractOpenAiMessageText,
  isAbortLikeError,
} from "@/lib/ai/providers/shared";
import type { AiProviderCallInput, AiProviderCallResult } from "@/lib/ai/types";

const OPENROUTER_CHAT_COMPLETIONS_URL =
  "https://openrouter.ai/api/v1/chat/completions";
const CURIOHOUSE_APP_REFERER = "https://curiohouse.ridwanfaiz.web.id";
const CURIOHOUSE_APP_TITLE = "CurioHouse";

const RESPONSE_FORMAT_UNSUPPORTED_PATTERN =
  /response_format|json_object|structured\s+output/i;

interface OpenRouterResponse {
  choices?: Array<{
    message?: {
      content?: unknown;
    };
  }>;
}

async function isResponseFormatUnsupportedError(
  response: Response
): Promise<boolean> {
  try {
    const raw = await response.text();
    // Inspect strictly in-memory without logging or returning raw provider text
    return RESPONSE_FORMAT_UNSUPPORTED_PATTERN.test(raw.slice(0, 1024));
  } catch {
    return false;
  }
}

/**
 * Tier 3 — OpenRouter OpenAI-compatible `chat/completions` adapter using native `fetch`.
 * - Includes official OpenRouter application headers (`HTTP-Referer`, `X-Title`).
 * - If a routed free model explicitly rejects `response_format` with HTTP 400,
 *   performs at most ONE targeted retry without `response_format` (never retries
 *   unrelated HTTP 400s); final JSON validation remains enforced by `router.ts`.
 */
export async function callOpenRouterProvider(
  input: AiProviderCallInput
): Promise<AiProviderCallResult> {
  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => {
    controller.abort(new Error("AI_PROVIDER_TIMEOUT"));
  }, input.timeoutMs);

  const systemPrompt = ensureJsonInstructionInSystemPrompt(input.systemPrompt);

  const sendRequest = async (includeResponseFormat: boolean) => {
    const bodyPayload: Record<string, unknown> = {
      model: input.model,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: input.userPrompt },
      ],
      temperature: input.generation.temperature,
      max_tokens: input.generation.maxOutputTokens,
    };
    if (includeResponseFormat) {
      bodyPayload.response_format = { type: "json_object" };
    }

    return input.fetchImpl(OPENROUTER_CHAT_COMPLETIONS_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${input.apiKey}`,
        "HTTP-Referer": CURIOHOUSE_APP_REFERER,
        "X-Title": CURIOHOUSE_APP_TITLE,
      },
      body: JSON.stringify(bodyPayload),
      signal: controller.signal,
    });
  };

  try {
    let response = await sendRequest(true);

    if (!response.ok) {
      if (response.status === 400) {
        const shouldRetryWithoutFormat =
          await isResponseFormatUnsupportedError(response);
        if (controller.signal.aborted) {
          return { ok: false, reason: "timeout" };
        }
        if (shouldRetryWithoutFormat) {
          response = await sendRequest(false);
        } else {
          return {
            ok: false,
            reason: "bad_request",
            statusCode: 400,
          };
        }
      } else {
        await cancelResponseBodySafely(response);
        return {
          ok: false,
          reason: classifyHttpStatus(response.status),
          statusCode: response.status,
        };
      }
    }

    if (!response.ok) {
      await cancelResponseBodySafely(response);
      return {
        ok: false,
        reason: classifyHttpStatus(response.status),
        statusCode: response.status,
      };
    }

    let payload: OpenRouterResponse;
    try {
      payload = (await response.json()) as OpenRouterResponse;
    } catch (err) {
      if (controller.signal.aborted || isAbortLikeError(err)) {
        return { ok: false, reason: "timeout" };
      }
      return {
        ok: false,
        reason: "unreadable_response",
        statusCode: response.status,
      };
    }

    const text = extractOpenAiMessageText(
      payload?.choices?.[0]?.message?.content
    );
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
