"use client";

import type { ChannelSimulationData } from "@/lib/studio-mock";

interface BottomHudProps {
  channel: ChannelSimulationData;
  onPrimaryAction: () => void;
  onOpenMenu: () => void;
}

export function BottomHud({
  channel,
  onPrimaryAction,
  onOpenMenu,
}: BottomHudProps) {
  const { metrics } = channel;

  return (
    <section
      aria-label="HUD Status Studio Kairosoft"
      className="pixel-panel p-3 flex flex-col gap-2.5"
    >
      {/* Active Episode Progress Row */}
      <div className="bg-[#2b211a] border-2 border-[#2b211a] px-2.5 py-2 text-[#fdf3dc]">
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <span className="font-pixel text-[9px] text-[#f7c948] truncate">
            {channel.episodeCode} · {channel.progressPercent}%
          </span>
          <span className="text-[11px] text-[#f5e6c8]/90 truncate max-w-[60%]">
            {channel.episodeTitle}
          </span>
        </div>
        {/* Stepped Retro Progress Bar */}
        <div className="w-full h-3 bg-[#3d2f24] border-2 border-[#6b5342] p-0.5">
          <div
            className="h-full transition-all duration-300"
            style={{
              width: `${channel.progressPercent}%`,
              backgroundColor: channel.waitingApproval ? "#f7c948" : "#3fa35b",
            }}
          />
        </div>
      </div>

      {/* 4 Top Metrics: Hook, Ide, Scene, Durasi */}
      <div className="grid grid-cols-4 gap-1.5">
        <MetricTile label="HOOK" value={`${metrics.hookScore}`} accent="#e0533c" />
        <MetricTile label="IDE" value={`${metrics.ideaStock}`} accent="#3da5d9" />
        <MetricTile label="SCENE" value={`${metrics.sceneCount}`} accent="#3fa35b" />
        <MetricTile label="DURASI" value={`${metrics.durationSec}s`} accent="#f7c948" />
      </div>

      {/* 3 Bottom Metrics: Hype, Tayang, Revisi/Error */}
      <div className="grid grid-cols-3 gap-1.5">
        <MetricTile label="HYPE" value={`${metrics.hypeScore}%`} accent="#f7c948" />
        <MetricTile label="TAYANG" value={`${metrics.publishedCount}`} accent="#3fa35b" />
        <MetricTile
          label="REVISI"
          value={`${metrics.revisionCount}`}
          accent={metrics.revisionCount > 0 ? "#e0533c" : "#8b735b"}
          danger={metrics.revisionCount > 0}
        />
      </div>

      {/* 2 Primary Action Buttons */}
      <div className="grid grid-cols-[1fr_auto] gap-2 pt-0.5">
        <button
          type="button"
          onClick={onPrimaryAction}
          className={`pixel-btn min-h-[46px] px-3 font-pixel text-[10px] sm:text-[11px] cursor-pointer ${
            channel.waitingApproval
              ? "bg-[#f7c948] text-[#2b211a]"
              : "bg-[#3fa35b] text-[#fdf3dc]"
          }`}
        >
          {channel.waitingApproval ? "✓ REVIEW SEKARANG!" : "+ MISI BARU"}
        </button>
        <button
          type="button"
          onClick={onOpenMenu}
          className="pixel-btn min-h-[46px] px-4 bg-[#f5e6c8] text-[#2b211a] font-pixel text-[10px] cursor-pointer"
        >
          MENU
        </button>
      </div>
    </section>
  );
}

function MetricTile({
  label,
  value,
  accent,
  danger = false,
}: {
  label: string;
  value: string;
  accent: string;
  danger?: boolean;
}) {
  return (
    <div
      className={`border-2 border-[#2b211a] px-2 py-1.5 flex flex-col items-center justify-center shadow-[2px_2px_0_#2b211a] ${
        danger ? "bg-[#fce4df]" : "bg-[#fffaf0]"
      }`}
    >
      <div className="flex items-center gap-1">
        <span
          className="w-2 h-2 border border-[#2b211a] inline-block"
          style={{ backgroundColor: accent }}
        />
        <span className="font-pixel text-[7px] text-[#5b4636]">{label}</span>
      </div>
      <span
        className={`font-pixel text-[10px] sm:text-[11px] mt-1 ${
          danger ? "text-[#b92d1b]" : "text-[#2b211a]"
        }`}
      >
        {value}
      </span>
    </div>
  );
}
