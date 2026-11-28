"use client";

import type { AgentId, AgentState, ChannelSimulationData } from "@/lib/studio-mock";

interface BottomHudProps {
  channel: ChannelSimulationData;
  hasActiveEpisode?: boolean;
  activeBlockedLabel?: string;
  activeBlockedHint?: string;
  isMutating?: boolean;
  onPrimaryAction: () => void;
  onOpenMenu: () => void;
}

const PIPELINE_STAGES: { id: AgentId; label: string }[] = [
  { id: "nolan", label: "Riset" },
  { id: "tifa", label: "Naskah" },
  { id: "rohan", label: "Visual" },
  { id: "marika", label: "Audio" },
  { id: "ekko", label: "Render" },
  { id: "evelyn", label: "Sosmed" },
];

function getStageColor(state: AgentState): string {
  switch (state) {
    case "done":
      return "var(--ch-success-green)";
    case "working":
      return "var(--ch-accent-blue)";
    case "on_fire":
      return "var(--ch-error-red)";
    case "waiting_approval":
      return "var(--ch-approval-yellow)";
    case "error":
      return "var(--ch-error-red)";
    default:
      return "var(--ch-neutral-muted)";
  }
}

export function BottomHud({
  channel,
  hasActiveEpisode = false,
  activeBlockedLabel = "Draft Aktif",
  activeBlockedHint = "Channel ini sudah memiliki episode aktif di database.",
  isMutating = false,
  onPrimaryAction,
  onOpenMenu,
}: BottomHudProps) {
  const { metrics } = channel;
  const primaryDisabled =
    isMutating || (!channel.waitingApproval && hasActiveEpisode);
  const primaryLabel = isMutating
    ? "Memproses..."
    : channel.waitingApproval
      ? "✓ Review Sekarang"
      : hasActiveEpisode
        ? activeBlockedLabel
        : "+ Misi Baru";

  return (
    <section
      aria-label="HUD Produksi Studio CurioHouse"
      className="ch-surface bg-[var(--ch-channel-surface)] text-[var(--ch-channel-text)] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-panel)] rounded-[var(--ch-radius-md)] px-3 py-2.5 flex flex-col gap-2"
    >
      {/* Row 1: Episode Progress + Real Workflow Pipeline Dots */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2 mb-1">
            <div className="flex items-center gap-2 min-w-0">
              <span className="ch-font-display text-[9px] text-[var(--ch-channel-accent)] shrink-0">
                {channel.episodeCode}
              </span>
              <span className="text-xs font-medium text-[var(--ch-channel-text)] truncate">
                {channel.episodeTitle}
              </span>
            </div>
            <span className="ch-font-display text-[9px] text-[var(--ch-channel-text)] shrink-0">
              {channel.progressPercent}%
            </span>
          </div>

          <div className="w-full h-2 rounded-full bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)] overflow-hidden">
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{
                width: `${channel.progressPercent}%`,
                backgroundColor: channel.waitingApproval
                  ? "var(--ch-approval-yellow)"
                  : "var(--ch-success-green)",
              }}
            />
          </div>
        </div>

        {/* 6-Stage Real Employee Activity Strip (Desktop / Tablet) */}
        <div
          className="hidden sm:flex items-center gap-1.5 pl-2 border-l border-[var(--ch-channel-border)] shrink-0"
          aria-label="Status tahapan produksi"
        >
          {PIPELINE_STAGES.map((stage) => {
            const emp = channel.employees[stage.id];
            return (
              <div
                key={stage.id}
                title={`${emp.name} (${stage.label}): ${emp.state}`}
                className="flex items-center gap-1 px-1.5 py-0.5 rounded-[var(--ch-radius-xs)] bg-[var(--ch-channel-surface-alt)]"
              >
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: getStageColor(emp.state) }}
                />
                <span className="text-[10px] font-medium text-[var(--ch-channel-text-muted)]">
                  {stage.label}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Row 2: Compact Metrics + Primary Action Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        {/* 7 Real Studio Metrics in a compact scannable grid */}
        <div className="grid grid-cols-4 sm:grid-cols-7 gap-1.5 flex-1">
          <MetricChip label="Hook" value={`${metrics.hookScore}`} />
          <MetricChip label="Ide" value={`${metrics.ideaStock}`} />
          <MetricChip label="Scene" value={`${metrics.sceneCount}`} />
          <MetricChip label="Durasi" value={`${metrics.durationSec}s`} />
          <MetricChip label="Hype" value={`${metrics.hypeScore}%`} />
          <MetricChip label="Tayang" value={`${metrics.publishedCount}`} />
          <MetricChip
            label="Revisi"
            value={`${metrics.revisionCount}`}
            danger={metrics.revisionCount > 0}
          />
        </div>

        {/* Primary Action & Menu */}
        <div className="grid grid-cols-[1fr_auto] sm:flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onPrimaryAction}
            disabled={primaryDisabled}
            title={
              !channel.waitingApproval && hasActiveEpisode
                ? activeBlockedHint
                : undefined
            }
            className={`ch-btn min-h-[42px] sm:min-h-[38px] px-3.5 text-xs font-bold cursor-pointer whitespace-nowrap disabled:opacity-55 disabled:cursor-not-allowed ${
              channel.waitingApproval
                ? "bg-[var(--ch-approval-yellow)] text-[#1E1F24] hover:brightness-95"
                : hasActiveEpisode
                  ? "bg-[var(--ch-channel-surface-alt)] text-[var(--ch-channel-text-muted)] border border-[var(--ch-channel-border)]"
                  : "bg-[var(--ch-success-green)] text-[#F6F1E7] hover:brightness-105"
            }`}
          >
            {primaryLabel}
          </button>
          <button
            type="button"
            onClick={onOpenMenu}
            className="ch-btn min-h-[42px] sm:min-h-[38px] px-3.5 text-xs font-semibold bg-[var(--ch-channel-surface-alt)] text-[var(--ch-channel-text)] border border-[var(--ch-channel-border)] hover:border-[var(--ch-channel-accent)] cursor-pointer"
          >
            Menu
          </button>
        </div>
      </div>
    </section>
  );
}

function MetricChip({
  label,
  value,
  danger = false,
}: {
  label: string;
  value: string;
  danger?: boolean;
}) {
  return (
    <div
      className={`rounded-[var(--ch-radius-sm)] px-2 py-1 border flex flex-col items-center justify-center ${
        danger
          ? "bg-[var(--ch-error-red)]/14 border-[var(--ch-error-red)]/55"
          : "bg-[var(--ch-channel-surface-alt)] border-[var(--ch-channel-border)]"
      }`}
    >
      <span className="text-[10px] font-medium text-[var(--ch-channel-text-muted)] leading-none">
        {label}
      </span>
      <span
        className={`ch-font-meta text-xs font-bold mt-1 leading-none ${
          danger
            ? "text-[var(--ch-channel-error)]"
            : "text-[var(--ch-channel-text)]"
        }`}
      >
        {value}
      </span>
    </div>
  );
}
