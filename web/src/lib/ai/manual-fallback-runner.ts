import "server-only";
import { buildValidatedDomainPayload, resolveTrustedAgentId } from "@/lib/ai/domain-payload";
import { getAiEnvStatus } from "@/lib/ai/env";
import { generateStructuredJson } from "@/lib/ai/router";
import type { AiTextAgentId } from "@/lib/ai/snapshot-builder";
import {
  AI_PROVIDER_ORDER,
  type AiAttemptErrorReason,
  type AiEnvStatus,
  type AiProviderAttempt,
  type AiProviderName,
} from "@/lib/ai/types";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import type { Json } from "@/lib/supabase/types";
import { isPlainObject, type WorkerRpcErrorLike } from "@/lib/worker-auth";

const MAX_DEFAULT_LEASE_RENEW_INTERVAL_MS = 35_000;
const MIN_ADAPTIVE_LEASE_RENEW_INTERVAL_MS = 1_000;
const MIN_OVERRIDE_LEASE_RENEW_INTERVAL_MS = 10;
const LEASE_MIN_REMAINING_SAFETY_MS = 2_000;

const UNCONFIRMED_PROVIDER_REASONS = new Set<AiAttemptErrorReason>([
  "timeout",
  "network_error",
  "unreadable_response",
]);

const DEFINITIVE_VALIDATION_REASONS = new Set<AiAttemptErrorReason>([
  "invalid_json",
  "validation_failed",
]);

export interface ManualFallbackRpcResult {
  data: unknown;
  error: WorkerRpcErrorLike | null;
}

/**
 * Minimal RPC-only database client interface.
 * Intentionally excludes `.from()` / table write methods so the runner
 * structurally guarantees ZERO direct table mutations.
 */
export interface ManualFallbackRpcClient {
  rpc(
    fnName: string,
    params?: Record<string, unknown>
  ): Promise<ManualFallbackRpcResult>;
}

export interface RunManualFallbackParams {
  jobId: string;
  idempotencyKey: string;
  ceoFallbackApproved: boolean;
  ceoSessionRef: string;
  reason: string;
}

export interface ManualFallbackRunnerDeps {
  rpcClient?: ManualFallbackRpcClient;
  generateStructuredJsonImpl?: typeof generateStructuredJson;
  getAiEnvStatusImpl?: () => AiEnvStatus;
  leaseRenewIntervalMs?: number;
  signal?: AbortSignal;
  nowMsImpl?: () => number;
}

export interface ManualFallbackSuccessResult {
  ok: true;
  httpStatus: 200;
  idempotent_replay: boolean;
  attempt_id: string;
  job_id: string;
  episode_id: string;
  agent_id: AiTextAgentId;
  attempt_number: number;
  fallback_count: number;
  fencing_token: number;
  status: "completed";
  job_status: string;
  episode_status?: string;
  provider_used: AiProviderName | null;
  attempts: AiProviderAttempt[];
}

export interface ManualFallbackRpcFailureResult {
  ok: false;
  kind: "rpc_error";
  rpcError: WorkerRpcErrorLike;
  stage: "claim" | "mark_running" | "complete" | "fail";
  attempts: AiProviderAttempt[];
}

export interface ManualFallbackControlledFailureResult {
  ok: false;
  kind: "controlled_failure";
  httpStatus: 400 | 409 | 422 | 500 | 502 | 503 | 504;
  code: string;
  error: string;
  attempt_id: string | null;
  job_id: string;
  attempt_number: number | null;
  fallback_count: number | null;
  attempt_status: "failed" | "draining" | null;
  provider_termination_state: "not_started" | "confirmed_stopped" | "unconfirmed" | null;
  drain_until: string | null;
  attempts: AiProviderAttempt[];
}

export type ManualFallbackRunResult =
  | ManualFallbackSuccessResult
  | ManualFallbackRpcFailureResult
  | ManualFallbackControlledFailureResult;

export interface RecoverManualFallbacksResult {
  ok: true;
  recovered_count: number;
  recovered_draining_count: number;
  recovered_expired_count: number;
  recovered_attempt_ids: string[];
}

interface ParsedClaimPayload {
  idempotentReplay: boolean;
  attemptId: string;
  jobId: string;
  episodeId: string;
  agentId: AiTextAgentId;
  attemptNumber: number;
  fallbackCount: number;
  fencingToken: number;
  idempotencyKey: string;
  status: string;
  jobStatus: string;
  providerUsed: AiProviderName | null;
  perProviderTimeoutMs: number;
  nominalHttpBudgetSeconds: number;
  gracePeriodSeconds: number;
  leaseExpiresAt: string | null;
  configSnapshotJson: unknown;
}

function defaultRpcClient(): ManualFallbackRpcClient {
  const client = createSupabaseAdminClient();
  return {
    rpc: async (fnName, params) => {
      const res = await (
        client.rpc as unknown as (
          fn: string,
          args?: Record<string, unknown>
        ) => Promise<ManualFallbackRpcResult>
      )(fnName, params);
      return { data: res.data, error: res.error };
    },
  };
}

