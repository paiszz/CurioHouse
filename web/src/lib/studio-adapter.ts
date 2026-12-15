import type {
  AgentId,
  ChannelSimulationData,
  ChannelSlug,
  EmployeeSnapshot,
  HookOption,
  PlatformCaption,
  StoryboardScene,
} from "@/lib/studio-mock";
import type {
  StudioAiTextJobDto,
  StudioChannelDto,
  StudioFallbackAttemptDto,
  StudioFallbackPolicyDto,
  StudioHeavyComputeLeaseDto,
  StudioIdeaDto,
  StudioSnapshotDto,
  StudioWorkerPresenceDto,
} from "@/lib/supabase/studio-repository";
import type { EpisodeStatus, Json } from "@/lib/supabase/types";

export type EpisodeStatusBadgeTone =
  | "neutral"
  | "accent"
  | "approval"
  | "success"
  | "error";

export interface EpisodeStatusPresentation {
  label: string;
  tone: EpisodeStatusBadgeTone;
  blockedActionLabel: string;
  blockedActionHint: string;
  checkpointFallback: string;
}

export interface LiveChannelView extends ChannelSimulationData {
  dbId: string;
  hasActiveEpisode: boolean;
  latestEpisodeId: string | null;
  latestEpisodeStatus: EpisodeStatus | null;
  statusLabel: string;
  statusTone: EpisodeStatusBadgeTone;
  blockedActionLabel: string;
  blockedActionHint: string;
  hasAudioAsset: boolean;
  hasRenderAsset: boolean;
  recentIdeas: StudioIdeaDto[];
}

const CHANNEL_STYLE_METADATA: Record<
  ChannelSlug,
  { tagline: string; styleLabel: string; accentColor: string }
> = {
  distriklol: {
    tagline: "Komedi Absurd · Hybrid 2.5D",
    styleLabel: "3D Low-Poly + 2D Cutout (Kiko, Bara, Pak Kumis)",
    accentColor: "#4E7EA8",
  },
  lunavault: {
    tagline: "Konspirasi & Misteri · Documentary Collage",
    styleLabel: "Papan Arsip Gelap + Benang Merah + Sang Arsiparis",
    accentColor: "#7BA7CC",
  },
};

