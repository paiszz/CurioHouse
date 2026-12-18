import "server-only";
import {
  buildTifaPrompt,
  validateTifaInput,
  validateTifaOutput,
  type TifaInput,
  type TifaOutput,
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
  fetchSnapshotSafely,
  mapChannelRowToDna,
  updateAgentStateSafely,
  UUID_REGEX,
  type AiAgentDependencies,
} from "@/lib/ai/agents/shared";

/**
 * Strict initial episode statuses eligible to enter Tifa's scriptwriting workflow.
 * `scripting` is intentionally EXCLUDED so a concurrent/duplicate request cannot
 * hijack an episode that is already being scripted.
 */
const TIFA_ALLOWED_INITIAL_STATUSES = new Set<EpisodeStatus>([
  "draft",
  "researching",
  "revision_requested",
]);

export interface TifaRequestPayload {
  episodeId: string;
  ideaId: string;
  targetDurationSec?: {
    min: number;
    max: number;
  };
}

export interface TifaRunSuccess {
  ok: true;
  message: string;
  episodeId: string;
  ideaId: string;
  scriptResult: TifaOutput;
  aiMetadata: AiRouterMetadata;
  snapshot: StudioSnapshotDto | null;
  snapshotUnavailable: boolean;
}

export interface TifaRunFailure {
  ok: false;
  status: 400 | 404 | 409 | 500 | 502 | 503;
  error: string;
  partialPersist?: {
    episodeSaved: boolean;
    ideaStatusUpdated: boolean;
    agentStateSynced?: boolean;
  };
  cleanupWarning?: string;
  aiMetadata?: AiRouterMetadata;
}

export type TifaRunResult = TifaRunSuccess | TifaRunFailure;

/**
 * Strictly validates untrusted JSON input for Tifa Scriptwriter.
 */
export function parseTifaRequestPayload(
  raw: unknown
):
  | { valid: true; payload: TifaRequestPayload }
  | { valid: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false, error: "Payload permintaan Tifa tidak valid." };
  }

  const record = raw as Record<string, unknown>;
  const episodeId =
    typeof record.episodeId === "string" ? record.episodeId.trim() : "";
  const ideaId = typeof record.ideaId === "string" ? record.ideaId.trim() : "";

  if (!UUID_REGEX.test(episodeId)) {
    return { valid: false, error: "ID episode tidak valid." };
  }
  if (!UUID_REGEX.test(ideaId)) {
    return { valid: false, error: "ID ide terpilih tidak valid." };
  }

  let targetDurationSec: { min: number; max: number } | undefined;
  if (
    record.targetDurationSec !== undefined &&
    record.targetDurationSec !== null
  ) {
    if (
      typeof record.targetDurationSec !== "object" ||
      Array.isArray(record.targetDurationSec)
    ) {
      return {
        valid: false,
        error: "targetDurationSec harus berupa objek { min, max }.",
      };
    }
    const dur = record.targetDurationSec as Record<string, unknown>;
    if (
      typeof dur.min !== "number" ||
      typeof dur.max !== "number" ||
      !Number.isFinite(dur.min) ||
      !Number.isFinite(dur.max)
    ) {
      return {
        valid: false,
        error: "Nilai min/max targetDurationSec harus angka valid.",
      };
    }
    targetDurationSec = { min: dur.min, max: dur.max };
  }

  return {
    valid: true,
    payload: {
      episodeId,
      ideaId,
      ...(targetDurationSec ? { targetDurationSec } : {}),
    },
  };
}

/**
 * Executes Tifa's Scriptwriting workflow (3 hooks A/B/C + scoring + full script):
 * 1. Verifies episode eligibility, Channel DNA, and selected idea ownership.
 * 2. Conditionally claims Tifa (`on_fire`) and episode (`previousStatus -> scripting`).
 * 3. Calls 3-Tier AI Router (`generateStructuredJson`) with strict `validateTifaOutput`.
 * 4. Persists `hooks_json`, `selected_script`, `hook_score`, `hype_score` to `episodes`
 *    conditionally and marks the chosen idea `selected` in `ideas_ledger`.
 * 5. Syncs Tifa `done` and fetches studio snapshot safely with exception-safe cleanup.
 */
