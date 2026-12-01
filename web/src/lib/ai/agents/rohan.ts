import "server-only";
import {
  buildRohanPrompt,
  sanitizeRohanCameraPlan,
  validateRohanInput,
  validateRohanOutput,
  type RohanInput,
  type RohanOutput,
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
 * Strict initial episode statuses eligible to enter Rohan's storyboarding workflow.
 * `storyboarding` is intentionally EXCLUDED so a concurrent/duplicate request
 * cannot hijack an episode that is already being storyboarded.
 */
const ROHAN_ALLOWED_INITIAL_STATUSES = new Set<EpisodeStatus>([
  "scripting",
  "revision_requested",
]);

export interface RohanRequestPayload {
  episodeId: string;
  channelSlug?: "distriklol" | "lunavault";
  propsOrLocations?: string[];
}

export interface RohanRunSuccess {
  ok: true;
  message: string;
  episodeId: string;
  channelSlug: string;
  storyboard: RohanOutput;
  sceneCount: number;
  totalDurationSec: number;
  aiMetadata: AiRouterMetadata;
  snapshot: StudioSnapshotDto | null;
  snapshotUnavailable: boolean;
}

export interface RohanRunFailure {
  ok: false;
  status: 400 | 404 | 409 | 500 | 502 | 503;
  error: string;
  partialPersist?: {
    storyboardSaved: boolean;
    sceneCount: number;
    agentStateSynced: boolean;
  };
  cleanupWarning?: string;
  aiMetadata?: AiRouterMetadata;
}

export type RohanRunResult = RohanRunSuccess | RohanRunFailure;

/**
 * Strictly validates untrusted JSON input for Rohan Visual Director.
 */
export function parseRohanRequestPayload(
  raw: unknown
):
  | { valid: true; payload: RohanRequestPayload }
  | { valid: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false, error: "Payload permintaan Rohan tidak valid." };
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
      return { valid: false, error: "Channel tujuan Rohan tidak valid." };
    }
    channelSlug = clean as "distriklol" | "lunavault";
  }

  let propsOrLocations: string[] | undefined;
  if (
    record.propsOrLocations !== undefined &&
    record.propsOrLocations !== null
  ) {
    if (
      !Array.isArray(record.propsOrLocations) ||
      record.propsOrLocations.length > 30
    ) {
      return {
        valid: false,
        error:
          "propsOrLocations harus berupa array teks (maksimal 30 item).",
      };
    }

    const cleaned: string[] = [];
    for (const item of record.propsOrLocations) {
      if (typeof item !== "string") {
        return {
          valid: false,
          error: "Setiap item propsOrLocations harus berupa teks.",
        };
      }
      const trimmed = item.trim();
      if (!trimmed || trimmed.length > 160) {
        return {
          valid: false,
          error:
            "Setiap item propsOrLocations tidak boleh kosong (maks 160 karakter).",
        };
      }
      cleaned.push(trimmed);
    }
    if (cleaned.length > 0) {
      propsOrLocations = cleaned;
    }
  }

  return {
    valid: true,
    payload: {
      episodeId,
      ...(channelSlug ? { channelSlug } : {}),
      ...(propsOrLocations ? { propsOrLocations } : {}),
    },
  };
}

/**
 * Extracts allowed character names and optional props/locations from `channels.character_manifest_json`.
 * Supports both object manifests (`{ characters: [{ name: "Kiko" }] }`) from `seed.sql`
 * and string array manifests (`{ characters: ["Kiko", "Bara"] }`).
 */