export function getEpisodeStatusPresentation(
  status: EpisodeStatus | null
): EpisodeStatusPresentation {
  switch (status) {
    case "draft":
      return {
        label: "Draft",
        tone: "accent",
        blockedActionLabel: "Draft Aktif",
        blockedActionHint:
          "Channel sudah memiliki draft episode aktif yang menunggu integrasi agen AI.",
        checkpointFallback:
          "Episode berstatus Draft — menunggu proses riset, naskah, dan storyboard (agen AI belum aktif).",
      };
    case "researching":
      return {
        label: "Riset",
        tone: "accent",
        blockedActionLabel: "Riset Aktif",
        blockedActionHint: "Episode sedang berada pada tahap riset.",
        checkpointFallback: "Episode sedang pada tahap riset ide.",
      };
    case "scripting":
      return {
        label: "Naskah",
        tone: "accent",
        blockedActionLabel: "Naskah Aktif",
        blockedActionHint: "Episode sedang berada pada tahap penulisan naskah.",
        checkpointFallback: "Episode sedang pada tahap penulisan naskah.",
      };
    case "storyboarding":
      return {
        label: "Storyboard",
        tone: "accent",
        blockedActionLabel: "Storyboard Aktif",
        blockedActionHint: "Episode sedang berada pada tahap penyusunan storyboard.",
        checkpointFallback: "Episode sedang pada tahap penyusunan storyboard.",
      };
    case "waiting_script_approval":
      return {
        label: "Menunggu Approval",
        tone: "approval",
        blockedActionLabel: "✓ Review Sekarang",
        blockedActionHint: "Naskah dan storyboard menunggu persetujuan CEO.",
        checkpointFallback: "Titik Cek 1 · Naskah Tifa & Storyboard Rohan",
      };
    case "script_approved":
      return {
        label: "Naskah Disetujui",
        tone: "accent",
        blockedActionLabel: "Menunggu Produksi",
        blockedActionHint:
          "Naskah & storyboard sudah disetujui CEO dan menunggu worker produksi audio/video.",
        checkpointFallback:
          "Naskah & storyboard disetujui CEO — menunggu proses produksi audio & video (worker Phase 2 belum aktif).",
      };
    case "producing_audio":
      return {
        label: "Produksi Audio",
        tone: "accent",
        blockedActionLabel: "Audio Aktif",
        blockedActionHint: "Episode sedang berada pada tahap produksi audio.",
        checkpointFallback: "Episode sedang pada tahap produksi audio.",
      };
    case "rendering":
      return {
        label: "Rendering",
        tone: "accent",
        blockedActionLabel: "Render Aktif",
        blockedActionHint: "Episode sedang berada pada tahap rendering video.",
        checkpointFallback: "Episode sedang pada tahap rendering video.",
      };
    case "waiting_final_approval":
      return {
        label: "Menunggu Approval",
        tone: "approval",
        blockedActionLabel: "✓ Review Sekarang",
        blockedActionHint: "Preview video & caption menunggu persetujuan final CEO.",
        checkpointFallback: "Titik Cek 2 · Preview Video Ekko & Caption Evelyn",
      };
    case "revision_requested":
      return {
        label: "Menunggu Revisi",
        tone: "error",
        blockedActionLabel: "Menunggu Revisi",
        blockedActionHint:
          "Permintaan revisi final sudah dicatat dan menunggu tindak lanjut revisi.",
        checkpointFallback:
          "Revisi final diminta CEO — menunggu tindak lanjut revisi sebelum persetujuan ulang (worker belum aktif).",
      };
    case "approved":
      return {
        label: "Siap Tayang",
        tone: "success",
        blockedActionLabel: "+ Misi Baru",
        blockedActionHint:
          "Episode terakhir sudah disetujui final CEO; channel siap untuk misi baru.",
        checkpointFallback:
          "Persetujuan final CEO tercatat. Episode siap distribusi/publikasi, dan channel terbuka untuk misi baru.",
      };
    case "published":
      return {
        label: "Tayang",
        tone: "success",
        blockedActionLabel: "+ Misi Baru",
        blockedActionHint:
          "Episode terakhir sudah tayang; channel siap untuk misi baru.",
        checkpointFallback:
          "Episode terakhir sudah tayang. Channel siap untuk misi baru.",
      };
    case "error":
      return {
        label: "Perlu Pemulihan",
        tone: "error",
        blockedActionLabel: "+ Misi Baru",
        blockedActionHint:
          "Episode sebelumnya mengalami kendala teknis; channel tidak terkunci dan siap misi baru.",
        checkpointFallback:
          "Episode sebelumnya berstatus Error. Channel tetap terbuka untuk memulai misi baru.",
      };
    default:
      return {
        label: "Standby",
        tone: "neutral",
        blockedActionLabel: "+ Misi Baru",
        blockedActionHint: "Belum ada episode aktif pada channel ini.",
        checkpointFallback: "Belum ada episode yang menunggu persetujuan CEO.",
      };
  }
}

function parseHooksJson(raw: Json): HookOption[] {
  if (!Array.isArray(raw)) return [];
  const parsed: HookOption[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const label = rec.label;
    const text = rec.text;
    const score = rec.score;
    if (
      (label === "A" || label === "B" || label === "C") &&
      typeof text === "string" &&
      typeof score === "number"
    ) {
      parsed.push({
        label,
        text,
        score,
        isWinner: Boolean(rec.isWinner),
      });
    }
  }
  return parsed;
}

