import { NextRequest } from "next/server";
import {
  createSupabaseAdminClient,
  getSupabaseEnvStatus,
} from "@/lib/supabase/server";
import {
  isPlainObject,
  isUuidString,
  mapWorkerGovernanceRpcError,
  parseBoundedInteger,
  parseNonEmptyBoundedString,
  parseOptionalBoundedString,
  verifyWorkerRequest,
  workerJsonErrorResponse,
  workerJsonSuccessResponse,
  workerUnauthorizedResponse,
} from "@/lib/worker-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/worker/ai-text/fail
 *
 * Worker Bearer-token authenticated endpoint to report fenced failure for a
 * heavy `ai_text` job via Migration 006 `public.worker_fail_heavy_job`.
 *
 * Governance invariants:
 * - `error_code === "validation_failed"` ALWAYS forces `retryable = false` (0 retries).
 * - Preserves fencing token validation, idempotent replay, and requeue metadata.
 * - Never triggers automatic 3-Tier fallback or re-runs OS processes.
 */
export async function POST(request: NextRequest) {
  if (!verifyWorkerRequest(request)) {
    return workerUnauthorizedResponse();
  }

  const envStatus = getSupabaseEnvStatus();
  if (!envStatus.hasUrl || !envStatus.hasServerSecretKey) {
    return workerJsonErrorResponse(
      503,
      "SERVICE_UNAVAILABLE",
      "Konfigurasi database studio belum tersedia."
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "Format JSON permintaan tidak valid."
    );
  }

  if (!isPlainObject(rawBody)) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "Body permintaan harus berupa objek JSON."
    );
  }

  if (!isUuidString(rawBody.job_id)) {
    return workerJsonErrorResponse(400, "BAD_REQUEST", "job_id tidak valid.");
  }
  const jobId = rawBody.job_id.trim();

  const workerId = parseNonEmptyBoundedString(rawBody.worker_id, 120);
  if (!workerId) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "worker_id wajib diisi (1-120 karakter)."
    );
  }

  const fencingToken = parseBoundedInteger(
    rawBody.fencing_token,
    1,
    Number.MAX_SAFE_INTEGER
  );
  if (fencingToken === null) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "fencing_token harus bilangan bulat positif."
    );
  }

  const errorMessage = parseNonEmptyBoundedString(rawBody.error, 500);
  if (!errorMessage) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "error wajib diisi (1-500 karakter)."
    );
  }

  const parsedErrorCode = parseOptionalBoundedString(rawBody.error_code, 100);
  if (!parsedErrorCode.ok) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "error_code tidak valid (maks 100 karakter)."
    );
  }
  const normalizedErrorCode = parsedErrorCode.value
    ? parsedErrorCode.value.toLowerCase()
    : null;

  if (
    rawBody.retryable !== undefined &&
    typeof rawBody.retryable !== "boolean"
  ) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "retryable harus berupa boolean."
    );
  }

  if (
    rawBody.process_confirmed_stopped !== undefined &&
    typeof rawBody.process_confirmed_stopped !== "boolean"
  ) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "process_confirmed_stopped harus berupa boolean."
    );
  }

  const parsedLog = parseOptionalBoundedString(rawBody.log_line, 500);
  if (!parsedLog.ok) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "log_line tidak valid (maks 500 karakter)."
    );
  }

  // Mandatory policy: `validation_failed` strictly has 0 retries.
  const effectiveRetryable =
    normalizedErrorCode === "validation_failed"
      ? false
      : Boolean(rawBody.retryable ?? false);
  const processConfirmedStopped = Boolean(
    rawBody.process_confirmed_stopped ?? false
  );

  try {
    const supabase = createSupabaseAdminClient();
    const { data, error } = await supabase.rpc("worker_fail_heavy_job", {
      p_job_id: jobId,
      p_worker_id: workerId,
      p_fencing_token: fencingToken,
      p_error: errorMessage,
      p_error_code: normalizedErrorCode,
      p_retryable: effectiveRetryable,
      p_process_confirmed_stopped: processConfirmedStopped,
      p_log_line: parsedLog.value,
    });

    if (error) {
      return mapWorkerGovernanceRpcError(error);
    }

    if (!isPlainObject(data)) {
      return workerJsonErrorResponse(
        500,
        "INTERNAL_ERROR",
        "Respons fail dari database tidak valid."
      );
    }

    return workerJsonSuccessResponse(
      {
        ok: true,
        ...data,
      },
      200
    );
  } catch (err) {
    console.error(
      "[api/worker/ai-text/fail] Unexpected error:",
      err instanceof Error ? err.name : "UNKNOWN_ERROR"
    );
    return workerJsonErrorResponse(
      500,
      "INTERNAL_ERROR",
      "Gagal melaporkan kegagalan pekerjaan AI Text."
    );
  }
}
