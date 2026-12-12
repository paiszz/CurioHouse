import { NextRequest } from "next/server";
import {
  createSupabaseAdminClient,
  getSupabaseEnvStatus,
} from "@/lib/supabase/server";
import {
  isPlainObject,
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

const DEFAULT_LEASE_TTL_SECONDS = 90;
const MIN_LEASE_TTL_SECONDS = 30;
const MAX_LEASE_TTL_SECONDS = 3600;

/**
 * POST /api/worker/ai-text/claim
 *
 * Worker Bearer-token authenticated endpoint to claim at most one `ai_text`
 * heavy job via Migration 006 `public.worker_claim_heavy_job`.
 * Never permits claiming `render`, `audio`, or `yt_dlp`.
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

  const workerId = parseNonEmptyBoundedString(rawBody.worker_id, 120);
  if (!workerId) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "worker_id wajib diisi (1-120 karakter)."
    );
  }

  // Strictly enforce AI Text isolation: only `["ai_text"]` is permitted on this route.
  if (rawBody.job_types !== undefined && rawBody.job_types !== null) {
    if (!Array.isArray(rawBody.job_types) || rawBody.job_types.length === 0) {
      return workerJsonErrorResponse(
        400,
        "BAD_REQUEST",
        "job_types harus berupa array non-kosong berisi ['ai_text']."
      );
    }
    const normalized = rawBody.job_types.map((item) =>
      typeof item === "string" ? item.trim().toLowerCase() : ""
    );
    if (normalized.some((item) => item !== "ai_text")) {
      return workerJsonErrorResponse(
        400,
        "BAD_REQUEST",
        "Endpoint AI Text claim hanya mengizinkan job_type 'ai_text'."
      );
    }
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

  try {
    const supabase = createSupabaseAdminClient();
    const { data, error } = await supabase.rpc("worker_claim_heavy_job", {
      p_worker_id: workerId,
      p_job_types: ["ai_text"],
      p_lease_ttl_seconds: leaseTtlSeconds,
    });

    if (error) {
      return mapWorkerGovernanceRpcError(error);
    }

    return workerJsonSuccessResponse(
      {
        ok: true,
        job: isPlainObject(data) ? data : null,
      },
      200
    );
  } catch (err) {
    console.error(
      "[api/worker/ai-text/claim] Unexpected error:",
      err instanceof Error ? err.name : "UNKNOWN_ERROR"
    );
    return workerJsonErrorResponse(
      500,
      "INTERNAL_ERROR",
      "Gagal mengklaim pekerjaan AI Text."
    );
  }
}
