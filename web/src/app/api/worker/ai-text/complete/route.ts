import { NextRequest } from "next/server";
import {
  buildValidatedDomainPayload,
  resolveTrustedAgentId,
} from "@/lib/ai/domain-payload";
import {
  createSupabaseAdminClient,
  getSupabaseEnvStatus,
} from "@/lib/supabase/server";
import type { Json } from "@/lib/supabase/types";
import {
  isPlainObject,
  isUuidString,
  mapWorkerGovernanceRpcError,
  parseBoundedInteger,
  parseBoundedJsonBody,
  parseNonEmptyBoundedString,
  parseOptionalBoundedString,
  verifyWorkerRequest,
  workerJsonErrorResponse,
  workerJsonSuccessResponse,
  workerUnauthorizedResponse,
} from "@/lib/worker-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_COMPLETE_BODY_BYTES = 256 * 1024; // 256 KB

const ALLOWED_AI_TEXT_PROVIDERS = new Set([
  "antigravity_cli",
  "gemini",
  "groq",
  "openrouter",
]);

/**
 * POST /api/worker/ai-text/complete
 *
 * Worker Bearer-token authenticated endpoint for fenced, atomic `ai_text`
 * finalization via Migration 007 `public.worker_complete_ai_text_job_atomic`.
 *
 * Security & Atomicity Invariants:
 * - Independent `verifyWorkerRequest(request)` Bearer auth.
 * - Strictly requires `process_confirmed_stopped === true`.
 * - Re-validates agent output server-side via `validators.ts` using the trusted
 *   `agent_id` & `config_snapshot_json` from `worker_jobs` (never trusting client agent_id).
 * - Performs ZERO direct table writes (`episodes`, `ideas_ledger`, `agent_states`,
 *   `worker_jobs`, `worker_resource_leases`): all mutations happen inside one
 *   PostgreSQL transaction via `worker_complete_ai_text_job_atomic`.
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

  const parsedBody = await parseBoundedJsonBody(request, MAX_COMPLETE_BODY_BYTES);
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

  if (!isPlainObject(rawBody.result_json)) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "result_json wajib berupa objek JSON."
    );
  }
  const resultJson = rawBody.result_json;

  if (typeof rawBody.process_confirmed_stopped !== "boolean") {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "process_confirmed_stopped wajib berupa boolean."
    );
  }

  // Strictly reject finalization when OS process is NOT confirmed stopped.
  if (rawBody.process_confirmed_stopped !== true) {
    return workerJsonErrorResponse(
      409,
      "CONFLICT_PROCESS_STOP_CONFIRMATION_REQUIRED",
      "Finalisasi ditolak: proses OS belum dipastikan berhenti (process_confirmed_stopped harus true)."
    );
  }

  const providerRaw =
    rawBody.provider_used === undefined || rawBody.provider_used === null
      ? "antigravity_cli"
      : typeof rawBody.provider_used === "string"
        ? rawBody.provider_used.trim().toLowerCase()
        : "";
  if (!ALLOWED_AI_TEXT_PROVIDERS.has(providerRaw)) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "provider_used tidak valid."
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

  try {
    const supabase = createSupabaseAdminClient();

    // Read-only lookup to resolve trusted agent_id & snapshot validation options
    const { data: jobRow, error: jobLookupError } = await supabase
      .from("worker_jobs")
      .select("id, job_type, payload_json, config_snapshot_json")
      .eq("id", jobId)
      .maybeSingle();

    if (jobLookupError) {
      return workerJsonErrorResponse(
        500,
        "INTERNAL_ERROR",
        "Gagal membaca metadata pekerjaan AI Text dari database."
      );
    }

    if (!jobRow || jobRow.job_type !== "ai_text") {
      return workerJsonErrorResponse(
        409,
        "CONFLICT_STALE_FENCING_TOKEN",
        "Pekerjaan AI Text tidak ditemukan atau bukan kategori ai_text."
      );
    }

    if (!isPlainObject(jobRow.config_snapshot_json)) {
      return workerJsonErrorResponse(
        400,
        "VALIDATION_FAILED",
        "config_snapshot_json pada pekerjaan AI Text tidak valid atau hilang."
      );
    }

    const trustedAgentId = resolveTrustedAgentId(
      jobRow.payload_json,
      jobRow.config_snapshot_json
    );
    if (!trustedAgentId) {
      return workerJsonErrorResponse(
        400,
        "VALIDATION_FAILED",
        "Metadata agent_id pada job AI Text tidak valid atau tidak konsisten."
      );
    }

    // Reject cross-agent spoofing if result_json carries a mismatched agent_id
    if (
      typeof resultJson.agent_id === "string" &&
      resultJson.agent_id.trim().toLowerCase() !== trustedAgentId
    ) {
      return workerJsonErrorResponse(
        400,
        "VALIDATION_FAILED",
        "agent_id pada result_json tidak cocok dengan pekerjaan yang terdaftar."
      );
    }

    // Worker `AiTextHandler` wraps validated output inside `result_json.output`;
    // support direct object payload as well for contract calls.
    const candidateOutput = isPlainObject(resultJson.output)
      ? resultJson.output
      : resultJson;

    const domainResult = buildValidatedDomainPayload(
      trustedAgentId,
      candidateOutput,
      jobRow.config_snapshot_json
    );
    if (!domainResult.ok) {
      return workerJsonErrorResponse(
        domainResult.status,
        domainResult.code,
        domainResult.error
      );
    }

    // Single atomic Migration 007 RPC call (ZERO direct table writes from route)
    const { data, error } = await supabase.rpc(
      "worker_complete_ai_text_job_atomic",
      {
        p_job_id: jobId,
        p_worker_id: workerId,
        p_fencing_token: fencingToken,
        p_result_json: resultJson as Json,
        p_domain_payload_json: domainResult.domainPayload as Json,
        p_process_confirmed_stopped: true,
        p_provider_used: providerRaw,
        p_log_line: parsedLog.value,
      }
    );

    if (error) {
      return mapWorkerGovernanceRpcError(error);
    }

    if (!isPlainObject(data)) {
      return workerJsonErrorResponse(
        500,
        "INTERNAL_ERROR",
        "Respons finalisasi AI Text dari database tidak valid."
      );
    }

    return workerJsonSuccessResponse({
      ok: true,
      ...data,
    });
  } catch (err) {
    console.error(
      "[api/worker/ai-text/complete] Unexpected error:",
      err instanceof Error ? err.name : "UNKNOWN_ERROR"
    );
    return workerJsonErrorResponse(
      500,
      "INTERNAL_ERROR",
      "Gagal memfinalisasi pekerjaan AI Text."
    );
  }
}