export async function runTifaScriptwriter(
  payload: TifaRequestPayload,
  deps: AiAgentDependencies = {}
): Promise<TifaRunResult> {
  const supabase = deps.supabase ?? createSupabaseAdminClient();
  const generateJson = deps.generateJson ?? generateStructuredJson;
  const fetchSnapshot = deps.fetchSnapshot ?? fetchStudioSnapshot;

  // 1. Lookup target episode
  const { data: episode, error: epErr } = await supabase
    .from("episodes")
    .select("id, channel_id, episode_number, status")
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
  if (!TIFA_ALLOWED_INITIAL_STATUSES.has(episode.status)) {
    return {
      ok: false,
      status: 409,
      error:
        "Tifa hanya dapat memulai penulisan naskah pada episode berstatus draft, researching, atau revision_requested.",
    };
  }

  // 2. Lookup channel DNA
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
    return { ok: false, status: 404, error: "Channel episode tidak ditemukan." };
  }

  // 3. Lookup selected idea & verify it belongs to the same channel
  const { data: idea, error: ideaErr } = await supabase
    .from("ideas_ledger")
    .select("id, channel_id, title, summary, source_url, status")
    .eq("id", payload.ideaId)
    .maybeSingle();

  if (ideaErr) {
    return {
      ok: false,
      status: 500,
      error: "Gagal membaca ide terpilih dari database.",
    };
  }
  if (!idea || idea.channel_id !== channel.id) {
    return {
      ok: false,
      status: 404,
      error: "Ide terpilih tidak ditemukan pada channel episode ini.",
    };
  }

  const tifaInput: TifaInput = {
    channelDna: mapChannelRowToDna(channel),
    selectedIdea: {
      title: idea.title,
      summary: idea.summary || idea.title,
      sourceReference: idea.source_url,
    },
    ...(payload.targetDurationSec
      ? { targetDurationSec: payload.targetDurationSec }
      : {}),
  };

  const inputCheck = validateTifaInput(tifaInput);
  if (!inputCheck.valid) {
    return { ok: false, status: 400, error: inputCheck.reason };
  }

  const previousStatus = episode.status;

  // 4A. Conditionally claim Tifa agent state (rejects concurrent Tifa runs)
  const { data: claimedAgent, error: claimAgentErr } = await supabase
    .from("agent_states")
    .update({
      state: "on_fire",
      bubble_text: "Menulis 3 versi hook A/B/C...",
      current_episode_id: episode.id,
    })
    .eq("agent_id", "tifa")
    .in("state", ["idle", "done", "error", "waiting_approval"])
    .select("agent_id");

  if (claimAgentErr) {
    console.error(
      "[ai/tifa] Failed to claim agent_states:",
      claimAgentErr.code ?? "DB_ERROR"
    );
    return {
      ok: false,
      status: 500,
      error: "Gagal memperbarui status kerja Tifa di database.",
    };
  }
  if (!claimedAgent || claimedAgent.length !== 1) {
    return {
      ok: false,
      status: 409,
      error:
        "Tifa sedang mengerjakan penulisan naskah lain. Tunggu hingga selesai.",
    };
  }

  // Track claim & persistence ownership so rollback NEVER overwrites a persisted script
  let hasActiveClaim = false;
  let scriptPersisted = false;
  let ideaMarkedSelected = false;

  const restoreEpisodeIfClaimed = async (): Promise<boolean> => {
    if (!hasActiveClaim || scriptPersisted) {
      return true;
    }

    try {
      const { data: restoredRows, error: restoreErr } = await supabase
        .from("episodes")
        .update({ status: previousStatus })
        .eq("id", episode.id)
        .eq("status", "scripting")
        .select("id");

      if (restoreErr) {
        console.error(
          "[ai/tifa] Episode rollback failed:",
          restoreErr.code ?? "DB_ERROR"
        );
        return false;
      }

      if (!restoredRows || restoredRows.length !== 1) {
        console.error(
          "[ai/tifa] Episode rollback matched 0 rows (claim no longer held)."
        );
        hasActiveClaim = false;
        return false;
      }

      hasActiveClaim = false;
      return true;
    } catch (err) {
      console.error(
        "[ai/tifa] Exception during episode rollback:",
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
      return "Pemulihan status episode dan pelepasan lock Tifa gagal; verifikasi state studio.";
    }
    if (!rollbackOk) {
      return "Pemulihan status episode ke status sebelumnya gagal; verifikasi status episode.";
    }
    return "Pelepasan lock status Tifa di database gagal; verifikasi agent_states.";
  };

  let scriptResult: TifaOutput;
  let aiMetadata: AiRouterMetadata;

  try {
    // 4B. Primary concurrency guard: conditional atomic episode claim (`previousStatus -> scripting`)
    const { data: claimedEpisode, error: claimEpErr } = await supabase
      .from("episodes")
      .update({ status: "scripting" })
      .eq("id", episode.id)
      .eq("status", previousStatus)
      .select("id");

    if (claimEpErr) {
      const agentReleased = await updateAgentStateSafely(supabase, "tifa", {
        state: "idle",
        bubble_text: "Standby penulisan naskah.",
        current_episode_id: null,
      });
      const cleanupWarning = buildCleanupWarning(true, agentReleased);
      return {
        ok: false,
        status: 500,
        error: "Gagal mengklaim episode untuk penulisan naskah Tifa.",
        ...(cleanupWarning ? { cleanupWarning } : {}),
      };
    }

    if (!claimedEpisode || claimedEpisode.length !== 1) {
      const agentReleased = await updateAgentStateSafely(supabase, "tifa", {
        state: "idle",
        bubble_text: "Standby penulisan naskah.",
        current_episode_id: null,
      });
      const cleanupWarning = buildCleanupWarning(true, agentReleased);
      return {
        ok: false,
        status: 409,
        error: "Episode sudah sedang diproses oleh permintaan lain.",
        ...(cleanupWarning ? { cleanupWarning } : {}),
      };
    }

    hasActiveClaim = true;

    // 5. Invoke 3-Tier AI Router with strict Tifa contract validator
    const prompt = buildTifaPrompt(tifaInput);
    const aiRes = await generateJson<TifaOutput>({
      ...prompt,
      validate: (parsed) =>
        validateTifaOutput(parsed, {
          ...(payload.targetDurationSec
            ? { targetDurationSec: payload.targetDurationSec }
            : {}),
          channelSlug: channel.slug,
        }),
    });

    if (!aiRes.ok) {
      const rollbackOk = await restoreEpisodeIfClaimed();
      const agentUpdated = await updateAgentStateSafely(supabase, "tifa", {
        state: "error",
        bubble_text: "Penulisan naskah gagal sementara.",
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

    scriptResult = aiRes.data;
    aiMetadata = aiRes.metadata;

    // 6. Persist validated hooks & script to `episodes` conditionally while holding `scripting` claim
    const hooksJson: Json = aiRes.data.hooks.map((h) => ({
      label: h.label,
      text: h.text,
      score: h.score,
      rationale: h.rationale,
      isWinner: h.isWinner,
    }));

    const dialogueTurnsJson: Json | null =
      channel.slug.trim().toLowerCase() === "distriklol" &&
      aiRes.data.dialogueTurns
        ? aiRes.data.dialogueTurns.map((turn) => ({
            speaker: turn.speaker,
            text: turn.text,
          }))
        : null;

    const { data: savedEpRows, error: saveEpErr } = await supabase
      .from("episodes")
      .update({
        hooks_json: hooksJson,
        selected_script: aiRes.data.fullScript,
        dialogue_turns_json: dialogueTurnsJson,
        hook_score: aiRes.data.hookScore,
        hype_score: aiRes.data.hypeScore,
        status: "scripting",
      })
      .eq("id", episode.id)
      .eq("status", "scripting")
      .select("id");

    if (saveEpErr || !savedEpRows || savedEpRows.length !== 1) {
      const rollbackOk = await restoreEpisodeIfClaimed();
      const agentUpdated = await updateAgentStateSafely(supabase, "tifa", {
        state: "error",
        bubble_text: "Gagal menyimpan naskah ke database.",
        current_episode_id: episode.id,
      });
      const cleanupWarning = buildCleanupWarning(rollbackOk, agentUpdated);
      return {
        ok: false,
        status: saveEpErr ? 500 : 409,
        error: saveEpErr
          ? "Gagal menyimpan naskah Tifa ke database."
          : "Status episode berubah sebelum naskah sempat disimpan.",
        ...(cleanupWarning ? { cleanupWarning } : {}),
        aiMetadata: aiRes.metadata,
      };
    }

    scriptPersisted = true;
    hasActiveClaim = false;

    // 7. Mark chosen idea as `selected` in `ideas_ledger` (explicit partial failure if this fails)
    const { data: markedIdeaRows, error: markIdeaErr } = await supabase
      .from("ideas_ledger")
      .update({ status: "selected" })
      .eq("id", idea.id)
      .eq("channel_id", channel.id)
      .select("id");

    if (markIdeaErr || !markedIdeaRows || markedIdeaRows.length !== 1) {
      // Do NOT roll back the already-saved episode script, and do NOT report full success
      const agentUpdated = await updateAgentStateSafely(supabase, "tifa", {
        state: "error",
        bubble_text: "Naskah tersimpan, tapi status ide gagal diperbarui.",
        current_episode_id: episode.id,
      });
      const cleanupWarning = buildCleanupWarning(true, agentUpdated);
      return {
        ok: false,
        status: 500,
        error:
          "Naskah berhasil disimpan ke episode, tetapi gagal memperbarui status ide di ideas_ledger.",
        partialPersist: {
          episodeSaved: true,
          ideaStatusUpdated: false,
          agentStateSynced: agentUpdated,
        },
        ...(cleanupWarning ? { cleanupWarning } : {}),
        aiMetadata: aiRes.metadata,
      };
    }

    ideaMarkedSelected = true;

    // 8. Mark Tifa done ONLY after BOTH episode & idea updates succeeded
    const agentDoneSynced = await updateAgentStateSafely(supabase, "tifa", {
      state: "done",
      bubble_text: `Hook ${aiRes.data.selectedHookLabel} paling kuat (${aiRes.data.hookScore})!`,
      current_episode_id: episode.id,
    });

    if (!agentDoneSynced) {
      // Script and idea status are saved; do NOT roll back and do NOT report full success
      return {
        ok: false,
        status: 500,
        error:
          "Naskah dan status ide berhasil disimpan, tetapi gagal menyinkronkan status akhir Tifa.",
        partialPersist: {
          episodeSaved: true,
          ideaStatusUpdated: true,
          agentStateSynced: false,
        },
        aiMetadata: aiRes.metadata,
      };
    }
  } catch (err) {
    console.error(
      "[ai/tifa] Unexpected exception after claim:",
      err instanceof Error ? err.name : "UNKNOWN_ERROR"
    );

    if (scriptPersisted) {
      const agentCleaned = await updateAgentStateSafely(supabase, "tifa", {
        state: "error",
        bubble_text: "Naskah tersimpan, tetapi proses akhir gagal.",
        current_episode_id: episode.id,
      });
      const cleanupWarning = buildCleanupWarning(true, agentCleaned);
      return {
        ok: false,
        status: 500,
        error:
          "Naskah berhasil disimpan ke episode, tetapi terjadi kesalahan saat menyelesaikan proses Tifa.",
        partialPersist: {
          episodeSaved: true,
          ideaStatusUpdated: ideaMarkedSelected,
          agentStateSynced: false,
        },
        ...(cleanupWarning ? { cleanupWarning } : {}),
      };
    }

    const rollbackOk = await restoreEpisodeIfClaimed();
    const agentCleaned = await updateAgentStateSafely(supabase, "tifa", {
      state: "error",
      bubble_text: "Terjadi kesalahan tak terduga saat menulis naskah.",
      current_episode_id: episode.id,
    });
    const cleanupWarning = buildCleanupWarning(rollbackOk, agentCleaned);
    return {
      ok: false,
      status: 500,
      error: "Terjadi kesalahan tak terduga saat menjalankan penulisan naskah Tifa.",
      ...(cleanupWarning ? { cleanupWarning } : {}),
    };
  }

  // 9. Post-commit snapshot refresh (never fails an already-committed workflow)
  const { snapshot, snapshotUnavailable } = await fetchSnapshotSafely(
    fetchSnapshot,
    "tifa"
  );

  return {
    ok: true,
    message: snapshotUnavailable
      ? `Tifa menyelesaikan 3 versi hook (pemenang Hook ${scriptResult.selectedHookLabel}, skor ${scriptResult.hookScore}) dan naskah ${scriptResult.estimatedDurationSec} detik, tetapi refresh snapshot studio sementara gagal.`
      : `Tifa menyelesaikan 3 versi hook (pemenang Hook ${scriptResult.selectedHookLabel}, skor ${scriptResult.hookScore}) dan naskah ${scriptResult.estimatedDurationSec} detik.`,
    episodeId: episode.id,
    ideaId: idea.id,
    scriptResult,
    aiMetadata,
    snapshot,
    snapshotUnavailable,
  };
}