function readPositiveInt(value: unknown): number | null {
  if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    Number.isSafeInteger(value) &&
    value > 0
  ) {
    return value;
  }
  return null;
}

function readNonNegativeInt(value: unknown): number | null {
  if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    Number.isSafeInteger(value) &&
    value >= 0
  ) {
    return value;
  }
  return null;
}

function parseProviderName(value: unknown): AiProviderName | null {
  if (value === "gemini" || value === "groq" || value === "openrouter") {
    return value;
  }
  return null;
}

function sanitizeTelemetryAttempt(attempt: AiProviderAttempt): AiProviderAttempt {
  return {
    provider: attempt.provider,
    model: attempt.model,
    ok: Boolean(attempt.ok),
    ...(typeof attempt.statusCode === "number" && Number.isFinite(attempt.statusCode)
      ? { statusCode: attempt.statusCode }
      : {}),
    ...(attempt.reason ? { reason: attempt.reason } : {}),
    latencyMs:
      typeof attempt.latencyMs === "number" && Number.isFinite(attempt.latencyMs) && attempt.latencyMs >= 0
        ? attempt.latencyMs
        : 0,
  };
}

function parseClaimPayload(data: unknown): ParsedClaimPayload | null {
  if (!isPlainObject(data)) return null;

  const attemptId = typeof data.attempt_id === "string" ? data.attempt_id.trim() : "";
  const jobId = typeof data.job_id === "string" ? data.job_id.trim() : "";
  const episodeId = typeof data.episode_id === "string" ? data.episode_id.trim() : "";
  const agentIdRaw = typeof data.agent_id === "string" ? data.agent_id.trim().toLowerCase() : "";
  const idempotencyKey =
    typeof data.idempotency_key === "string" ? data.idempotency_key.trim() : "";
  const status = typeof data.status === "string" ? data.status.trim() : "";
  const jobStatus = typeof data.job_status === "string" ? data.job_status.trim() : "";

  const attemptNumber = readPositiveInt(data.attempt_number);
  const fallbackCount = readNonNegativeInt(data.fallback_count);
  const fencingToken = readPositiveInt(data.fencing_token);
  const perProviderTimeoutMs = readPositiveInt(data.per_provider_timeout_ms);
  const nominalHttpBudgetSeconds = readPositiveInt(data.nominal_http_budget_seconds);
  const gracePeriodSeconds = readNonNegativeInt(data.grace_period_seconds);

  if (
    !attemptId ||
    !jobId ||
    !episodeId ||
    (agentIdRaw !== "nolan" &&
      agentIdRaw !== "tifa" &&
      agentIdRaw !== "rohan" &&
      agentIdRaw !== "evelyn") ||
    !idempotencyKey ||
    !status ||
    !jobStatus ||
    attemptNumber === null ||
    fallbackCount === null ||
    fencingToken === null ||
    perProviderTimeoutMs === null ||
    nominalHttpBudgetSeconds === null ||
    gracePeriodSeconds === null
  ) {
    return null;
  }

  const idempotentReplay = data.idempotent_replay === true;

  // M-2B-02: Strict SQL status contract — never assume status locally
  if (idempotentReplay && status !== "completed") {
    return null;
  }
  if (!idempotentReplay && status !== "claimed") {
    return null;
  }

  return {
    idempotentReplay,
    attemptId,
    jobId,
    episodeId,
    agentId: agentIdRaw,
    attemptNumber,
    fallbackCount,
    fencingToken,
    idempotencyKey,
    status,
    jobStatus,
    providerUsed: parseProviderName(data.provider_used),
    perProviderTimeoutMs,
    nominalHttpBudgetSeconds,
    gracePeriodSeconds,
    leaseExpiresAt:
      typeof data.lease_expires_at === "string" ? data.lease_expires_at : null,
    configSnapshotJson: data.config_snapshot_json,
  };
}

function extractValidatedPrompts(
  claimedAgentId: AiTextAgentId,
  configSnapshotJson: unknown
): { ok: true; systemPrompt: string; userPrompt: string } | { ok: false; error: string } {
  if (!isPlainObject(configSnapshotJson)) {
    return {
      ok: false,
      error: "config_snapshot_json pekerjaan hilang atau tidak valid.",
    };
  }

  const trustedAgent = resolveTrustedAgentId(
    { agent_id: claimedAgentId },
    configSnapshotJson
  );
  if (!trustedAgent || trustedAgent !== claimedAgentId) {
    return {
      ok: false,
      error: "agent_id pada config_snapshot_json tidak cocok dengan pekerjaan.",
    };
  }

  const systemPrompt =
    typeof configSnapshotJson.system_prompt === "string"
      ? configSnapshotJson.system_prompt.trim()
      : "";
  const userPrompt =
    typeof configSnapshotJson.user_prompt === "string"
      ? configSnapshotJson.user_prompt.trim()
      : "";

  if (!systemPrompt || !userPrompt) {
    return {
      ok: false,
      error: "Prompt SSOT pada config_snapshot_json tidak lengkap.",
    };
  }

  return { ok: true, systemPrompt, userPrompt };
}

type SafeRpcCallResult =
  | { ok: true; data: unknown }
  | { ok: false; kind: "rpc_error"; error: WorkerRpcErrorLike }
  | { ok: false; kind: "transport_error" };

