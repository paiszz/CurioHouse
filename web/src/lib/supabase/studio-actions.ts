import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  fetchStudioSnapshot,
  type StudioSnapshotDto,
} from "@/lib/supabase/studio-repository";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_CHANNEL_SLUGS = new Set(["distriklol", "lunavault"]);

export type StudioActionPayload =
  | { action: "start_mission"; channelSlug: "distriklol" | "lunavault" }
  | { action: "approve_episode"; episodeId: string }
  | { action: "request_revision"; episodeId: string }
  | { action: "reset_agents_idle" };

export interface StudioActionSuccess {
  ok: true;
  message: string;
  snapshot: StudioSnapshotDto;
}

export interface StudioActionFailure {
  ok: false;
  status: 400 | 404 | 409 | 500;
  error: string;
}

export type StudioActionResult = StudioActionSuccess | StudioActionFailure;

export interface RpcErrorLike {
  code?: string | null;
  message?: string | null;
}

/**
 * Strictly validate and narrow untrusted JSON request body.
 * Rejects unknown actions, malformed UUIDs, and prevents mass assignment.
 */
export function parseStudioActionPayload(
  raw: unknown
):
  | { valid: true; payload: StudioActionPayload }
  | { valid: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false, error: "Payload aksi tidak valid." };
  }

  const record = raw as Record<string, unknown>;
  const action = record.action;

  if (action === "start_mission") {
    const slug =
      typeof record.channelSlug === "string"
        ? record.channelSlug.trim().toLowerCase()
        : "";
    if (!ALLOWED_CHANNEL_SLUGS.has(slug)) {
      return { valid: false, error: "Channel tujuan tidak valid." };
    }
    return {
      valid: true,
      payload: {
        action: "start_mission",
        channelSlug: slug as "distriklol" | "lunavault",
      },
    };
  }

  if (action === "approve_episode" || action === "request_revision") {
    const episodeId =
      typeof record.episodeId === "string" ? record.episodeId.trim() : "";
    if (!UUID_REGEX.test(episodeId)) {
      return { valid: false, error: "ID episode tidak valid." };
    }
    return { valid: true, payload: { action, episodeId } };
  }

  if (action === "reset_agents_idle") {
    return { valid: true, payload: { action: "reset_agents_idle" } };
  }

  return { valid: false, error: "Jenis aksi studio tidak dikenali." };
}

const KNOWN_SAFE_CONFLICT_MESSAGES: Record<string, string> = {
  CONFLICT_ACTIVE_EPISODE:
    "Channel ini masih memiliki episode aktif yang belum selesai.",
  CONFLICT_INVALID_APPROVAL_STATUS:
    "Episode tidak sedang berada pada tahap menunggu persetujuan CEO.",
  CONFLICT_INVALID_REVISION_STATUS:
    "Revisi hanya dapat diminta saat episode menunggu persetujuan CEO.",
  CONFLICT_STALE_EPISODE_STATUS:
    "Status episode sudah berubah oleh permintaan lain. Data disinkronkan ulang.",
  CONFLICT_ACTIVE_WORKER_JOBS:
    "Reset ditolak: masih ada tugas worker yang mengantre atau sedang berjalan.",
  CONFLICT_ACTIVE_AGENTS:
    "Reset ditolak: masih ada karyawan AI yang sedang aktif bekerja.",
};

const KNOWN_SAFE_NOT_FOUND_MESSAGES: Record<string, string> = {
  CHANNEL_NOT_FOUND: "Channel tidak ditemukan.",
  EPISODE_NOT_FOUND: "Episode tidak ditemukan.",
};

const KNOWN_SAFE_VALIDATION_MESSAGES: Record<string, string> = {
  INVALID_CHANNEL_SLUG: "Channel tujuan tidak valid.",
  INVALID_EPISODE_ID: "ID episode tidak valid.",
};

/**
 * Maps PostgreSQL SQLSTATE + allowlisted domain reason tokens from our RPCs
 * into client-safe HTTP failure results without ever leaking raw DB internals.
 * Returns `null` for unexpected internal database errors (caller throws -> 500).
 */