function parseStoryboardJson(raw: Json): StoryboardScene[] {
  if (!Array.isArray(raw)) return [];
  const parsed: StoryboardScene[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.timeRange === "string" && typeof rec.character === "string") {
      parsed.push({
        timeRange: rec.timeRange,
        location: typeof rec.location === "string" ? rec.location : "-",
        character: rec.character,
        expressionOrPose:
          typeof rec.expressionOrPose === "string" ? rec.expressionOrPose : "-",
        camera: typeof rec.camera === "string" ? rec.camera : "-",
        highlightText:
          typeof rec.highlightText === "string" ? rec.highlightText : "-",
      });
    }
  }
  return parsed;
}

function parseCaptionsJson(raw: Json): PlatformCaption[] {
  if (!Array.isArray(raw)) return [];
  const validPlatforms = new Set([
    "YouTube Shorts",
    "TikTok",
    "Instagram Reels",
    "Facebook Reels",
  ]);
  const parsed: PlatformCaption[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (
      typeof rec.platform === "string" &&
      validPlatforms.has(rec.platform) &&
      typeof rec.caption === "string"
    ) {
      parsed.push({
        platform: rec.platform as PlatformCaption["platform"],
        title: typeof rec.title === "string" ? rec.title : undefined,
        caption: rec.caption,
        hashtags: typeof rec.hashtags === "string" ? rec.hashtags : "",
      });
    }
  }
  return parsed;
}

function mapIdeaStatus(
  status: StudioChannelDto["recentIdeas"][number]["status"]
): "Dipilih" | "Cadangan" {
  return status === "selected" || status === "used" ? "Dipilih" : "Cadangan";
}

function buildEmployeeMap(
  snapshot: StudioSnapshotDto
): Record<AgentId, EmployeeSnapshot> {
  const ids: AgentId[] = [
    "boss",
    "nolan",
    "tifa",
    "rohan",
    "marika",
    "ekko",
    "evelyn",
  ];
  const map = {} as Record<AgentId, EmployeeSnapshot>;
  for (const id of ids) {
    const emp = snapshot.employees[id];
    map[id] = {
      id: emp.id,
      deskNumber: emp.deskNumber,
      name: emp.name,
      role: emp.role,
      accentColor: emp.accentColor,
      state: emp.state,
      bubbleText: emp.bubbleText || "Standby.",
      summary: emp.currentEpisodeId
        ? `Terhubung dengan episode aktif (status: ${emp.state}).`
        : `Standby di meja ${emp.deskNumber} — menunggu instruksi atau proses agen AI.`,
    };
  }
  return map;
}

export interface StudioAiTextJobView extends StudioAiTextJobDto {
  latestFallbackAttempt: StudioFallbackAttemptDto | null;
  fallbackAttempts: StudioFallbackAttemptDto[];
  remainingFallbackAttempts: number;
  canTriggerManualFallback: boolean;
  fallbackIneligibleReason: string | null;
}

export interface StudioGovernanceView {
  workerPresence: StudioWorkerPresenceDto & {
    hasOnlineWorker: boolean;
    onlineCount: number;
  };
  heavyComputeLease: StudioHeavyComputeLeaseDto & {
    isQuarantined: boolean;
    isLeased: boolean;
  };
  fallbackPolicy: StudioFallbackPolicyDto;
  aiTextJobs: StudioAiTextJobView[];
  aiTextJobsByEpisode: Record<string, StudioAiTextJobView[]>;
  fallbackAttempts: StudioFallbackAttemptDto[];
}

/**
 * Pure read-only adapter mapping `StudioSnapshotDto.governance` into UI-ready
 * governance view models, computing server-grounded manual fallback eligibility
 * strictly from snapshot truth (never from client-side assumptions).
 */
