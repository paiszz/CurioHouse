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

const DEFAULT_LEASE_TTL_SECONDS = 90;
const MIN_LEASE_TTL_SECONDS = 30;
const MAX_LEASE_TTL_SECONDS = 3600;

/**
 * POST /api/worker/ai-text/heartbeat
 *
 * Worker Bearer-token authenticated endpoint to renew an active heavy
 * `ai_text` lease via Migration 006 `public.worker_heartbeat_heavy_job`.
 * Never renews expired or mismatched leases (enforced atomically in SQL).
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

  let leaseTtlSeconds = DEFAULT_LEASE_TTL_SECONDS;
  if (
    rawBody.lease_ttl_seconds !== undefined &&
    rawBody.lease_ttl_seconds !== null
  ) {
    const parsedTtl = parseBoundedInteger(
      rawBody.lease_ttl_seconds,
      MIN_LEASE_TTL_SECONDS,
      MAX_LEASE_TTL_SECONDS
    );
    if (parsedTtl === null) {
      return workerJsonErrorResponse(
        400,
        "BAD_REQUEST",
        "lease_ttl_seconds harus bilangan bulat antara 30 hingga 3600."
      );
    }
    leaseTtlSeconds = parsedTtl;
  }

  const parsedLog = parseOptionalBoundedString(rawBody.log_line, 500);
  if (!parsedLog.ok) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "log_line tidak valid (maks 500 karakter)."
    );
  }

  try {
    const supabase = createSupabaseAdminClient();
    const { data, error } = await supabase.rpc("worker_heartbeat_heavy_job", {
      p_job_id: jobId,
      p_worker_id: workerId,
      p_fencing_token: fencingToken,
      p_lease_ttl_seconds: leaseTtlSeconds,
      p_log_line: parsedLog.value,
    });

    if (error) {
      return mapWorkerGovernanceRpcError(error);
    }

    if (!isPlainObject(data)) {
      return workerJsonErrorResponse(
        500,
        "INTERNAL_ERROR",
        "Respons heartbeat dari database tidak valid."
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
      "[api/worker/ai-text/heartbeat] Unexpected error:",
      err instanceof Error ? err.name : "UNKNOWN_ERROR"
    );
    return workerJsonErrorResponse(
      500,
      "INTERNAL_ERROR",
      "Gagal memperbarui heartbeat pekerjaan AI Text."
    );
  }
}
