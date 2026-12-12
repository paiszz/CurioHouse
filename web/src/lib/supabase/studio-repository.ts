import "server-only";
import { createHash } from "node:crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/server";
import type {
  Database,
  DbAgentId,
  DbAgentState,
  EpisodeStatus,
  Json,
  WorkerFallbackAttemptStatus,
  WorkerFallbackProvider,
  WorkerFallbackTerminationState,
  WorkerJobStatus,
  WorkerPresenceStatus,
  WorkerResourceLeaseStatus,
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

export interface StudioWorkerPresenceItemDto {
  workerId: string;
  reportedStatus: WorkerPresenceStatus;
  effectiveStatus: WorkerPresenceStatus;
  isOnline: boolean;
  quarantined: boolean;
  lastSeenAt: string;
}

export interface StudioWorkerPresenceDto {
  offlineThresholdSeconds: number;
  workers: StudioWorkerPresenceItemDto[];
}

export interface StudioHeavyComputeLeaseDto {
  resourceKey: "heavy_compute";
  status: WorkerResourceLeaseStatus;
  fencingToken: number;
  holderWorkerId: string | null;
  holderJobId: string | null;
  leaseExpiresAt: string | null;
  quarantineId: string | null;
  quarantineEpoch: number;
  quarantineReason: string | null;
  quarantinedAt: string | null;
  updatedAt: string;
}

export type StudioAiTextAgentId = "nolan" | "tifa" | "rohan" | "evelyn";

export interface StudioAiTextJobDto {
  id: string;
  episodeId: string;
  agentId: StudioAiTextAgentId;
  status: WorkerJobStatus;
  attempts: number;
  maxAttempts: number;
  fallbackCount: number;
  isLocked: boolean;
  lastError: string | null;
  providerUsed: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StudioFallbackAttemptDto {
  attemptId: string;
  jobId: string;
  episodeId: string;
  agentId: StudioAiTextAgentId;
  attemptNumber: number;
  status: WorkerFallbackAttemptStatus;
  providerTerminationState: WorkerFallbackTerminationState;
  providerUsed: WorkerFallbackProvider | null;
  leaseExpiresAt: string;
  drainUntil: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  claimedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
}

export interface StudioFallbackPolicyDto {
  perProviderTimeoutSeconds: number;
  providerCount: number;
  nominalHttpBudgetSeconds: number;
  defaultLeaseTtlSeconds: number;
  gracePeriodSeconds: number;
  maxAttemptsPerJob: 2;
  updatedAt: string;
}

export interface StudioGovernanceDto {
  workerPresence: StudioWorkerPresenceDto;
  heavyComputeLease: StudioHeavyComputeLeaseDto;
  aiTextJobs: StudioAiTextJobDto[];
  fallbackAttempts: StudioFallbackAttemptDto[];
  fallbackPolicy: StudioFallbackPolicyDto;
}

export interface StudioSnapshotDto {
  ok: true;
  mode: "live";
  updatedAt: string;
  fingerprint: string;
  channels: StudioChannelDto[];
  employees: Record<DbAgentId, StudioEmployeeDto>;
  governance: StudioGovernanceDto;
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

const VALID_AI_TEXT_AGENT_IDS = new Set<StudioAiTextAgentId>([
  "nolan",
  "tifa",
  "rohan",
  "evelyn",
]);

const VALID_PRESENCE_STATUSES = new Set<WorkerPresenceStatus>([
  "online",
  "offline",
  "busy",
]);

const WORKER_PRESENCE_OFFLINE_THRESHOLD_SECONDS = 90;
const GOVERNANCE_LIST_LIMIT = 50;

function sanitizeShortDiagnostic(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/\0/g, "").replace(/\r\n|\r|\n/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.slice(0, 500);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function parseWorkerPresenceRpcPayload(
  raw: unknown
): StudioWorkerPresenceDto {
  if (!isPlainRecord(raw)) {
    throw new Error("worker_get_presence_status returned non-object payload");
  }
  const threshold = raw.offline_threshold_seconds;
  if (
    typeof threshold !== "number" ||
    !Number.isInteger(threshold) ||
    threshold < 30 ||
    threshold > 3600
  ) {
    throw new Error("worker_get_presence_status returned invalid threshold");
  }
  if (!Array.isArray(raw.workers)) {
    throw new Error("worker_get_presence_status returned non-array workers");
  }

  const workers: StudioWorkerPresenceItemDto[] = [];
  for (const item of raw.workers) {
    if (!isPlainRecord(item)) {
      throw new Error("worker_get_presence_status returned malformed worker item");
    }
    const workerId = typeof item.worker_id === "string" ? item.worker_id.trim() : "";
    const reportedStatus =
      typeof item.reported_status === "string" ? item.reported_status.trim() : "";
    const effectiveStatus =
      typeof item.effective_status === "string" ? item.effective_status.trim() : "";
    const isOnline = item.is_online;
    const quarantined = item.quarantined;
    const lastSeenAt = typeof item.last_seen_at === "string" ? item.last_seen_at : "";

    if (
      !workerId ||
      !VALID_PRESENCE_STATUSES.has(reportedStatus as WorkerPresenceStatus) ||
      !VALID_PRESENCE_STATUSES.has(effectiveStatus as WorkerPresenceStatus) ||
      typeof isOnline !== "boolean" ||
      typeof quarantined !== "boolean" ||
      !lastSeenAt
    ) {
      throw new Error("worker_get_presence_status returned invalid worker entry");
    }

    workers.push({
      workerId,
      reportedStatus: reportedStatus as WorkerPresenceStatus,
      effectiveStatus: effectiveStatus as WorkerPresenceStatus,
      isOnline,
      quarantined,
      lastSeenAt,
    });
  }

  return {
    offlineThresholdSeconds: threshold,
    workers,
  };
}

export interface RawHeavyComputeLeaseRow {
  resource_key: "heavy_compute";
  status: WorkerResourceLeaseStatus;
  fencing_token: number;
  holder_worker_id: string | null;
  holder_job_id: string | null;
  lease_expires_at: string | null;
  quarantine_id: string | null;
  quarantine_epoch: number;
  quarantine_reason: string | null;
  quarantined_at: string | null;
  updated_at: string;
}

export interface RawAiTextJobRow {
  id: string;
  episode_id: string;
  job_type: string;
  status: WorkerJobStatus;
  attempts: number;
  max_attempts: number;
  fallback_count: number;
  locked_by: string | null;
  last_error: string | null;
  provider_used: string | null;
  payload_json: Json;
  created_at: string;
  updated_at: string;
}

export interface RawFallbackAttemptRow {
  attempt_id: string;
  job_id: string;
  episode_id: string;
  agent_id: StudioAiTextAgentId;
  attempt_number: number;
  status: WorkerFallbackAttemptStatus;
  provider_termination_state: WorkerFallbackTerminationState;
  provider_used: WorkerFallbackProvider | null;
  lease_expires_at: string;
  drain_until: string | null;
  error_code: string | null;
  error_message: string | null;
  claimed_at: string;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string;
}

export interface RawFallbackPolicyRow {
  policy_key: "manual_3tier";
  per_provider_timeout_seconds: number;
  provider_count: number;
  nominal_http_budget_seconds: number;
  default_lease_ttl_seconds: number;
  grace_period_seconds: number;
  updated_at: string;
}

export function mapRawGovernanceToDto(params: {
  workerPresenceRaw: unknown;
  heavyComputeLease: RawHeavyComputeLeaseRow | null;
  aiTextJobs: RawAiTextJobRow[];
  fallbackAttempts: RawFallbackAttemptRow[];
  fallbackPolicy: RawFallbackPolicyRow | null;
}): StudioGovernanceDto {
  const workerPresence = parseWorkerPresenceRpcPayload(params.workerPresenceRaw);

  if (!params.heavyComputeLease || params.heavyComputeLease.resource_key !== "heavy_compute") {
    throw new Error("heavy_compute lease row missing");
  }
  const lease = params.heavyComputeLease;
  const heavyComputeLease: StudioHeavyComputeLeaseDto = {
    resourceKey: "heavy_compute",
    status: lease.status,
    fencingToken: lease.fencing_token,
    holderWorkerId: lease.holder_worker_id,
    holderJobId: lease.holder_job_id,
    leaseExpiresAt: lease.lease_expires_at,
    quarantineId: lease.quarantine_id,
    quarantineEpoch: lease.quarantine_epoch,
    quarantineReason: sanitizeShortDiagnostic(lease.quarantine_reason),
    quarantinedAt: lease.quarantined_at,
    updatedAt: lease.updated_at,
  };

  if (!params.fallbackPolicy || params.fallbackPolicy.policy_key !== "manual_3tier") {
    throw new Error("manual_3tier fallback policy row missing");
  }
  const pol = params.fallbackPolicy;
  const fallbackPolicy: StudioFallbackPolicyDto = {
    perProviderTimeoutSeconds: pol.per_provider_timeout_seconds,
    providerCount: pol.provider_count,
    nominalHttpBudgetSeconds: pol.nominal_http_budget_seconds,
    defaultLeaseTtlSeconds: pol.default_lease_ttl_seconds,
    gracePeriodSeconds: pol.grace_period_seconds,
    maxAttemptsPerJob: 2,
    updatedAt: pol.updated_at,
  };

  // Validate job_type === 'ai_text' and strictly validate payload_json.agent_id
  const aiTextJobs: StudioAiTextJobDto[] = [];
  for (const row of params.aiTextJobs) {
    if (row.job_type !== "ai_text") continue;
    const rawAgentId =
      isPlainRecord(row.payload_json) && typeof row.payload_json.agent_id === "string"
        ? row.payload_json.agent_id.trim().toLowerCase()
        : "";
    if (!VALID_AI_TEXT_AGENT_IDS.has(rawAgentId as StudioAiTextAgentId)) {
      continue;
    }

    aiTextJobs.push({
      id: row.id,
      episodeId: row.episode_id,
      agentId: rawAgentId as StudioAiTextAgentId,
      status: row.status,
      attempts: row.attempts,
      maxAttempts: row.max_attempts,
      fallbackCount: row.fallback_count,
      isLocked: typeof row.locked_by === "string" && row.locked_by.trim().length > 0,
      lastError: sanitizeShortDiagnostic(row.last_error),
      providerUsed:
        typeof row.provider_used === "string" && row.provider_used.trim().length > 0
          ? row.provider_used.trim().toLowerCase()
          : null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  }

  const fallbackAttempts: StudioFallbackAttemptDto[] = [];
  for (const row of params.fallbackAttempts) {
    if (!VALID_AI_TEXT_AGENT_IDS.has(row.agent_id)) continue;
    fallbackAttempts.push({
      attemptId: row.attempt_id,
      jobId: row.job_id,
      episodeId: row.episode_id,
      agentId: row.agent_id,
      attemptNumber: row.attempt_number,
      status: row.status,
      providerTerminationState: row.provider_termination_state,
      providerUsed: row.provider_used,
      leaseExpiresAt: row.lease_expires_at,
      drainUntil: row.drain_until,
      errorCode: sanitizeShortDiagnostic(row.error_code),
      errorMessage: sanitizeShortDiagnostic(row.error_message),
      claimedAt: row.claimed_at,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      updatedAt: row.updated_at,
    });
  }

  return {
    workerPresence,
    heavyComputeLease,
    aiTextJobs,
    fallbackAttempts,
    fallbackPolicy,
  };
}

export function computeGovernanceFingerprintDigest(
  governance: StudioGovernanceDto
): string {
  const workersCanonical = [...governance.workerPresence.workers]
    .sort((a, b) => a.workerId.localeCompare(b.workerId))
    .map(
      (w) =>
        `${w.workerId}|${w.reportedStatus}|${w.effectiveStatus}|${w.isOnline ? 1 : 0}|${w.quarantined ? 1 : 0}|${w.lastSeenAt}`
    )
    .join(";");

  const l = governance.heavyComputeLease;
  const leaseCanonical = [
    l.status,
    l.fencingToken,
    l.holderWorkerId ?? "",
    l.holderJobId ?? "",
    l.leaseExpiresAt ?? "",
    l.quarantineId ?? "",
    l.quarantineEpoch,
    l.quarantinedAt ?? "",
    l.updatedAt,
  ].join("|");

  const jobsCanonical = [...governance.aiTextJobs]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(
      (j) =>
        `${j.id}|${j.episodeId}|${j.agentId}|${j.status}|${j.attempts}|${j.maxAttempts}|${j.fallbackCount}|${j.isLocked ? 1 : 0}|${j.providerUsed ?? ""}|${j.updatedAt}`
    )
    .join(";");

  const attemptsCanonical = [...governance.fallbackAttempts]
    .sort((a, b) => a.attemptId.localeCompare(b.attemptId))
    .map(
      (a) =>
        `${a.attemptId}|${a.jobId}|${a.attemptNumber}|${a.status}|${a.providerTerminationState}|${a.providerUsed ?? ""}|${a.leaseExpiresAt}|${a.drainUntil ?? ""}|${a.errorCode ?? ""}|${a.updatedAt}`
    )
    .join(";");

  const p = governance.fallbackPolicy;
  const policyCanonical = [
    p.perProviderTimeoutSeconds,
    p.providerCount,
    p.nominalHttpBudgetSeconds,
    p.defaultLeaseTtlSeconds,
    p.gracePeriodSeconds,
    p.maxAttemptsPerJob,
    p.updatedAt,
  ].join("|");

  const payload = [
    `wp:${governance.workerPresence.offlineThresholdSeconds}:${workersCanonical}`,
    `hl:${leaseCanonical}`,
    `aj:${jobsCanonical}`,
    `fa:${attemptsCanonical}`,
    `fp:${policyCanonical}`,
  ].join("\n");

  return createHash("sha256").update(payload, "utf8").digest("hex").slice(0, 24);
}

export function mapDbToStudioChannels(params: {
  channels: ChannelRow[];
  agentStates: AgentStateRow[];
  episodes: EpisodeRow[];
  ideas: IdeaRow[];
  governance?: StudioGovernanceDto;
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

  // Compute deterministic lightweight fingerprint for SSE change detection
  const timestamps = [
    ...channels.map((c) => c.updated_at),
    ...agentStates.map((a) => a.updated_at),
    ...episodes.map((e) => e.updated_at),
    ...ideas.map((i) => i.created_at),
  ].sort();

  const latestTs = timestamps[timestamps.length - 1] ?? nowIso;
  const baseFingerprint = `${latestTs}|c:${channels.length}|a:${agentStates.length}|e:${episodes.length}|i:${ideas.length}`;
  const fingerprint = params.governance
    ? `${baseFingerprint}|g:${computeGovernanceFingerprintDigest(params.governance)}`
    : baseFingerprint;

  return {
    channels: mappedChannels,
    employees,
    updatedAt: latestTs,
    fingerprint,
  };
}

/**
 * Read-only server-side query fetching live studio state + governance projection
 * from Supabase. Fail-closed: if ANY core or governance source fails, throws an
 * error so callers/SSE never emit a misleading partial snapshot.
 *
 * Caller MUST verify CEO PIN session before invoking this function.
 */
export async function fetchStudioSnapshot(): Promise<StudioSnapshotDto> {
  const supabase = createSupabaseAdminClient();

  const [
    channelsRes,
    agentsRes,
    episodesRes,
    ideasRes,
    presenceRes,
    leaseRes,
    aiTextJobsRes,
    fallbackAttemptsRes,
    fallbackPolicyRes,
  ] = await Promise.all([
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
    supabase.rpc("worker_get_presence_status", {
      p_worker_id: null,
      p_offline_threshold_seconds: WORKER_PRESENCE_OFFLINE_THRESHOLD_SECONDS,
    }),
    supabase
      .from("worker_resource_leases")
      .select(
        "resource_key, status, fencing_token, holder_worker_id, holder_job_id, lease_expires_at, quarantine_id, quarantine_epoch, quarantine_reason, quarantined_at, updated_at"
      )
      .eq("resource_key", "heavy_compute")
      .maybeSingle(),
    supabase
      .from("worker_jobs")
      .select(
        "id, episode_id, job_type, status, attempts, max_attempts, fallback_count, locked_by, last_error, provider_used, payload_json, created_at, updated_at"
      )
      .eq("job_type", "ai_text")
      .order("created_at", { ascending: false })
      .limit(GOVERNANCE_LIST_LIMIT),
    supabase
      .from("worker_fallback_attempts")
      .select(
        "attempt_id, job_id, episode_id, agent_id, attempt_number, status, provider_termination_state, provider_used, lease_expires_at, drain_until, error_code, error_message, claimed_at, started_at, finished_at, updated_at"
      )
      .order("created_at", { ascending: false })
      .limit(GOVERNANCE_LIST_LIMIT),
    supabase
      .from("worker_fallback_policy")
      .select(
        "policy_key, per_provider_timeout_seconds, provider_count, nominal_http_budget_seconds, default_lease_ttl_seconds, grace_period_seconds, updated_at"
      )
      .eq("policy_key", "manual_3tier")
      .maybeSingle(),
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
  if (presenceRes.error) {
    throw new Error(
      `worker_get_presence_status RPC failed: ${presenceRes.error.code ?? "DB_ERR"}`
    );
  }
  if (leaseRes.error) {
    throw new Error(
      `worker_resource_leases query failed: ${leaseRes.error.code ?? "DB_ERR"}`
    );
  }
  if (aiTextJobsRes.error) {
    throw new Error(
      `worker_jobs ai_text query failed: ${aiTextJobsRes.error.code ?? "DB_ERR"}`
    );
  }
  if (fallbackAttemptsRes.error) {
    throw new Error(
      `worker_fallback_attempts query failed: ${fallbackAttemptsRes.error.code ?? "DB_ERR"}`
    );
  }
  if (fallbackPolicyRes.error) {
    throw new Error(
      `worker_fallback_policy query failed: ${fallbackPolicyRes.error.code ?? "DB_ERR"}`
    );
  }

  const governance = mapRawGovernanceToDto({
    workerPresenceRaw: presenceRes.data,
    heavyComputeLease: (leaseRes.data ?? null) as RawHeavyComputeLeaseRow | null,
    aiTextJobs: (aiTextJobsRes.data ?? []) as RawAiTextJobRow[],
    fallbackAttempts: (fallbackAttemptsRes.data ?? []) as RawFallbackAttemptRow[],
    fallbackPolicy: (fallbackPolicyRes.data ?? null) as RawFallbackPolicyRow | null,
  });

  const mapped = mapDbToStudioChannels({
    channels: channelsRes.data ?? [],
    agentStates: agentsRes.data ?? [],
    episodes: episodesRes.data ?? [],
    ideas: ideasRes.data ?? [],
    governance,
  });

  return {
    ok: true,
    mode: "live",
    updatedAt: mapped.updatedAt,
    fingerprint: mapped.fingerprint,
    channels: mapped.channels,
    employees: mapped.employees,
    governance,
  };
}
