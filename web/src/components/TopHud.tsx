"use client";

import type { ChannelSimulationData, ChannelSlug } from "@/lib/studio-mock";
import type {
  EpisodeStatusBadgeTone,
  StudioGovernanceView,
} from "@/lib/studio-adapter";
import type { StreamConnectionStatus } from "@/hooks/use-studio-stream";
import { LogoutButton } from "@/components/LogoutButton";

interface TopHudProps {
  activeChannel: ChannelSlug;
  channel: ChannelSimulationData;
  hasActiveEpisode?: boolean;
  episodeStatusLabel?: string;
  episodeStatusTone?: EpisodeStatusBadgeTone;
  connectionStatus?: StreamConnectionStatus;
  governance?: StudioGovernanceView | null;
  onInspectGovernance?: () => void;
  onSwitchChannel: (slug: ChannelSlug) => void;
}

const CONNECTION_INDICATOR: Record<
  StreamConnectionStatus,
  { label: string; dotColor: string; title: string }
> = {
  live: {
    label: "Live · SSE",
    dotColor: "var(--ch-success-green)",
    title: "Terhubung langsung ke database Supabase melalui SSE",
  },
  loading: {
    label: "Memuat...",
    dotColor: "var(--ch-approval-yellow)",
    title: "Mengambil data awal studio dari Supabase",
  },
  reconnecting: {
    label: "Menyambung...",
    dotColor: "var(--ch-approval-yellow)",
    title: "Menyambung ulang ke aliran SSE studio (data terakhir tetap ditampilkan)",
  },
  paused: {
    label: "Dijeda",
    dotColor: "var(--ch-neutral-muted)",
    title: "Koneksi SSE dijeda saat tab tidak aktif",
  },
  error: {
    label: "Terputus",
    dotColor: "var(--ch-error-red)",
    title: "Gagal tersambung ke server CurioHouse",
  },
};

const STATUS_TONE_STYLES: Record<
  EpisodeStatusBadgeTone,
  { dotColor: string; className: string }
> = {
  neutral: {
    dotColor: "var(--ch-neutral-muted)",
    className:
      "bg-[var(--ch-channel-surface-alt)] text-[var(--ch-channel-text-muted)] border border-[var(--ch-channel-border)]",
  },
  accent: {
    dotColor: "var(--ch-accent-blue)",
    className:
      "bg-[var(--ch-accent-blue)]/18 text-[var(--ch-channel-text)] border border-[var(--ch-accent-blue)]/50",
  },
  approval: {
    dotColor: "var(--ch-approval-yellow)",
    className:
      "bg-[var(--ch-approval-yellow)]/20 text-[var(--ch-channel-text)] border border-[var(--ch-approval-yellow)]/60",
  },
  success: {
    dotColor: "var(--ch-success-green)",
    className:
      "bg-[var(--ch-success-green)]/18 text-[var(--ch-channel-text)] border border-[var(--ch-success-green)]/50",
  },
  error: {
    dotColor: "var(--ch-error-red)",
    className:
      "bg-[var(--ch-error-red)]/18 text-[var(--ch-channel-text)] border border-[var(--ch-error-red)]/55",
  },
};

