import type { ChannelSlug } from "@/lib/studio-mock";
import type { StudioAiTextAgentId } from "@/lib/supabase/studio-repository";

export const ENQUEUE_AI_TEXT_ENDPOINT = "/api/worker/ai-text/enqueue";
export const CLEAR_QUARANTINE_ENDPOINT = "/api/studio/quarantine/clear";
export const MANUAL_FALLBACK_ENDPOINT = "/api/studio/ai-text/manual-fallback";
export const RECOVER_STALE_FALLBACKS_ENDPOINT =
  "/api/studio/ai-text/manual-fallback/recover";

export interface EnqueueAiTextRequestInput {
  episodeId: string;
  agentId: StudioAiTextAgentId;
  channelSlug: ChannelSlug;
  topic?: string;
}

export type EnqueueAiTextResult =
  | {
      ok: true;
      jobId: string;
      status: string;
      agentId: StudioAiTextAgentId;
      channelSlug: ChannelSlug;
      model: string;
    }
  | {
      ok: false;
      status: number;
      code: string;
      error: string;
      unauthorized: boolean;
      conflict: boolean;
      rateLimited: boolean;
    };

export interface ClearQuarantineRequestInput {
  expectedQuarantineId: string;
  expectedEpoch: number;
  reason: string;
  confirmedProcessesStopped: boolean;
}

export type ClearQuarantineResult =
  | {
      ok: true;
      resourceStatus: string;
      quarantineEpoch: number | null;
    }
  | {
      ok: false;
      status: number;
      code: string;
      error: string;
      unauthorized: boolean;
      conflict: boolean;
      rateLimited: boolean;
    };

type FetchLike = (
  input: string,
  init?: RequestInit
) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}>;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * CEO-only client action calling `POST /api/worker/ai-text/enqueue`.
 * Never sends prompt, model, config_snapshot, or fencing_token from the client.
 * Never performs direct Supabase mutations.
 */
export async function enqueueAiTextJob(
  input: EnqueueAiTextRequestInput,
  fetchImpl: FetchLike = fetch
): Promise<EnqueueAiTextResult> {
  const episodeId = input.episodeId.trim();
  if (!episodeId) {
    return {
      ok: false,
      status: 400,
      code: "BAD_REQUEST",
      error: "Episode aktif tidak ditemukan untuk mengantrekan AI Text.",
      unauthorized: false,
      conflict: false,
      rateLimited: false,
    };
  }

  const body: Record<string, unknown> = {
    episode_id: episodeId,
    agent_id: input.agentId,
    channel_slug: input.channelSlug,
  };

  const trimmedTopic = input.topic?.trim();
  if (input.agentId === "nolan" && trimmedTopic) {
    body.topic = trimmedTopic.slice(0, 300);
  }

  try {
    const res = await fetchImpl(ENQUEUE_AI_TEXT_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      cache: "no-store",
      body: JSON.stringify(body),
    });

    const data = await res.json().catch(() => null);

    if (res.status === 401) {
      return {
        ok: false,
        status: 401,
        code: "UNAUTHORIZED",
        error: "Sesi CEO berakhir. Silakan login kembali.",
        unauthorized: true,
        conflict: false,
        rateLimited: false,
      };
    }

    if (!res.ok || !isPlainRecord(data) || data.ok !== true) {
      const code =
        isPlainRecord(data) && typeof data.code === "string"
          ? data.code
          : res.status === 409
            ? "CONFLICT"
            : res.status === 429
              ? "RATE_LIMITED"
              : "REQUEST_FAILED";
      const error =
        isPlainRecord(data) && typeof data.error === "string" && data.error.trim()
          ? data.error.trim()
          : "Server menolak permintaan enqueue AI Text.";
      return {
        ok: false,
        status: res.status,
        code,
        error,
        unauthorized: false,
        conflict: res.status === 409,
        rateLimited: res.status === 429,
      };
    }

    const jobId =
      typeof data.job_id === "string" && data.job_id.trim()
        ? data.job_id.trim()
        : typeof data.id === "string" && data.id.trim()
          ? data.id.trim()
          : null;
    const jobStatus =
      typeof data.status === "string" && data.status.trim()
        ? data.status.trim()
        : null;

    if (!jobId || !jobStatus) {
      return {
        ok: false,
        status: 500,
        code: "INVALID_SERVER_RESPONSE",
        error: "Respons server enqueue AI Text tidak lengkap.",
        unauthorized: false,
        conflict: false,
        rateLimited: false,
      };
    }

    return {
      ok: true,
      jobId,
      status: jobStatus,
      agentId: input.agentId,
      channelSlug: input.channelSlug,
      model:
        typeof data.model === "string" && data.model.trim()
          ? data.model.trim()
          : "DEFAULT",
    };
  } catch {
    return {
      ok: false,
      status: 0,
      code: "NETWORK_ERROR",
      error: "Koneksi ke server terputus saat mengantrekan AI Text.",
      unauthorized: false,
      conflict: false,
      rateLimited: false,
    };
  }
}

