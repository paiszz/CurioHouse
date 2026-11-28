import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import type {
  Database,
  DbAgentId,
  DbAgentState,
  EpisodeStatus,
  Json,
} from "@/lib/supabase/types";

type ChannelRow = Database["public"]["Tables"]["channels"]["Row"];
type AgentStateRow = Database["public"]["Tables"]["agent_states"]["Row"];
type EpisodeRow = Database["public"]["Tables"]["episodes"]["Row"];
type IdeaRow = Database["public"]["Tables"]["ideas_ledger"]["Row"];

export interface StudioEmployeeDto {
  id: DbAgentId;
  deskNumber: string;
  name: string;
  role: string;
  accentColor: string;
  state: DbAgentState;
  bubbleText: string;
  currentEpisodeId: string | null;
  updatedAt: string;
}

export interface StudioMetricsDto {
  hookScore: number;
  ideaStock: number;
  sceneCount: number;
  durationSec: number;
  hypeScore: number;
  publishedCount: number;
  revisionCount: number;
}

export interface StudioIdeaDto {
  id: string;
  title: string;
  summary: string;
  sourceUrl: string | null;
  status: IdeaRow["status"];
  createdAt: string;
}

export interface StudioEpisodeDto {
  id: string;
  episodeNumber: number;
  status: EpisodeStatus;
  selectedScript: string | null;
  hooks: Json;
  storyboard: Json;
  captions: Json;
  audioUrl: string | null;
  videoUrl: string | null;
  hookScore: number;
  hypeScore: number;
  errorCount: number;
  revisionCount: number;
  updatedAt: string;
}

export interface StudioChannelDto {
  id: string;
  slug: string;
  name: string;
  styleType: ChannelRow["style_type"];
  voiceId: string;
  totalFinishedVideos: number;
  hasActiveEpisode: boolean;
  episodeCode: string;
  episodeTitle: string;
  progressPercent: number;
  waitingApproval: boolean;
  approvalCheckpoint: string | null;
  metrics: StudioMetricsDto;
  latestEpisode: StudioEpisodeDto | null;
  recentIdeas: StudioIdeaDto[];
}

export interface StudioSnapshotDto {
  ok: true;
  mode: "live";
  updatedAt: string;
  fingerprint: string;
  channels: StudioChannelDto[];
  employees: Record<DbAgentId, StudioEmployeeDto>;
}

const AGENT_METADATA: Record<
  DbAgentId,
  { deskNumber: string; defaultName: string; role: string; accentColor: string }
> = {
  boss: {
    deskNumber: "BOS",
    defaultName: "Bos (CEO)",
    role: "Pemberi Misi & Approver",
    accentColor: "#E6B84C",
  },
  nolan: {
    deskNumber: "01",
    defaultName: "Nolan",
    role: "Kepala Riset & Ide",
    accentColor: "#4E7EA8",
  },
  tifa: {
    deskNumber: "02",
    defaultName: "Tifa",
    role: "Penulis Naskah",
    accentColor: "#C85A53",
  },
  rohan: {
    deskNumber: "03",
    defaultName: "Rohan",
    role: "Sutradara Visual",
    accentColor: "#4F9A6A",
  },
  marika: {
    deskNumber: "04",
    defaultName: "Marika",
    role: "Audio & SFX",
    accentColor: "#E6B84C",
  },
  ekko: {
    deskNumber: "05",
    defaultName: "Ekko",
    role: "Video Editor & Render",
    accentColor: "#C85A53",
  },
  evelyn: {
    deskNumber: "06",
    defaultName: "Evelyn",
    role: "Manajer Sosmed",
    accentColor: "#4E7EA8",
  },
};

const ALL_AGENT_IDS: DbAgentId[] = [
  "boss",
  "nolan",
  "tifa",
  "rohan",
  "marika",
  "ekko",
  "evelyn",
];

const NON_ACTIVE_EPISODE_STATUSES = new Set<EpisodeStatus>([
  "approved",
  "published",
  "error",
]);

export function isEpisodeActiveStatus(status: EpisodeStatus): boolean {
  return !NON_ACTIVE_EPISODE_STATUSES.has(status);
}

const EPISODE_PROGRESS_MAP: Record<EpisodeStatus, number> = {
  draft: 10,
  researching: 20,
  scripting: 35,
  storyboarding: 50,
  waiting_script_approval: 60,
  script_approved: 65,
  producing_audio: 75,
  rendering: 85,
  waiting_final_approval: 90,
  revision_requested: 65,
  approved: 95,
  published: 100,
  error: 0,
};

