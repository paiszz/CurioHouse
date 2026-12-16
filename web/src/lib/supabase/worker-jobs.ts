import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import type {
  Database,
  Json,
  WorkerJobStatus,
  WorkerJobType,
} from "@/lib/supabase/types";
import type { RpcErrorLike } from "@/lib/supabase/studio-actions";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_CHANNEL_SLUGS = new Set(["distriklol", "lunavault"]);
const ALLOWED_JOB_TYPES = new Set<WorkerJobType>(["audio", "render", "yt_dlp"]);
const ALLOWED_YTDLP_DOMAINS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "youtu.be",
  "tiktok.com",
  "www.tiktok.com",
  "vm.tiktok.com",
  "instagram.com",
  "www.instagram.com",
]);

export const MEDIA_STORAGE_BUCKET = "curiohouse-media";

export type MediaAssetKind =
  | "final_audio"
  | "timestamps"
  | "final_video";

export interface EnqueueWorkerJobPayload {
  episodeId: string;
  jobType: WorkerJobType;
  channelSlug?: "distriklol" | "lunavault";
  maxAttempts?: number;
  sourceUrl?: string;
}

export interface EnqueuedWorkerJobDto {
  id: string;
  episodeId: string;
  channelSlug: string;
  jobType: WorkerJobType;
  status: WorkerJobStatus;
  attempts: number;
  maxAttempts: number;
  createdAt: string;
}

export interface EnqueueWorkerJobSuccess {
  ok: true;
  message: string;
  job: EnqueuedWorkerJobDto;
}

export interface EnqueueWorkerJobFailure {
  ok: false;
  status: 400 | 404 | 409 | 500;
  error: string;
}

export type EnqueueWorkerJobResult =
  | EnqueueWorkerJobSuccess
  | EnqueueWorkerJobFailure;

export interface WorkerJobsDependencies {
  supabase?: SupabaseClient<Database>;
}

/**
 * Validates that a URL is HTTP(S) and belongs strictly to the allowlisted
 * media research domains defined in AGENTS.md (prevents SSRF & command abuse).
 */
export function isAllowedYtDlpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_YTDLP_DOMAINS.has(host);
  } catch {
    return false;
  }
}

/**
 * Builds a canonical, path-traversal-safe Supabase Storage object key inside
 * the private `curiohouse-media` bucket:
 *   {channel_slug}/{episode_id}/audio/final_audio.mp3
 *   {channel_slug}/{episode_id}/audio/timestamps.json
 *   {channel_slug}/{episode_id}/video/final_video.mp4
 */
export function buildMediaStoragePath(
  channelSlug: string,
  episodeId: string,
  assetKind: MediaAssetKind
): string {
  const cleanSlug = channelSlug.trim().toLowerCase();
  const cleanEpisodeId = episodeId.trim().toLowerCase();

  if (!ALLOWED_CHANNEL_SLUGS.has(cleanSlug)) {
    throw new Error("INVALID_CHANNEL_SLUG");
  }
  if (!UUID_REGEX.test(cleanEpisodeId)) {
    throw new Error("INVALID_EPISODE_ID");
  }

  switch (assetKind) {
    case "final_audio":
      return `${cleanSlug}/${cleanEpisodeId}/audio/final_audio.mp3`;
    case "timestamps":
      return `${cleanSlug}/${cleanEpisodeId}/audio/timestamps.json`;
    case "final_video":
      return `${cleanSlug}/${cleanEpisodeId}/video/final_video.mp4`;
  }
}

/**
 * Strictly validates untrusted JSON body for `POST /api/worker/jobs`.
 * Never accepts arbitrary shell commands, arguments, or filesystem paths.
 */