/**
 * CEO-only client action calling `POST /api/studio/quarantine/clear`.
 * Never sends `ceo_session_ref` (server-derived) and never bypasses confirmation.
 * Never performs direct Supabase mutations.
 */
export async function clearHeavyComputeQuarantine(
  input: ClearQuarantineRequestInput,
  fetchImpl: FetchLike = fetch
): Promise<ClearQuarantineResult> {
  const expectedQuarantineId = input.expectedQuarantineId.trim();
  const reason = input.reason.trim();

  if (!expectedQuarantineId || !Number.isInteger(input.expectedEpoch) || input.expectedEpoch < 1) {
    return {
      ok: false,
      status: 400,
      code: "BAD_REQUEST",
      error: "Identitas atau epoch quarantine tidak valid.",
      unauthorized: false,
      conflict: false,
      rateLimited: false,
    };
  }

  if (!reason || reason.length > 500) {
    return {
      ok: false,
      status: 400,
      code: "BAD_REQUEST",
      error: "Alasan clear quarantine wajib diisi (1–500 karakter).",
      unauthorized: false,
      conflict: false,
      rateLimited: false,
    };
  }

  if (input.confirmedProcessesStopped !== true) {
    return {
      ok: false,
      status: 409,
      code: "CONFLICT_PROCESS_STOP_CONFIRMATION_REQUIRED",
      error: "Bos wajib mengonfirmasi bahwa seluruh proses berat lokal sudah berhenti.",
      unauthorized: false,
      conflict: true,
      rateLimited: false,
    };
  }

  try {
    const res = await fetchImpl(CLEAR_QUARANTINE_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      cache: "no-store",
      body: JSON.stringify({
        expected_quarantine_id: expectedQuarantineId,
        expected_epoch: input.expectedEpoch,
        reason,
        confirmed_processes_stopped: true,
      }),
    });

    const data = await res.json().catch(() => null);

    if (res.status === 401) {
      return {
        ok: false,
        status: 401,
        code: "UNAUTHORIZED",
        error: "Sesi CEO berakhir. Silakan login kembali.",
        unauthorized: true,
        conflict: false,
        rateLimited: false,
      };
    }

    if (!res.ok || !isPlainRecord(data) || data.ok !== true) {
      const code =
        isPlainRecord(data) && typeof data.code === "string"
          ? data.code
          : res.status === 409
            ? "CONFLICT"
            : res.status === 429
              ? "RATE_LIMITED"
              : "REQUEST_FAILED";
      const error =
        isPlainRecord(data) && typeof data.error === "string" && data.error.trim()
          ? data.error.trim()
          : "Server menolak pembersihan quarantine.";
      return {
        ok: false,
        status: res.status,
        code,
        error,
        unauthorized: false,
        conflict: res.status === 409,
        rateLimited: res.status === 429,
      };
    }

    const resourceStatus =
      typeof data.resource_status === "string" && data.resource_status.trim()
        ? data.resource_status.trim()
        : typeof data.status === "string" && data.status.trim()
          ? data.status.trim()
          : "free";
    const quarantineEpoch =
      typeof data.quarantine_epoch === "number" && Number.isInteger(data.quarantine_epoch)
        ? data.quarantine_epoch
        : null;

    return {
      ok: true,
      resourceStatus,
      quarantineEpoch,
    };
  } catch {
    return {
      ok: false,
      status: 0,
      code: "NETWORK_ERROR",
      error: "Koneksi ke server terputus saat membersihkan quarantine.",
      unauthorized: false,
      conflict: false,
      rateLimited: false,
    };
  }
}

