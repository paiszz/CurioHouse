"use client";

import { useState } from "react";
import {
  INITIAL_CHANNELS,
  type AgentId,
  type ChannelSimulationData,
  type ChannelSlug,
} from "@/lib/studio-mock";
import { TopHud } from "@/components/TopHud";
import {
  IsometricOfficeCanvas,
  type HandoffSignal,
} from "@/components/IsometricOfficeCanvas";
import { BottomHud } from "@/components/BottomHud";
import { InspectionPanel } from "@/components/InspectionPanel";

export function CurioHouseStudio() {
  const [channels, setChannels] =
    useState<Record<ChannelSlug, ChannelSimulationData>>(INITIAL_CHANNELS);
  const [activeSlug, setActiveSlug] = useState<ChannelSlug>("distriklol");
  const [selectedAgentId, setSelectedAgentId] = useState<AgentId>("tifa");
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [handoffSignal, setHandoffSignal] = useState<HandoffSignal | null>(null);

  const activeChannel = channels[activeSlug];

  function triggerHandoff(
    from: AgentId,
    to: AgentId,
    icon: HandoffSignal["icon"]
  ) {
    setHandoffSignal({ nonce: Date.now(), from, to, icon });
  }

  function showToast(message: string) {
    setToast(message);
    window.setTimeout(() => {
      setToast((prev) => (prev === message ? null : prev));
    }, 3200);
  }

  function handleSelectAgent(id: AgentId) {
    setSelectedAgentId(id);
    setMobileSheetOpen(true);
  }

  function handleApprove() {
    setChannels((prev) => {
      const current = prev[activeSlug];
      const nextProgress = Math.min(100, current.progressPercent + 20);
      const finished = nextProgress >= 100;

      return {
        ...prev,
        [activeSlug]: {
          ...current,
          progressPercent: nextProgress,
          waitingApproval: false,
          totalFinishedVideos: finished
            ? current.totalFinishedVideos + 1
            : current.totalFinishedVideos,
          metrics: {
            ...current.metrics,
            publishedCount: finished
              ? current.metrics.publishedCount + 1
              : current.metrics.publishedCount,
          },
          employees: {
            ...current.employees,
            boss: {
              ...current.employees.boss,
              state: "done",
              bubbleText: finished ? "Tayang sukses!" : "Approved! Gas render!",
              summary: finished
                ? "Episode selesai di-approve dan siap distribusi."
                : "Titik Cek disetujui! Marika & Ekko mulai bekerja.",
            },
            marika: {
              ...current.employees.marika,
              state: finished ? "done" : "working",
              bubbleText: finished ? "Audio beres!" : "Mixing Edge-TTS...",
            },
            ekko: {
              ...current.employees.ekko,
              state: finished ? "done" : "on_fire",
              bubbleText: finished ? "MP4 9:16 selesai!" : "Render 80%...",
            },
          },
          deliverables: {
            ...current.deliverables,
            ekkoRender: {
              ...current.deliverables.ekkoRender,
              progress: finished ? 100 : 80,
              statusNote: finished
                ? "Render selesai 100% — file MP4 siap tayang."
                : "Sedang render di pipeline Remotion (simulasi 1C).",
            },
          },
        },
      };
    });
    triggerHandoff("rohan", "ekko", "video");
    showToast(`✓ Disetujui! Rohan mengantar storyboard ke Ekko.`);
  }

  function handleRequestRevision() {
    setChannels((prev) => {
      const current = prev[activeSlug];
      return {
        ...prev,
        [activeSlug]: {
          ...current,
          waitingApproval: false,
          metrics: {
            ...current.metrics,
            revisionCount: current.metrics.revisionCount + 1,
          },
          employees: {
            ...current.employees,
            boss: {
              ...current.employees.boss,
              state: "idle",
              bubbleText: "Revisi dikirim!",
              summary: "Catatan revisi dikirim ke Tifa & Rohan.",
            },
            tifa: {
              ...current.employees.tifa,
              state: "on_fire",
              bubbleText: "Revisi Hook segera!",
            },
          },
        },
      };
    });
    triggerHandoff("tifa", "boss", "script");
    showToast("↺ Revisi dikirim! Tifa meluncur cek catatan Bos.");
  }

  function handleStartNewMission() {
    setChannels((prev) => {
      const current = prev[activeSlug];
      const nextNum =
        activeSlug === "distriklol"
          ? `EP #0${current.totalFinishedVideos - 9}`
          : `BERKAS #0${current.totalFinishedVideos + 4}`;

      return {
        ...prev,
        [activeSlug]: {
          ...current,
          episodeCode: nextNum,
          progressPercent: 35,
          waitingApproval: true,
          approvalCheckpoint: "Titik Cek 1 · Naskah Baru & Storyboard",
          metrics: {
            ...current.metrics,
            ideaStock: Math.max(1, current.metrics.ideaStock - 1),
          },
          employees: {
            ...current.employees,
            boss: {
              ...current.employees.boss,
              state: "waiting_approval",
              bubbleText: `Review ${nextNum}!`,
              summary: "Misi baru sedang berjalan dan menunggu persetujuan Bos.",
            },
            nolan: {
              ...current.employees.nolan,
              state: "on_fire",
              bubbleText: "Menemukan ide menarik!",
            },
            tifa: {
              ...current.employees.tifa,
              state: "on_fire",
              bubbleText: "Nulis 3 versi hook!",
            },
          },
        },
      };
    });
    setSelectedAgentId("nolan");
    triggerHandoff("nolan", "tifa", "idea");
    showToast(`▶ Misi baru! Nolan mengantar ide ke meja Tifa.`);
  }

  function handleResetDemo() {
    setChannels(INITIAL_CHANNELS);
    setMenuOpen(false);
    showToast("Simulasi Langkah 1C dikembalikan ke kondisi awal.");
  }

  return (
    <div className="pixel-grid-bg min-h-dvh w-full px-2.5 py-2.5 sm:px-4 sm:py-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
      {/* Live Feedback Toast */}
      {toast ? (
        <div
          role="status"
          className="fixed top-4 left-1/2 -translate-x-1/2 z-[70] bg-[#2b211a] border-[3px] border-[#f7c948] px-4 py-2 text-xs font-semibold text-[#fdf3dc] shadow-[4px_4px_0_#17110d]"
        >
          {toast}
        </div>
      ) : null}

      {/* Main Responsive Layout: Mobile 9:16 Stack | Desktop 2-Column Command Center */}
      <div className="mx-auto w-full max-w-[1380px] grid grid-cols-1 lg:grid-cols-[minmax(0,1.15fr)_minmax(380px,0.85fr)] gap-3 sm:gap-4 items-start">
        {/* LEFT COLUMN (Always Visible): Top HUD + Isometric Pixel Office + Bottom HUD */}
        <div className="flex flex-col gap-2.5 sm:gap-3">
          <TopHud
            activeChannel={activeSlug}
            totalFinishedVideos={activeChannel.totalFinishedVideos}
            onSwitchChannel={(slug) => {
              setActiveSlug(slug);
              setSelectedAgentId(slug === "distriklol" ? "tifa" : "ekko");
            }}
          />

          <IsometricOfficeCanvas
            channel={activeChannel}
            selectedAgentId={selectedAgentId}
            onSelectAgent={handleSelectAgent}
            handoffSignal={handoffSignal}
          />

          <BottomHud
            channel={activeChannel}
            onPrimaryAction={() => {
              if (activeChannel.waitingApproval) {
                setSelectedAgentId("boss");
                setMobileSheetOpen(true);
              } else {
                handleStartNewMission();
              }
            }}
            onOpenMenu={() => setMenuOpen(true)}
          />
        </div>

        {/* RIGHT COLUMN (Desktop Command Center — Always Visible on lg+) */}
        <div className="hidden lg:block lg:sticky lg:top-4 lg:max-h-[calc(100dvh-2rem)]">
          <InspectionPanel
            channel={activeChannel}
            selectedAgentId={selectedAgentId}
            onSelectAgent={setSelectedAgentId}
            onApprove={handleApprove}
            onRequestRevision={handleRequestRevision}
          />
        </div>
      </div>

      {/* MOBILE PWA SLIDE-UP SHEET (< lg) */}
      {mobileSheetOpen ? (
        <div
          className="fixed inset-0 z-50 lg:hidden bg-black/65 flex items-end justify-center p-2"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobileSheetOpen(false);
          }}
        >
          <div className="w-full max-w-lg max-h-[85dvh] overflow-y-auto">
            <InspectionPanel
              channel={activeChannel}
              selectedAgentId={selectedAgentId}
              onSelectAgent={setSelectedAgentId}
              onApprove={handleApprove}
              onRequestRevision={handleRequestRevision}
              onCloseMobile={() => setMobileSheetOpen(false)}
            />
          </div>
        </div>
      ) : null}

      {/* RETRO MENU MODAL */}
      {menuOpen ? (
        <div
          className="fixed inset-0 z-[60] bg-black/65 flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMenuOpen(false);
          }}
        >
          <div className="pixel-panel w-full max-w-sm p-4 space-y-3">
            <div className="pixel-panel-dark px-3 py-2 flex items-center justify-between text-[#fdf3dc]">
              <span className="font-pixel text-[10px] text-[#f7c948]">
                MENU CURIOHOUSE
              </span>
              <button
                type="button"
                onClick={() => setMenuOpen(false)}
                className="font-pixel text-[10px] text-[#fdf3dc] cursor-pointer"
              >
                ✕
              </button>
            </div>

            <p className="text-xs text-[#5b4636] leading-relaxed">
              Mode <strong>Langkah 1C (Kantor Hidup v2)</strong>. Karyawan yang
              santai akan jalan-jalan ke vending machine/sofa, dan aksi Bos
              memicu estafet antar-meja!
            </p>

            <div className="grid grid-cols-1 gap-2">
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  handleStartNewMission();
                }}
                className="pixel-btn min-h-[44px] bg-[#3fa35b] text-[#fdf3dc] font-pixel text-[9px] cursor-pointer"
              >
                + SIMULASI MISI BARU
              </button>
              <button
                type="button"
                onClick={handleResetDemo}
                className="pixel-btn min-h-[44px] bg-[#f5e6c8] text-[#2b211a] font-pixel text-[9px] cursor-pointer"
              >
                ↺ RESET DATA DEMO
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