function formatEpisodeCode(slug: string, episodeNumber: number): string {
  const padded = String(episodeNumber).padStart(slug === "lunavault" ? 3 : 2, "0");
  return slug === "lunavault" ? `BERKAS #${padded}` : `EP #${padded}`;
}

function getApprovalCheckpointLabel(status: EpisodeStatus): string | null {
  if (status === "waiting_script_approval") {
    return "Titik Cek 1 · Naskah Tifa & Storyboard Rohan";
  }
  if (status === "waiting_final_approval") {
    return "Titik Cek 2 · Preview Video Ekko & Caption Evelyn";
  }
  return null;
}

function countStoryboardScenes(storyboard: Json): number {
  return Array.isArray(storyboard) ? storyboard.length : 0;
}

export function mapDbToStudioChannels(params: {
  channels: ChannelRow[];
  agentStates: AgentStateRow[];
  episodes: EpisodeRow[];
  ideas: IdeaRow[];
}): {
  channels: StudioChannelDto[];
  employees: Record<DbAgentId, StudioEmployeeDto>;
  updatedAt: string;
  fingerprint: string;
} {
  const { channels, agentStates, episodes, ideas } = params;
  const nowIso = new Date().toISOString();

  // Map 7 actors strictly from agent_states table (defaulting to idle if a row is absent)
  const agentRowMap = new Map<DbAgentId, AgentStateRow>();
  for (const row of agentStates) {
    agentRowMap.set(row.agent_id, row);
  }

  const employees = {} as Record<DbAgentId, StudioEmployeeDto>;
  for (const id of ALL_AGENT_IDS) {
    const meta = AGENT_METADATA[id];
    const row = agentRowMap.get(id);
    employees[id] = {
      id,
      deskNumber: meta.deskNumber,
      name: row?.name ?? meta.defaultName,
      role: meta.role,
      accentColor: meta.accentColor,
      state: row?.state ?? "idle",
      bubbleText: row?.bubble_text ?? "",
      currentEpisodeId: row?.current_episode_id ?? null,
      updatedAt: row?.updated_at ?? nowIso,
    };
  }

  // Group episodes & ideas by channel_id
  const episodesByChannel = new Map<string, EpisodeRow[]>();
  for (const ep of episodes) {
    const list = episodesByChannel.get(ep.channel_id) ?? [];
    list.push(ep);
    episodesByChannel.set(ep.channel_id, list);
  }

  const ideasByChannel = new Map<string, IdeaRow[]>();
  for (const idea of ideas) {
    const list = ideasByChannel.get(idea.channel_id) ?? [];
    list.push(idea);
    ideasByChannel.set(idea.channel_id, list);
  }

  const mappedChannels: StudioChannelDto[] = channels.map((ch) => {
    const chEpisodes = (episodesByChannel.get(ch.id) ?? []).sort(
      (a, b) => b.episode_number - a.episode_number
    );
    const chIdeas = (ideasByChannel.get(ch.id) ?? []).sort((a, b) =>
      b.created_at.localeCompare(a.created_at)
    );

    const latestEp = chEpisodes[0] ?? null;
    const publishedCount = chEpisodes.filter((e) => e.status === "published").length;
    const finishedCount = chEpisodes.filter(
      (e) => e.status === "approved" || e.status === "published"
    ).length;
    const availableIdeaCount = chIdeas.filter(
      (i) => i.status === "new" || i.status === "selected"
    ).length;

    if (!latestEp) {
      return {
        id: ch.id,
        slug: ch.slug,
        name: ch.name,
        styleType: ch.style_type,
        voiceId: ch.voice_id,
        totalFinishedVideos: 0,
        hasActiveEpisode: false,
        episodeCode: "STANDBY",
        episodeTitle: "Belum ada episode aktif",
        progressPercent: 0,
        waitingApproval: false,
        approvalCheckpoint: null,
        metrics: {
          hookScore: 0,
          ideaStock: availableIdeaCount,
          sceneCount: 0,
          durationSec: 0,
          hypeScore: 0,
          publishedCount: 0,
          revisionCount: 0,
        },
        latestEpisode: null,
        recentIdeas: chIdeas.slice(0, 10).map((i) => ({
          id: i.id,
          title: i.title,
          summary: i.summary,
          sourceUrl: i.source_url,
          status: i.status,
          createdAt: i.created_at,
        })),
      };
    }

    const waitingApproval =
      latestEp.status === "waiting_script_approval" ||
      latestEp.status === "waiting_final_approval";
    const hasActiveEpisode = chEpisodes.some((e) =>
      isEpisodeActiveStatus(e.status)
    );
    const sceneCount = countStoryboardScenes(latestEp.storyboard_json);
    const revisionCount =
      typeof latestEp.revision_count === "number" ? latestEp.revision_count : 0;

    return {
      id: ch.id,
      slug: ch.slug,
      name: ch.name,
      styleType: ch.style_type,
      voiceId: ch.voice_id,
      totalFinishedVideos: finishedCount,
      hasActiveEpisode,
      episodeCode: formatEpisodeCode(ch.slug, latestEp.episode_number),
      episodeTitle:
        chIdeas.find((i) => i.status === "selected")?.title ??
        `Episode #${latestEp.episode_number}`,
      progressPercent: EPISODE_PROGRESS_MAP[latestEp.status] ?? 0,
      waitingApproval,
      approvalCheckpoint: getApprovalCheckpointLabel(latestEp.status),
      metrics: {
        hookScore: latestEp.hook_score,
        ideaStock: availableIdeaCount,
        sceneCount,
        durationSec: sceneCount > 0 ? sceneCount * 3 : 0,
        hypeScore: latestEp.hype_score,
        publishedCount,
        revisionCount,
      },
      latestEpisode: {
        id: latestEp.id,
        episodeNumber: latestEp.episode_number,
        status: latestEp.status,
        selectedScript: latestEp.selected_script,
        hooks: latestEp.hooks_json,
        storyboard: latestEp.storyboard_json,
        captions: latestEp.captions_json,
        audioUrl: latestEp.audio_url,
        videoUrl: latestEp.video_url,
        hookScore: latestEp.hook_score,
        hypeScore: latestEp.hype_score,
        errorCount: latestEp.error_count,
        revisionCount,
        updatedAt: latestEp.updated_at,
      },
      recentIdeas: chIdeas.slice(0, 10).map((i) => ({
        id: i.id,
        title: i.title,
        summary: i.summary,
        sourceUrl: i.source_url,
        status: i.status,
        createdAt: i.created_at,
      })),
    };
  });

  // Compute deterministic lightweight fingerprint for future SSE change detection
  const timestamps = [
    ...channels.map((c) => c.updated_at),
    ...agentStates.map((a) => a.updated_at),
    ...episodes.map((e) => e.updated_at),
    ...ideas.map((i) => i.created_at),
  ].sort();

  const latestTs = timestamps[timestamps.length - 1] ?? nowIso;
  const fingerprint = `${latestTs}|c:${channels.length}|a:${agentStates.length}|e:${episodes.length}|i:${ideas.length}`;

  return {
    channels: mappedChannels,
    employees,
    updatedAt: latestTs,
    fingerprint,
  };
}