export function mapSnapshotToGovernanceView(
  snapshot: StudioSnapshotDto
): StudioGovernanceView {
  const { governance } = snapshot;
  const maxAttemptsPerJob = governance.fallbackPolicy.maxAttemptsPerJob;

  const onlineCount = governance.workerPresence.workers.filter(
    (w) => w.isOnline
  ).length;

  const activeEpisodeJobCounts = new Map<string, number>();
  for (const job of governance.aiTextJobs) {
    if (job.status === "queued" || job.status === "running") {
      activeEpisodeJobCounts.set(
        job.episodeId,
        (activeEpisodeJobCounts.get(job.episodeId) ?? 0) + 1
      );
    }
  }

  const attemptsByJob = new Map<string, StudioFallbackAttemptDto[]>();
  for (const attempt of governance.fallbackAttempts) {
    const list = attemptsByJob.get(attempt.jobId) ?? [];
    list.push(attempt);
    attemptsByJob.set(attempt.jobId, list);
  }
  for (const list of attemptsByJob.values()) {
    list.sort((a, b) => b.attemptNumber - a.attemptNumber);
  }

  const aiTextJobs: StudioAiTextJobView[] = governance.aiTextJobs.map((job) => {
    const jobAttempts = attemptsByJob.get(job.id) ?? [];
    const latestFallbackAttempt = jobAttempts[0] ?? null;
    const remainingFallbackAttempts = Math.max(
      0,
      maxAttemptsPerJob - job.fallbackCount
    );
    const hasActiveOrDrainingAttempt = jobAttempts.some(
      (a) =>
        a.status === "claimed" ||
        a.status === "running" ||
        a.status === "draining"
    );
    const hasActiveSiblingJob =
      (activeEpisodeJobCounts.get(job.episodeId) ?? 0) > 0;

    let fallbackIneligibleReason: string | null = null;
    if (job.status !== "failed") {
      fallbackIneligibleReason =
        "Manual fallback hanya tersedia untuk pekerjaan AI Text berstatus gagal.";
    } else if (job.isLocked) {
      fallbackIneligibleReason =
        "Pekerjaan masih terkunci oleh worker dan belum dapat dialihkan.";
    } else if (job.fallbackCount >= maxAttemptsPerJob) {
      fallbackIneligibleReason =
        "Batas maksimal 2 percobaan manual fallback telah tercapai.";
    } else if (hasActiveSiblingJob) {
      fallbackIneligibleReason =
        "Masih ada pekerjaan AI Text lain yang sedang antre atau berjalan untuk episode ini.";
    } else if (hasActiveOrDrainingAttempt) {
      fallbackIneligibleReason =
        latestFallbackAttempt?.status === "draining"
          ? "Percobaan fallback sebelumnya masih dalam masa pendinginan (draining)."
          : "Percobaan manual fallback untuk pekerjaan ini masih berlangsung.";
    }

    return {
      ...job,
      latestFallbackAttempt,
      fallbackAttempts: jobAttempts,
      remainingFallbackAttempts,
      canTriggerManualFallback: fallbackIneligibleReason === null,
      fallbackIneligibleReason,
    };
  });

  const aiTextJobsByEpisode: Record<string, StudioAiTextJobView[]> = {};
  for (const jobView of aiTextJobs) {
    const bucket = aiTextJobsByEpisode[jobView.episodeId] ?? [];
    bucket.push(jobView);
    aiTextJobsByEpisode[jobView.episodeId] = bucket;
  }

  return {
    workerPresence: {
      ...governance.workerPresence,
      hasOnlineWorker: onlineCount > 0,
      onlineCount,
    },
    heavyComputeLease: {
      ...governance.heavyComputeLease,
      isQuarantined: governance.heavyComputeLease.status === "quarantined",
      isLeased: governance.heavyComputeLease.status === "leased",
    },
    fallbackPolicy: governance.fallbackPolicy,
    aiTextJobs,
    aiTextJobsByEpisode,
    fallbackAttempts: governance.fallbackAttempts,
  };
}

/**
 * Pure adapter converting a live `StudioSnapshotDto` from Supabase into the
 * UI view model consumed by CurioHouse components — with ZERO mock injection.
 */