export function extractAvailableAssetsFromManifest(
  manifest: Json,
  extraPropsOrLocations?: readonly string[]
): { characters: string[]; propsOrLocations: string[] } {
  const characters: string[] = [];
  const seenCharKeys = new Set<string>();
  const propsOrLocations: string[] = [];
  const seenPropKeys = new Set<string>();

  const pushChar = (raw: unknown) => {
    if (typeof raw !== "string") return;
    const clean = raw.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (!seenCharKeys.has(key)) {
      seenCharKeys.add(key);
      characters.push(clean);
    }
  };

  const pushProp = (raw: unknown) => {
    if (typeof raw !== "string") return;
    const clean = raw.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (!seenPropKeys.has(key)) {
      seenPropKeys.add(key);
      propsOrLocations.push(clean);
    }
  };

  if (manifest && typeof manifest === "object" && !Array.isArray(manifest)) {
    const rec = manifest as Record<string, unknown>;
    if (Array.isArray(rec.characters)) {
      for (const entry of rec.characters) {
        if (typeof entry === "string") {
          pushChar(entry);
        } else if (entry && typeof entry === "object" && !Array.isArray(entry)) {
          const obj = entry as Record<string, unknown>;
          pushChar(obj.name);
        }
      }
    }

    for (const field of ["propsOrLocations", "locations", "props"] as const) {
      const list = rec[field];
      if (Array.isArray(list)) {
        for (const item of list) {
          pushProp(item);
        }
      }
    }
  }

  if (extraPropsOrLocations) {
    for (const item of extraPropsOrLocations) {
      pushProp(item);
    }
  }

  return { characters, propsOrLocations };
}

/**
 * Executes Rohan's Visual Director workflow (structured 1–3s hard-cut storyboard JSON):
 * 1. Verifies episode eligibility, Channel DNA ownership, final script presence, and character manifest.
 * 2. Conditionally claims Rohan (`working`) and episode (`previousStatus -> storyboarding`).
 * 3. Calls 3-Tier AI Router (`generateStructuredJson`) with strict `validateRohanOutput` + `allowedCharacters`.
 * 4. Persists `storyboard_json` and transitions episode conditionally to `waiting_script_approval` (Checkpoint 1).
 * 5. Syncs Rohan `done` and fetches studio snapshot safely with exception-safe cleanup.
 */
