import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE_NAME, verifySessionToken } from "@/lib/auth";
import { consumeAiRateLimit, deriveAiRateLimitKey } from "@/lib/ai/rate-limit";
import {
  parseEvelynRequestPayload,
  runEvelynSocialManager,
} from "@/lib/ai/agents/evelyn";
import { getSupabaseEnvStatus } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate",
};

/**
 * POST /api/ai/evelyn
 *
 * CEO-authenticated, rate-limited endpoint invoking Evelyn (Social Media Manager)
 * via the 3-Tier AI Router (Gemini -> Groq -> OpenRouter).
 */
export async function POST(request: NextRequest) {
  const sessionToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const isAuthenticated = await verifySessionToken(sessionToken);

  if (!isAuthenticated || !sessionToken) {
    return NextResponse.json(
      { ok: false, error: "Akses ditolak. Login CEO diperlukan." },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  const rateLimitKey = deriveAiRateLimitKey(sessionToken);
  const limitDecision = consumeAiRateLimit(rateLimitKey);
  if (!limitDecision.allowed) {
    return NextResponse.json(
      {
        ok: false,
        error: `Terlalu banyak permintaan AI. Coba lagi dalam ${limitDecision.retryAfterSeconds} detik.`,
      },
      {
        status: 429,
        headers: {
          ...NO_STORE_HEADERS,
          "Retry-After": String(limitDecision.retryAfterSeconds),
        },
      }
    );
  }

  const envStatus = getSupabaseEnvStatus();
  if (!envStatus.hasUrl || !envStatus.hasServerSecretKey) {
    return NextResponse.json(
      { ok: false, error: "Konfigurasi database studio belum tersedia." },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Format JSON permintaan tidak valid." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const parsed = parseEvelynRequestPayload(rawBody);
  if (!parsed.valid) {
    return NextResponse.json(
      { ok: false, error: parsed.error },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  try {
    const result = await runEvelynSocialManager(parsed.payload);
    if (!result.ok) {
      return NextResponse.json(
        {
          ok: false,
          error: result.error,
          ...(result.aiMetadata ? { aiMetadata: result.aiMetadata } : {}),
          ...(result.partialPersist
            ? { partialPersist: result.partialPersist }
            : {}),
          ...(result.cleanupWarning
            ? { cleanupWarning: result.cleanupWarning }
            : {}),
        },
        { status: result.status, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(result, {
      status: 200,
      headers: NO_STORE_HEADERS,
    });
  } catch (error) {
    console.error(
      "[api/ai/evelyn] Unexpected error:",
      error instanceof Error ? error.message : "UNKNOWN_ERROR"
    );
    return NextResponse.json(
      {
        ok: false,
        error: "Gagal menjalankan penyusunan materi publikasi Evelyn.",
      },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
