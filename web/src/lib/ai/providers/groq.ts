import "server-only";
import {
  cancelResponseBodySafely,
  classifyHttpStatus,
  ensureJsonInstructionInSystemPrompt,
  extractOpenAiMessageText,
  isAbortLikeError,
} from "@/lib/ai/providers/shared";
import type { AiProviderCallInput, AiProviderCallResult } from "@/lib/ai/types";

const GROQ_CHAT_COMPLETIONS_URL =
  "https://api.groq.com/openai/v1/chat/completions";

interface OpenAiCompatibleResponse {
  choices?: Array<{
    message?: {
      content?: unknown;
    };
  }>;
}

/**
 * Tier 2 — Groq OpenAI-compatible `chat/completions` adapter using native `fetch`.
 * Enforces JSON Object Mode (`response_format: { type: "json_object" }`) and ensures
 * the system prompt includes JSON instructions without altering the user prompt.
 */
export async function callGroqProvider(
  input: AiProviderCallInput
): Promise<AiProviderCallResult> {
  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => {
    controller.abort(new Error("AI_PROVIDER_TIMEOUT"));
  }, input.timeoutMs);

  const systemPrompt = ensureJsonInstructionInSystemPrompt(input.systemPrompt);

  try {
    const response = await input.fetchImpl(GROQ_CHAT_COMPLETIONS_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${input.apiKey}`,
      },
      body: JSON.stringify({
        model: input.model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: input.userPrompt },
        ],
        temperature: input.generation.temperature,
        max_tokens: input.generation.maxOutputTokens,
        response_format: { type: "json_object" },
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      await cancelResponseBodySafely(response);
      return {
        ok: false,
        reason: classifyHttpStatus(response.status),
        statusCode: response.status,
      };
    }

    let payload: OpenAiCompatibleResponse;
    try {
      payload = (await response.json()) as OpenAiCompatibleResponse;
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