export function mapRpcErrorToActionFailure(
  error: RpcErrorLike | null | undefined
): StudioActionFailure | null {
  if (!error) return null;
  const code = (error.code ?? "").trim().toUpperCase();
  const reason = (error.message ?? "").trim();

  if (code === "22023") {
    return {
      ok: false,
      status: 400,
      error: KNOWN_SAFE_VALIDATION_MESSAGES[reason] ?? "Input aksi tidak valid.",
    };
  }

  if (code === "P0002") {
    return {
      ok: false,
      status: 404,
      error: KNOWN_SAFE_NOT_FOUND_MESSAGES[reason] ?? "Data tidak ditemukan.",
    };
  }

  if (code === "P0409" || code === "23505") {
    const safeMsg =
      KNOWN_SAFE_CONFLICT_MESSAGES[reason] ??
      (code === "23505"
        ? "Konflik data: channel sudah memiliki episode aktif atau permintaan ganda terdeteksi."
        : "Konflik status data studio. Silakan muat ulang status terbaru.");
    return {
      ok: false,
      status: 409,
      error: safeMsg,
    };
  }

  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/**
 * Executes a validated CEO action via atomic PostgreSQL RPC functions
 * (defined in Migration 003) using `createSupabaseAdminClient()`.
 *
 * Caller MUST verify CEO PIN session BEFORE invoking this function.
 */
export async function executeStudioAction(
  payload: StudioActionPayload
): Promise<StudioActionResult> {
  const supabase = createSupabaseAdminClient();

  if (payload.action === "start_mission") {
    const { data, error } = await supabase.rpc("studio_start_mission", {
      p_channel_slug: payload.channelSlug,
    });

    if (error) {
      const mapped = mapRpcErrorToActionFailure(error);
      if (mapped) return mapped;
      throw new Error(`start_mission.rpc: ${error.code ?? "DB_ERR"}`);
    }

    const row = asRecord(data);
    if (
      !row ||
      typeof row.episode_id !== "string" ||
      typeof row.episode_code !== "string" ||
      typeof row.channel_name !== "string"
    ) {
      throw new Error("start_mission.rpc_invalid_result");
    }

    const snapshot = await fetchStudioSnapshot();
    return {
      ok: true,
      message: `Draft ${row.episode_code} untuk ${row.channel_name} tercatat di Supabase (menunggu integrasi agen AI).`,
      snapshot,
    };
  }

  if (payload.action === "approve_episode") {
    const { data, error } = await supabase.rpc("studio_approve_episode", {
      p_episode_id: payload.episodeId,
    });

    if (error) {
      const mapped = mapRpcErrorToActionFailure(error);
      if (mapped) return mapped;
      throw new Error(`approve_episode.rpc: ${error.code ?? "DB_ERR"}`);
    }

    const row = asRecord(data);
    if (
      !row ||
      typeof row.episode_id !== "string" ||
      typeof row.episode_code !== "string" ||
      typeof row.status !== "string"
    ) {
      throw new Error("approve_episode.rpc_invalid_result");
    }

    const snapshot = await fetchStudioSnapshot();
    const message =
      row.status === "script_approved"
        ? `Naskah & storyboard ${row.episode_code} disetujui CEO (menunggu proses produksi audio/video).`
        : `Persetujuan final ${row.episode_code} dicatat CEO (siap distribusi/publikasi).`;

    return {
      ok: true,
      message,
      snapshot,
    };
  }

  if (payload.action === "request_revision") {
    const { data, error } = await supabase.rpc("studio_request_revision", {
      p_episode_id: payload.episodeId,
    });

    if (error) {
      const mapped = mapRpcErrorToActionFailure(error);
      if (mapped) return mapped;
      throw new Error(`request_revision.rpc: ${error.code ?? "DB_ERR"}`);
    }

    const row = asRecord(data);
    if (
      !row ||
      typeof row.episode_id !== "string" ||
      typeof row.episode_code !== "string" ||
      typeof row.status !== "string"
    ) {
      throw new Error("request_revision.rpc_invalid_result");
    }

    const snapshot = await fetchStudioSnapshot();
    const message =
      row.status === "revision_requested"
        ? `Permintaan revisi final untuk ${row.episode_code} dicatat (menunggu tindak lanjut revisi).`
        : `Permintaan revisi naskah untuk ${row.episode_code} dicatat dan dikembalikan ke Draft.`;

    return {
      ok: true,
      message,
      snapshot,
    };
  }

  // action === "reset_agents_idle"
  const { data, error } = await supabase.rpc("studio_reset_agents_idle");

  if (error) {
    const mapped = mapRpcErrorToActionFailure(error);
    if (mapped) return mapped;
    throw new Error(`reset_agents_idle.rpc: ${error.code ?? "DB_ERR"}`);
  }

  const row = asRecord(data);
  if (!row || typeof row.updated_count !== "number" || row.updated_count < 1) {
    throw new Error("reset_agents_idle.rpc_invalid_result");
  }

  const snapshot = await fetchStudioSnapshot();
  const preservedBossEpisode = typeof row.preserved_boss_episode_id === "string";
  return {
    ok: true,
    message: preservedBossEpisode
      ? "Status karyawan dikembalikan ke idle (referensi episode aktif Bos tetap dipertahankan)."
      : "Seluruh status karyawan di Supabase dikembalikan ke standby (idle).",
    snapshot,
  };
}