export function TopHud({
  activeChannel,
  channel,
  hasActiveEpisode = true,
  episodeStatusLabel,
  episodeStatusTone,
  connectionStatus = "live",
  governance = null,
  onInspectGovernance,
  onSwitchChannel,
}: TopHudProps) {
  const conn = CONNECTION_INDICATOR[connectionStatus];
  const workerPresenceBadge = (() => {
    if (!governance) {
      return {
        label: "Worker: —",
        dotColor: "var(--ch-neutral-muted)",
        title: "Status presence Worker belum tersedia",
      };
    }
    const { workers, onlineCount, offlineThresholdSeconds } =
      governance.workerPresence;
    if (workers.length === 0) {
      return {
        label: "Worker: Belum Ada",
        dotColor: "var(--ch-neutral-muted)",
        title: `Belum ada Worker yang melaporkan presence (threshold ${offlineThresholdSeconds}s)`,
      };
    }
    const hasBusyOnline = workers.some(
      (w) => w.isOnline && w.effectiveStatus === "busy"
    );
    if (hasBusyOnline) {
      return {
        label: "Worker: Busy",
        dotColor: "var(--ch-accent-blue)",
        title: `${onlineCount} worker aktif sedang bekerja (threshold ${offlineThresholdSeconds}s)`,
      };
    }
    if (onlineCount > 0) {
      return {
        label: "Worker: Online",
        dotColor: "var(--ch-success-green)",
        title: `${onlineCount} worker online (threshold ${offlineThresholdSeconds}s)`,
      };
    }
    return {
      label: "Worker: Offline",
      dotColor: "var(--ch-neutral-muted)",
      title: `Seluruh worker offline (threshold ${offlineThresholdSeconds}s)`,
    };
  })();
  const isHeavyQuarantined = governance?.heavyComputeLease.isQuarantined === true;
  const resolvedTone: EpisodeStatusBadgeTone =
    episodeStatusTone ??
    (channel.waitingApproval
      ? "approval"
      : hasActiveEpisode
        ? "success"
        : "neutral");
  const resolvedLabel =
    episodeStatusLabel ??
    (channel.waitingApproval
      ? "Menunggu Approval"
      : hasActiveEpisode
        ? "Aktif"
        : "Standby");
  const episodeStatusPill = {
    label: resolvedLabel,
    ...STATUS_TONE_STYLES[resolvedTone],
  };
  return (
    <header className="ch-surface bg-[var(--ch-channel-surface)] text-[var(--ch-channel-text)] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-panel)] rounded-[var(--ch-radius-md)] px-3 py-2 flex flex-wrap items-center justify-between gap-2.5">
      {/* Left: Studio Brand + Segmented Channel Switcher */}
      <div className="flex flex-wrap items-center gap-2.5 sm:gap-3.5 min-w-0">
        <div className="flex items-center gap-2">
          <span
            className="w-2.5 h-2.5 rounded-[2px] shrink-0"
            style={{ backgroundColor: "var(--ch-channel-accent)" }}
            aria-hidden="true"
          />
          <span className="ch-font-display text-[10px] sm:text-[11px] text-[var(--ch-channel-text)]">
            CURIOHOUSE
          </span>
        </div>

        <span
          className="hidden sm:inline-block h-4 w-px bg-[var(--ch-channel-border)]"
          aria-hidden="true"
        />

        <div
          className="inline-flex items-center p-0.5 rounded-[var(--ch-radius-sm)] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)]"
          role="tablist"
          aria-label="Pilih Channel Konten"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeChannel === "distriklol"}
            onClick={() => onSwitchChannel("distriklol")}
            className={`ch-btn min-h-[34px] px-3 text-xs font-semibold cursor-pointer ${
              activeChannel === "distriklol"
                ? "bg-[var(--ch-accent-blue)] text-[#F6F1E7] shadow-xs"
                : "text-[var(--ch-channel-text-muted)] hover:text-[var(--ch-channel-text)]"
            }`}
          >
            Distriklol
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeChannel === "lunavault"}
            onClick={() => onSwitchChannel("lunavault")}
            className={`ch-btn min-h-[34px] px-3 text-xs font-semibold cursor-pointer ${
              activeChannel === "lunavault"
                ? "bg-[var(--ch-accent-blue)] text-[#F6F1E7] shadow-xs"
                : "text-[var(--ch-channel-text-muted)] hover:text-[var(--ch-channel-text)]"
            }`}
          >
            LunaVault
          </button>
        </div>
      </div>

      {/* Center (Desktop): Active Episode & Production Status */}
      <div className="hidden md:flex items-center gap-2.5 min-w-0">
        <span className="ch-font-meta text-xs font-semibold text-[var(--ch-channel-text)]">
          {channel.episodeCode}
        </span>
        <span className="text-xs text-[var(--ch-channel-text-muted)] truncate max-w-[240px] xl:max-w-[340px]">
          {channel.episodeTitle}
        </span>
        <span
          className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold ${episodeStatusPill.className}`}
        >
          <span
            className="w-1.5 h-1.5 rounded-full"
            style={{ backgroundColor: episodeStatusPill.dotColor }}
          />
          {episodeStatusPill.label}
        </span>
      </div>

      {/* Right: Worker Presence + Quarantine Alert + Video Counter + Live Connection Status + Lock */}
      <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
        <button
          type="button"
          data-testid="tophud-worker-presence"
          onClick={onInspectGovernance}
          title={workerPresenceBadge.title}
          className="inline-flex items-center gap-1.5 px-2 py-1.5 rounded-[var(--ch-radius-sm)] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)] hover:border-[var(--ch-channel-accent)] cursor-pointer"
        >
          <span
            className="w-2 h-2 rounded-full shrink-0"
            style={{ backgroundColor: workerPresenceBadge.dotColor }}
          />
          <span className="ch-font-meta text-[11px] text-[var(--ch-channel-text)]">
            {workerPresenceBadge.label}
          </span>
        </button>

        {isHeavyQuarantined ? (
          <button
            type="button"
            data-testid="tophud-quarantine-alert"
            onClick={onInspectGovernance}
            title={
              governance?.heavyComputeLease.quarantineReason
                ? `Heavy compute quarantined: ${governance.heavyComputeLease.quarantineReason}`
                : "Heavy compute dalam status quarantine — klik untuk detail di tab Bos"
            }
            className="inline-flex items-center gap-1.5 px-2 py-1.5 rounded-[var(--ch-radius-sm)] bg-[var(--ch-error-red)]/18 border border-[var(--ch-error-red)]/60 text-[var(--ch-error-red)] cursor-pointer hover:brightness-105"
          >
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ backgroundColor: "var(--ch-error-red)" }}
            />
            <span className="ch-font-display text-[8px]">QUARANTINE</span>
          </button>
        ) : null}

        <div
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--ch-radius-sm)] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)]"
          title="Total video selesai untuk channel aktif"
        >
          <span className="text-[11px] font-medium text-[var(--ch-channel-text-muted)]">
            Video
          </span>
          <span className="ch-font-display text-[10px] text-[var(--ch-channel-text)]">
            {channel.totalFinishedVideos}
          </span>
        </div>

        <div
          className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--ch-radius-sm)] bg-[var(--ch-channel-surface-alt)] border border-[var(--ch-channel-border)]"
          title={conn.title}
        >
          <span
            className="w-2 h-2 rounded-full"
            style={{ backgroundColor: conn.dotColor }}
          />
          <span className="ch-font-meta text-[11px] text-[var(--ch-channel-text-muted)]">
            {conn.label}
          </span>
        </div>

        <LogoutButton compact />
      </div>
    </header>
  );
}