/**
 * Read-only server-side query fetching live studio state from Supabase.
 * Caller MUST verify CEO PIN session before invoking this function.
 */
export async function fetchStudioSnapshot(): Promise<StudioSnapshotDto> {
  const supabase = createSupabaseAdminClient();

  const [channelsRes, agentsRes, episodesRes, ideasRes] = await Promise.all([
    supabase
      .from("channels")
      .select("*")
      .order("slug", { ascending: true }),
    supabase
      .from("agent_states")
      .select("*")
      .order("agent_id", { ascending: true }),
    supabase
      .from("episodes")
      .select("*")
      .order("episode_number", { ascending: false })
      .limit(50),
    supabase
      .from("ideas_ledger")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(50),
  ]);

  if (channelsRes.error) {
    throw new Error(`channels query failed: ${channelsRes.error.code ?? "DB_ERR"}`);
  }
  if (agentsRes.error) {
    throw new Error(`agent_states query failed: ${agentsRes.error.code ?? "DB_ERR"}`);
  }
  if (episodesRes.error) {
    throw new Error(`episodes query failed: ${episodesRes.error.code ?? "DB_ERR"}`);
  }
  if (ideasRes.error) {
    throw new Error(`ideas_ledger query failed: ${ideasRes.error.code ?? "DB_ERR"}`);
  }

  const mapped = mapDbToStudioChannels({
    channels: channelsRes.data ?? [],
    agentStates: agentsRes.data ?? [],
    episodes: episodesRes.data ?? [],
    ideas: ideasRes.data ?? [],
  });

  return {
    ok: true,
    mode: "live",
    updatedAt: mapped.updatedAt,
    fingerprint: mapped.fingerprint,
    channels: mapped.channels,
    employees: mapped.employees,
  };
}
