import { NextRequest } from "next/server";
import { getSupabaseEnvStatus } from "@/lib/supabase/server";
import {
  isPlainObject,
  isUuidString,
  parseBoundedInteger,
  parseNonEmptyBoundedString,
  parseOptionalBoundedString,
  verifyWorkerRequest,
  workerJsonErrorResponse,
  workerUnauthorizedResponse,
} from "@/lib/worker-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_AI_TEXT_PROVIDERS = new Set([
  "antigravity_cli",
  "gemini",
  "groq",
  "openrouter",
]);

/**
 * POST /api/worker/ai-text/complete
 *
 * Worker Bearer-token authenticated endpoint for fenced `ai_text` finalization.
 *
 * ARCHITECTURAL BLOCKER (Milestone 3.5C Step 2 — Fail-Closed):
 * Owner Decision 1 mandates atomic domain persistence (Nolan -> `ideas_ledger`,
 * Tifa -> `episodes.hooks_json/selected_script/hook_score`, Rohan ->
 * `episodes.storyboard_json` + episode status, Evelyn -> `episodes.captions_json`)
 * BEFORE/WITHIN the same transaction as job completion.
 *
 * Migration 006 `public.worker_complete_ai_text_job()` currently ONLY mutates
 * `worker_jobs`, `agent_states`, and `worker_resource_leases` (it does NOT
 * persist domain tables). Because PostgREST (`@supabase/supabase-js`) cannot
 * execute multi-statement SQL transactions outside an RPC, performing domain
 * writes separately from `worker_complete_ai_text_job()` would violate atomicity
 * and fencing-token safety.
 *
 * Therefore, this handler enforces full Bearer auth, strict parameter validation,
 * and `process_confirmed_stopped === true`, then fails closed with HTTP 501
 * until an approved atomic domain-persistence RPC (Migration 007) is added.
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
      "CONFLICT",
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

  return workerJsonErrorResponse(
    501,
    "NOT_IMPLEMENTED",
    "Finalisasi AI Text membutuhkan RPC atomic domain persistence (Migration 007) agar ideas_ledger/episodes dan worker_complete_ai_text_job berjalan dalam satu transaksi atomik."
  );
}
