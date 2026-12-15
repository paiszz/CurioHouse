import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE_NAME, verifySessionToken } from "@/lib/auth";
import { consumeAiRateLimit, deriveAiRateLimitKey } from "@/lib/ai/rate-limit";
import { extractAvailableAssetsFromManifest } from "@/lib/ai/agents/rohan";
import { isValidHttpUrl, mapChannelRowToDna } from "@/lib/ai/agents/shared";
import {
  AI_TEXT_AGENT_IDS,
  buildAiTextConfigSnapshot,
  DEFAULT_AI_TEXT_MODEL,
  SnapshotBuilderError,
  type AiTextAgentId,
} from "@/lib/ai/snapshot-builder";
import {
  createSupabaseAdminClient,
  getSupabaseEnvStatus,
} from "@/lib/supabase/server";
import type { EpisodeStatus, Json } from "@/lib/supabase/types";
import {
  isPlainObject,
  isUuidString,
  mapWorkerGovernanceRpcError,
  NO_STORE_HEADERS,
  parseBoundedInteger,
  parseBoundedJsonBody,
  parseNonEmptyBoundedString,
  parseOptionalBoundedString,
  workerJsonErrorResponse,
  workerJsonSuccessResponse,
} from "@/lib/worker-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_ENQUEUE_BODY_BYTES = 32 * 1024; // 32 KB
const ALLOWED_CHANNEL_SLUGS = new Set<"distriklol" | "lunavault">([
  "distriklol",
  "lunavault",
]);

/**
 * Exact per-agent episode status allowlist matching Migration 006 `worker_enqueue_job`.
 */
const ALLOWED_STATUS_BY_AGENT: Readonly<
  Record<AiTextAgentId, ReadonlySet<EpisodeStatus>>
> = {
  nolan: new Set<EpisodeStatus>(["draft"]),
  tifa: new Set<EpisodeStatus>(["draft", "researching", "revision_requested"]),
  rohan: new Set<EpisodeStatus>(["scripting", "revision_requested"]),
  evelyn: new Set<EpisodeStatus>([
    "script_approved",
    "rendering",
    "waiting_final_approval",
    "revision_requested",
  ]),
};

/**
 * Fields that clients are strictly forbidden from supplying on enqueue
 * because snapshots, prompts, model selection, and fencing tokens are
 * server-authoritative.
 */
const FORBIDDEN_CLIENT_FIELDS = [
  "config_snapshot",
  "config_snapshot_json",
  "prompt",
  "system_prompt",
  "user_prompt",
  "model",
  "fencing_token",
  "provider_used",
  "command",
  "shell",
  "cwd",
] as const;

function estimateStoryboardDurationSec(storyboard: Json): number | undefined {
  if (!Array.isArray(storyboard)) return undefined;
  let total = 0;
  for (const scene of storyboard) {
    if (scene && typeof scene === "object" && !Array.isArray(scene)) {
      const dur = (scene as Record<string, unknown>).durationSec;
      if (typeof dur === "number" && Number.isFinite(dur) && dur > 0) {
        total += dur;
      }
    }
  }
  return total > 0 ? Math.round(total) : undefined;
}

/**
 * POST /api/worker/ai-text/enqueue
 *
 * CEO-cookie authenticated, rate-limited endpoint that builds an immutable
 * `config_snapshot_json` from Web Studio `prompts.ts` (SSOT) and atomically
 * enqueues an `ai_text` job via Migration 006 `public.worker_enqueue_job`.
 *
 * Invariants:
 * - CEO session cookie ONLY (never accepts Worker Bearer token).
 * - Never accepts client-supplied prompt, snapshot, model, or fencing token.
 * - Model defaults strictly to `"DEFAULT"`.
 * - Never starts local Worker or executes 3-Tier API fallback.
 */
