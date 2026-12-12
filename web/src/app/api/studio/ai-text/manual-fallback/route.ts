import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE_NAME, verifySessionToken } from "@/lib/auth";
import { runManualFallbackAttempt } from "@/lib/ai/manual-fallback-runner";
import { consumeAiRateLimit, deriveAiRateLimitKey } from "@/lib/ai/rate-limit";
import { getSupabaseEnvStatus } from "@/lib/supabase/server";
import {
  deriveCeoAuditSessionRef,
  isPlainObject,
  isUuidString,
  mapWorkerGovernanceRpcError,
  NO_STORE_HEADERS,
  parseBoundedJsonBody,
  parseNonEmptyBoundedString,
  workerJsonErrorResponse,
  workerJsonSuccessResponse,
} from "@/lib/worker-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_MANUAL_FALLBACK_BODY_BYTES = 16 * 1024; // 16 KB
const MIN_IDEMPOTENCY_KEY_LENGTH = 8;
const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

/**
 * Exact client field allowlist.
 * Any unknown field or server-owned field (`ceo_session_ref`, `prompt`,
 * `system_prompt`, `user_prompt`, `model`, `providers`, `timeout_ms`,
 * `config_snapshot_json`, `fencing_token`, etc.) is rejected with HTTP 400.
 */
const ALLOWED_CLIENT_KEYS = new Set<string>([
  "job_id",
  "idempotency_key",
  "ceo_fallback_approved",
  "reason",
]);

/**
 * POST /api/studio/ai-text/manual-fallback
 *
 * CEO-only, rate-limited endpoint executing a single explicitly approved
 * manual 3-Tier AI fallback attempt through `runManualFallbackAttempt()`.
 *
 * Security & Governance Invariants:
 * - CEO session cookie ONLY (never accepts Worker Bearer token).
 * - Strict Content-Type: application/json & <= 16 KB payload limit.
 * - Strict key allowlist rejecting unknown or server-owned fields.
 * - Requires `ceo_fallback_approved === true`.
 * - Derives `ceo_session_ref` server-side via SHA-256 (`deriveCeoAuditSessionRef`).
 * - ZERO direct DB writes and ZERO direct provider execution in this route:
 *   all orchestration delegates strictly to `runManualFallbackAttempt()`.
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

  const parsedBody = await parseBoundedJsonBody(
    request,
    MAX_MANUAL_FALLBACK_BODY_BYTES
  );
  if (!parsedBody.ok) {
    return parsedBody.response;
  }

  const rawBody = parsedBody.body;
  if (!isPlainObject(rawBody)) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "Body permintaan harus berupa objek JSON."
    );
  }

  for (const key of Object.keys(rawBody)) {
    if (!ALLOWED_CLIENT_KEYS.has(key)) {
      return workerJsonErrorResponse(
        400,
        "BAD_REQUEST",
        `Field '${key}' tidak diizinkan pada permintaan manual fallback.`
      );
    }
  }

  if (!isUuidString(rawBody.job_id)) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "job_id harus berupa UUID yang valid."
    );
  }
  const jobId = rawBody.job_id.trim();

  const idempotencyKey = parseNonEmptyBoundedString(
    rawBody.idempotency_key,
    MAX_IDEMPOTENCY_KEY_LENGTH,
    { allowMultiline: false }
  );
  if (
    !idempotencyKey ||
    idempotencyKey.length < MIN_IDEMPOTENCY_KEY_LENGTH
  ) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "idempotency_key wajib diisi (8-128 karakter satu baris tanpa karakter kontrol)."
    );
  }

  const reason = parseNonEmptyBoundedString(rawBody.reason, 500, {
    allowMultiline: true,
  });
  if (!reason) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "reason wajib diisi (1-500 karakter)."
    );
  }

  if (typeof rawBody.ceo_fallback_approved !== "boolean") {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "ceo_fallback_approved wajib berupa boolean."
    );
  }

  if (rawBody.ceo_fallback_approved !== true) {
    return workerJsonErrorResponse(
      409,
      "CONFLICT_CEO_APPROVAL_REQUIRED",
      "Persetujuan eksplisit CEO diperlukan sebelum menjalankan manual fallback."
    );
  }

  const ceoSessionRef = deriveCeoAuditSessionRef(sessionToken);

  try {
    const result = await runManualFallbackAttempt(
      {
        jobId,
        idempotencyKey,
        ceoFallbackApproved: true,
        ceoSessionRef,
        reason,
      },
      {
        signal: request.signal,
      }
    );

    if (result.ok) {
      return workerJsonSuccessResponse(
        {
          ok: true,
          idempotent_replay: result.idempotent_replay,
          attempt_id: result.attempt_id,
          job_id: result.job_id,
          episode_id: result.episode_id,
          agent_id: result.agent_id,
          attempt_number: result.attempt_number,
          fallback_count: result.fallback_count,
          fencing_token: result.fencing_token,
          status: result.status,
          job_status: result.job_status,
          ...(result.episode_status
            ? { episode_status: result.episode_status }
            : {}),
          provider_used: result.provider_used,
          attempts: result.attempts,
        },
        200
      );
    }

    if (result.kind === "rpc_error") {
      return mapWorkerGovernanceRpcError(result.rpcError);
    }

    return NextResponse.json(
      {
        ok: false,
        code: result.code,
        error: result.error,
        attempt_id: result.attempt_id,
        job_id: result.job_id,
        attempt_number: result.attempt_number,
        fallback_count: result.fallback_count,
        attempt_status: result.attempt_status,
        provider_termination_state: result.provider_termination_state,
        drain_until: result.drain_until,
        attempts: result.attempts,
      },
      { status: result.httpStatus, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    console.error(
      "[api/studio/ai-text/manual-fallback] Unexpected error:",
      err instanceof Error ? err.name : "UNKNOWN_ERROR"
    );
    return workerJsonErrorResponse(
      500,
      "INTERNAL_ERROR",
      "Gagal memproses permintaan manual fallback AI Text."
    );
  }
}
