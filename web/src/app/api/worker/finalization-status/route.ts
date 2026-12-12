import { NextRequest } from "next/server";
import {
  createSupabaseAdminClient,
  getSupabaseEnvStatus,
} from "@/lib/supabase/server";
import {
  isPlainObject,
  isUuidString,
  mapWorkerGovernanceRpcError,
  parseNonEmptyBoundedString,
  verifyWorkerRequest,
  workerJsonErrorResponse,
  workerJsonSuccessResponse,
  workerUnauthorizedResponse,
} from "@/lib/worker-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const POSITIVE_INT_REGEX = /^[1-9]\d*$/;

/**
 * GET /api/worker/finalization-status?job_id=...&worker_id=...&fencing_token=...
 *
 * Worker Bearer-token authenticated, read-only reconciliation endpoint backed
 * by Migration 006 `public.worker_get_job_finalization_status` (`STABLE`).
 * Preserves anti-enumeration: wrong worker, wrong token, or unknown job all
 * return `{ ok: true, status: "not_found_or_mismatch", finalized_outcome: null, resource_status: null }`.
 */
export async function GET(request: NextRequest) {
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

  const { searchParams } = request.nextUrl;
  const rawJobId = searchParams.get("job_id");
  const rawWorkerId = searchParams.get("worker_id");
  const rawFencingToken = searchParams.get("fencing_token");

  if (!isUuidString(rawJobId)) {
    return workerJsonErrorResponse(400, "BAD_REQUEST", "job_id tidak valid.");
  }
  const jobId = rawJobId.trim();

  const workerId = parseNonEmptyBoundedString(rawWorkerId, 120);
  if (!workerId) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "worker_id wajib diisi (1-120 karakter)."
    );
  }

  const trimmedToken = (rawFencingToken ?? "").trim();
  if (!POSITIVE_INT_REGEX.test(trimmedToken)) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "fencing_token harus bilangan bulat positif."
    );
  }
  const fencingToken = Number(trimmedToken);
  if (!Number.isSafeInteger(fencingToken) || fencingToken <= 0) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "fencing_token berada di luar batas bilangan bulat aman."
    );
  }

  try {
    const supabase = createSupabaseAdminClient();
    const { data, error } = await supabase.rpc(
      "worker_get_job_finalization_status",
      {
        p_job_id: jobId,
        p_worker_id: workerId,
        p_fencing_token: fencingToken,
      }
    );

    if (error) {
      return mapWorkerGovernanceRpcError(error);
    }

    if (!isPlainObject(data)) {
      return workerJsonErrorResponse(
        500,
        "INTERNAL_ERROR",
        "Respons status finalisasi dari database tidak valid."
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
      "[api/worker/finalization-status] Unexpected error:",
      err instanceof Error ? err.name : "UNKNOWN_ERROR"
    );
    return workerJsonErrorResponse(
      500,
      "INTERNAL_ERROR",
      "Gagal memeriksa status finalisasi pekerjaan."
    );
  }
}
