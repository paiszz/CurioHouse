import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE_NAME, verifySessionToken } from "@/lib/auth";
import { consumeAiRateLimit, deriveAiRateLimitKey } from "@/lib/ai/rate-limit";
import {
  createSupabaseAdminClient,
  getSupabaseEnvStatus,
} from "@/lib/supabase/server";
import {
  isPlainObject,
  isUuidString,
  mapWorkerGovernanceRpcError,
  NO_STORE_HEADERS,
  parseBoundedInteger,
  parseBoundedJsonBody,
  parseNonEmptyBoundedString,
  workerJsonErrorResponse,
  workerJsonSuccessResponse,
} from "@/lib/worker-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_CLEAR_QUARANTINE_BODY_BYTES = 16 * 1024; // 16 KB

const FORBIDDEN_CLIENT_SESSION_FIELDS = [
  "ceo_session_ref",
  "p_ceo_session_ref",
] as const;

/**
 * Derives a non-reversible audit reference from the verified CEO session cookie.
 * Raw cookie / session token material is NEVER stored in database or logs.
 */
function deriveCeoAuditSessionRef(sessionToken: string): string {
  const digest = createHash("sha256")
    .update(sessionToken, "utf8")
    .digest("hex");
  return `ceo:${digest.slice(0, 24)}`;
}

/**
 * POST /api/studio/quarantine/clear
 *
 * 100% Manual CEO-only endpoint to clear an active `heavy_compute` quarantine
 * via Migration 006 `public.studio_clear_quarantine`.
 *
 * Security & Governance Invariants:
 * - Protected by CEO session cookie ONLY (never accepts Worker Bearer token).
 * - Requires exact `expected_quarantine_id` (UUID), `expected_epoch` (pos int),
 *   non-empty `reason` (1..500), and `confirmed_processes_stopped === true`.
 * - Rejects client-supplied `ceo_session_ref` and derives audit ref server-side
 *   from a truncated SHA-256 digest of the verified CEO session cookie.
 * - Never bypasses Migration 006 running-heavy-job or identity/epoch guards.
 */
export async function POST(request: NextRequest) {
  const sessionToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const isAuthenticated = await verifySessionToken(sessionToken);

  if (!isAuthenticated || !sessionToken) {
    return NextResponse.json(
      { ok: false, code: "UNAUTHORIZED", error: "Akses ditolak. Login CEO diperlukan." },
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
    MAX_CLEAR_QUARANTINE_BODY_BYTES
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

  // Strictly reject client-supplied session ref; audit actor ref is server-derived
  for (const field of FORBIDDEN_CLIENT_SESSION_FIELDS) {
    if (
      Object.prototype.hasOwnProperty.call(rawBody, field) &&
      rawBody[field] !== undefined
    ) {
      return workerJsonErrorResponse(
        400,
        "BAD_REQUEST",
        `Field '${field}' tidak diizinkan dari klien.`
      );
    }
  }

  if (!isUuidString(rawBody.expected_quarantine_id)) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "expected_quarantine_id harus berupa UUID yang valid."
    );
  }
  const expectedQuarantineId = rawBody.expected_quarantine_id.trim();

  const expectedEpoch = parseBoundedInteger(
    rawBody.expected_epoch,
    1,
    Number.MAX_SAFE_INTEGER
  );
  if (expectedEpoch === null) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "expected_epoch harus bilangan bulat positif."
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

  if (typeof rawBody.confirmed_processes_stopped !== "boolean") {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "confirmed_processes_stopped wajib berupa boolean."
    );
  }

  if (rawBody.confirmed_processes_stopped !== true) {
    return workerJsonErrorResponse(
      409,
      "CONFLICT_PROCESS_STOP_CONFIRMATION_REQUIRED",
      "Clear quarantine ditolak: Bos wajib mengonfirmasi bahwa seluruh proses berat lama telah berhenti."
    );
  }

  const ceoSessionRef = deriveCeoAuditSessionRef(sessionToken);

  try {
    const supabase = createSupabaseAdminClient();
    const { data, error } = await supabase.rpc("studio_clear_quarantine", {
      p_expected_quarantine_id: expectedQuarantineId,
      p_expected_epoch: expectedEpoch,
      p_reason: reason,
      p_confirmed_processes_stopped: true,
      p_ceo_session_ref: ceoSessionRef,
    });

    if (error) {
      return mapWorkerGovernanceRpcError(error);
    }

    if (!isPlainObject(data)) {
      return workerJsonErrorResponse(
        500,
        "INTERNAL_ERROR",
        "Respons pembersihan quarantine dari database tidak valid."
      );
    }

    return workerJsonSuccessResponse({
      ok: true,
      ...data,
    });
  } catch (err) {
    console.error(
      "[api/studio/quarantine/clear] Unexpected error:",
      err instanceof Error ? err.name : "UNKNOWN_ERROR"
    );
    return workerJsonErrorResponse(
      500,
      "INTERNAL_ERROR",
      "Gagal membersihkan status quarantine worker."
    );
  }
}
