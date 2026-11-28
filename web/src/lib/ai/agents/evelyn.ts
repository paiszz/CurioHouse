import "server-only";
import {
  buildEvelynPrompt,
  toSerializedPlatformCaptions,
  validateEvelynInput,
  validateEvelynOutput,
  type EvelynInput,
  type EvelynOutput,
  type SerializedPlatformCaption,
} from "@/lib/ai/contracts";
import { generateStructuredJson } from "@/lib/ai/router";
import type { AiRouterMetadata } from "@/lib/ai/types";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  fetchStudioSnapshot,
  type StudioSnapshotDto,
} from "@/lib/supabase/studio-repository";
import type { EpisodeStatus, Json } from "@/lib/supabase/types";
import {
  ALLOWED_CHANNEL_SLUGS,
  fetchSnapshotSafely,
  mapChannelRowToDna,
  updateAgentStateSafely,
  UUID_REGEX,
  type AiAgentDependencies,
} from "@/lib/ai/agents/shared";

/**
 * Valid episode statuses eligible for Evelyn to generate 4-platform metadata.
 * Requires script approval (Checkpoint 1 passed) or later pre-approval stages.
 * Terminal/locked statuses (`approved`, `published`, `error`) and pre-approval
 * script stages (`draft`, `researching`, `scripting`, `storyboarding`,
 * `waiting_script_approval`) are strictly excluded.
 */
const EVELYN_ALLOWED_INITIAL_STATUSES = new Set<EpisodeStatus>([
  "script_approved",
  "rendering",
  "waiting_final_approval",
  "revision_requested",
]);

export interface EvelynRequestPayload {
  episodeId: string;
  channelSlug?: "distriklol" | "lunavault";
  episodeTitle?: string;
  durationSec?: number;
}

export interface EvelynRunSuccess {
  ok: true;
  message: string;
  episodeId: string;
  channelSlug: string;
  episodeCode: string;
  episodeStatus: EpisodeStatus;
  metadataPackage: EvelynOutput;
  serializedCaptions: SerializedPlatformCaption[];
  aiMetadata: AiRouterMetadata;
  snapshot: StudioSnapshotDto | null;
  snapshotUnavailable: boolean;
}

export interface EvelynRunFailure {
  ok: false;
  status: 400 | 404 | 409 | 500 | 502 | 503;
  error: string;
  partialPersist?: {
    captionsSaved: boolean;
    platformCount: number;
    agentStateSynced: boolean;
  };
  cleanupWarning?: string;
  aiMetadata?: AiRouterMetadata;
}

export type EvelynRunResult = EvelynRunSuccess | EvelynRunFailure;

/**
 * Strictly validates untrusted JSON input for Evelyn Social Media Manager.
 */
export function parseEvelynRequestPayload(
  raw: unknown
):
  | { valid: true; payload: EvelynRequestPayload }
  | { valid: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false, error: "Payload permintaan Evelyn tidak valid." };
  }

  const record = raw as Record<string, unknown>;
  const episodeId =
    typeof record.episodeId === "string" ? record.episodeId.trim() : "";

  if (!UUID_REGEX.test(episodeId)) {
    return { valid: false, error: "ID episode tidak valid." };
  }

  let channelSlug: "distriklol" | "lunavault" | undefined;
  if (record.channelSlug !== undefined && record.channelSlug !== null) {
    const clean =
      typeof record.channelSlug === "string"
        ? record.channelSlug.trim().toLowerCase()
        : "";
    if (!ALLOWED_CHANNEL_SLUGS.has(clean)) {
      return { valid: false, error: "Channel tujuan Evelyn tidak valid." };
    }
    channelSlug = clean as "distriklol" | "lunavault";
  }

  let episodeTitle: string | undefined;
  if (record.episodeTitle !== undefined && record.episodeTitle !== null) {
    if (
      typeof record.episodeTitle !== "string" ||
      record.episodeTitle.trim().length > 300
    ) {
      return {
        valid: false,
        error: "episodeTitle Evelyn tidak valid (maks 300 karakter).",
      };
    }
    const clean = record.episodeTitle.trim();
    if (clean) episodeTitle = clean;
  }

  let durationSec: number | undefined;
  if (record.durationSec !== undefined && record.durationSec !== null) {
    if (
      typeof record.durationSec !== "number" ||
      !Number.isFinite(record.durationSec) ||
      record.durationSec <= 0 ||
      record.durationSec > 180
    ) {
      return {
        valid: false,
        error: "durationSec Evelyn harus angka antara 1 hingga 180 detik.",
      };
    }
    durationSec = Math.round(record.durationSec);
  }

  return {
    valid: true,
    payload: {
      episodeId,
      ...(channelSlug ? { channelSlug } : {}),
      ...(episodeTitle ? { episodeTitle } : {}),
      ...(durationSec ? { durationSec } : {}),
    },
  };
}