export function mapSnapshotToLiveChannels(
  snapshot: StudioSnapshotDto
): Partial<Record<ChannelSlug, LiveChannelView>> {
  const employees = buildEmployeeMap(snapshot);
  const result: Partial<Record<ChannelSlug, LiveChannelView>> = {};

  for (const ch of snapshot.channels) {
    if (ch.slug !== "distriklol" && ch.slug !== "lunavault") continue;
    const slug: ChannelSlug = ch.slug;
    const visualMeta = CHANNEL_STYLE_METADATA[slug];
    const ep = ch.latestEpisode;
    const statusMeta = getEpisodeStatusPresentation(ep?.status ?? null);

    const scriptLines = ep?.selectedScript
      ? ep.selectedScript
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
      : [];

    const audioStatusNote = ep?.audioUrl
      ? "Audio tersedia"
      : ep?.status === "script_approved"
        ? "Menunggu antrean worker audio (Phase 2)"
        : "Belum diproduksi";

    const renderStatusNote = ep?.videoUrl
      ? "File video tersedia di Supabase Storage."
      : ep?.status === "script_approved"
        ? "Naskah disetujui CEO — menunggu proses produksi audio & render video (worker lokal Phase 2 belum aktif)."
        : ep?.status === "revision_requested"
          ? "Menunggu tindak lanjut revisi final sebelum render ulang."
          : "Belum ada hasil render video di database (menunggu worker lokal Phase 2).";

    result[slug] = {
      dbId: ch.id,
      slug,
      name: ch.name,
      tagline: visualMeta.tagline,
      styleLabel: visualMeta.styleLabel,
      accentColor: visualMeta.accentColor,
      totalFinishedVideos: ch.totalFinishedVideos,
      hasActiveEpisode: ch.hasActiveEpisode,
      latestEpisodeId: ep?.id ?? null,
      latestEpisodeStatus: ep?.status ?? null,
      statusLabel: statusMeta.label,
      statusTone: statusMeta.tone,
      blockedActionLabel: statusMeta.blockedActionLabel,
      blockedActionHint: statusMeta.blockedActionHint,
      hasAudioAsset: Boolean(ep?.audioUrl),
      hasRenderAsset: Boolean(ep?.videoUrl),
      recentIdeas: ch.recentIdeas.map((idea) => ({ ...idea })),
      episodeCode: ch.episodeCode,
      episodeTitle: ch.episodeTitle,
      progressPercent: ch.progressPercent,
      waitingApproval: ch.waitingApproval,
      approvalCheckpoint:
        ch.approvalCheckpoint ?? statusMeta.checkpointFallback,
      metrics: { ...ch.metrics },
      employees,
      deliverables: {
        nolanIdeas: ch.recentIdeas.map((idea) => ({
          title: idea.title,
          angle: idea.summary || "Belum ada ringkasan riset.",
          score: 0,
          status: mapIdeaStatus(idea.status),
        })),
        tifaHooks: ep ? parseHooksJson(ep.hooks) : [],
        tifaScript: scriptLines,
        rohanScenes: ep ? parseStoryboardJson(ep.storyboard) : [],
        marikaAudio: {
          voiceId: ch.voiceId,
          tempo: audioStatusNote,
          bgm: ep?.audioUrl ? "Tercampur di file audio" : "Belum diproduksi",
          sfxList: [],
          wordTimestampsCount: 0,
        },
        ekkoRender: {
          resolution: "1080 × 1920 (9:16)",
          engine:
            ch.styleType === "hybrid_25d"
              ? "Remotion + Three.js (Hybrid 2.5D)"
              : "Remotion Documentary Collage",
          progress: ep?.videoUrl ? 100 : 0,
          estimatedSizeMb: 0,
          statusNote: renderStatusNote,
        },
        evelynCaptions: ep ? parseCaptionsJson(ep.captions) : [],
      },
    };
  }

  return result;
}