export async function POST(request: NextRequest) {
  const sessionToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const isAuthenticated = await verifySessionToken(sessionToken);

  if (!isAuthenticated || !sessionToken) {
    return NextResponse.json(
      { ok: false, code: "UNAUTHORIZED", error: "Akses ditolak. Login CEO diperlukan." },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  const rateLimitKey = deriveAiRateLimitKey(sessionToken);
  const limitDecision = consumeAiRateLimit(rateLimitKey);
  if (!limitDecision.allowed) {
    return workerJsonErrorResponse(
      429,
      "RATE_LIMITED",
      `Terlalu banyak permintaan. Coba lagi dalam ${limitDecision.retryAfterSeconds} detik.`,
      { "Retry-After": String(limitDecision.retryAfterSeconds) }
    );
  }

  const envStatus = getSupabaseEnvStatus();
  if (!envStatus.hasUrl || !envStatus.hasServerSecretKey) {
    return workerJsonErrorResponse(
      503,
      "SERVICE_UNAVAILABLE",
      "Konfigurasi database studio belum tersedia."
    );
  }

  const parsedBody = await parseBoundedJsonBody(request, MAX_ENQUEUE_BODY_BYTES);
  if (!parsedBody.ok) {
    return parsedBody.response;
  }

  const rawBody = parsedBody.body;
  if (!isPlainObject(rawBody)) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "Body permintaan harus berupa objek JSON."
    );
  }

  // Strictly reject client-supplied snapshots, prompts, model overrides, or fencing tokens
  for (const forbiddenField of FORBIDDEN_CLIENT_FIELDS) {
    if (
      Object.prototype.hasOwnProperty.call(rawBody, forbiddenField) &&
      rawBody[forbiddenField] !== undefined
    ) {
      return workerJsonErrorResponse(
        400,
        "BAD_REQUEST",
        `Field '${forbiddenField}' tidak diizinkan dari klien; snapshot dibangun oleh server.`
      );
    }
  }

  if (!isUuidString(rawBody.episode_id)) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "episode_id harus berupa UUID yang valid."
    );
  }
  const episodeId = rawBody.episode_id.trim();

  const agentRaw =
    typeof rawBody.agent_id === "string"
      ? rawBody.agent_id.trim().toLowerCase()
      : "";
  if (!AI_TEXT_AGENT_IDS.has(agentRaw as AiTextAgentId)) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "agent_id tidak valid (gunakan nolan, tifa, rohan, atau evelyn)."
    );
  }
  const agentId = agentRaw as AiTextAgentId;

  let requestedChannelSlug: "distriklol" | "lunavault" | null = null;
  if (rawBody.channel_slug !== undefined && rawBody.channel_slug !== null) {
    const cleanSlug =
      typeof rawBody.channel_slug === "string"
        ? rawBody.channel_slug.trim().toLowerCase()
        : "";
    if (!ALLOWED_CHANNEL_SLUGS.has(cleanSlug as "distriklol" | "lunavault")) {
      return workerJsonErrorResponse(
        400,
        "BAD_REQUEST",
        "channel_slug tidak valid (gunakan distriklol atau lunavault)."
      );
    }
    requestedChannelSlug = cleanSlug as "distriklol" | "lunavault";
  }

  let maxAttempts = 3;
  if (rawBody.max_attempts !== undefined && rawBody.max_attempts !== null) {
    const parsedMax = parseBoundedInteger(rawBody.max_attempts, 1, 10);
    if (parsedMax === null) {
      return workerJsonErrorResponse(
        400,
        "BAD_REQUEST",
        "max_attempts harus bilangan bulat antara 1 hingga 10."
      );
    }
    maxAttempts = parsedMax;
  }

  try {
    const supabase = createSupabaseAdminClient();

    // 1. Read episode from DB (server-authoritative)
    const { data: episode, error: episodeErr } = await supabase
      .from("episodes")
      .select(
        "id, channel_id, episode_number, status, selected_script, storyboard_json"
      )
      .eq("id", episodeId)
      .maybeSingle();

    if (episodeErr) {
      return workerJsonErrorResponse(
        500,
        "INTERNAL_ERROR",
        "Gagal membaca data episode dari database."
      );
    }
    if (!episode) {
      return workerJsonErrorResponse(
        404,
        "NOT_FOUND",
        "Episode tidak ditemukan."
      );
    }

    // 2. Read channel DNA from DB
    const { data: channel, error: channelErr } = await supabase
      .from("channels")
      .select("*")
      .eq("id", episode.channel_id)
      .maybeSingle();

    if (channelErr) {
      return workerJsonErrorResponse(
        500,
        "INTERNAL_ERROR",
        "Gagal membaca konfigurasi channel dari database."
      );
    }
    if (!channel) {
      return workerJsonErrorResponse(
        404,
        "NOT_FOUND",
        "Channel episode tidak ditemukan."
      );
    }

    if (
      requestedChannelSlug !== null &&
      channel.slug.trim().toLowerCase() !== requestedChannelSlug
    ) {
      return workerJsonErrorResponse(
        404,
        "NOT_FOUND",
        "Episode tidak cocok dengan channel yang diminta."
      );
    }

    // 3. Enforce per-agent episode status allowlist before building snapshot
    if (!ALLOWED_STATUS_BY_AGENT[agentId].has(episode.status)) {
      return workerJsonErrorResponse(
        409,
        "CONFLICT_INVALID_AI_TEXT_STATUS",
        `Status episode '${episode.status}' tidak diizinkan untuk enqueue agent '${agentId}'.`
      );
    }

    const channelDna = mapChannelRowToDna(channel);
    let snapshot;

    // 4. Build immutable server-side snapshot from `prompts.ts` SSOT
    if (agentId === "nolan") {
      const topicParsed = parseOptionalBoundedString(rawBody.topic, 300);
      const sourceUrlParsed = parseOptionalBoundedString(rawBody.source_url, 500);
      const refNotesParsed = parseOptionalBoundedString(
        rawBody.reference_notes,
        1000
      );

      if (!topicParsed.ok || !sourceUrlParsed.ok || !refNotesParsed.ok) {
        return workerJsonErrorResponse(
          400,
          "BAD_REQUEST",
          "Parameter topik atau referensi Nolan tidak valid."
        );
      }

      if (sourceUrlParsed.value && !isValidHttpUrl(sourceUrlParsed.value)) {
        return workerJsonErrorResponse(
          400,
          "BAD_REQUEST",
          "source_url harus menggunakan protokol http atau https yang valid."
        );
      }

      let desiredCount: 3 | 4 | 5 = 3;
      if (rawBody.desired_count !== undefined && rawBody.desired_count !== null) {
        const parsedCount = parseBoundedInteger(rawBody.desired_count, 3, 5);
        if (parsedCount === null) {
          return workerJsonErrorResponse(
            400,
            "BAD_REQUEST",
            "desired_count Nolan harus 3, 4, atau 5."
          );
        }
        desiredCount = parsedCount as 3 | 4 | 5;
      }

      const { data: existingIdeas, error: ideasErr } = await supabase
        .from("ideas_ledger")
        .select("title, summary")
        .eq("channel_id", channel.id)
        .order("created_at", { ascending: false })
        .limit(50);

      if (ideasErr) {
        return workerJsonErrorResponse(
          500,
          "INTERNAL_ERROR",
          "Gagal memuat riwayat ide channel untuk Nolan."
        );
      }

      const topicOrReference =
        topicParsed.value || sourceUrlParsed.value || refNotesParsed.value
          ? {
              ...(topicParsed.value ? { topic: topicParsed.value } : {}),
              ...(sourceUrlParsed.value
                ? { sourceUrl: sourceUrlParsed.value }
                : {}),
              ...(refNotesParsed.value
                ? { referenceNotes: refNotesParsed.value }
                : {}),
            }
          : undefined;

      snapshot = buildAiTextConfigSnapshot({
        agentId: "nolan",
        channelId: channel.id,
        input: {
          channelDna,
          topicOrReference,
          existingIdeaHistory: (existingIdeas ?? []).map((item) => ({
            title: item.title,
            ...(item.summary ? { summary: item.summary } : {}),
          })),
          desiredCount,
        },
      });
    } else if (agentId === "tifa") {
      let requestedIdeaId: string | null = null;
      if (rawBody.idea_id !== undefined && rawBody.idea_id !== null) {
        if (!isUuidString(rawBody.idea_id)) {
          return workerJsonErrorResponse(
            400,
            "BAD_REQUEST",
            "idea_id harus berupa UUID yang valid."
          );
        }
        requestedIdeaId = rawBody.idea_id.trim();
      }

      let targetDurationSec: { min: number; max: number } | undefined;
      if (
        rawBody.target_duration_sec !== undefined &&
        rawBody.target_duration_sec !== null
      ) {
        if (!isPlainObject(rawBody.target_duration_sec)) {
          return workerJsonErrorResponse(
            400,
            "BAD_REQUEST",
            "target_duration_sec harus berupa objek { min, max }."
          );
        }
        const min = parseBoundedInteger(rawBody.target_duration_sec.min, 15, 180);
        const max = parseBoundedInteger(rawBody.target_duration_sec.max, 15, 180);
        if (min === null || max === null || min > max) {
          return workerJsonErrorResponse(
            400,
            "BAD_REQUEST",
            "target_duration_sec tidak valid (15-180 detik, min <= max)."
          );
        }
        targetDurationSec = { min, max };
      }

      let selectedIdeaRow:
        | {
            id: string;
            title: string;
            summary: string;
            source_url: string | null;
          }
        | null = null;

      if (requestedIdeaId) {
        const { data: ideaRow, error: ideaErr } = await supabase
          .from("ideas_ledger")
          .select("id, channel_id, title, summary, source_url, status")
          .eq("id", requestedIdeaId)
          .eq("channel_id", channel.id)
          .maybeSingle();

        if (ideaErr) {
          return workerJsonErrorResponse(
            500,
            "INTERNAL_ERROR",
            "Gagal membaca ide terpilih dari database."
          );
        }
        if (!ideaRow) {
          return workerJsonErrorResponse(
            404,
            "NOT_FOUND",
            "Ide terpilih tidak ditemukan pada channel episode."
          );
        }
        if (ideaRow.status !== "new" && ideaRow.status !== "selected") {
          return workerJsonErrorResponse(
            409,
            "CONFLICT",
            `Status ide '${ideaRow.status}' tidak memenuhi syarat untuk Tifa (hanya status 'new' atau 'selected' yang diizinkan).`
          );
        }
        selectedIdeaRow = ideaRow;
      } else {
        const { data: latestIdeas, error: ideasErr } = await supabase
          .from("ideas_ledger")
          .select("id, title, summary, source_url")
          .eq("channel_id", channel.id)
          .in("status", ["selected", "new"])
          .order("created_at", { ascending: false })
          .limit(1);

        if (ideasErr) {
          return workerJsonErrorResponse(
            500,
            "INTERNAL_ERROR",
            "Gagal membaca daftar ide channel dari database."
          );
        }
        selectedIdeaRow = latestIdeas?.[0] ?? null;
      }

      if (!selectedIdeaRow) {
        return workerJsonErrorResponse(
          409,
          "CONFLICT",
          "Belum ada ide tersedia untuk ditulis naskahnya oleh Tifa."
        );
      }

      snapshot = buildAiTextConfigSnapshot({
        agentId: "tifa",
        channelId: channel.id,
        ideaId: selectedIdeaRow.id,
        input: {
          channelDna,
          selectedIdea: {
            title: selectedIdeaRow.title,
            summary:
              selectedIdeaRow.summary?.trim() ||
              `Ide episode untuk channel ${channel.name}: ${selectedIdeaRow.title}`,
            sourceReference: selectedIdeaRow.source_url,
          },
          ...(targetDurationSec ? { targetDurationSec } : {}),
        },
      });
    } else if (agentId === "rohan") {
      const finalScript = episode.selected_script?.trim() ?? "";
      if (!finalScript) {
        return workerJsonErrorResponse(
          409,
          "CONFLICT",
          "Naskah final episode belum tersedia untuk Rohan."
        );
      }

      let extraProps: string[] | undefined;
      if (
        rawBody.props_or_locations !== undefined &&
        rawBody.props_or_locations !== null
      ) {
        if (
          !Array.isArray(rawBody.props_or_locations) ||
          rawBody.props_or_locations.length > 30
        ) {
          return workerJsonErrorResponse(
            400,
            "BAD_REQUEST",
            "props_or_locations harus berupa array teks (maks 30 item)."
          );
        }
        extraProps = [];
        for (const item of rawBody.props_or_locations) {
          const sanitizedItem = parseNonEmptyBoundedString(item, 120, {
            allowMultiline: false,
          });
          if (!sanitizedItem) {
            return workerJsonErrorResponse(
              400,
              "BAD_REQUEST",
              "Setiap item props_or_locations harus teks non-kosong satu baris (maks 120 karakter, tanpa karakter kontrol)."
            );
          }
          extraProps.push(sanitizedItem);
        }
      }

      const availableAssets = extractAvailableAssetsFromManifest(
        channel.character_manifest_json,
        extraProps
      );
      if (availableAssets.characters.length === 0) {
        return workerJsonErrorResponse(
          409,
          "CONFLICT",
          "Manifest karakter channel kosong sehingga storyboard Rohan tidak dapat dibuat."
        );
      }

      snapshot = buildAiTextConfigSnapshot({
        agentId: "rohan",
        channelId: channel.id,
        input: {
          channelDna,
          finalScript,
          availableAssets,
        },
      });
    } else {
      const finalScript = episode.selected_script?.trim() ?? "";
      if (!finalScript) {
        return workerJsonErrorResponse(
          409,
          "CONFLICT",
          "Naskah final episode belum tersedia untuk Evelyn."
        );
      }

      const episodeTitleParsed = parseOptionalBoundedString(
        rawBody.episode_title,
        300
      );
      if (!episodeTitleParsed.ok) {
        return workerJsonErrorResponse(
          400,
          "BAD_REQUEST",
          "episode_title tidak valid (maks 300 karakter)."
        );
      }

      const episodeCode = `EP #${episode.episode_number}`;
      const episodeTitle =
        episodeTitleParsed.value ||
        `${channel.name} Episode #${episode.episode_number}`;
      const durationSec = estimateStoryboardDurationSec(episode.storyboard_json);

      snapshot = buildAiTextConfigSnapshot({
        agentId: "evelyn",
        channelId: channel.id,
        input: {
          channelDna,
          finalScript,
          episodeInfo: {
            episodeCode,
            episodeTitle,
            ...(durationSec !== undefined ? { durationSec } : {}),
          },
        },
      });
    }

    // 5. Atomically enqueue via Migration 006 `public.worker_enqueue_job`
    const payloadForRpc: Json = {
      agent_id: agentId,
      config_snapshot: snapshot as unknown as Json,
    };

    const { data, error } = await supabase.rpc("worker_enqueue_job", {
      p_episode_id: episode.id,
      p_job_type: "ai_text",
      p_payload_json: payloadForRpc,
      p_channel_slug: channel.slug,
      p_max_attempts: maxAttempts,
    });

    if (error) {
      return mapWorkerGovernanceRpcError(error);
    }

    if (!isPlainObject(data)) {
      return workerJsonErrorResponse(
        500,
        "INTERNAL_ERROR",
        "Respons enqueue AI Text dari database tidak valid."
      );
    }

    return workerJsonSuccessResponse(
      {
        ok: true,
        ...data,
        agent_id: agentId,
        channel_slug: channel.slug,
        model: DEFAULT_AI_TEXT_MODEL,
        snapshot_version: snapshot.snapshot_version,
      },
      201
    );
  } catch (err) {
    if (err instanceof SnapshotBuilderError) {
      return workerJsonErrorResponse(400, "BAD_REQUEST", err.message);
    }
    console.error(
      "[api/worker/ai-text/enqueue] Unexpected error:",
      err instanceof Error ? err.name : "UNKNOWN_ERROR"
    );
    return workerJsonErrorResponse(
      500,
      "INTERNAL_ERROR",
      "Gagal mengantrekan pekerjaan AI Text."
    );
  }
}
