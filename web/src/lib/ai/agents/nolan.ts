import "server-only";
import {
  buildNolanPrompt,
  validateNolanInput,
  validateNolanOutput,
  type NolanInput,
  type NolanOutput,
} from "@/lib/ai/contracts";
import { generateStructuredJson } from "@/lib/ai/router";
import type { AiRouterMetadata } from "@/lib/ai/types";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  fetchStudioSnapshot,
  type StudioSnapshotDto,
} from "@/lib/supabase/studio-repository";
import type { Database } from "@/lib/supabase/types";
import {
  ALLOWED_CHANNEL_SLUGS,
  fetchSnapshotSafely,
  isValidHttpUrl,
  mapChannelRowToDna,
  normalizeTitleKey,
  updateAgentStateSafely,
  UUID_REGEX,
  type AiAgentDependencies,
} from "@/lib/ai/agents/shared";

type IdeaRow = Database["public"]["Tables"]["ideas_ledger"]["Row"];

export interface NolanRequestPayload {
  channelSlug: "distriklol" | "lunavault";
  topic?: string;
  sourceUrl?: string;
  referenceNotes?: string;
  desiredCount?: 3 | 4 | 5;
  episodeId?: string;
}

export interface NolanRunSuccess {
  ok: true;
  message: string;
  savedIdeas: Array<{
    id: string;
    title: string;
    summary: string;
    sourceUrl: string | null;
    status: IdeaRow["status"];
  }>;
  skippedDuplicatesCount: number;
  aiMetadata: AiRouterMetadata;
  snapshot: StudioSnapshotDto | null;
  snapshotUnavailable: boolean;
}

export interface NolanRunFailure {
  ok: false;
  status: 400 | 404 | 409 | 500 | 502 | 503;
  error: string;
  partialPersist?: {
    ideasSaved: boolean;
    savedIdeasCount: number;
    agentStateSynced: boolean;
  };
  cleanupWarning?: string;
  aiMetadata?: AiRouterMetadata;
}

export type NolanRunResult = NolanRunSuccess | NolanRunFailure;

/**
 * Strictly validates untrusted JSON input for Nolan Research & Ideas.
 */
export function parseNolanRequestPayload(
  raw: unknown
):
  | { valid: true; payload: NolanRequestPayload }
  | { valid: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { valid: false, error: "Payload permintaan Nolan tidak valid." };
  }

  const record = raw as Record<string, unknown>;
  const slug =
    typeof record.channelSlug === "string"
      ? record.channelSlug.trim().toLowerCase()
      : "";
  if (!ALLOWED_CHANNEL_SLUGS.has(slug)) {
    return { valid: false, error: "Channel tujuan Nolan tidak valid." };
  }

  let topic: string | undefined;
  if (record.topic !== undefined && record.topic !== null) {
    if (typeof record.topic !== "string" || record.topic.trim().length > 300) {
      return {
        valid: false,
        error: "Topik riset Nolan tidak valid (maks 300 karakter).",
      };
    }
    const clean = record.topic.trim();
    if (clean) topic = clean;
  }

  let sourceUrl: string | undefined;
  if (record.sourceUrl !== undefined && record.sourceUrl !== null) {
    if (
      typeof record.sourceUrl !== "string" ||
      record.sourceUrl.trim().length > 500
    ) {
      return { valid: false, error: "URL referensi Nolan tidak valid." };
    }
    const clean = record.sourceUrl.trim();
    if (clean) {
      if (!isValidHttpUrl(clean)) {
        return {
          valid: false,
          error: "URL referensi Nolan harus diawali http:// atau https://.",
        };
      }
      sourceUrl = clean;
    }
  }

  let referenceNotes: string | undefined;
  if (record.referenceNotes !== undefined && record.referenceNotes !== null) {
    if (
      typeof record.referenceNotes !== "string" ||
      record.referenceNotes.trim().length > 2000
    ) {
      return {
        valid: false,
        error: "Catatan referensi Nolan tidak valid (maks 2000 karakter).",
      };
    }
    const clean = record.referenceNotes.trim();
    if (clean) referenceNotes = clean;
  }

  let desiredCount: 3 | 4 | 5 | undefined;
  if (record.desiredCount !== undefined && record.desiredCount !== null) {
    if (
      record.desiredCount !== 3 &&
      record.desiredCount !== 4 &&
      record.desiredCount !== 5
    ) {
      return { valid: false, error: "desiredCount Nolan harus 3, 4, atau 5." };
    }
    desiredCount = record.desiredCount;
  }

  let episodeId: string | undefined;
  if (record.episodeId !== undefined && record.episodeId !== null) {
    const clean =
      typeof record.episodeId === "string" ? record.episodeId.trim() : "";
    if (!UUID_REGEX.test(clean)) {
      return { valid: false, error: "ID episode tidak valid." };
    }
    episodeId = clean;
  }

  return {
    valid: true,
    payload: {
      channelSlug: slug as "distriklol" | "lunavault",
      ...(topic ? { topic } : {}),
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(referenceNotes ? { referenceNotes } : {}),
      ...(desiredCount ? { desiredCount } : {}),
      ...(episodeId ? { episodeId } : {}),
    },
  };
}