/**
 * Wraps `rpcClient.rpc()` so transport-level exceptions NEVER become unhandled
 * rejections and NEVER leak raw error messages, URLs, tokens, or secrets.
 * Performs ZERO automatic retries.
 */
async function safeRpcCall(
  rpcClient: ManualFallbackRpcClient,
  fnName: string,
  params?: Record<string, unknown>
): Promise<SafeRpcCallResult> {
  try {
    const res = await rpcClient.rpc(fnName, params);
    if (res && res.error) {
      return { ok: false, kind: "rpc_error", error: res.error };
    }
    return { ok: true, data: res ? res.data : null };
  } catch {
    return { ok: false, kind: "transport_error" };
  }
}

function parseIsoTimestampMs(value: unknown): number | null {
  if (typeof value !== "string" || value.trim().length === 0) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Computes the next sequential lease renewal delay from the remaining lease
 * window (`leaseExpiresAtMs - nowMs`).
 *
 * Returns `null` (fail-closed) if the lease is already expired or has less
 * than `LEASE_MIN_REMAINING_SAFETY_MS` (2s) remaining (when no explicit test
 * override is supplied, or `<= 0` even with an override).
 *
 * Adaptive formula (no override):
 *   `clamp(Math.floor(remainingMs / 3), 1_000, 35_000)`
 * This avoids a rigid 10s floor that would fire too late for short leases
 * while staying conservative for 60s–300s policy TTLs.
 */
function computeAdaptiveRenewalDelayMs(
  leaseExpiresAtMs: number | null,
  nowMs: number,
  overrideMs: number | undefined
): number | null {
  if (leaseExpiresAtMs !== null) {
    const remainingMs = leaseExpiresAtMs - nowMs;
    if (remainingMs <= 0) {
      return null;
    }
    if (
      typeof overrideMs === "number" &&
      Number.isFinite(overrideMs) &&
      overrideMs >= MIN_OVERRIDE_LEASE_RENEW_INTERVAL_MS
    ) {
      return Math.min(Math.floor(overrideMs), Math.max(MIN_OVERRIDE_LEASE_RENEW_INTERVAL_MS, Math.floor(remainingMs / 2)));
    }
    if (remainingMs <= LEASE_MIN_REMAINING_SAFETY_MS) {
      return null;
    }
    return Math.min(
      MAX_DEFAULT_LEASE_RENEW_INTERVAL_MS,
      Math.max(MIN_ADAPTIVE_LEASE_RENEW_INTERVAL_MS, Math.floor(remainingMs / 3))
    );
  }

  if (
    typeof overrideMs === "number" &&
    Number.isFinite(overrideMs) &&
    overrideMs >= MIN_OVERRIDE_LEASE_RENEW_INTERVAL_MS
  ) {
    return Math.floor(overrideMs);
  }
  return MAX_DEFAULT_LEASE_RENEW_INTERVAL_MS;
}

function parseFailOutcome(data: unknown): {
  attemptStatus: "failed" | "draining" | null;
  terminationState: "not_started" | "confirmed_stopped" | "unconfirmed" | null;
  drainUntil: string | null;
} {
  if (!isPlainObject(data)) {
    return { attemptStatus: null, terminationState: null, drainUntil: null };
  }
  const attemptStatus =
    data.status === "failed" || data.status === "draining" ? data.status : null;
  const terminationState =
    data.provider_termination_state === "not_started" ||
    data.provider_termination_state === "confirmed_stopped" ||
    data.provider_termination_state === "unconfirmed"
      ? data.provider_termination_state
      : null;
  const drainUntil =
    typeof data.drain_until === "string" ? data.drain_until : null;
  return { attemptStatus, terminationState, drainUntil };
}

/**
 * Executes a single CEO-approved manual 3-Tier fallback attempt strictly
 * governed by Migration 008 RPCs.
 *
 * Hard invariants:
 * - ZERO direct table writes (uses Migration 008 RPCs exclusively).
 * - Idempotent replay (`completed`) returns SQL metadata with ZERO LLM calls.
 * - Pre-running validation fails while attempt is still `claimed` (`not_started`).
 * - H-01: Any unconfirmed termination (`timeout`, `network_error`,
 *   `unreadable_response`, `leaseLost`, `signal.aborted`, runtime throw)
 *   IMMEDIATELY stops the provider chain and enters `draining`.
 * - H-03: Sequential non-overlapping lease renewal; `stopRenewal()` awaits any
 *   in-flight renewal before `complete` or `fail`; `leaseLost` is re-checked
 *   after `stopRenewal()` so a stale lease can NEVER complete.
 * - M-2B-03 (Abort In-Flight Limitation): `generateStructuredJson()` does not
 *   accept an external `AbortSignal`, so a client abort while a provider HTTP
 *   request is already in-flight does not immediately cancel the upstream
 *   socket. The runner still guarantees: the provider chain stops immediately
 *   after the active call settles, zero subsequent providers are invoked, the
 *   attempt enters `draining` (unconfirmed), and upstream wait remains bounded
 *   by the DB policy `per_provider_timeout_ms`.
 * - RPC errors & transport exceptions NEVER trigger provider re-execution or
 *   automatic RPC retries.
 * - Prompts, API keys, cookies, and raw secrets are NEVER returned or logged.
 */
export async function runManualFallbackAttempt(
  params: RunManualFallbackParams,
  deps: ManualFallbackRunnerDeps = {}
): Promise<ManualFallbackRunResult> {
  const rpcClient = deps.rpcClient ?? defaultRpcClient();
  const runRouter = deps.generateStructuredJsonImpl ?? generateStructuredJson;
  const readEnvStatus = deps.getAiEnvStatusImpl ?? getAiEnvStatus;
  const signal = deps.signal;
  const nowMsFn = deps.nowMsImpl ?? Date.now;

  if (params.ceoFallbackApproved !== true) {
    return {
      ok: false,
      kind: "controlled_failure",
      httpStatus: 409,
      code: "CONFLICT_CEO_APPROVAL_REQUIRED",
      error:
        "Persetujuan eksplisit CEO diperlukan sebelum menjalankan manual fallback.",
      attempt_id: null,
      job_id: params.jobId,
      attempt_number: null,
      fallback_count: null,
      attempt_status: null,
      provider_termination_state: null,
      drain_until: null,
      attempts: [],
    };
  }

  // 1. Atomic Claim via Migration 008 `studio_claim_manual_fallback`
  const claimRes = await safeRpcCall(rpcClient, "studio_claim_manual_fallback", {
    p_job_id: params.jobId,
    p_idempotency_key: params.idempotencyKey,
    p_ceo_fallback_approved: true,
    p_ceo_session_ref: params.ceoSessionRef,
    p_reason: params.reason,
    p_lease_ttl_seconds: null,
  });

  if (!claimRes.ok) {
    if (claimRes.kind === "rpc_error") {
      return {
        ok: false,
        kind: "rpc_error",
        rpcError: claimRes.error,
        stage: "claim",
        attempts: [],
      };
    }
    return {
      ok: false,
      kind: "controlled_failure",
      httpStatus: 500,
      code: "RPC_TRANSPORT_ERROR",
      error:
        "Koneksi ke database terputus saat claim fallback; status transaksi tidak dapat dipastikan. Jangan menjalankan provider.",
      attempt_id: null,
      job_id: params.jobId,
      attempt_number: null,
      fallback_count: null,
      attempt_status: null,
      provider_termination_state: null,
      drain_until: null,
      attempts: [],
    };
  }

  const claim = parseClaimPayload(claimRes.data);
  if (!claim) {
    return {
      ok: false,
      kind: "controlled_failure",
      httpStatus: 500,
      code: "INTERNAL_ERROR",
      error: "Respons claim manual fallback dari database tidak valid.",
      attempt_id: null,
      job_id: params.jobId,
      attempt_number: null,
      fallback_count: null,
      attempt_status: null,
      provider_termination_state: null,
      drain_until: null,
      attempts: [],
    };
  }

  // 2. Idempotent replay (`completed`): return SQL metadata with ZERO LLM calls
  if (claim.idempotentReplay) {
    return {
      ok: true,
      httpStatus: 200,
      idempotent_replay: true,
      attempt_id: claim.attemptId,
      job_id: claim.jobId,
      episode_id: claim.episodeId,
      agent_id: claim.agentId,
      attempt_number: claim.attemptNumber,
      fallback_count: claim.fallbackCount,
      fencing_token: claim.fencingToken,
      status: "completed",
      job_status: claim.jobStatus,
      provider_used: claim.providerUsed,
      attempts: [],
    };
  }

  const reportFailure = async (args: {
    errorCode: string;
    errorMessage: string;
    providerTerminationConfirmed: boolean;
    httpStatus: 400 | 409 | 422 | 500 | 502 | 503 | 504;
    responseCode: string;
    responseMessage: string;
    attempts: AiProviderAttempt[];
  }): Promise<ManualFallbackRunResult> => {
    const failRes = await safeRpcCall(
      rpcClient,
      "studio_fail_manual_fallback_attempt",
      {
        p_attempt_id: claim.attemptId,
        p_job_id: claim.jobId,
        p_fencing_token: claim.fencingToken,
        p_idempotency_key: claim.idempotencyKey,
        p_error_code: args.errorCode,
        p_error_message: args.errorMessage,
        p_provider_termination_confirmed: args.providerTerminationConfirmed,
      }
    );

    if (!failRes.ok) {
      if (failRes.kind === "rpc_error") {
        return {
          ok: false,
          kind: "rpc_error",
          rpcError: failRes.error,
          stage: "fail",
          attempts: args.attempts,
        };
      }
      return {
        ok: false,
        kind: "controlled_failure",
        httpStatus: 500,
        code: "RPC_TRANSPORT_ERROR",
        error:
          "Koneksi ke database terputus saat mencatat kegagalan fallback; status akhir attempt tidak dapat dipastikan.",
        attempt_id: claim.attemptId,
        job_id: claim.jobId,
        attempt_number: claim.attemptNumber,
        fallback_count: claim.fallbackCount,
        attempt_status: null,
        provider_termination_state: null,
        drain_until: null,
        attempts: args.attempts,
      };
    }

    const parsedFail = parseFailOutcome(failRes.data);
    if (!parsedFail.attemptStatus) {
      return {
        ok: false,
        kind: "controlled_failure",
        httpStatus: 500,
        code: "INTERNAL_ERROR",
        error: "Respons pencatatan kegagalan fallback dari database tidak valid.",
        attempt_id: claim.attemptId,
        job_id: claim.jobId,
        attempt_number: claim.attemptNumber,
        fallback_count: claim.fallbackCount,
        attempt_status: null,
        provider_termination_state: null,
        drain_until: null,
        attempts: args.attempts,
      };
    }

    return {
      ok: false,
      kind: "controlled_failure",
      httpStatus: args.httpStatus,
      code: args.responseCode,
      error: args.responseMessage,
      attempt_id: claim.attemptId,
      job_id: claim.jobId,
      attempt_number: claim.attemptNumber,
      fallback_count: claim.fallbackCount,
      attempt_status: parsedFail.attemptStatus,
      provider_termination_state: parsedFail.terminationState,
      drain_until: parsedFail.drainUntil,
      attempts: args.attempts,
    };
  };

  // 3. Pre-running checks while attempt is still `claimed` (`started_at IS NULL` -> `not_started`)
  const promptCheck = extractValidatedPrompts(
    claim.agentId,
    claim.configSnapshotJson
  );
  if (!promptCheck.ok) {
    return reportFailure({
      errorCode: "invalid_config_snapshot",
      errorMessage: promptCheck.error,
      providerTerminationConfirmed: true,
      httpStatus: 400,
      responseCode: "VALIDATION_FAILED",
      responseMessage: promptCheck.error,
      attempts: [],
    });
  }

  const envStatus = readEnvStatus();
  if (!envStatus.hasAnyProvider) {
    return reportFailure({
      errorCode: "no_providers_configured",
      errorMessage: "Konfigurasi API key 3-Tier belum tersedia di server.",
      providerTerminationConfirmed: true,
      httpStatus: 503,
      responseCode: "NO_PROVIDERS_CONFIGURED",
      responseMessage: "Konfigurasi API key 3-Tier belum tersedia di server.",
      attempts: [],
    });
  }

  if (signal?.aborted) {
    return reportFailure({
      errorCode: "request_aborted",
      errorMessage: "Permintaan dibatalkan sebelum eksekusi provider dimulai.",
      providerTerminationConfirmed: true,
      httpStatus: 409,
      responseCode: "REQUEST_ABORTED",
      responseMessage: "Permintaan dibatalkan sebelum eksekusi provider dimulai.",
      attempts: [],
    });
  }

  // 4. Transition `claimed -> running` via Migration 008 `studio_mark_manual_fallback_running`
  const markRunningRes = await safeRpcCall(
    rpcClient,
    "studio_mark_manual_fallback_running",
    {
      p_attempt_id: claim.attemptId,
      p_job_id: claim.jobId,
      p_fencing_token: claim.fencingToken,
      p_idempotency_key: claim.idempotencyKey,
    }
  );

  if (!markRunningRes.ok) {
    if (markRunningRes.kind === "rpc_error") {
      return {
        ok: false,
        kind: "rpc_error",
        rpcError: markRunningRes.error,
        stage: "mark_running",
        attempts: [],
      };
    }
    return {
      ok: false,
      kind: "controlled_failure",
      httpStatus: 500,
      code: "RPC_TRANSPORT_ERROR",
      error:
        "Koneksi ke database terputus saat memulai eksekusi fallback; provider tidak dijalankan.",
      attempt_id: claim.attemptId,
      job_id: claim.jobId,
      attempt_number: claim.attemptNumber,
      fallback_count: claim.fallbackCount,
      attempt_status: null,
      provider_termination_state: null,
      drain_until: null,
      attempts: [],
    };
  }

  if (
    !isPlainObject(markRunningRes.data) ||
    markRunningRes.data.status !== "running"
  ) {
    return {
      ok: false,
      kind: "controlled_failure",
      httpStatus: 500,
      code: "INTERNAL_ERROR",
      error: "Respons transisi running manual fallback dari database tidak valid.",
      attempt_id: claim.attemptId,
      job_id: claim.jobId,
      attempt_number: claim.attemptNumber,
      fallback_count: claim.fallbackCount,
      attempt_status: null,
      provider_termination_state: null,
      drain_until: null,
      attempts: [],
    };
  }

  // 5. Adaptive sequential non-overlapping lease renewal + AbortSignal listener
  let lastConfirmedLeaseExpiresAtMs: number | null =
    parseIsoTimestampMs(markRunningRes.data.lease_expires_at) ??
    parseIsoTimestampMs(claim.leaseExpiresAt);
  let renewalStopped = false;
  let leaseLost = false;
  let requestAborted = Boolean(signal?.aborted);
  let renewTimer: ReturnType<typeof setTimeout> | null = null;
  let inFlightRenewal: Promise<void> | null = null;

  const isLeaseExpiredOrUnsafe = (): boolean => {
    if (leaseLost) return true;
    if (lastConfirmedLeaseExpiresAtMs === null) return false;
    const remainingMs = lastConfirmedLeaseExpiresAtMs - nowMsFn();
    if (remainingMs <= 0) {
      leaseLost = true;
      return true;
    }
    if (
      deps.leaseRenewIntervalMs === undefined &&
      remainingMs <= LEASE_MIN_REMAINING_SAFETY_MS
    ) {
      leaseLost = true;
      return true;
    }
    return false;
  };

  const onAbort = () => {
    requestAborted = true;
  };
  if (signal) {
    signal.addEventListener("abort", onAbort, { once: true });
  }

  const scheduleNextRenewal = () => {
    if (renewalStopped || leaseLost) return;
    const delayMs = computeAdaptiveRenewalDelayMs(
      lastConfirmedLeaseExpiresAtMs,
      nowMsFn(),
      deps.leaseRenewIntervalMs
    );
    if (delayMs === null) {
      leaseLost = true;
      return;
    }
    renewTimer = setTimeout(() => {
      renewTimer = null;
      if (renewalStopped || leaseLost) return;

      inFlightRenewal = (async () => {
        const renewRes = await safeRpcCall(
          rpcClient,
          "studio_renew_manual_fallback_lease",
          {
            p_attempt_id: claim.attemptId,
            p_job_id: claim.jobId,
            p_fencing_token: claim.fencingToken,
            p_lease_ttl_seconds: null,
          }
        );
        if (!renewRes.ok || !isPlainObject(renewRes.data)) {
          leaseLost = true;
          return;
        }
        const renewedExpiry = parseIsoTimestampMs(renewRes.data.lease_expires_at);
        if (renewedExpiry !== null) {
          lastConfirmedLeaseExpiresAtMs = renewedExpiry;
        }
      })().finally(() => {
        inFlightRenewal = null;
        if (!renewalStopped && !leaseLost) {
          scheduleNextRenewal();
        }
      });
    }, delayMs);
  };

  const stopRenewal = async () => {
    renewalStopped = true;
    if (renewTimer !== null) {
      clearTimeout(renewTimer);
      renewTimer = null;
    }
    if (inFlightRenewal) {
      try {
        await inFlightRenewal;
      } catch {
        // Already handled inside inFlightRenewal
      }
    }
  };

  const attempts: AiProviderAttempt[] = [];
  let winner: {
    provider: AiProviderName;
    rawOutput: unknown;
    domainPayload: Record<string, Json>;
  } | null = null;
  let unconfirmedReason:
    | "provider_timeout"
    | "provider_network_error"
    | "lease_lost"
    | "request_aborted"
    | "fallback_execution_error"
    | null = null;
  let sawDefinitiveValidationFailure = false;
  let sawDuplicateIdeasConflict = false;
  let lastDuplicateIdeasError: string | null = null;

  scheduleNextRenewal();

  try {
    // 6. Serial provider loop: Gemini -> Groq -> OpenRouter (H-01 enforced)
    for (const provider of AI_PROVIDER_ORDER) {
      if (isLeaseExpiredOrUnsafe()) {
        unconfirmedReason = "lease_lost";
        break;
      }
      if (requestAborted || signal?.aborted) {
        requestAborted = true;
        unconfirmedReason = "request_aborted";
        break;
      }

      let routerResult: Awaited<
        ReturnType<
          typeof generateStructuredJson<{
            rawOutput: unknown;
            domainPayload: Record<string, Json>;
          }>
        >
      >;

      let providerDuplicateError: string | null = null;

      try {
        routerResult = await runRouter({
          systemPrompt: promptCheck.systemPrompt,
          userPrompt: promptCheck.userPrompt,
          providers: [provider],
          timeoutMs: claim.perProviderTimeoutMs,
          validate: (parsed) => {
            const domainCheck = buildValidatedDomainPayload(
              claim.agentId,
              parsed,
              claim.configSnapshotJson
            );
            if (!domainCheck.ok) {
              if (domainCheck.code === "CONFLICT_DUPLICATE_IDEAS") {
                providerDuplicateError = domainCheck.error;
              }
              return { valid: false, reason: domainCheck.error };
            }
            return {
              valid: true,
              value: {
                rawOutput: parsed,
                domainPayload: domainCheck.domainPayload,
              },
            };
          },
        });
      } catch {
        // Uncaught exception during provider execution -> unconfirmed, STOP chain
        unconfirmedReason = "fallback_execution_error";
        break;
      }

      const providerAttempts = Array.isArray(routerResult?.metadata?.attempts)
        ? routerResult.metadata.attempts.map(sanitizeTelemetryAttempt)
        : [];
      for (const rec of providerAttempts) {
        attempts.push(rec);
      }

      // Check lease loss or abort immediately after provider settles
      if (isLeaseExpiredOrUnsafe()) {
        unconfirmedReason = "lease_lost";
        break;
      }
      if (requestAborted || signal?.aborted) {
        requestAborted = true;
        unconfirmedReason = "request_aborted";
        break;
      }

      if (routerResult.ok) {
        winner = {
          provider: routerResult.metadata.providerUsed ?? provider,
          rawOutput: routerResult.data.rawOutput,
          domainPayload: routerResult.data.domainPayload,
        };
        break;
      }

      // Classify single-provider failure strictly per H-01
      const lastAttempt = providerAttempts[providerAttempts.length - 1];
      const reason = lastAttempt?.reason;

      if (!reason || UNCONFIRMED_PROVIDER_REASONS.has(reason)) {
        unconfirmedReason =
          reason === "timeout"
            ? "provider_timeout"
            : reason === "network_error" || reason === "unreadable_response"
              ? "provider_network_error"
              : "fallback_execution_error";
        break;
      }

      if (DEFINITIVE_VALIDATION_REASONS.has(reason)) {
        sawDefinitiveValidationFailure = true;
        if (providerDuplicateError) {
          sawDuplicateIdeasConflict = true;
          lastDuplicateIdeasError = providerDuplicateError;
        }
      }
      // Definitive reasons (`missing_api_key`, `rate_limit`, `server_error`,
      // `auth_error`, `bad_request`, `invalid_json`, `validation_failed`) may
      // safely advance to the next provider in serial order.
    }
  } finally {
    // H-03: Always stop renewal timer, await in-flight renewal, and detach abort listener
    await stopRenewal();
    if (signal) {
      signal.removeEventListener("abort", onAbort);
    }
  }

  // Re-check leaseLost & abort AFTER stopRenewal() finishes in case the final
  // in-flight renewal failed right as the winning provider returned!
  if (isLeaseExpiredOrUnsafe()) {
    unconfirmedReason = "lease_lost";
    winner = null;
  } else if (requestAborted || signal?.aborted) {
    unconfirmedReason = "request_aborted";
    winner = null;
  }

  // 7. Atomic Complete Path (ONLY if winner exists and lease is confirmed valid)
  if (winner && !unconfirmedReason) {
    const completeRes = await safeRpcCall(
      rpcClient,
      "studio_complete_manual_fallback_atomic",
      {
        p_attempt_id: claim.attemptId,
        p_job_id: claim.jobId,
        p_fencing_token: claim.fencingToken,
        p_idempotency_key: claim.idempotencyKey,
        p_provider_used: winner.provider,
        p_result_json: {
          agent_id: claim.agentId,
          provider_used: winner.provider,
          output: winner.rawOutput,
        } as Json,
        p_domain_payload_json: winner.domainPayload as Json,
      }
    );

    if (!completeRes.ok) {
      if (completeRes.kind === "rpc_error") {
        return {
          ok: false,
          kind: "rpc_error",
          rpcError: completeRes.error,
          stage: "complete",
          attempts,
        };
      }
      // M-2B-01: Complete transport throw -> outcome unknown; NEVER rerun provider or auto-fail
      return {
        ok: false,
        kind: "controlled_failure",
        httpStatus: 500,
        code: "RPC_TRANSPORT_ERROR",
        error:
          "Koneksi ke database terputus saat finalisasi fallback; status penyimpanan tidak dapat dipastikan.",
        attempt_id: claim.attemptId,
        job_id: claim.jobId,
        attempt_number: claim.attemptNumber,
        fallback_count: claim.fallbackCount,
        attempt_status: null,
        provider_termination_state: null,
        drain_until: null,
        attempts,
      };
    }

    // M-2B-02: Strict status validation — never assume `completed` locally
    if (
      !isPlainObject(completeRes.data) ||
      completeRes.data.status !== "completed"
    ) {
      return {
        ok: false,
        kind: "controlled_failure",
        httpStatus: 500,
        code: "INTERNAL_ERROR",
        error: "Respons finalisasi manual fallback dari database tidak valid.",
        attempt_id: claim.attemptId,
        job_id: claim.jobId,
        attempt_number: claim.attemptNumber,
        fallback_count: claim.fallbackCount,
        attempt_status: null,
        provider_termination_state: null,
        drain_until: null,
        attempts,
      };
    }

    return {
      ok: true,
      httpStatus: 200,
      idempotent_replay: completeRes.data.idempotent_replay === true,
      attempt_id: claim.attemptId,
      job_id: claim.jobId,
      episode_id: claim.episodeId,
      agent_id: claim.agentId,
      attempt_number: claim.attemptNumber,
      fallback_count: claim.fallbackCount,
      fencing_token: claim.fencingToken,
      status: "completed",
      job_status:
        typeof completeRes.data.job_status === "string"
          ? completeRes.data.job_status
          : "completed",
      ...(typeof completeRes.data.episode_status === "string"
        ? { episode_status: completeRes.data.episode_status }
        : {}),
      provider_used: parseProviderName(completeRes.data.provider_used) ?? winner.provider,
      attempts,
    };
  }

  // 8. Conservative Failure Path strictly following Step 0.2 Final Matrix
  if (unconfirmedReason) {
    const mapUnconfirmed: Record<
      typeof unconfirmedReason,
      {
        httpStatus: 409 | 500 | 502 | 504;
        code: string;
        message: string;
      }
    > = {
      provider_timeout: {
        httpStatus: 504,
        code: "PROVIDER_TIMEOUT",
        message:
          "Provider AI melebihi batas waktu. Percobaan masuk masa pendinginan (draining) untuk mencegah tumpang tindih.",
      },
      provider_network_error: {
        httpStatus: 502,
        code: "PROVIDER_NETWORK_ERROR",
        message:
          "Koneksi ke provider AI terputus atau respons tidak terbaca. Percobaan masuk masa pendinginan (draining).",
      },
      lease_lost: {
        httpStatus: 409,
        code: "CONFLICT_LEASE_LOST",
        message:
          "Lease percobaan fallback gagal diperpanjang. Eksekusi dihentikan dan masuk masa pendinginan (draining).",
      },
      request_aborted: {
        httpStatus: 409,
        code: "REQUEST_ABORTED",
        message:
          "Permintaan dibatalkan saat eksekusi berlangsung. Percobaan masuk masa pendinginan (draining).",
      },
      fallback_execution_error: {
        httpStatus: 500,
        code: "FALLBACK_EXECUTION_ERROR",
        message:
          "Terjadi gangguan internal saat menjalankan provider AI. Percobaan masuk masa pendinginan (draining).",
      },
    };
    const meta = mapUnconfirmed[unconfirmedReason];
    return reportFailure({
      errorCode: unconfirmedReason,
      errorMessage: meta.message,
      providerTerminationConfirmed: false,
      httpStatus: meta.httpStatus,
      responseCode: meta.code,
      responseMessage: meta.message,
      attempts,
    });
  }

  // Step 0.2 Rule #2: Running attempt where all providers were skipped due to missing_api_key
  const allMissingKeyAfterRunning =
    attempts.length > 0 &&
    attempts.every((item) => item.reason === "missing_api_key");

  if (allMissingKeyAfterRunning) {
    const msg =
      "Semua provider 3-Tier dilewati karena API key tidak tersedia saat eksekusi.";
    return reportFailure({
      errorCode: "provider_http_error",
      errorMessage: msg,
      providerTerminationConfirmed: true,
      httpStatus: 503,
      responseCode: "NO_PROVIDERS_CONFIGURED",
      responseMessage: msg,
      attempts,
    });
  }

  if (sawDefinitiveValidationFailure) {
    const msg =
      sawDuplicateIdeasConflict && lastDuplicateIdeasError
        ? lastDuplicateIdeasError
        : "Output seluruh provider AI tidak memenuhi skema validasi CurioHouse.";
    return reportFailure({
      errorCode: "validation_failed",
      errorMessage: msg,
      providerTerminationConfirmed: true,
      httpStatus: sawDuplicateIdeasConflict ? 409 : 422,
      responseCode: sawDuplicateIdeasConflict
        ? "CONFLICT_DUPLICATE_IDEAS"
        : "VALIDATION_FAILED",
      responseMessage: msg,
      attempts,
    });
  }

  const httpFailMsg =
    "Seluruh provider 3-Tier mengembalikan error HTTP. Silakan coba lagi nanti atau tinjau kuota API.";
  return reportFailure({
    errorCode: "provider_http_error",
    errorMessage: httpFailMsg,
    providerTerminationConfirmed: true,
    httpStatus: 502,
    responseCode: "ALL_PROVIDERS_FAILED",
    responseMessage: httpFailMsg,
    attempts,
  });
}

/**
 * Invokes Migration 008 `public.studio_recover_stale_manual_fallbacks()`
 * to sweep expired/draining fallback attempts past their conservative cutoff.
 */
export async function recoverStaleManualFallbacks(
  rpcClient?: ManualFallbackRpcClient
): Promise<
  | RecoverManualFallbacksResult
  | { ok: false; kind: "rpc_error"; rpcError: WorkerRpcErrorLike }
  | { ok: false; kind: "transport_error" }
  | { ok: false; kind: "invalid_response" }
> {
  const client = rpcClient ?? defaultRpcClient();
  const res = await safeRpcCall(client, "studio_recover_stale_manual_fallbacks");
  if (!res.ok) {
    if (res.kind === "rpc_error") {
      return { ok: false, kind: "rpc_error", rpcError: res.error };
    }
    return { ok: false, kind: "transport_error" };
  }
  if (!isPlainObject(res.data)) {
    return { ok: false, kind: "invalid_response" };
  }

  const recoveredCount = readNonNegativeInt(res.data.recovered_count);
  const recoveredDrainingCount = readNonNegativeInt(
    res.data.recovered_draining_count
  );
  const recoveredExpiredCount = readNonNegativeInt(
    res.data.recovered_expired_count
  );
  const rawIds = Array.isArray(res.data.recovered_attempt_ids)
    ? res.data.recovered_attempt_ids.filter(
        (id): id is string => typeof id === "string"
      )
    : null;

  if (
    recoveredCount === null ||
    recoveredDrainingCount === null ||
    recoveredExpiredCount === null ||
    rawIds === null
  ) {
    return { ok: false, kind: "invalid_response" };
  }

  return {
    ok: true,
    recovered_count: recoveredCount,
    recovered_draining_count: recoveredDrainingCount,
    recovered_expired_count: recoveredExpiredCount,
    recovered_attempt_ids: rawIds,
  };
}