export function parseEnqueueWorkerJobPayload(
  raw: unknown
):
  | { valid: true; payload: EnqueueWorkerJobPayload }
  | { valid: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false, error: "Payload antrean worker tidak valid." };
  }

  const record = raw as Record<string, unknown>;

  // Explicitly reject forbidden shell/path injection fields if sent by client
  for (const forbidden of [
    "command",
    "cmd",
    "args",
    "shell",
    "filePath",
    "path",
    "outputPath",
  ]) {
    if (record[forbidden] !== undefined) {
      return {
        valid: false,
        error: "Field perintah atau path filesystem tidak diperbolehkan.",
      };
    }
  }

  const episodeId =
    typeof record.episodeId === "string" ? record.episodeId.trim() : "";
  if (!UUID_REGEX.test(episodeId)) {
    return { valid: false, error: "ID episode tidak valid." };
  }

  const rawJobType =
    typeof record.jobType === "string"
      ? record.jobType.trim().toLowerCase()
      : "";
  if (!ALLOWED_JOB_TYPES.has(rawJobType as WorkerJobType)) {
    return {
      valid: false,
      error: "jobType tidak valid (gunakan audio, render, atau yt_dlp).",
    };
  }
  const jobType = rawJobType as WorkerJobType;

  let channelSlug: "distriklol" | "lunavault" | undefined;
  if (record.channelSlug !== undefined && record.channelSlug !== null) {
    const clean =
      typeof record.channelSlug === "string"
        ? record.channelSlug.trim().toLowerCase()
        : "";
    if (!ALLOWED_CHANNEL_SLUGS.has(clean)) {
      return { valid: false, error: "Channel tujuan tidak valid." };
    }
    channelSlug = clean as "distriklol" | "lunavault";
  }

  let maxAttempts: number | undefined;
  if (record.maxAttempts !== undefined && record.maxAttempts !== null) {
    if (
      typeof record.maxAttempts !== "number" ||
      !Number.isInteger(record.maxAttempts) ||
      record.maxAttempts < 1 ||
      record.maxAttempts > 10
    ) {
      return {
        valid: false,
        error: "maxAttempts harus bilangan bulat antara 1 hingga 10.",
      };
    }
    if ((jobType === "audio" || jobType === "render") && record.maxAttempts > 1) {
      return {
        valid: false,
        error:
          "Job audio dan render hanya mengizinkan maxAttempts = 1 (tanpa automatic retry).",
      };
    }
    maxAttempts = record.maxAttempts;
  }

  let sourceUrl: string | undefined;
  if (record.sourceUrl !== undefined && record.sourceUrl !== null) {
    if (jobType !== "yt_dlp") {
      return {
        valid: false,
        error: "sourceUrl hanya diperbolehkan untuk jobType yt_dlp.",
      };
    }
    if (
      typeof record.sourceUrl !== "string" ||
      record.sourceUrl.trim().length === 0 ||
      record.sourceUrl.trim().length > 500
    ) {
      return { valid: false, error: "sourceUrl tidak valid." };
    }
    const cleanUrl = record.sourceUrl.trim();
    if (!isAllowedYtDlpUrl(cleanUrl)) {
      return {
        valid: false,
        error:
          "sourceUrl harus berasal dari domain yang diizinkan (youtube.com, youtu.be, tiktok.com, instagram.com).",
      };
    }
    sourceUrl = cleanUrl;
  }

  return {
    valid: true,
    payload: {
      episodeId,
      jobType,
      ...(channelSlug ? { channelSlug } : {}),
      ...(maxAttempts !== undefined ? { maxAttempts } : {}),
      ...(sourceUrl ? { sourceUrl } : {}),
    },
  };
}

const SAFE_CONFLICT_MESSAGES: Record<string, string> = {
  CONFLICT_INVALID_AUDIO_STATUS:
    "Job audio hanya dapat diantrekan pada episode berstatus script_approved.",
  CONFLICT_MISSING_SCRIPT:
    "Episode belum memiliki naskah final untuk diproses audio.",
  CONFLICT_INVALID_RENDER_STATUS:
    "Job render hanya dapat diantrekan setelah audio selesai diproses.",
  CONFLICT_MISSING_AUDIO_URL:
    "Episode belum memiliki audio_url dari Marika sebelum masuk tahap render.",
  CONFLICT_INVALID_YTDLP_STATUS:
    "Job yt_dlp hanya dapat diantrekan pada episode berstatus draft atau researching.",
  CONFLICT_DUPLICATE_ACTIVE_JOB:
    "Sudah terdapat job worker aktif (queued/running) untuk episode dan jenis tugas ini.",
};

