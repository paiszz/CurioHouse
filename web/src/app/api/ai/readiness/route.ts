import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE_NAME, verifySessionToken } from "@/lib/auth";
import { buildAiReadinessResponse } from "@/lib/ai/readiness";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate",
};

/**
 * GET /api/ai/readiness
 *
 * Read-only configuration readiness endpoint for the 3-Tier AI Router
 * (Gemini -> Groq -> OpenRouter).
 *
 * Protected by defense-in-depth:
 *   1. Edge/Middleware CEO gate (`web/src/proxy.ts`)
 *   2. Explicit HMAC-SHA256 CEO cookie verification inside this Route Handler
 *
 * Security & Honesty contract:
 * - Never exposes API keys or secret values.
 * - Never sends live requests to external AI providers.
 * - `configured: true` indicates env presence only, NOT verified key validity.
 */
export async function GET(request: NextRequest) {
  const sessionToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const isAuthenticated = await verifySessionToken(sessionToken);

  if (!isAuthenticated) {
    return NextResponse.json(
      { ok: false, error: "Akses ditolak. Login CEO diperlukan." },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  try {
    const payload = buildAiReadinessResponse();
    return NextResponse.json(payload, {
      status: 200,
      headers: NO_STORE_HEADERS,
    });
  } catch (error) {
    console.error(
      "[api/ai/readiness] Failed to check AI env readiness:",
      error instanceof Error ? error.message : "UNKNOWN_ERROR"
    );
    return NextResponse.json(
      { ok: false, error: "Gagal memeriksa kesiapan konfigurasi AI." },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
