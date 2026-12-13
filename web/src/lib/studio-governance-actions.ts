import type { ChannelSlug } from "@/lib/studio-mock";
import type { StudioAiTextAgentId } from "@/lib/supabase/studio-repository";

export const ENQUEUE_AI_TEXT_ENDPOINT = "/api/worker/ai-text/enqueue";
export const CLEAR_QUARANTINE_ENDPOINT = "/api/studio/quarantine/clear";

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