/**
 * Executes Nolan's Research & Anti-Duplicate Idea Generation workflow:
 * 1. Loads Channel DNA & existing `ideas_ledger` history.
 * 2. Conditionally claims Nolan (`working`) and optional episode (`draft -> researching`).
 * 3. Calls 3-Tier AI Router (`generateStructuredJson`) with strict `validateNolanOutput`.
 * 4. Filters duplicates deterministically and performs a single atomic batch INSERT into `ideas_ledger`.
 * 5. Syncs Nolan `done` and fetches studio snapshot safely with exception-safe cleanup.
 */
export async function runNolanResearch(
  payload: NolanRequestPayload,
  deps: AiAgentDependencies = {}
): Promise<NolanRunResult> {
  const supabase = deps.supabase ?? createSupabaseAdminClient();
  const generateJson = deps.generateJson ?? generateStructuredJson;
  const fetchSnapshot = deps.fetchSnapshot ?? fetchStudioSnapshot;

  // 1. Lookup channel DNA
  const { data: channel, error: chErr } = await supabase
    .from("channels")
    .select("*")
    .eq("slug", payload.channelSlug)
    .maybeSingle();

  if (chErr) {
    return {
      ok: false,
      status: 500,
      error: "Gagal membaca profil channel dari database.",
    };
  }
  if (!channel) {
    return { ok: false, status: 404, error: "Channel tidak ditemukan." };
  }

  // 2. Optional episode verification
  let previousEpisodeStatus:
    | Database["public"]["Tables"]["episodes"]["Row"]["status"]
    | null = null;
  if (payload.episodeId) {
    const { data: ep, error: epErr } = await supabase
      .from("episodes")
      .select("id, channel_id, status")
      .eq("id", payload.episodeId)
      .maybeSingle();

    if (epErr) {
      return {
        ok: false,
        status: 500,
        error: "Gagal membaca data episode dari database.",
      };
    }
    if (!ep || ep.channel_id !== channel.id) {
      return {
        ok: false,
        status: 404,
        error: "Episode tidak ditemukan pada channel tersebut.",
      };
    }
    if (ep.status !== "draft") {
      return {
        ok: false,
        status: 409,
        error:
          "Riset Nolan hanya dapat dijalankan pada episode berstatus Draft (bukan yang sedang aktif diproses).",
      };
    }
    previousEpisodeStatus = ep.status;
  }

  // 3. Load existing ideas for anti-duplicate memory
  const { data: existingRows, error: ideasErr } = await supabase
    .from("ideas_ledger")
    .select("title, summary")
    .eq("channel_id", channel.id)
    .order("created_at", { ascending: false })
    .limit(100);

  if (ideasErr) {
    return {
      ok: false,
      status: 500,
      error: "Gagal membaca riwayat ide anti-duplikat dari database.",
    };
  }

  const existingHistory = (existingRows ?? []).map((row) => ({
    title: row.title,
    summary: row.summary,
  }));
  const existingTitles = existingHistory.map((row) => row.title);
  const existingNormalizedSet = new Set(existingTitles.map(normalizeTitleKey));

  const hasProvidedSource = Boolean(
    payload.sourceUrl || payload.referenceNotes
  );

  const nolanInput: NolanInput = {
    channelDna: mapChannelRowToDna(channel),
    ...(payload.topic || payload.sourceUrl || payload.referenceNotes
      ? {
          topicOrReference: {
            ...(payload.topic ? { topic: payload.topic } : {}),
            ...(payload.sourceUrl ? { sourceUrl: payload.sourceUrl } : {}),
            ...(payload.referenceNotes
              ? { referenceNotes: payload.referenceNotes }
              : {}),
          },
        }
      : {}),
    existingIdeaHistory: existingHistory,
    desiredCount: payload.desiredCount ?? 3,
  };

  const inputCheck = validateNolanInput(nolanInput);
  if (!inputCheck.valid) {
    return { ok: false, status: 400, error: inputCheck.reason };
  }

  // 4A. Conditionally claim Nolan agent state (prevents concurrent Nolan runs in DB)
  const { data: claimedAgent, error: claimAgentErr } = await supabase
    .from("agent_states")
    .update({
      state: "working",
      bubble_text: `Meriset ide baru untuk ${channel.name}...`,
      current_episode_id: payload.episodeId ?? null,
    })
    .eq("agent_id", "nolan")
    .in("state", ["idle", "done", "error", "waiting_approval"])
    .select("agent_id");

  if (claimAgentErr) {
    console.error(
      "[ai/nolan] Failed to claim agent_states:",
      claimAgentErr.code ?? "DB_ERROR"
    );
    return {
      ok: false,
      status: 500,
      error: "Gagal memperbarui status kerja Nolan di database.",
    };
  }
  if (!claimedAgent || claimedAgent.length !== 1) {
    return {
      ok: false,
      status: 409,
      error: "Nolan sedang menjalankan riset lain. Tunggu hingga selesai.",
    };
  }

  // Claim & persistence tracking for exception-safe cleanup
  let hasEpisodeClaim = false;
  let ideasPersisted = false;
  let persistedIdeasCount = 0;

  const restoreEpisodeIfClaimed = async (): Promise<boolean> => {
    if (!payload.episodeId || !hasEpisodeClaim || ideasPersisted) {
      return true;
    }

    try {
      const { data: restoredRows, error: restoreErr } = await supabase
        .from("episodes")
        .update({ status: "draft" })
        .eq("id", payload.episodeId)
        .eq("status", "researching")
        .select("id");

      if (restoreErr) {
        console.error(
          "[ai/nolan] Episode rollback failed:",
          restoreErr.code ?? "DB_ERROR"
        );
        return false;
      }

      if (!restoredRows || restoredRows.length !== 1) {
        console.error(
          "[ai/nolan] Episode rollback matched 0 rows (claim no longer held)."
        );
        hasEpisodeClaim = false;
        return false;
      }

      hasEpisodeClaim = false;
      return true;
    } catch (err) {
      console.error(
        "[ai/nolan] Exception during episode rollback:",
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
      return "Pemulihan status episode dan pelepasan lock Nolan gagal; verifikasi state studio.";
    }
    if (!rollbackOk) {
      return "Pemulihan status episode ke draft gagal; verifikasi status episode.";
    }
    return "Pelepasan lock status Nolan di database gagal; verifikasi agent_states.";
  };

  let savedIdeas: NolanRunSuccess["savedIdeas"] = [];
  let skippedDuplicatesCount = 0;
  let aiMetadata: AiRouterMetadata;

  try {
    // 4B. Conditional episode claim (`draft -> researching`)
    if (payload.episodeId && previousEpisodeStatus === "draft") {
      const { data: claimedEp, error: claimEpErr } = await supabase
        .from("episodes")
        .update({ status: "researching" })
        .eq("id", payload.episodeId)
        .eq("status", "draft")
        .select("id");

      if (claimEpErr) {
        const agentReleased = await updateAgentStateSafely(supabase, "nolan", {
          state: "idle",
          bubble_text: "Standby riset ide.",
          current_episode_id: null,
        });
        const cleanupWarning = buildCleanupWarning(true, agentReleased);
        return {
          ok: false,
          status: 500,
          error: "Gagal mengklaim status episode untuk riset Nolan.",
          ...(cleanupWarning ? { cleanupWarning } : {}),
        };
      }
      if (!claimedEp || claimedEp.length !== 1) {
        const agentReleased = await updateAgentStateSafely(supabase, "nolan", {
          state: "idle",
          bubble_text: "Standby riset ide.",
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
      hasEpisodeClaim = true;
    }

    // 5. Invoke 3-Tier AI Router with strict Nolan contract validator
    const prompt = buildNolanPrompt(nolanInput);
    const aiRes = await generateJson<NolanOutput>({
      ...prompt,
      validate: (parsed) =>
        validateNolanOutput(parsed, {
          existingIdeaTitles: existingTitles,
          hasProvidedSource,
        }),
    });

    if (!aiRes.ok) {
      const rollbackOk = await restoreEpisodeIfClaimed();
      const agentUpdated = await updateAgentStateSafely(supabase, "nolan", {
        state: "error",
        bubble_text: "Riset ide gagal sementara.",
        current_episode_id: payload.episodeId ?? null,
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

    aiMetadata = aiRes.metadata;

    // 6. Deterministic duplicate filtering (never rely solely on AI)
    const uniqueIdeas = aiRes.data.ideas.filter(
      (idea) =>
        !idea.duplicateCheck.isPotentialDuplicate &&
        !existingNormalizedSet.has(normalizeTitleKey(idea.title))
    );
    skippedDuplicatesCount = aiRes.data.ideas.length - uniqueIdeas.length;

    if (uniqueIdeas.length === 0) {
      const rollbackOk = await restoreEpisodeIfClaimed();
      const agentUpdated = await updateAgentStateSafely(supabase, "nolan", {
        state: "idle",
        bubble_text: "Semua kandidat ide terdeteksi duplikat.",
        current_episode_id: payload.episodeId ?? null,
      });
      const cleanupWarning = buildCleanupWarning(rollbackOk, agentUpdated);
      return {
        ok: false,
        status: 409,
        error:
          "Seluruh ide yang dihasilkan terdeteksi duplikat dengan riwayat channel. Coba topik lain.",
        ...(cleanupWarning ? { cleanupWarning } : {}),
        aiMetadata: aiRes.metadata,
      };
    }

    // 7. Single atomic batch INSERT into `ideas_ledger` (all-or-nothing in PostgreSQL)
    const rowsToInsert = uniqueIdeas.map((idea) => ({
      channel_id: channel.id,
      title: idea.title,
      summary: idea.summary,
      source_url: hasProvidedSource ? idea.sourceReference : null,
      status: "new" as const,
    }));

    const { data: insertedRows, error: insertErr } = await supabase
      .from("ideas_ledger")
      .insert(rowsToInsert)
      .select("id, title, summary, source_url, status");

    if (insertErr) {
      const rollbackOk = await restoreEpisodeIfClaimed();
      if (insertErr.code === "23505") {
        const agentUpdated = await updateAgentStateSafely(supabase, "nolan", {
          state: "idle",
          bubble_text: "Konflik duplikasi ide konkuren.",
          current_episode_id: payload.episodeId ?? null,
        });
        const cleanupWarning = buildCleanupWarning(rollbackOk, agentUpdated);
        return {
          ok: false,
          status: 409,
          error:
            "Terjadi konflik duplikasi ide konkuren di database. Tidak ada ide parsial yang disimpan; silakan jalankan riset ulang.",
          ...(cleanupWarning ? { cleanupWarning } : {}),
          aiMetadata: aiRes.metadata,
        };
      }

      const agentUpdated = await updateAgentStateSafely(supabase, "nolan", {
        state: "error",
        bubble_text: "Gagal menyimpan hasil riset ke database.",
        current_episode_id: payload.episodeId ?? null,
      });
      const cleanupWarning = buildCleanupWarning(rollbackOk, agentUpdated);
      return {
        ok: false,
        status: 500,
        error: "Gagal menyimpan hasil riset ide ke database.",
        ...(cleanupWarning ? { cleanupWarning } : {}),
        aiMetadata: aiRes.metadata,
      };
    }

    if (!insertedRows || insertedRows.length !== rowsToInsert.length) {
      const rollbackOk = await restoreEpisodeIfClaimed();
      const agentUpdated = await updateAgentStateSafely(supabase, "nolan", {
        state: "error",
        bubble_text: "Hasil penyimpanan ide tidak konsisten.",
        current_episode_id: payload.episodeId ?? null,
      });
      const cleanupWarning = buildCleanupWarning(rollbackOk, agentUpdated);
      return {
        ok: false,
        status: 500,
        error: "Penyimpanan batch ide tidak lengkap di database.",
        ...(cleanupWarning ? { cleanupWarning } : {}),
        aiMetadata: aiRes.metadata,
      };
    }

    ideasPersisted = true;
    hasEpisodeClaim = false;
    persistedIdeasCount = insertedRows.length;

    savedIdeas = insertedRows.map((row) => ({
      id: row.id,
      title: row.title,
      summary: row.summary,
      sourceUrl: row.source_url,
      status: row.status,
    }));

    // 8. Mark Nolan done ONLY after atomic batch persistence succeeded
    const agentDoneSynced = await updateAgentStateSafely(supabase, "nolan", {
      state: "done",
      bubble_text: `Menemukan +${savedIdeas.length} ide baru!`,
      current_episode_id: payload.episodeId ?? null,
    });

    if (!agentDoneSynced) {
      // Ideas are already saved; do NOT roll back ideas and do NOT claim full success
      return {
        ok: false,
        status: 500,
        error:
          "Ide baru berhasil disimpan ke database, tetapi gagal menyinkronkan status akhir Nolan.",
        partialPersist: {
          ideasSaved: true,
          savedIdeasCount: savedIdeas.length,
          agentStateSynced: false,
        },
        aiMetadata: aiRes.metadata,
      };
    }
  } catch (err) {
    console.error(
      "[ai/nolan] Unexpected exception after claim:",
      err instanceof Error ? err.name : "UNKNOWN_ERROR"
    );

    if (ideasPersisted) {
      const agentCleaned = await updateAgentStateSafely(supabase, "nolan", {
        state: "error",
        bubble_text: "Ide tersimpan, tetapi sinkronisasi akhir gagal.",
        current_episode_id: payload.episodeId ?? null,
      });
      const cleanupWarning = buildCleanupWarning(true, agentCleaned);
      return {
        ok: false,
        status: 500,
        error:
          "Ide baru berhasil disimpan ke database, tetapi terjadi kesalahan saat menyinkronkan status Nolan.",
        partialPersist: {
          ideasSaved: true,
          savedIdeasCount: persistedIdeasCount,
          agentStateSynced: false,
        },
        ...(cleanupWarning ? { cleanupWarning } : {}),
      };
    }

    const rollbackOk = await restoreEpisodeIfClaimed();
    const agentCleaned = await updateAgentStateSafely(supabase, "nolan", {
      state: "error",
      bubble_text: "Terjadi kesalahan tak terduga saat riset.",
      current_episode_id: payload.episodeId ?? null,
    });
    const cleanupWarning = buildCleanupWarning(rollbackOk, agentCleaned);
    return {
      ok: false,
      status: 500,
      error: "Terjadi kesalahan tak terduga saat menjalankan riset Nolan.",
      ...(cleanupWarning ? { cleanupWarning } : {}),
    };
  }

  // 9. Post-commit snapshot refresh (never fails an already-committed workflow)
  const { snapshot, snapshotUnavailable } = await fetchSnapshotSafely(
    fetchSnapshot,
    "nolan"
  );

  return {
    ok: true,
    message: snapshotUnavailable
      ? `Nolan menyimpan ${savedIdeas.length} ide baru untuk ${channel.name}, tetapi refresh snapshot studio sementara gagal.`
      : `Nolan menyimpan ${savedIdeas.length} ide baru untuk ${channel.name}.`,
    savedIdeas,
    skippedDuplicatesCount,
    aiMetadata,
    snapshot,
    snapshotUnavailable,
  };
}