function formatEpisodeCode(slug: string, episodeNumber: number): string {
  const padded = String(episodeNumber).padStart(
    slug === "lunavault" ? 3 : 2,
    "0"
  );
  return slug === "lunavault" ? `BERKAS #${padded}` : `EP #${padded}`;
}

function deriveEpisodeTitle(params: {
  explicitTitle?: string;
  hooksJson: Json;
  finalScript: string;
  channelName: string;
  episodeCode: string;
}): string {
  if (params.explicitTitle) return params.explicitTitle;

  if (Array.isArray(params.hooksJson)) {
    const winner = params.hooksJson.find(
      (item) =>
        item &&
        typeof item === "object" &&
        !Array.isArray(item) &&
        (item as Record<string, unknown>).isWinner === true &&
        typeof (item as Record<string, unknown>).text === "string"
    ) as Record<string, unknown> | undefined;

    if (winner && typeof winner.text === "string" && winner.text.trim()) {
      return winner.text.trim().slice(0, 120);
    }
  }

  const firstLine = params.finalScript
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);

  if (firstLine) {
    return firstLine.slice(0, 120);
  }

  return `${params.channelName} ${params.episodeCode}`;
}

function deriveDurationSec(
  explicitDurationSec: number | undefined,
  storyboardJson: Json
): number | undefined {
  if (explicitDurationSec !== undefined) return explicitDurationSec;
  if (!Array.isArray(storyboardJson) || storyboardJson.length === 0) {
    return undefined;
  }

  let total = 0;
  let validScenes = 0;
  for (const item of storyboardJson) {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const dur = (item as Record<string, unknown>).durationSec;
      if (typeof dur === "number" && Number.isFinite(dur) && dur > 0) {
        total += dur;
        validScenes += 1;
      }
    }
  }
  return validScenes > 0 ? Math.round(total) : undefined;
}

/**
 * Computes the honest post-captioning episode status within the existing
 * `episodes_status_check` lifecycle without inventing new statuses or falsely
 * claiming a video is ready for Checkpoint 2 when `video_url` is absent.
 */
function resolveTargetEpisodeStatus(
  previousStatus: EpisodeStatus,
  videoUrl: string | null
): EpisodeStatus {
  const hasRenderedVideo =
    typeof videoUrl === "string" && videoUrl.trim().length > 0;
  if (
    hasRenderedVideo &&
    (previousStatus === "rendering" || previousStatus === "revision_requested")
  ) {
    return "waiting_final_approval";
  }
  return previousStatus;
}

/**
 * Executes Evelyn's Social Media Manager workflow (4-platform metadata package):
 * 1. Verifies episode eligibility, Channel DNA ownership, and final script availability.
 * 2. Conditionally claims Evelyn (`working`) and verifies/claims episode at `previousStatus`.
 * 3. Calls 3-Tier AI Router (`generateStructuredJson`) with strict `validateEvelynOutput`.
 * 4. Serializes output via `toSerializedPlatformCaptions` and persists `captions_json` conditionally.
 * 5. Syncs Evelyn `done` and fetches studio snapshot safely with exception-safe cleanup.
 */
