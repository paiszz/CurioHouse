"use client";

import { useState } from "react";
import type { StudioGovernanceView } from "@/lib/studio-adapter";
import type { StreamConnectionStatus } from "@/hooks/use-studio-stream";
import type {
  StudioAiTextAgentId,
  StudioIdeaDto,
} from "@/lib/supabase/studio-repository";
import type {
  WorkerPresenceStatus,
  WorkerResourceLeaseStatus,
} from "@/lib/supabase/types";

export interface CeoGovernanceFeedback {
  tone: "success" | "error";
  message: string;
}

export interface CeoGovernanceActionProps {
  activeEpisodeId: string | null;
  activeEpisodeCode: string;
  availableIdeas?: StudioIdeaDto[];
  isEnqueueing: boolean;
  enqueueFeedback: CeoGovernanceFeedback | null;
  onEnqueueAiText: (payload: {
    agentId: StudioAiTextAgentId;
    topic?: string;
    ideaId?: string;
  }) => void;
  isEnqueueingAudio?: boolean;
  enqueueAudioFeedback?: CeoGovernanceFeedback | null;
  onEnqueueMarikaAudio?: () => void;
  isEnqueueingRender?: boolean;
  enqueueRenderFeedback?: CeoGovernanceFeedback | null;
  onEnqueueEkkoRender?: () => void;
  isClearingQuarantine: boolean;
  clearQuarantineFeedback: CeoGovernanceFeedback | null;
  onOpenClearQuarantine: () => void;
  isRunningManualFallback?: boolean;
  runningManualFallbackJobId?: string | null;
  manualFallbackFeedback?: CeoGovernanceFeedback | null;
  onOpenManualFallback?: (jobId: string) => void;
  isRecoveringStaleFallbacks?: boolean;
  recoverStaleFeedback?: CeoGovernanceFeedback | null;
  onRecoverStaleFallbacks?: () => void;
}

interface GovernanceOverviewCardProps {
  governance: StudioGovernanceView | null;
  connectionStatus?: StreamConnectionStatus;
  error?: string | null;
  snapshotUpdatedAt?: string | null;
  ceoActions?: CeoGovernanceActionProps;
  defaultAiAgent?: StudioAiTextAgentId;
}

export function filterEligibleTifaIdeas(
  ideas: readonly StudioIdeaDto[] | undefined
): StudioIdeaDto[] {
  if (!ideas || ideas.length === 0) return [];
  return ideas.filter(
    (idea) => idea.status === "new" || idea.status === "selected"
  );
}

export function resolveEffectiveTifaIdeaId(
  selectedIdeaId: string,
  eligibleIdeas: readonly StudioIdeaDto[]
): string {
  if (eligibleIdeas.length === 0) return "";
  if (
    selectedIdeaId &&
    eligibleIdeas.some((idea) => idea.id === selectedIdeaId)
  ) {
    return selectedIdeaId;
  }
  return eligibleIdeas[0].id;
}

export function formatTifaIdeaOptionLabel(
  idea: Pick<StudioIdeaDto, "status" | "title">
): string {
  const statusTag = idea.status === "selected" ? "[DIPILIH]" : "[BARU]";
  return `${statusTag} ${idea.title}`;
}

const AI_TEXT_AGENT_OPTIONS: Array<{
  id: StudioAiTextAgentId;
  label: string;
}> = [
  { id: "nolan", label: "Nolan (Riset)" },
  { id: "tifa", label: "Tifa (Naskah)" },
  { id: "rohan", label: "Rohan (Storyboard)" },
  { id: "evelyn", label: "Evelyn (Caption)" },
];

const PRESENCE_BADGE: Record<
  WorkerPresenceStatus,
  { label: string; dot: string; bg: string; border: string }
> = {
  online: {
    label: "Online",
    dot: "var(--ch-success-green)",
    bg: "rgba(79, 154, 106, 0.16)",
    border: "rgba(79, 154, 106, 0.48)",
  },
  busy: {
    label: "Busy",
    dot: "var(--ch-accent-blue)",
    bg: "rgba(78, 126, 168, 0.16)",
    border: "rgba(78, 126, 168, 0.5)",
  },
  offline: {
    label: "Offline",
    dot: "var(--ch-neutral-muted)",
    bg: "rgba(110, 116, 126, 0.14)",
    border: "rgba(110, 116, 126, 0.42)",
  },
};

const LEASE_BADGE: Record<
  WorkerResourceLeaseStatus,
  { label: string; dot: string; bg: string; border: string }