export async function runRohanVisualDirector(
  payload: RohanRequestPayload,
  deps: AiAgentDependencies = {}
): Promise<RohanRunResult> {
  const supabase = deps.supabase ?? createSupabaseAdminClient();
  const generateJson = deps.generateJson ?? generateStructuredJson;
  const fetchSnapshot = deps.fetchSnapshot ?? fetchStudioSnapshot;

  // 1. Lookup target episode
  const { data: episode, error: epErr } = await supabase
    .from("episodes")
    .select("id, channel_id, episode_number, status, selected_script")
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
  if (!ROHAN_ALLOWED_INITIAL_STATUSES.has(episode.status)) {
    return {
      ok: false,
      status: 409,
      error:
        "Rohan hanya dapat menyusun storyboard pada episode berstatus scripting atau revision_requested.",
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
        "Episode belum memiliki naskah final dari Tifa untuk dibuatkan storyboard.",
    };
  }

  const availableAssets = extractAvailableAssetsFromManifest(
    channel.character_manifest_json,
    payload.propsOrLocations
  );

  const rohanInput: RohanInput = {
    channelDna: mapChannelRowToDna(channel),
    finalScript,
    availableAssets: {
      characters: availableAssets.characters,
      ...(availableAssets.propsOrLocations.length > 0
        ? { propsOrLocations: availableAssets.propsOrLocations }
        : {}),
    },
  };

  const inputCheck = validateRohanInput(rohanInput);
  if (!inputCheck.valid) {
    return { ok: false, status: 400, error: inputCheck.reason };
  }

  const previousStatus = episode.status;

  // 4A. Conditionally claim Rohan agent state (rejects concurrent Rohan runs)
  const { data: claimedAgent, error: claimAgentErr } = await supabase
    .from("agent_states")
    .update({
      state: "working",
      bubble_text: `Menyusun storyboard visual untuk ${channel.name}...`,
      current_episode_id: episode.id,
    })
    .eq("agent_id", "rohan")
    .in("state", ["idle", "done", "error", "waiting_approval"])
    .select("agent_id");

  if (claimAgentErr) {
    console.error(
      "[ai/rohan] Failed to claim agent_states:",
      claimAgentErr.code ?? "DB_ERROR"
    );
    return {
      ok: false,
      status: 500,
      error: "Gagal memperbarui status kerja Rohan di database.",
    };
  }
  if (!claimedAgent || claimedAgent.length !== 1) {
    return {
      ok: false,
      status: 409,
      error:
        "Rohan sedang menyusun storyboard episode lain. Tunggu hingga selesai.",
    };
  }

  // Track claim & persistence ownership so rollback NEVER overwrites a saved storyboard
  let hasActiveClaim = false;
  let storyboardPersisted = false;
  let persistedSceneCount = 0;

  const restoreEpisodeIfClaimed = async (): Promise<boolean> => {
    if (!hasActiveClaim || storyboardPersisted) {
      return true;
    }

    try {
      const { data: restoredRows, error: restoreErr } = await supabase
        .from("episodes")
        .update({ status: previousStatus })
        .eq("id", episode.id)
        .eq("status", "storyboarding")
        .select("id");

      if (restoreErr) {
        console.error(
          "[ai/rohan] Episode rollback failed:",
          restoreErr.code ?? "DB_ERROR"
        );
        return false;
      }

      if (!restoredRows || restoredRows.length !== 1) {
        console.error(
          "[ai/rohan] Episode rollback matched 0 rows (claim no longer held)."
        );
        hasActiveClaim = false;
        return false;
      }

      hasActiveClaim = false;
      return true;
    } catch (err) {
      console.error(
        "[ai/rohan] Exception during episode rollback:",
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
      return "Pemulihan status episode dan pelepasan lock Rohan gagal; verifikasi state studio.";
    }
    if (!rollbackOk) {
      return "Pemulihan status episode ke status sebelumnya gagal; verifikasi status episode.";
    }
    return "Pelepasan lock status Rohan di database gagal; verifikasi agent_states.";
  };

  let storyboardResult: RohanOutput;
  let totalDurationSec = 0;
  let aiMetadata: AiRouterMetadata;

  try {
    // 4B. Conditional atomic episode claim (`previousStatus -> storyboarding`)
    const { data: claimedEpisode, error: claimEpErr } = await supabase
      .from("episodes")
      .update({ status: "storyboarding" })
      .eq("id", episode.id)
      .eq("status", previousStatus)
      .select("id");

    if (claimEpErr) {
      const agentReleased = await updateAgentStateSafely(supabase, "rohan", {
        state: "idle",
        bubble_text: "Standby storyboard visual.",
        current_episode_id: null,
      });
      const cleanupWarning = buildCleanupWarning(true, agentReleased);
      return {
        ok: false,
        status: 500,
        error: "Gagal mengklaim episode untuk penyusunan storyboard Rohan.",
        ...(cleanupWarning ? { cleanupWarning } : {}),
      };
    }

    if (!claimedEpisode || claimedEpisode.length !== 1) {
      const agentReleased = await updateAgentStateSafely(supabase, "rohan", {
        state: "idle",
        bubble_text: "Standby storyboard visual.",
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

    // 5. Invoke 3-Tier AI Router with strict Rohan contract validator + allowedCharacters + channelSlug
    const prompt = buildRohanPrompt(rohanInput);
    const aiRes = await generateJson<RohanOutput>({
      ...prompt,
      validate: (parsed) =>
        validateRohanOutput(parsed, {
          allowedCharacters: availableAssets.characters,
          channelSlug: channel.slug,
        }),
    });

    if (!aiRes.ok) {
      const rollbackOk = await restoreEpisodeIfClaimed();
      const agentUpdated = await updateAgentStateSafely(supabase, "rohan", {
        state: "error",
        bubble_text: "Penyusunan storyboard gagal sementara.",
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

    storyboardResult = aiRes.data;
    aiMetadata = aiRes.metadata;
    totalDurationSec = Number(
      storyboardResult.scenes
        .reduce((acc, s) => acc + s.durationSec, 0)
        .toFixed(1)
    );

    // 6. Persist validated storyboard_json & advance episode to Checkpoint 1 (`waiting_script_approval`)
    const isDistriklolChannel = channel.slug.trim().toLowerCase() === "distriklol";
    const storyboardJson: Json = storyboardResult.scenes.map((scene) => {
      const sanitizedPlan = isDistriklolChannel
        ? sanitizeRohanCameraPlan(scene.cameraPlan)
        : undefined;
      return {
        timeRange: scene.timeRange,
        durationSec: scene.durationSec,
        location: scene.location,
        character: scene.character,
        expressionOrPose: scene.expressionOrPose,
        camera: scene.camera,
        highlightText: scene.highlightText,
        ...(sanitizedPlan !== undefined
          ? { cameraPlan: sanitizedPlan as unknown as Json }
          : {}),
      };
    });

    const { data: savedEpRows, error: saveEpErr } = await supabase
      .from("episodes")
      .update({
        storyboard_json: storyboardJson,
        status: "waiting_script_approval",
      })
      .eq("id", episode.id)
      .eq("status", "storyboarding")
      .select("id");

    if (saveEpErr || !savedEpRows || savedEpRows.length !== 1) {
      const rollbackOk = await restoreEpisodeIfClaimed();
      const agentUpdated = await updateAgentStateSafely(supabase, "rohan", {
        state: "error",
        bubble_text: "Gagal menyimpan storyboard ke database.",
        current_episode_id: episode.id,
      });
      const cleanupWarning = buildCleanupWarning(rollbackOk, agentUpdated);
      return {
        ok: false,
        status: saveEpErr ? 500 : 409,
        error: saveEpErr
          ? "Gagal menyimpan storyboard Rohan ke database."
          : "Status episode berubah sebelum storyboard sempat disimpan.",
        ...(cleanupWarning ? { cleanupWarning } : {}),
        aiMetadata: aiRes.metadata,
      };
    }

    storyboardPersisted = true;
    hasActiveClaim = false;
    persistedSceneCount = storyboardResult.scenes.length;

    // 7. Mark Rohan done ONLY after storyboard persistence succeeded
    const agentDoneSynced = await updateAgentStateSafely(supabase, "rohan", {
      state: "done",
      bubble_text: `Storyboard ${persistedSceneCount} scene siap dicek CEO!`,
      current_episode_id: episode.id,
    });

    if (!agentDoneSynced) {
      // Storyboard is already saved; do NOT roll back and do NOT report full success
      return {
        ok: false,
        status: 500,
        error:
          "Storyboard berhasil disimpan ke episode, tetapi gagal menyinkronkan status akhir Rohan.",
        partialPersist: {
          storyboardSaved: true,
          sceneCount: persistedSceneCount,
          agentStateSynced: false,
        },
        aiMetadata: aiRes.metadata,
      };
    }
  } catch (err) {
    console.error(
      "[ai/rohan] Unexpected exception after claim:",
      err instanceof Error ? err.name : "UNKNOWN_ERROR"
    );

    if (storyboardPersisted) {
      const agentCleaned = await updateAgentStateSafely(supabase, "rohan", {
        state: "error",
        bubble_text: "Storyboard tersimpan, tetapi sinkronisasi akhir gagal.",
        current_episode_id: episode.id,
      });
      const cleanupWarning = buildCleanupWarning(true, agentCleaned);
      return {
        ok: false,
        status: 500,
        error:
          "Storyboard berhasil disimpan ke episode, tetapi terjadi kesalahan saat menyinkronkan status Rohan.",
        partialPersist: {
          storyboardSaved: true,
          sceneCount: persistedSceneCount,
          agentStateSynced: false,
        },
        ...(cleanupWarning ? { cleanupWarning } : {}),
      };
    }

    const rollbackOk = await restoreEpisodeIfClaimed();
    const agentCleaned = await updateAgentStateSafely(supabase, "rohan", {
      state: "error",
      bubble_text: "Terjadi kesalahan tak terduga saat menyusun storyboard.",
      current_episode_id: episode.id,
    });
    const cleanupWarning = buildCleanupWarning(rollbackOk, agentCleaned);
    return {
      ok: false,
      status: 500,
      error:
        "Terjadi kesalahan tak terduga saat menjalankan penyusunan storyboard Rohan.",
      ...(cleanupWarning ? { cleanupWarning } : {}),
    };
  }

  // 8. Post-commit snapshot refresh (never fails an already-committed workflow)
  const { snapshot, snapshotUnavailable } = await fetchSnapshotSafely(
    fetchSnapshot,
    "rohan"
  );

  return {
    ok: true,
    message: snapshotUnavailable
      ? `Rohan menyusun storyboard ${persistedSceneCount} scene (${totalDurationSec} detik) untuk ${channel.name}, tetapi refresh snapshot studio sementara gagal.`
      : `Rohan menyusun storyboard ${persistedSceneCount} scene (${totalDurationSec} detik) untuk ${channel.name} dan mengirimnya ke Titik Cek 1 CEO.`,
    episodeId: episode.id,
    channelSlug: channel.slug,
    storyboard: storyboardResult,
    sceneCount: persistedSceneCount,
    totalDurationSec,
    aiMetadata,
    snapshot,
    snapshotUnavailable,
  };
}
