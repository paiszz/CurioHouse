import { NextRequest } from "next/server";
import {
  createSupabaseAdminClient,
  getSupabaseEnvStatus,
} from "@/lib/supabase/server";
import type { WorkerPresenceStatus } from "@/lib/supabase/types";
import {
  isPlainObject,
  mapWorkerGovernanceRpcError,
  parseBoundedJsonBody,
  parseNonEmptyBoundedString,
  verifyWorkerRequest,
  workerJsonErrorResponse,
  workerJsonSuccessResponse,
  workerUnauthorizedResponse,
} from "@/lib/worker-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_PRESENCE_BODY_BYTES = 16 * 1024; // 16 KB
const ALLOWED_PRESENCE_STATUSES = new Set<WorkerPresenceStatus>([
  "online",
  "offline",
  "busy",
]);

/**
 * POST /api/worker/presence
 *
 * Worker Bearer-token authenticated endpoint backed by Migration 007
 * `public.worker_report_presence`.
 *
 * Invariants:
 * - Independent `verifyWorkerRequest(request)` Bearer auth.
 * - Persists server-timestamped presence into `public.worker_presence` ONLY.
 * - NEVER mutates `worker_jobs`, `worker_resource_leases`, `episodes`, or `agent_states`.
 * - 90-second offline threshold is enforced server-side by `worker_get_presence_status`.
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

  const parsedBody = await parseBoundedJsonBody(
    request,
    MAX_PRESENCE_BODY_BYTES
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

  const workerId = parseNonEmptyBoundedString(rawBody.worker_id, 120);
  if (!workerId) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "worker_id wajib diisi (1-120 karakter)."
    );
  }

  const statusRaw =
    rawBody.status === undefined || rawBody.status === null
      ? "online"
      : typeof rawBody.status === "string"
        ? rawBody.status.trim().toLowerCase()
        : "";
  if (!ALLOWED_PRESENCE_STATUSES.has(statusRaw as WorkerPresenceStatus)) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "status presence tidak valid (gunakan online, offline, atau busy)."
    );
  }

  if (
    rawBody.quarantined !== undefined &&
    typeof rawBody.quarantined !== "boolean"
  ) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "quarantined harus berupa boolean."
    );
  }
  const quarantined = rawBody.quarantined ?? false;

  try {
    const supabase = createSupabaseAdminClient();
    const { data, error } = await supabase.rpc("worker_report_presence", {
      p_worker_id: workerId,
      p_status: statusRaw as WorkerPresenceStatus,
      p_quarantined: quarantined,
    });

    if (error) {
      return mapWorkerGovernanceRpcError(error);
    }

    if (!isPlainObject(data)) {
      return workerJsonErrorResponse(
        500,
        "INTERNAL_ERROR",
        "Respons status presence dari database tidak valid."
      );
    }

    return workerJsonSuccessResponse({
      ok: true,
      ...data,
    });
  } catch (err) {
    console.error(
      "[api/worker/presence] Unexpected error:",
      err instanceof Error ? err.name : "UNKNOWN_ERROR"
    );
    return workerJsonErrorResponse(
      500,
      "INTERNAL_ERROR",
      "Gagal mencatat status presence worker."
    );
  }
}