export interface TriggerManualFallbackInput {
  jobId: string;
  idempotencyKey: string;
  ceoFallbackApproved: boolean;
  reason: string;
}

export type TriggerManualFallbackResult =
  | {
      ok: true;
      idempotentReplay: boolean;
      attemptId: string;
      jobId: string;
      episodeId: string | null;
      agentId: StudioAiTextAgentId | null;
      attemptNumber: number;
      fallbackCount: number;
      fencingToken: number | null;
      status: "completed";
      jobStatus: string;
      episodeStatus: string | null;
      providerUsed: string | null;
    }
  | {
      ok: false;
      status: number;
      code: string;
      error: string;
      unauthorized: boolean;
      conflict: boolean;
      rateLimited: boolean;
      networkError: boolean;
      attemptId: string | null;
      attemptNumber: number | null;
      fallbackCount: number | null;
      attemptStatus: "failed" | "draining" | null;
      providerTerminationState:
        | "not_started"
        | "confirmed_stopped"
        | "unconfirmed"
        | null;
      drainUntil: string | null;
    };

export type RecoverStaleFallbacksResult =
  | {
      ok: true;
      recoveredCount: number;
      recoveredDrainingCount: number;
      recoveredExpiredCount: number;
      recoveredAttemptIds: string[];
    }
  | {
      ok: false;
      status: number;
      code: string;
      error: string;
      unauthorized: boolean;
      rateLimited: boolean;
    };

function readNonNegativeInt(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : null;
}

function readPositiveInt(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : null;
}

function readOptionalAgentId(value: unknown): StudioAiTextAgentId | null {
  return value === "nolan" ||
    value === "tifa" ||
    value === "rohan" ||
    value === "evelyn"
    ? value
    : null;
}

/**
 * CEO-only client action calling `POST /api/studio/ai-text/manual-fallback`.
 * Sends strictly 4 allowlisted fields (`job_id`, `idempotency_key`,
 * `ceo_fallback_approved`, `reason`) with zero automatic retry and zero direct DB writes.
 */
