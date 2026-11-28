import "server-only";
import {
  cancelResponseBodySafely,
  classifyHttpStatus,
  isAbortLikeError,
} from "@/lib/ai/providers/shared";
import type { AiProviderCallInput, AiProviderCallResult } from "@/lib/ai/types";

const GEMINI_API_BASE =
  "https://generativelanguage.googleapis.com/v1beta/models";

interface GeminiGenerateContentResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{
        text?: unknown;
      }>;
    };
  }>;
}

/**
 * Tier 1 — Google Gemini REST API (`generateContent`) adapter using native `fetch`.
 * Passes API key via `x-goog-api-key` header (never in URL query string).
 */
export async function callGeminiProvider(
  input: AiProviderCallInput
): Promise<AiProviderCallResult> {
  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => {
    controller.abort(new Error("AI_PROVIDER_TIMEOUT"));
  }, input.timeoutMs);

  const url = `${GEMINI_API_BASE}/${encodeURIComponent(input.model)}:generateContent`;

  try {
    const response = await input.fetchImpl(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": input.apiKey,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: input.systemPrompt }],
        },
        contents: [
          {
            role: "user",
            parts: [{ text: input.userPrompt }],
          },
        ],
        generationConfig: {
          responseMimeType: "application/json",
          temperature: input.generation.temperature,
          maxOutputTokens: input.generation.maxOutputTokens,
        },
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

    let payload: GeminiGenerateContentResponse;
    try {
      payload = (await response.json()) as GeminiGenerateContentResponse;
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

    const parts = payload?.candidates?.[0]?.content?.parts;
    const text = Array.isArray(parts)
      ? parts
          .map((p) => (typeof p?.text === "string" ? p.text : ""))
          .join("")
          .trim()
      : "";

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