export async function runEvelynSocialManager(
  payload: EvelynRequestPayload,
  deps: AiAgentDependencies = {}
): Promise<EvelynRunResult> {
  const supabase = deps.supabase ?? createSupabaseAdminClient();
  const generateJson = deps.generateJson ?? generateStructuredJson;
  const fetchSnapshot = deps.fetchSnapshot ?? fetchStudioSnapshot;

  // 1. Lookup target episode
  const { data: episode, error: epErr } = await supabase
    .from("episodes")
    .select(
      "id, channel_id, episode_number, status, selected_script, hooks_json, storyboard_json, video_url"
    )
    .eq("id", payload.episodeId)
    .maybeSingle();

  if (epErr) {
    return {
      ok: false,
      status: 500,
      error: "Gagal membaca data episode dari database.",
    };
  }
  if (!episode) {
    return { ok: false, status: 404, error: "Episode tidak ditemukan." };
  }

  // 2. Lookup channel DNA & verify optional channelSlug ownership
  const { data: channel, error: chErr } = await supabase
    .from("channels")
    .select("*")
    .eq("id", episode.channel_id)
    .maybeSingle();

  if (chErr) {
    return {
      ok: false,
      status: 500,
      error: "Gagal membaca profil channel dari database.",
    };
  }
  if (!channel) {
    return {
      ok: false,
      status: 404,
      error: "Channel episode tidak ditemukan.",
    };
  }
  if (payload.channelSlug && channel.slug !== payload.channelSlug) {
    return {
      ok: false,
      status: 404,
      error: "Episode tidak ditemukan pada channel tersebut.",
    };
  }

  // 3. Verify episode status eligibility & final script availability
  if (!EVELYN_ALLOWED_INITIAL_STATUSES.has(episode.status)) {
    return {
      ok: false,
      status: 409,
      error:
        "Evelyn hanya dapat menyusun materi publikasi pada episode berstatus script_approved, rendering, waiting_final_approval, atau revision_requested.",
    };
  }

  const finalScript =
    typeof episode.selected_script === "string"
      ? episode.selected_script.trim()
      : "";
  if (!finalScript) {
    return {
      ok: false,
      status: 409,
      error:
        "Episode belum memiliki naskah final untuk disusun menjadi materi publikasi.",
    };
  }

  const episodeCode = formatEpisodeCode(channel.slug, episode.episode_number);
  const episodeTitle = deriveEpisodeTitle({
    explicitTitle: payload.episodeTitle,
    hooksJson: episode.hooks_json,
    finalScript,
    channelName: channel.name,
    episodeCode,
  });
  const durationSec = deriveDurationSec(
    payload.durationSec,
    episode.storyboard_json
  );

  const evelynInput: EvelynInput = {
    channelDna: mapChannelRowToDna(channel),
    finalScript,
    episodeInfo: {
      episodeCode,
      episodeTitle,
      ...(durationSec !== undefined ? { durationSec } : {}),
    },
  };

  const inputCheck = validateEvelynInput(evelynInput);
  if (!inputCheck.valid) {
    return { ok: false, status: 400, error: inputCheck.reason };
  }

  const previousStatus = episode.status;
  const targetStatus = resolveTargetEpisodeStatus(
    previousStatus,
    episode.video_url
  );

  // 4A. Primary concurrency lock: conditionally claim Evelyn agent state
  const { data: claimedAgent, error: claimAgentErr } = await supabase
    .from("agent_states")
    .update({
      state: "working",
      bubble_text: `Menyusun metadata 4 platform untuk ${episodeCode}...`,
      current_episode_id: episode.id,
    })
    .eq("agent_id", "evelyn")
    .in("state", ["idle", "done", "error", "waiting_approval"])
    .select("agent_id");

  if (claimAgentErr) {
    console.error(
      "[ai/evelyn] Failed to claim agent_states:",
      claimAgentErr.code ?? "DB_ERROR"
    );
    return {
      ok: false,
      status: 500,
      error: "Gagal memperbarui status kerja Evelyn di database.",
    };
  }
  if (!claimedAgent || claimedAgent.length !== 1) {
    return {
      ok: false,
      status: 409,
      error:
        "Evelyn sedang menyusun materi publikasi episode lain. Tunggu hingga selesai.",
    };
  }

  // Track claim & persistence ownership for guarded rollback & exception safety
  let hasActiveClaim = false;
  let captionsPersisted = false;

  const restoreEpisodeIfClaimed = async (): Promise<boolean> => {
    if (!hasActiveClaim || captionsPersisted) {
      return true;
    }

    try {
      const { data: restoredRows, error: restoreErr } = await supabase
        .from("episodes")
        .update({ status: previousStatus })
        .eq("id", episode.id)
        .eq("status", previousStatus)
        .select("id");

      if (restoreErr) {
        console.error(
          "[ai/evelyn] Episode rollback check failed:",
          restoreErr.code ?? "DB_ERROR"
        );
        return false;
      }

      if (!restoredRows || restoredRows.length !== 1) {
        console.error(
          "[ai/evelyn] Episode rollback matched 0 rows (status changed externally)."
        );
        hasActiveClaim = false;
        return false;
      }

      hasActiveClaim = false;
      return true;
    } catch (err) {
      console.error(
        "[ai/evelyn] Exception during episode rollback:",
        err instanceof Error ? err.name : "UNKNOWN_ERROR"
      );
      return false;
    }
  };

  const buildCleanupWarning = (
    rollbackOk: boolean,
    agentCleaned: boolean
  ): string | undefined => {
    if (rollbackOk && agentCleaned) return undefined;
    if (!rollbackOk && !agentCleaned) {
      return "Pemulihan status episode dan pelepasan lock Evelyn gagal; verifikasi state studio.";
    }
    if (!rollbackOk) {
      return "Verifikasi pemulihan status episode gagal; periksa status episode.";
    }
    return "Pelepasan lock status Evelyn di database gagal; verifikasi agent_states.";
  };

  let metadataPackage: EvelynOutput;
  let serializedCaptions: SerializedPlatformCaption[];
  let aiMetadata: AiRouterMetadata;

  try {
    // 4B. Conditional episode claim / freshness verification (`status = previousStatus`)
    const { data: claimedEpisode, error: claimEpErr } = await supabase
      .from("episodes")
      .update({ updated_at: new Date().toISOString() })
      .eq("id", episode.id)
      .eq("status", previousStatus)
      .select("id");

    if (claimEpErr) {
      const agentReleased = await updateAgentStateSafely(supabase, "evelyn", {
        state: "idle",
        bubble_text: "Standby publikasi sosmed.",
        current_episode_id: null,
      });
      const cleanupWarning = buildCleanupWarning(true, agentReleased);
      return {
        ok: false,
        status: 500,
        error: "Gagal mengklaim episode untuk penyusunan materi publikasi Evelyn.",
        ...(cleanupWarning ? { cleanupWarning } : {}),
      };
    }

    if (!claimedEpisode || claimedEpisode.length !== 1) {
      const agentReleased = await updateAgentStateSafely(supabase, "evelyn", {
        state: "idle",
        bubble_text: "Standby publikasi sosmed.",
        current_episode_id: null,
      });
      const cleanupWarning = buildCleanupWarning(true, agentReleased);
      return {
        ok: false,
        status: 409,
        error: "Status episode berubah atau sedang diproses permintaan lain.",
        ...(cleanupWarning ? { cleanupWarning } : {}),
      };
    }

    hasActiveClaim = true;

    // 5. Invoke 3-Tier AI Router with strict Evelyn contract validator
    const prompt = buildEvelynPrompt(evelynInput);
    const aiRes = await generateJson<EvelynOutput>({
      ...prompt,
      validate: (parsed) => validateEvelynOutput(parsed),
    });

    if (!aiRes.ok) {
      const rollbackOk = await restoreEpisodeIfClaimed();
      const agentUpdated = await updateAgentStateSafely(supabase, "evelyn", {
        state: "error",
        bubble_text: "Penyusunan caption 4 platform gagal sementara.",
        current_episode_id: episode.id,
      });
      const cleanupWarning = buildCleanupWarning(rollbackOk, agentUpdated);
      return {
        ok: false,
        status: aiRes.code === "NO_PROVIDERS_CONFIGURED" ? 503 : 502,
        error: aiRes.error,
        ...(cleanupWarning ? { cleanupWarning } : {}),
        aiMetadata: aiRes.metadata,
      };
    }

    metadataPackage = aiRes.data;
    aiMetadata = aiRes.metadata;
    serializedCaptions = toSerializedPlatformCaptions(metadataPackage);

    // 6. Persist serialized `captions_json` conditionally while episode status is still `previousStatus`
    const captionsJson: Json = serializedCaptions.map((item) => ({
      platform: item.platform,
      ...(item.title ? { title: item.title } : {}),
      caption: item.caption,
      hashtags: item.hashtags,
    }));

    const { data: savedEpRows, error: saveEpErr } = await supabase
      .from("episodes")
      .update({
        captions_json: captionsJson,
        status: targetStatus,
      })
      .eq("id", episode.id)
      .eq("status", previousStatus)
      .select("id");

    if (saveEpErr || !savedEpRows || savedEpRows.length !== 1) {
      const rollbackOk = await restoreEpisodeIfClaimed();
      const agentUpdated = await updateAgentStateSafely(supabase, "evelyn", {
        state: "error",
        bubble_text: "Gagal menyimpan metadata publikasi ke database.",
        current_episode_id: episode.id,
      });
      const cleanupWarning = buildCleanupWarning(rollbackOk, agentUpdated);
      return {
        ok: false,
        status: saveEpErr ? 500 : 409,
        error: saveEpErr
          ? "Gagal menyimpan captions_json Evelyn ke database."
          : "Status episode berubah sebelum materi publikasi sempat disimpan.",
        ...(cleanupWarning ? { cleanupWarning } : {}),
        aiMetadata: aiRes.metadata,
      };
    }

    captionsPersisted = true;
    hasActiveClaim = false;

    // 7. Mark Evelyn done ONLY after captions_json persistence succeeded
    const agentDoneSynced = await updateAgentStateSafely(supabase, "evelyn", {
      state: "done",
      bubble_text: `Paket 4 platform ${episodeCode} siap ditinjau CEO!`,
      current_episode_id: episode.id,
    });

    if (!agentDoneSynced) {
      // Captions are already saved; do NOT roll back and do NOT report full success
      return {
        ok: false,
        status: 500,
        error:
          "Materi publikasi 4 platform berhasil disimpan ke episode, tetapi gagal menyinkronkan status akhir Evelyn.",
        partialPersist: {
          captionsSaved: true,
          platformCount: serializedCaptions.length,
          agentStateSynced: false,
        },
        aiMetadata: aiRes.metadata,
      };
    }
  } catch (err) {
    console.error(
      "[ai/evelyn] Unexpected exception after claim:",
      err instanceof Error ? err.name : "UNKNOWN_ERROR"
    );

    if (captionsPersisted) {
      const agentCleaned = await updateAgentStateSafely(supabase, "evelyn", {
        state: "error",
        bubble_text: "Caption tersimpan, tetapi sinkronisasi akhir gagal.",
        current_episode_id: episode.id,
      });
      const cleanupWarning = buildCleanupWarning(true, agentCleaned);
      return {
        ok: false,
        status: 500,
        error:
          "Materi publikasi 4 platform berhasil disimpan ke episode, tetapi terjadi kesalahan saat menyinkronkan status Evelyn.",
        partialPersist: {
          captionsSaved: true,
          platformCount: 4,
          agentStateSynced: false,
        },
        ...(cleanupWarning ? { cleanupWarning } : {}),
      };
    }

    const rollbackOk = await restoreEpisodeIfClaimed();
    const agentCleaned = await updateAgentStateSafely(supabase, "evelyn", {
      state: "error",
      bubble_text: "Terjadi kesalahan tak terduga saat menyusun caption.",
      current_episode_id: episode.id,
    });
    const cleanupWarning = buildCleanupWarning(rollbackOk, agentCleaned);
    return {
      ok: false,
      status: 500,
      error:
        "Terjadi kesalahan tak terduga saat menjalankan penyusunan materi publikasi Evelyn.",
      ...(cleanupWarning ? { cleanupWarning } : {}),
    };
  }

  // 8. Post-commit snapshot refresh (never fails an already-committed workflow)
  const { snapshot, snapshotUnavailable } = await fetchSnapshotSafely(
    fetchSnapshot,
    "evelyn"
  );

  return {
    ok: true,
    message: snapshotUnavailable
      ? `Evelyn menyiapkan paket publikasi 4 platform untuk ${episodeCode} (${channel.name}), tetapi refresh snapshot studio sementara gagal.`
      : `Evelyn menyiapkan paket publikasi 4 platform untuk ${episodeCode} (${channel.name}).`,
    episodeId: episode.id,
    channelSlug: channel.slug,
    episodeCode,
    episodeStatus: targetStatus,
    metadataPackage,
    serializedCaptions,
    aiMetadata,
    snapshot,
    snapshotUnavailable,
  };
}