export async function triggerManualFallback(
  input: TriggerManualFallbackInput,
  fetchImpl: FetchLike = fetch
): Promise<TriggerManualFallbackResult> {
  const jobId = input.jobId.trim();
  const idempotencyKey = input.idempotencyKey.trim();
  const reason = input.reason.trim();

  const makeFailure = (
    overrides: Partial<
      Extract<TriggerManualFallbackResult, { ok: false }>
    > & { status: number; code: string; error: string }
  ): Extract<TriggerManualFallbackResult, { ok: false }> => ({
    ok: false,
    unauthorized: false,
    conflict: false,
    rateLimited: false,
    networkError: false,
    attemptId: null,
    attemptNumber: null,
    fallbackCount: null,
    attemptStatus: null,
    providerTerminationState: null,
    drainUntil: null,
    ...overrides,
  });

  if (!jobId) {
    return makeFailure({
      status: 400,
      code: "BAD_REQUEST",
      error: "job_id wajib diisi untuk menjalankan manual fallback.",
    });
  }

  if (
    idempotencyKey.length < 8 ||
    idempotencyKey.length > 128 ||
    /[\u0000-\u001F\u007F]/.test(idempotencyKey)
  ) {
    return makeFailure({
      status: 400,
      code: "BAD_REQUEST",
      error:
        "idempotency_key tidak valid (8–128 karakter satu baris tanpa karakter kontrol).",
    });
  }

  if (!reason || reason.length > 500) {
    return makeFailure({
      status: 400,
      code: "BAD_REQUEST",
      error: "Alasan persetujuan CEO wajib diisi (1–500 karakter).",
    });
  }

  if (input.ceoFallbackApproved !== true) {
    return makeFailure({
      status: 409,
      code: "CONFLICT_CEO_APPROVAL_REQUIRED",
      error:
        "Persetujuan eksplisit CEO diperlukan sebelum menjalankan manual fallback.",
      conflict: true,
    });
  }

  try {
    const res = await fetchImpl(MANUAL_FALLBACK_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      cache: "no-store",
      body: JSON.stringify({
        job_id: jobId,
        idempotency_key: idempotencyKey,
        ceo_fallback_approved: true,
        reason,
      }),
    });

    const data = await res.json().catch(() => null);

    if (res.status === 401) {
      return makeFailure({
        status: 401,
        code: "UNAUTHORIZED",
        error: "Sesi CEO berakhir. Silakan login kembali.",
        unauthorized: true,
      });
    }

    if (!res.ok || !isPlainRecord(data) || data.ok !== true) {
      const rec = isPlainRecord(data) ? data : null;
      const code =
        rec && typeof rec.code === "string"
          ? rec.code
          : res.status === 409
            ? "CONFLICT"
            : res.status === 429
              ? "RATE_LIMITED"
              : "REQUEST_FAILED";
      const error =
        rec && typeof rec.error === "string" && rec.error.trim()
          ? rec.error.trim()
          : "Server gagal memproses permintaan manual fallback.";
      const attemptStatus =
        rec &&
        (rec.attempt_status === "failed" || rec.attempt_status === "draining")
          ? rec.attempt_status
          : null;
      const providerTerminationState =
        rec &&
        (rec.provider_termination_state === "not_started" ||
          rec.provider_termination_state === "confirmed_stopped" ||
          rec.provider_termination_state === "unconfirmed")
          ? rec.provider_termination_state
          : null;
      const drainUntil =
        rec && typeof rec.drain_until === "string" && rec.drain_until.trim()
          ? rec.drain_until.trim()
          : null;

      return makeFailure({
        status: res.status,
        code,
        error,
        conflict: res.status === 409,
        rateLimited: res.status === 429,
        attemptId:
          rec && typeof rec.attempt_id === "string" && rec.attempt_id.trim()
            ? rec.attempt_id.trim()
            : null,
        attemptNumber: rec ? readPositiveInt(rec.attempt_number) : null,
        fallbackCount: rec ? readNonNegativeInt(rec.fallback_count) : null,
        attemptStatus,
        providerTerminationState,
        drainUntil,
      });
    }

    const attemptId =
      typeof data.attempt_id === "string" && data.attempt_id.trim()
        ? data.attempt_id.trim()
        : null;
    const responseJobId =
      typeof data.job_id === "string" && data.job_id.trim()
        ? data.job_id.trim()
        : null;
    const attemptNumber = readPositiveInt(data.attempt_number);
    const fallbackCount = readNonNegativeInt(data.fallback_count);
    const jobStatus =
      typeof data.job_status === "string" && data.job_status.trim()
        ? data.job_status.trim()
        : null;

    if (
      !attemptId ||
      !responseJobId ||
      responseJobId !== jobId ||
      attemptNumber === null ||
      fallbackCount === null ||
      data.status !== "completed" ||
      !jobStatus ||
      typeof data.idempotent_replay !== "boolean"
    ) {
      return makeFailure({
        status: 500,
        code: "INVALID_SERVER_RESPONSE",
        error: "Respons server manual fallback tidak valid atau tidak lengkap.",
      });
    }

    return {
      ok: true,
      idempotentReplay: data.idempotent_replay,
      attemptId,
      jobId: responseJobId,
      episodeId:
        typeof data.episode_id === "string" && data.episode_id.trim()
          ? data.episode_id.trim()
          : null,
      agentId: readOptionalAgentId(data.agent_id),
      attemptNumber,
      fallbackCount,
      fencingToken: readPositiveInt(data.fencing_token),
      status: "completed",
      jobStatus,
      episodeStatus:
        typeof data.episode_status === "string" && data.episode_status.trim()
          ? data.episode_status.trim()
          : null,
      providerUsed:
        typeof data.provider_used === "string" && data.provider_used.trim()
          ? data.provider_used.trim()
          : null,
    };
  } catch {
    return makeFailure({
      status: 0,
      code: "NETWORK_ERROR",
      error:
        "Koneksi ke server terputus saat menjalankan manual fallback. Status transaksi belum pasti; periksa snapshot sebelum mencoba ulang.",
      networkError: true,
    });
  }
}

