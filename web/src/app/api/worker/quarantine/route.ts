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
  verifyWorkerRequest,
  workerJsonErrorResponse,
  workerJsonSuccessResponse,
  workerUnauthorizedResponse,
} from "@/lib/worker-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/worker/quarantine
 *
 * Worker Bearer-token authenticated endpoint to report a heavy compute
 * quarantine incident via Migration 006 L1-only `public.worker_report_quarantine`.
 *
 * Security invariants:
 * - Strictly report-only; Workers can NEVER clear or release quarantine.
 * - Never mutates `worker_resource_leases` directly outside the RPC.
 * - Returns authoritative `active_quarantine_id` and `active_quarantine_epoch`.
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

  // Reject any attempt to clear/reset quarantine from a Worker route.
  if (
    rawBody.action !== undefined ||
    rawBody.clear !== undefined ||
    rawBody.confirmed_processes_stopped !== undefined
  ) {
    return workerJsonErrorResponse(
      403,
      "FORBIDDEN",
      "Worker tidak diizinkan membersihkan quarantine; gunakan CEO Clear Quarantine."
    );
  }

  const workerId = parseNonEmptyBoundedString(rawBody.worker_id, 120);
  if (!workerId) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "worker_id wajib diisi (1-120 karakter)."
    );
  }

  if (!isUuidString(rawBody.quarantine_id)) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "quarantine_id wajib berupa UUID yang valid."
    );
  }
  const quarantineId = rawBody.quarantine_id.trim();

  const reason = parseNonEmptyBoundedString(rawBody.reason, 500);
  if (!reason) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "reason wajib diisi (1-500 karakter)."
    );
  }

  let fencingToken: number | null = null;
  if (rawBody.fencing_token !== undefined && rawBody.fencing_token !== null) {
    const parsedToken = parseBoundedInteger(
      rawBody.fencing_token,
      0,
      Number.MAX_SAFE_INTEGER
    );
    if (parsedToken === null) {
      return workerJsonErrorResponse(
        400,
        "BAD_REQUEST",
        "fencing_token harus bilangan bulat >= 0."
      );
    }
    fencingToken = parsedToken;
  }

  try {
    const supabase = createSupabaseAdminClient();
    const { data, error } = await supabase.rpc("worker_report_quarantine", {
      p_worker_id: workerId,
      p_quarantine_id: quarantineId,
      p_reason: reason,
      p_fencing_token: fencingToken,
    });

    if (error) {
      return mapWorkerGovernanceRpcError(error);
    }

    if (!isPlainObject(data)) {
      return workerJsonErrorResponse(
        500,
        "INTERNAL_ERROR",
        "Respons quarantine dari database tidak valid."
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
      "[api/worker/quarantine] Unexpected error:",
      err instanceof Error ? err.name : "UNKNOWN_ERROR"
    );
    return workerJsonErrorResponse(
      500,
      "INTERNAL_ERROR",
      "Gagal melaporkan status quarantine worker."
    );
  }
}
