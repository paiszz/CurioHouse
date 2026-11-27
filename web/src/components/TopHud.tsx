"use client";

import type { ChannelSimulationData, ChannelSlug } from "@/lib/studio-mock";
import { LogoutButton } from "@/components/LogoutButton";

interface TopHudProps {
  activeChannel: ChannelSlug;
  channel: ChannelSimulationData;
  onSwitchChannel: (slug: ChannelSlug) => void;
}

export function TopHud({
  activeChannel,
  channel,
  onSwitchChannel,
}: TopHudProps) {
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
          className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold ${
            channel.waitingApproval
              ? "bg-[var(--ch-approval-yellow)]/20 text-[var(--ch-channel-text)] border border-[var(--ch-approval-yellow)]/60"
              : "bg-[var(--ch-success-green)]/18 text-[var(--ch-channel-text)] border border-[var(--ch-success-green)]/50"
          }`}
        >
          <span
            className="w-1.5 h-1.5 rounded-full"
            style={{
              backgroundColor: channel.waitingApproval
                ? "var(--ch-approval-yellow)"
                : "var(--ch-success-green)",
            }}
          />
          {channel.waitingApproval ? "Menunggu Approval" : "Aktif"}
        </span>
      </div>

      {/* Right: Video Counter + AI Status + Lock */}
      <div className="flex items-center gap-2">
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
          title="3-Tier AI Auto-Fallback: Gemini -> Groq -> OpenRouter (Mode Simulasi)"
        >
          <span className="w-2 h-2 rounded-full bg-[var(--ch-success-green)]" />
          <span className="ch-font-meta text-[11px] text-[var(--ch-channel-text-muted)]">
            AI · SIM
          </span>
        </div>

        <LogoutButton compact />
      </div>
    </header>
  );
}