> = {
  free: {
    label: "Free",
    dot: "var(--ch-success-green)",
    bg: "rgba(79, 154, 106, 0.16)",
    border: "rgba(79, 154, 106, 0.48)",
  },
  leased: {
    label: "Leased",
    dot: "var(--ch-accent-blue)",
    bg: "rgba(78, 126, 168, 0.16)",
    border: "rgba(78, 126, 168, 0.5)",
  },
  quarantined: {
    label: "Quarantined",
    dot: "var(--ch-error-red)",
    bg: "rgba(200, 90, 83, 0.2)",
    border: "rgba(200, 90, 83, 0.6)",
  },
};

function formatCompactId(value: string | null | undefined): string {
  if (!value) return "—";
  return value.length > 14 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value;
}

function formatIsoTimestamp(value: string | null | undefined): string {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "—";
  const iso = parsed.toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;
}

export function GovernanceOverviewCard({
  governance,
  connectionStatus = "live",
  error = null,
  snapshotUpdatedAt = null,
  ceoActions,
  defaultAiAgent = "nolan",
}: GovernanceOverviewCardProps) {
  const [selectedAiAgent, setSelectedAiAgent] =
    useState<StudioAiTextAgentId>(defaultAiAgent);
  const [nolanTopic, setNolanTopic] = useState("");
  const [selectedIdeaId, setSelectedIdeaId] = useState("");

  const eligibleTifaIdeas = filterEligibleTifaIdeas(ceoActions?.availableIdeas);
  const effectiveSelectedIdeaId = resolveEffectiveTifaIdeaId(
    selectedIdeaId,
    eligibleTifaIdeas
  );
  const selectedTifaIdea =
    eligibleTifaIdeas.find((idea) => idea.id === effectiveSelectedIdeaId) ?? null;
  const isTifaMissingEligibleIdea =
    selectedAiAgent === "tifa" && !effectiveSelectedIdeaId;
  if (!governance) {
    if (connectionStatus === "loading") {
      return (
        <section
          aria-label="Status Governance Studio"
          data-testid="governance-overview-loading"
          className="ch-card bg-[var(--ch-channel-card,var(--ch-surface-card))] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-card)] rounded-[var(--ch-radius-sm)] p-3 text-xs space-y-1.5"
        >
          <p className="ch-font-display text-[9px] text-[var(--ch-channel-accent)]">
            GOVERNANCE STUDIO
          </p>
          <p className="text-[var(--ch-channel-text-muted)]">
            Memuat status worker presence, lease heavy compute, dan kebijakan fallback...
          </p>
        </section>
      );
    }

    return (
      <section
        aria-label="Status Governance Studio"
        data-testid="governance-overview-error"
        className="ch-card bg-[var(--ch-channel-card,var(--ch-surface-card))] border border-[var(--ch-error-red)]/55 shadow-[var(--ch-shadow-card)] rounded-[var(--ch-radius-sm)] p-3 text-xs space-y-1.5"
      >
        <p className="ch-font-display text-[9px] text-[var(--ch-error-red)]">
          GOVERNANCE TIDAK TERSEDIA
        </p>
        <p className="text-[var(--ch-channel-text-muted)] leading-relaxed">
          {error ?? "Data governance studio belum tersedia dari snapshot server."}
        </p>
      </section>
    );
  }

  const { workerPresence, heavyComputeLease, fallbackPolicy } = governance;
  const leaseBadge = LEASE_BADGE[heavyComputeLease.status];
  const isStaleStream =
    connectionStatus === "reconnecting" ||
    connectionStatus === "paused" ||
    connectionStatus === "error";

  return (
    <section
      aria-label="Status Governance Studio"
      data-testid="governance-overview-card"
      className="space-y-2.5"
    >
      {isStaleStream ? (
        <div
          data-testid="governance-stale-banner"
          className="rounded-[var(--ch-radius-sm)] border border-[var(--ch-approval-yellow)]/60 bg-[var(--ch-approval-yellow)]/14 px-3 py-2 text-[11px] text-[var(--ch-channel-text)]"
        >
          <p className="font-semibold">
            {connectionStatus === "error"
              ? "Koneksi SSE terputus — menampilkan snapshot governance terakhir."
              : connectionStatus === "paused"
                ? "Aliran SSE dijeda — data governance dapat tertinggal."
                : "Menyambung ulang ke SSE — menampilkan snapshot governance terakhir."}
          </p>
          {snapshotUpdatedAt ? (
            <p className="ch-font-meta text-[10px] text-[var(--ch-channel-text-muted)] mt-0.5">
              Snapshot: {formatIsoTimestamp(snapshotUpdatedAt)}
            </p>
          ) : null}
        </div>
      ) : null}

      {/* A. Worker Presence (distinct from Heavy Compute Lease) */}
      <div
        data-testid="governance-worker-presence"
        className="ch-card bg-[var(--ch-channel-card,var(--ch-surface-card))] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-card)] rounded-[var(--ch-radius-sm)] p-3 text-xs space-y-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <p className="ch-font-display text-[9px] text-[var(--ch-channel-accent)]">
            WORKER PRESENCE
          </p>
          <span className="ch-font-meta text-[10px] px-1.5 py-0.5 rounded-[var(--ch-radius-xs)] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)] text-[var(--ch-channel-text-muted)]">
            Threshold {workerPresence.offlineThresholdSeconds}s
          </span>
        </div>

        {workerPresence.workers.length === 0 ? (
          <p
            data-testid="governance-presence-empty"
            className="text-[var(--ch-channel-text-muted)] leading-relaxed"
          >
            Belum ada Worker lokal yang melaporkan presence. Status akan muncul otomatis saat Worker aktif mengirim heartbeat.
          </p>
        ) : (
          <div className="space-y-2">
            {workerPresence.workers.map((worker) => {
              const badge = PRESENCE_BADGE[worker.effectiveStatus];
              return (
                <div
                  key={worker.workerId}
                  className="rounded-[var(--ch-radius-xs)] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)] p-2 space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span
                      className="ch-font-meta text-[11px] font-semibold text-[var(--ch-channel-text)] break-all"
                      title={worker.workerId}
                    >
                      {worker.workerId}
                    </span>
                    <div className="flex flex-wrap items-center gap-1">
                      <span
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold text-[var(--ch-channel-text)]"
                        style={{
                          backgroundColor: badge.bg,
                          border: `1px solid ${badge.border}`,
                        }}
                      >
                        <span
                          className="w-1.5 h-1.5 rounded-full"
                          style={{ backgroundColor: badge.dot }}
                        />
                        {badge.label}
                      </span>
                      {worker.quarantined ? (
                        <span className="ch-font-display text-[8px] px-1.5 py-0.5 rounded-[var(--ch-radius-xs)] bg-[var(--ch-error-red)]/20 border border-[var(--ch-error-red)]/60 text-[var(--ch-error-red)]">
                          LOCAL QUARANTINE
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-[var(--ch-channel-text-muted)]">
                    <span>Last seen</span>
                    <span className="ch-font-meta text-[10px] text-[var(--ch-channel-text)]">
                      {formatIsoTimestamp(worker.lastSeenAt)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* B. Heavy Compute Governance */}
      <div
        data-testid="governance-heavy-compute"
        className="ch-card bg-[var(--ch-channel-card,var(--ch-surface-card))] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-card)] rounded-[var(--ch-radius-sm)] p-3 text-xs space-y-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <p className="ch-font-display text-[9px] text-[var(--ch-channel-accent)]">
            HEAVY COMPUTE LEASE
          </p>
          <span
            data-testid="governance-lease-status"
            className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-semibold text-[var(--ch-channel-text)]"
            style={{
              backgroundColor: leaseBadge.bg,
              border: `1px solid ${leaseBadge.border}`,
            }}
          >
            <span
              className="w-1.5 h-1.5 rounded-full"
              style={{ backgroundColor: leaseBadge.dot }}
            />
            {leaseBadge.label}
          </span>
        </div>

        <dl className="grid grid-cols-2 gap-x-2 gap-y-1.5 text-[11px]">
          <dt className="text-[var(--ch-channel-text-muted)]">Fencing Token</dt>
          <dd className="ch-font-meta text-right text-[var(--ch-channel-text)]">
            #{heavyComputeLease.fencingToken}
          </dd>

          <dt className="text-[var(--ch-channel-text-muted)]">Holder Worker</dt>
          <dd
            className="ch-font-meta text-right text-[var(--ch-channel-text)] truncate"
            title={heavyComputeLease.holderWorkerId ?? undefined}
          >
            {heavyComputeLease.holderWorkerId ?? "—"}
          </dd>

          <dt className="text-[var(--ch-channel-text-muted)]">Holder Job</dt>
          <dd
            className="ch-font-meta text-right text-[var(--ch-channel-text)] truncate"
            title={heavyComputeLease.holderJobId ?? undefined}
          >
            {formatCompactId(heavyComputeLease.holderJobId)}
          </dd>

          <dt className="text-[var(--ch-channel-text-muted)]">Lease Exp.</dt>
          <dd className="ch-font-meta text-right text-[10px] text-[var(--ch-channel-text)]">
            {formatIsoTimestamp(heavyComputeLease.leaseExpiresAt)}
          </dd>
        </dl>

        {heavyComputeLease.isQuarantined ? (
          <div
            data-testid="governance-quarantine-detail"
            className="rounded-[var(--ch-radius-xs)] border border-[var(--ch-error-red)]/60 bg-[var(--ch-error-red)]/14 p-2.5 space-y-1 text-[11px]"
          >
            <p className="ch-font-display text-[8px] text-[var(--ch-error-red)]">
              QUARANTINE AKTIF (READ-ONLY)
            </p>
            <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1">
              <dt className="text-[var(--ch-channel-text-muted)]">ID</dt>
              <dd
                className="ch-font-meta text-right text-[10px] text-[var(--ch-channel-text)] truncate"
                title={heavyComputeLease.quarantineId ?? undefined}
              >
                {formatCompactId(heavyComputeLease.quarantineId)}
              </dd>

              <dt className="text-[var(--ch-channel-text-muted)]">Epoch</dt>
              <dd className="ch-font-meta text-right text-[10px] text-[var(--ch-channel-text)]">
                #{heavyComputeLease.quarantineEpoch}
              </dd>

              <dt className="text-[var(--ch-channel-text-muted)]">Waktu</dt>
              <dd className="ch-font-meta text-right text-[10px] text-[var(--ch-channel-text)]">
                {formatIsoTimestamp(heavyComputeLease.quarantinedAt)}
              </dd>
            </dl>
            <p className="text-[11px] text-[var(--ch-channel-text)] pt-0.5 leading-relaxed break-words">
              Alasan: {heavyComputeLease.quarantineReason ?? "—"}
            </p>
            {ceoActions && heavyComputeLease.quarantineId ? (
              <div className="pt-1.5">
                <button
                  type="button"
                  data-testid="ceo-open-clear-quarantine-btn"
                  disabled={ceoActions.isClearingQuarantine}
                  onClick={ceoActions.onOpenClearQuarantine}
                  className="ch-btn min-h-[34px] w-full bg-[var(--ch-error-red)] text-[#F6F1E7] text-[11px] font-bold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed hover:brightness-105"
                >
                  {ceoActions.isClearingQuarantine
                    ? "Membersihkan Quarantine..."
                    : "Clear Quarantine (Konfirmasi CEO)"}
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        {ceoActions?.clearQuarantineFeedback ? (
          <div
            role="status"
            data-testid="ceo-clear-quarantine-feedback"
            className={`rounded-[var(--ch-radius-xs)] border px-2.5 py-2 text-[11px] leading-relaxed ${
              ceoActions.clearQuarantineFeedback.tone === "success"
                ? "border-[var(--ch-success-green)]/60 bg-[var(--ch-success-green)]/14 text-[var(--ch-channel-text)]"
                : "border-[var(--ch-error-red)]/60 bg-[var(--ch-error-red)]/14 text-[var(--ch-channel-text)]"
            }`}
          >
            {ceoActions.clearQuarantineFeedback.message}
          </div>
        ) : null}
      </div>

      {/* CEO Action: Enqueue AI Text Job (Bos tab ONLY) */}
      {ceoActions ? (
        <div
          data-testid="ceo-enqueue-ai-text-card"
          className="ch-card bg-[var(--ch-channel-card,var(--ch-surface-card))] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-card)] rounded-[var(--ch-radius-sm)] p-3 text-xs space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <p className="ch-font-display text-[9px] text-[var(--ch-channel-accent)]">
              ENQUEUE AI TEXT (CEO)
            </p>
            <span className="ch-font-meta text-[10px] px-1.5 py-0.5 rounded-[var(--ch-radius-xs)] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)] text-[var(--ch-channel-text-muted)]">
              {ceoActions.activeEpisodeId
                ? ceoActions.activeEpisodeCode
                : "Tanpa Episode"}
            </span>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="ceo-enqueue-agent-select"
              className="block text-[11px] font-semibold text-[var(--ch-channel-text-muted)]"
            >
              Agen AI Text (Antigravity CLI · DEFAULT)
            </label>
            <select
              id="ceo-enqueue-agent-select"
              data-testid="ceo-enqueue-agent-select"
              disabled={ceoActions.isEnqueueing}
              value={selectedAiAgent}
              onChange={(e) =>
                setSelectedAiAgent(e.target.value as StudioAiTextAgentId)
              }
              className="w-full rounded-[var(--ch-radius-xs)] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)] px-2.5 py-1.5 text-xs text-[var(--ch-channel-text)] focus:outline-none focus:border-[var(--ch-channel-accent)]"
            >
              {AI_TEXT_AGENT_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {selectedAiAgent === "nolan" ? (
            <div className="space-y-1">
              <label
                htmlFor="ceo-enqueue-nolan-topic"
                className="block text-[11px] font-semibold text-[var(--ch-channel-text-muted)]"
              >
                Topik Opsional Nolan (maks 300 karakter)
              </label>
              <input
                id="ceo-enqueue-nolan-topic"
                data-testid="ceo-enqueue-nolan-topic"
                type="text"
                maxLength={300}
                disabled={ceoActions.isEnqueueing}
                value={nolanTopic}
                onChange={(e) => setNolanTopic(e.target.value)}
                placeholder="Kosongkan untuk riset umum channel"
                className="w-full rounded-[var(--ch-radius-xs)] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)] px-2.5 py-1.5 text-xs text-[var(--ch-channel-text)] placeholder:text-[var(--ch-channel-text-muted)] focus:outline-none focus:border-[var(--ch-channel-accent)]"
              />
            </div>
          ) : null}

          {selectedAiAgent === "tifa" ? (
            <div className="space-y-1.5" data-testid="ceo-enqueue-tifa-idea-section">
              <label
                htmlFor="ceo-enqueue-tifa-idea-select"
                className="block text-[11px] font-semibold text-[var(--ch-channel-text-muted)]"
              >
                Pilih Ide Channel untuk Tifa{" "}
                <span className="ch-font-meta font-normal">
                  (konteks:{" "}
                  {ceoActions.activeEpisodeId
                    ? ceoActions.activeEpisodeCode
                    : "Tanpa Episode"}
                  )
                </span>
              </label>

              {eligibleTifaIdeas.length === 0 ? (
                <p
                  data-testid="ceo-enqueue-tifa-idea-empty"
                  className="rounded-[var(--ch-radius-xs)] border border-[var(--ch-approval-yellow)]/50 bg-[var(--ch-approval-yellow)]/10 px-2.5 py-2 text-[11px] text-[var(--ch-channel-text)] leading-relaxed"
                >
                  Belum ada ide eligible (status baru/dipilih) untuk channel ini. Jalankan Nolan terlebih dahulu.
                </p>
              ) : (
                <>
                  <select
                    id="ceo-enqueue-tifa-idea-select"
                    data-testid="ceo-enqueue-tifa-idea-select"
                    disabled={ceoActions.isEnqueueing}
                    value={effectiveSelectedIdeaId}
                    onChange={(e) => setSelectedIdeaId(e.target.value)}
                    className="w-full rounded-[var(--ch-radius-xs)] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)] px-2.5 py-1.5 text-xs text-[var(--ch-channel-text)] focus:outline-none focus:border-[var(--ch-channel-accent)]"
                  >
                    {eligibleTifaIdeas.map((idea) => (
                      <option key={idea.id} value={idea.id}>
                        {formatTifaIdeaOptionLabel(idea)}
                      </option>
                    ))}
                  </select>

                  {selectedTifaIdea ? (
                    <p
                      data-testid="ceo-enqueue-tifa-idea-summary"
                      className="rounded-[var(--ch-radius-xs)] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)] px-2.5 py-1.5 text-[11px] text-[var(--ch-channel-text-muted)] leading-relaxed"
                    >
                      {selectedTifaIdea.summary?.trim() ||
                        "Belum ada ringkasan ide."}
                    </p>
                  ) : null}
                </>
              )}
            </div>
          ) : null}

          <button
            type="button"
            data-testid="ceo-enqueue-ai-text-btn"
            disabled={
              !ceoActions.activeEpisodeId ||
              ceoActions.isEnqueueing ||
              isTifaMissingEligibleIdea
            }
            onClick={() =>
              ceoActions.onEnqueueAiText({
                agentId: selectedAiAgent,
                ...(selectedAiAgent === "nolan" && nolanTopic.trim()
                  ? { topic: nolanTopic.trim() }
                  : {}),
                ...(selectedAiAgent === "tifa" && effectiveSelectedIdeaId
                  ? { ideaId: effectiveSelectedIdeaId }
                  : {}),
              })
            }
            className="ch-btn min-h-[38px] w-full bg-[var(--ch-accent-blue)] text-[#F6F1E7] text-xs font-bold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed hover:brightness-105"
          >
            {ceoActions.isEnqueueing
              ? "Mengantrekan ke Worker..."
              : "Antrekan AI Text ke Worker"}
          </button>

          {ceoActions.enqueueFeedback ? (
            <div
              role="status"
              data-testid="ceo-enqueue-feedback"
              className={`rounded-[var(--ch-radius-xs)] border px-2.5 py-2 text-[11px] leading-relaxed ${
                ceoActions.enqueueFeedback.tone === "success"
                  ? "border-[var(--ch-success-green)]/60 bg-[var(--ch-success-green)]/14 text-[var(--ch-channel-text)]"
                  : "border-[var(--ch-error-red)]/60 bg-[var(--ch-error-red)]/14 text-[var(--ch-channel-text)]"
              }`}
            >
              {ceoActions.enqueueFeedback.message}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* CEO Action: Media Pipeline Enqueue (Marika Audio + Ekko Render Placeholder, Bos tab ONLY) */}
      {ceoActions ? (
        <div
          data-testid="ceo-media-pipeline-card"
          className="ch-card bg-[var(--ch-channel-card,var(--ch-surface-card))] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-card)] rounded-[var(--ch-radius-sm)] p-3 text-xs space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <p className="ch-font-display text-[9px] text-[var(--ch-channel-accent)]">
              PRODUKSI MEDIA (CEO)
            </p>
            <span className="ch-font-meta text-[10px] px-1.5 py-0.5 rounded-[var(--ch-radius-xs)] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)] text-[var(--ch-channel-text-muted)]">
              {ceoActions.activeEpisodeId
                ? ceoActions.activeEpisodeCode
                : "Tanpa Episode"}
            </span>
          </div>

          <button
            type="button"
            data-testid="ceo-enqueue-marika-audio-btn"
            disabled={
              !ceoActions.activeEpisodeId ||
              Boolean(ceoActions.isEnqueueingAudio) ||
              !ceoActions.onEnqueueMarikaAudio
            }
            onClick={() => ceoActions.onEnqueueMarikaAudio?.()}
            className="ch-btn min-h-[38px] w-full bg-[var(--ch-accent-blue)] text-[#F6F1E7] text-xs font-bold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed hover:brightness-105"
          >
            {ceoActions.isEnqueueingAudio
              ? "Mengantrekan Audio Marika..."
              : "Produksi Audio (Marika)"}
          </button>

          {ceoActions.enqueueAudioFeedback ? (
            <div
              role="status"
              data-testid="ceo-enqueue-audio-feedback"
              className={`rounded-[var(--ch-radius-xs)] border px-2.5 py-2 text-[11px] leading-relaxed ${
                ceoActions.enqueueAudioFeedback.tone === "success"
                  ? "border-[var(--ch-success-green)]/60 bg-[var(--ch-success-green)]/14 text-[var(--ch-channel-text)]"
                  : "border-[var(--ch-error-red)]/60 bg-[var(--ch-error-red)]/14 text-[var(--ch-channel-text)]"
              }`}
            >
              {ceoActions.enqueueAudioFeedback.message}
            </div>
          ) : null}

          <div className="pt-2 border-t border-[var(--ch-channel-border)] space-y-2">
            <button
              type="button"
              data-testid="ceo-enqueue-ekko-render-btn"
              disabled={
                !ceoActions.activeEpisodeId ||
                Boolean(ceoActions.isEnqueueingRender) ||
                !ceoActions.onEnqueueEkkoRender
              }
              onClick={() => ceoActions.onEnqueueEkkoRender?.()}
              className="ch-btn min-h-[38px] w-full bg-[var(--ch-accent-blue)] text-[#F6F1E7] text-xs font-bold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed hover:brightness-105"
            >
              {ceoActions.isEnqueueingRender
                ? "Mengantrekan Render Ekko..."
                : "Render Video (Ekko)"}
            </button>

            {ceoActions.enqueueRenderFeedback ? (
              <div
                role="status"
                data-testid="ceo-enqueue-render-feedback"
                className={`rounded-[var(--ch-radius-xs)] border px-2.5 py-2 text-[11px] leading-relaxed ${
                  ceoActions.enqueueRenderFeedback.tone === "success"
                    ? "border-[var(--ch-success-green)]/60 bg-[var(--ch-success-green)]/14 text-[var(--ch-channel-text)]"
                    : "border-[var(--ch-error-red)]/60 bg-[var(--ch-error-red)]/14 text-[var(--ch-channel-text)]"
                }`}
              >
                {ceoActions.enqueueRenderFeedback.message}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* CEO Action: Manual 3-Tier Fallback (Bos tab ONLY) */}
      {ceoActions ? (
        <div
          data-testid="ceo-manual-fallback-card"
          className="ch-card bg-[var(--ch-channel-card,var(--ch-surface-card))] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-card)] rounded-[var(--ch-radius-sm)] p-3 text-xs space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <p className="ch-font-display text-[9px] text-[var(--ch-approval-yellow)]">
              MANUAL 3-TIER FALLBACK (CEO)
            </p>
            <span className="ch-font-meta text-[10px] px-1.5 py-0.5 rounded-[var(--ch-radius-xs)] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)] text-[var(--ch-channel-text-muted)]">
              Gemini → Groq → OpenRouter
            </span>
          </div>

          {(() => {
            const scopedJobs = ceoActions.activeEpisodeId
              ? (governance.aiTextJobsByEpisode[ceoActions.activeEpisodeId] ?? [])
              : governance.aiTextJobs;
            const relevantJobs = scopedJobs.filter(
              (job) =>
                job.status === "failed" ||
                job.fallbackAttempts.length > 0 ||
                job.fallbackCount > 0
            );

            if (relevantJobs.length === 0) {
              return (
                <p
                  data-testid="ceo-manual-fallback-empty"
                  className="text-[11px] text-[var(--ch-channel-text-muted)] leading-relaxed"
                >
                  Belum ada pekerjaan AI Text gagal yang memerlukan manual
                  3-Tier fallback pada episode aktif.
                </p>
              );
            }

            return (
              <div className="space-y-2">
                {relevantJobs.slice(0, 4).map((job) => {
                  const latest = job.latestFallbackAttempt;
                  const isThisJobRunning =
                    ceoActions.isRunningManualFallback === true &&
                    ceoActions.runningManualFallbackJobId === job.id;
                  const canOpenModal =
                    job.canTriggerManualFallback &&
                    Boolean(ceoActions.onOpenManualFallback) &&
                    !ceoActions.isRunningManualFallback &&
                    !ceoActions.isRecoveringStaleFallbacks;

                  return (
                    <div
                      key={job.id}
                      data-testid={`ceo-fallback-job-${job.id}`}
                      className="rounded-[var(--ch-radius-xs)] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)] p-2.5 space-y-1.5 text-[11px]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span
                          className="ch-font-meta font-semibold text-[var(--ch-channel-text)]"
                          title={job.id}
                        >
                          {formatCompactId(job.id)} · {job.agentId}
                        </span>
                        <span className="ch-font-meta text-[10px] px-1.5 py-0.5 rounded-[var(--ch-radius-xs)] bg-[var(--ch-channel-card,var(--ch-surface-card))] border border-[var(--ch-channel-border)] text-[var(--ch-channel-text)]">
                          Fallback {job.fallbackCount}/
                          {fallbackPolicy.maxAttemptsPerJob}
                        </span>
                      </div>

                      {latest ? (
                        <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--ch-channel-text-muted)]">
                          <span>
                            Attempt #{latest.attemptNumber}:{" "}
                            <span className="ch-font-meta text-[var(--ch-channel-text)]">
                              {latest.status}
                            </span>
                          </span>
                          {latest.status === "draining" && latest.drainUntil ? (
                            <span className="ch-font-meta text-[var(--ch-approval-yellow)]">
                              Drain s.d. {formatIsoTimestamp(latest.drainUntil)}
                            </span>
                          ) : null}
                        </div>
                      ) : null}

                      {!job.canTriggerManualFallback &&
                      job.fallbackIneligibleReason ? (
                        <p className="text-[10px] text-[var(--ch-channel-text-muted)] leading-relaxed">
                          {job.fallbackIneligibleReason}
                        </p>
                      ) : null}

                      <button
                        type="button"
                        data-testid={`ceo-open-manual-fallback-btn-${job.id}`}
                        disabled={!canOpenModal}
                        onClick={() => ceoActions.onOpenManualFallback?.(job.id)}
                        className="ch-btn min-h-[34px] w-full bg-[var(--ch-approval-yellow)] text-[#1E1F24] text-[11px] font-bold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed hover:brightness-105"
                      >
                        {isThisJobRunning
                          ? "Menjalankan Manual Fallback..."
                          : "Manual 3-Tier Fallback (Persetujuan CEO)"}
                      </button>
                    </div>
                  );
                })}
              </div>
            );
          })()}

          {ceoActions.manualFallbackFeedback ? (
            <div
              role="status"
              data-testid="ceo-manual-fallback-feedback"
              className={`rounded-[var(--ch-radius-xs)] border px-2.5 py-2 text-[11px] leading-relaxed ${
                ceoActions.manualFallbackFeedback.tone === "success"
                  ? "border-[var(--ch-success-green)]/60 bg-[var(--ch-success-green)]/14 text-[var(--ch-channel-text)]"
                  : "border-[var(--ch-error-red)]/60 bg-[var(--ch-error-red)]/14 text-[var(--ch-channel-text)]"
              }`}
            >
              {ceoActions.manualFallbackFeedback.message}
            </div>
          ) : null}

          {/* CEO Action: Stale Fallback Recovery (Bos tab ONLY) */}
          {(() => {
            const nonTerminalAttemptCount = governance.fallbackAttempts.filter(
              (a) =>
                a.status === "claimed" ||
                a.status === "running" ||
                a.status === "draining"
            ).length;
            const isRecoverDisabled =
              Boolean(ceoActions.isRecoveringStaleFallbacks) ||
              Boolean(ceoActions.isRunningManualFallback) ||
              !ceoActions.onRecoverStaleFallbacks;

            return (
              <div
                data-testid="ceo-stale-recovery-section"
                className="pt-2.5 border-t border-[var(--ch-channel-border)] space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <p className="ch-font-display text-[8px] text-[var(--ch-channel-accent)]">
                    STALE FALLBACK RECOVERY (CEO)
                  </p>
                  <span
                    data-testid="ceo-stale-nonterminal-count"
                    className="ch-font-meta text-[10px] px-1.5 py-0.5 rounded-[var(--ch-radius-xs)] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)] text-[var(--ch-channel-text-muted)]"
                  >
                    Aktif/Draining: {nonTerminalAttemptCount}
                  </span>
                </div>

                <button
                  type="button"
                  data-testid="ceo-recover-stale-fallbacks-btn"
                  disabled={isRecoverDisabled}
                  onClick={() => ceoActions.onRecoverStaleFallbacks?.()}
                  className="ch-btn min-h-[34px] w-full bg-[var(--ch-channel-surface-alt)] text-[var(--ch-channel-text)] border border-[var(--ch-channel-border)] hover:border-[var(--ch-channel-accent)] text-[11px] font-semibold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  {ceoActions.isRecoveringStaleFallbacks
                    ? "Memulihkan Attempt Stale..."
                    : "Pulihkan Attempt Stale"}
                </button>

                {ceoActions.recoverStaleFeedback ? (
                  <div
                    role="status"
                    data-testid="ceo-recover-stale-feedback"
                    className={`rounded-[var(--ch-radius-xs)] border px-2.5 py-2 text-[11px] leading-relaxed ${
                      ceoActions.recoverStaleFeedback.tone === "success"
                        ? "border-[var(--ch-success-green)]/60 bg-[var(--ch-success-green)]/14 text-[var(--ch-channel-text)]"
                        : "border-[var(--ch-error-red)]/60 bg-[var(--ch-error-red)]/14 text-[var(--ch-channel-text)]"
                    }`}
                  >
                    {ceoActions.recoverStaleFeedback.message}
                  </div>
                ) : null}
              </div>
            );
          })()}
        </div>
      ) : null}

      {/* E. Fallback Policy (Server-Controlled SSOT) */}
      <div
        data-testid="governance-fallback-policy"
        className="ch-card bg-[var(--ch-channel-card,var(--ch-surface-card))] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-card)] rounded-[var(--ch-radius-sm)] p-3 text-xs space-y-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <p className="ch-font-display text-[9px] text-[var(--ch-channel-accent)]">
            FALLBACK POLICY
          </p>
          <span className="ch-font-meta text-[10px] px-1.5 py-0.5 rounded-[var(--ch-radius-xs)] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)] text-[var(--ch-channel-text-muted)]">
            manual_3tier
          </span>
        </div>

        <dl className="grid grid-cols-2 gap-x-2 gap-y-1.5 text-[11px]">
          <dt className="text-[var(--ch-channel-text-muted)]">Timeout / Provider</dt>
          <dd className="ch-font-meta text-right text-[var(--ch-channel-text)]">
            {fallbackPolicy.perProviderTimeoutSeconds}s
          </dd>

          <dt className="text-[var(--ch-channel-text-muted)]">Jumlah Provider</dt>
          <dd className="ch-font-meta text-right text-[var(--ch-channel-text)]">
            {fallbackPolicy.providerCount}
          </dd>

          <dt className="text-[var(--ch-channel-text-muted)]">Nominal HTTP Budget</dt>
          <dd className="ch-font-meta text-right text-[var(--ch-channel-text)]">
            {fallbackPolicy.nominalHttpBudgetSeconds}s
          </dd>

          <dt className="text-[var(--ch-channel-text-muted)]">Default Lease TTL</dt>
          <dd className="ch-font-meta text-right text-[var(--ch-channel-text)]">
            {fallbackPolicy.defaultLeaseTtlSeconds}s
          </dd>

          <dt className="text-[var(--ch-channel-text-muted)]">Grace Period</dt>
          <dd className="ch-font-meta text-right text-[var(--ch-channel-text)]">
            {fallbackPolicy.gracePeriodSeconds}s
          </dd>

          <dt className="text-[var(--ch-channel-text-muted)]">Maks. Attempt / Job</dt>
          <dd className="ch-font-meta text-right text-[var(--ch-channel-text)]">
            {fallbackPolicy.maxAttemptsPerJob}
          </dd>
        </dl>
      </div>
    </section>
  );
}