const SAFE_NOT_FOUND_MESSAGES: Record<string, string> = {
  EPISODE_NOT_FOUND: "Episode tidak ditemukan.",
  EPISODE_CHANNEL_MISMATCH: "Episode tidak ditemukan pada channel tersebut.",
};

const SAFE_VALIDATION_MESSAGES: Record<string, string> = {
  INVALID_EPISODE_ID: "ID episode tidak valid.",
  INVALID_JOB_TYPE: "Jenis tugas worker tidak valid.",
  INVALID_MAX_ATTEMPTS: "maxAttempts harus antara 1 hingga 10.",
  INVALID_PAYLOAD_JSON: "Payload job tidak valid.",
  INVALID_CHANNEL_SLUG: "Channel tujuan tidak valid.",
};

export function mapWorkerRpcErrorToFailure(
  error: RpcErrorLike | null | undefined
): EnqueueWorkerJobFailure | null {
  if (!error) return null;
  const code = (error.code ?? "").trim().toUpperCase();
  const reason = (error.message ?? "").trim();

  if (code === "22023") {
    return {
      ok: false,
      status: 400,
      error: SAFE_VALIDATION_MESSAGES[reason] ?? "Input antrean worker tidak valid.",
    };
  }

  if (code === "P0002") {
    return {
      ok: false,
      status: 404,
      error: SAFE_NOT_FOUND_MESSAGES[reason] ?? "Episode tidak ditemukan.",
    };
  }

  if (code === "P0409" || code === "23505") {
    return {
      ok: false,
      status: 409,
      error:
        SAFE_CONFLICT_MESSAGES[reason] ??
        (code === "23505"
          ? SAFE_CONFLICT_MESSAGES.CONFLICT_DUPLICATE_ACTIVE_JOB
          : "Konflik status antrean worker."),
    };
  }

  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/**
 * Enqueues a validated worker job atomically via `public.worker_enqueue_job`.
 * Caller MUST verify CEO PIN session BEFORE invoking this function.
 */
export async function enqueueWorkerJob(
  payload: EnqueueWorkerJobPayload,
  deps: WorkerJobsDependencies = {}
): Promise<EnqueueWorkerJobResult> {
  const supabase = deps.supabase ?? createSupabaseAdminClient();

  const safePayloadJson: Json = payload.sourceUrl
    ? { sourceUrl: payload.sourceUrl }
    : {};

  const effectiveMaxAttempts =
    payload.jobType === "audio" || payload.jobType === "render"
      ? 1
      : (payload.maxAttempts ?? 3);

  const { data, error } = await supabase.rpc("worker_enqueue_job", {
    p_episode_id: payload.episodeId,
    p_job_type: payload.jobType,
    p_payload_json: safePayloadJson,
    p_channel_slug: payload.channelSlug ?? null,
    p_max_attempts: effectiveMaxAttempts,
  });

  if (error) {
    const mapped = mapWorkerRpcErrorToFailure(error);
    if (mapped) return mapped;
    console.error(
      "[worker-jobs] worker_enqueue_job RPC failed:",
      error.code ?? "DB_ERROR"
    );
    return {
      ok: false,
      status: 500,
      error: "Gagal menambahkan tugas ke antrean worker.",
    };
  }

  const row = asRecord(data);
  if (
    !row ||
    typeof row.job_id !== "string" ||
    typeof row.episode_id !== "string" ||
    typeof row.channel_slug !== "string" ||
    typeof row.job_type !== "string" ||
    typeof row.status !== "string" ||
    typeof row.attempts !== "number" ||
    typeof row.max_attempts !== "number" ||
    typeof row.created_at !== "string"
  ) {
    console.error("[worker-jobs] worker_enqueue_job returned malformed payload");
    return {
      ok: false,
      status: 500,
      error: "Respons antrean worker tidak valid.",
    };
  }

  return {
    ok: true,
    message: `Tugas worker '${row.job_type}' berhasil masuk antrean untuk episode tersebut.`,
    job: {
      id: row.job_id,
      episodeId: row.episode_id,
      channelSlug: row.channel_slug,
      jobType: row.job_type as WorkerJobType,
      status: row.status as WorkerJobStatus,
      attempts: row.attempts,
      maxAttempts: row.max_attempts,
      createdAt: row.created_at,
    },
  };
}
