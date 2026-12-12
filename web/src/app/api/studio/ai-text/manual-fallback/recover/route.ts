import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE_NAME, verifySessionToken } from "@/lib/auth";
import { recoverStaleManualFallbacks } from "@/lib/ai/manual-fallback-runner";
import { consumeAiRateLimit, deriveAiRateLimitKey } from "@/lib/ai/rate-limit";
import { getSupabaseEnvStatus } from "@/lib/supabase/server";
import {
  isPlainObject,
  mapWorkerGovernanceRpcError,
  NO_STORE_HEADERS,
  parseBoundedJsonBody,
  workerJsonErrorResponse,
  workerJsonSuccessResponse,
} from "@/lib/worker-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_RECOVER_BODY_BYTES = 4 * 1024; // 4 KB

/**
 * POST /api/studio/ai-text/manual-fallback/recover
 *
 * CEO-only, rate-limited endpoint invoking Migration 008
 * `public.studio_recover_stale_manual_fallbacks()` via `recoverStaleManualFallbacks()`.
 *
 * Security & Governance Invariants:
 * - CEO session cookie ONLY (never accepts Worker Bearer token).
 * - Strict Content-Type: application/json & empty JSON object `{}` body ONLY:
 *   rejects any client-supplied policy or target attempt parameters.
 * - ZERO direct DB writes and ZERO provider execution.
 * - Fails closed on RPC error, transport failure, or malformed RPC payload.
 */
export async function POST(request: NextRequest) {
  const sessionToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const isAuthenticated = await verifySessionToken(sessionToken);

  if (!isAuthenticated || !sessionToken) {
    return NextResponse.json(
      {
        ok: false,
        code: "UNAUTHORIZED",
        error: "Akses ditolak. Login CEO diperlukan.",
      },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  const rateLimitKey = deriveAiRateLimitKey(sessionToken);
  const limitDecision = consumeAiRateLimit(rateLimitKey);
  if (!limitDecision.allowed) {
    return workerJsonErrorResponse(
      429,
      "RATE_LIMITED",
      `Terlalu banyak permintaan. Coba lagi dalam ${limitDecision.retryAfterSeconds} detik.`,
      { "Retry-After": String(limitDecision.retryAfterSeconds) }
    );
  }

  const envStatus = getSupabaseEnvStatus();
  if (!envStatus.hasUrl || !envStatus.hasServerSecretKey) {
    return workerJsonErrorResponse(
      503,
      "SERVICE_UNAVAILABLE",
      "Konfigurasi database studio belum tersedia."
    );
  }

  const parsedBody = await parseBoundedJsonBody(request, MAX_RECOVER_BODY_BYTES);
  if (!parsedBody.ok) {
    return parsedBody.response;
  }

  const rawBody = parsedBody.body;
  if (!isPlainObject(rawBody)) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "Body permintaan pemulihan harus berupa objek JSON kosong {}."
    );
  }

  const keys = Object.keys(rawBody);
  if (keys.length > 0) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      `Parameter '${keys[0]}' tidak diizinkan; kebijakan pemulihan ditentukan sepenuhnya oleh server.`
    );
  }

  try {
    const result = await recoverStaleManualFallbacks();

    if (result.ok) {
      return workerJsonSuccessResponse(
        {
          ok: true,
          recovered_count: result.recovered_count,
          recovered_draining_count: result.recovered_draining_count,
          recovered_expired_count: result.recovered_expired_count,
          recovered_attempt_ids: result.recovered_attempt_ids,
        },
        200
      );
    }

    if (result.kind === "rpc_error") {
      return mapWorkerGovernanceRpcError(result.rpcError);
    }

    return workerJsonErrorResponse(
      500,
      "INTERNAL_ERROR",
      "Gagal memulihkan percobaan manual fallback yang kedaluwarsa."
    );
  } catch (err) {
    console.error(
      "[api/studio/ai-text/manual-fallback/recover] Unexpected error:",
      err instanceof Error ? err.name : "UNKNOWN_ERROR"
    );
    return workerJsonErrorResponse(
      500,
      "INTERNAL_ERROR",
      "Gagal memulihkan percobaan manual fallback yang kedaluwarsa."
    );
  }
}