/**
 * CEO-only client action calling `POST /api/studio/ai-text/manual-fallback/recover`.
 * Sends strictly an empty JSON object `{}` with zero automatic retry.
 */
export async function recoverStaleFallbackAttempts(
  fetchImpl: FetchLike = fetch
): Promise<RecoverStaleFallbacksResult> {
  try {
    const res = await fetchImpl(RECOVER_STALE_FALLBACKS_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      cache: "no-store",
      body: JSON.stringify({}),
    });

    const data = await res.json().catch(() => null);

    if (res.status === 401) {
      return {
        ok: false,
        status: 401,
        code: "UNAUTHORIZED",
        error: "Sesi CEO berakhir. Silakan login kembali.",
        unauthorized: true,
        rateLimited: false,
      };
    }

    if (!res.ok || !isPlainRecord(data) || data.ok !== true) {
      const rec = isPlainRecord(data) ? data : null;
      return {
        ok: false,
        status: res.status,
        code:
          rec && typeof rec.code === "string"
            ? rec.code
            : res.status === 429
              ? "RATE_LIMITED"
              : "REQUEST_FAILED",
        error:
          rec && typeof rec.error === "string" && rec.error.trim()
            ? rec.error.trim()
            : "Gagal memulihkan percobaan manual fallback yang kedaluwarsa.",
        unauthorized: false,
        rateLimited: res.status === 429,
      };
    }

    const recoveredCount = readNonNegativeInt(data.recovered_count);
    const recoveredDrainingCount = readNonNegativeInt(
      data.recovered_draining_count
    );
    const recoveredExpiredCount = readNonNegativeInt(
      data.recovered_expired_count
    );
    const recoveredAttemptIds =
      Array.isArray(data.recovered_attempt_ids) &&
      data.recovered_attempt_ids.every((id) => typeof id === "string")
        ? (data.recovered_attempt_ids as string[])
        : null;

    if (
      recoveredCount === null ||
      recoveredDrainingCount === null ||
      recoveredExpiredCount === null ||
      recoveredAttemptIds === null
    ) {
      return {
        ok: false,
        status: 500,
        code: "INVALID_SERVER_RESPONSE",
        error: "Respons pemulihan attempt stale dari server tidak valid.",
        unauthorized: false,
        rateLimited: false,
      };
    }

    return {
      ok: true,
      recoveredCount,
      recoveredDrainingCount,
      recoveredExpiredCount,
      recoveredAttemptIds,
    };
  } catch {
    return {
      ok: false,
      status: 0,
      code: "NETWORK_ERROR",
      error: "Koneksi ke server terputus saat memulihkan attempt stale.",
      unauthorized: false,
      rateLimited: false,
    };
  }
}
