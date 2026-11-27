"use client";

import type { ChannelSlug } from "@/lib/studio-mock";
import { LogoutButton } from "@/components/LogoutButton";

interface TopHudProps {
  activeChannel: ChannelSlug;
  totalFinishedVideos: number;
  onSwitchChannel: (slug: ChannelSlug) => void;
}

export function TopHud({
  activeChannel,
  totalFinishedVideos,
  onSwitchChannel,
}: TopHudProps) {
  return (
    <header className="pixel-panel px-3 py-2.5 flex flex-wrap items-center justify-between gap-2">
      {/* Channel Switcher */}
      <div
        className="flex items-center gap-1.5"
        role="tablist"
        aria-label="Pilih Channel Konten"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeChannel === "distriklol"}
          onClick={() => onSwitchChannel("distriklol")}
          className={`pixel-btn min-h-[40px] px-2.5 sm:px-3 font-pixel text-[9px] sm:text-[10px] cursor-pointer ${
            activeChannel === "distriklol"
              ? "bg-[#3da5d9] text-[#fdf3dc]"
              : "bg-[#f5e6c8] text-[#2b211a]"
          }`}
        >
          Distriklol
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeChannel === "lunavault"}
          onClick={() => onSwitchChannel("lunavault")}
          className={`pixel-btn min-h-[40px] px-2.5 sm:px-3 font-pixel text-[9px] sm:text-[10px] cursor-pointer ${
            activeChannel === "lunavault"
              ? "bg-[#e0533c] text-[#fdf3dc]"
              : "bg-[#f5e6c8] text-[#2b211a]"
          }`}
        >
          LunaVault
        </button>
      </div>

      {/* Studio Counters + System Status + Lock */}
      <div className="flex items-center gap-2">
        <div className="bg-[#2b211a] text-[#f7c948] border-2 border-[#2b211a] px-2.5 py-1.5 flex items-center gap-1.5">
          <span className="font-pixel text-[8px] text-[#f5e6c8]">VIDEO</span>
          <span className="font-pixel text-[10px]">{totalFinishedVideos}</span>
        </div>

        <div
          className="hidden sm:flex bg-[#2b211a] text-[#fdf3dc] border-2 border-[#2b211a] px-2.5 py-1.5 items-center gap-1.5"
          title="3-Tier AI Fallback: Gemini -> Groq -> OpenRouter (Simulasi 1C)"
        >
          <span className="w-2 h-2 bg-[#3fa35b] inline-block" />
          <span className="font-pixel text-[8px]">AI: SIM</span>
        </div>

        <LogoutButton compact />
      </div>
    </header>
  );
}
