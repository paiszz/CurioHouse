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
    showToast("Simulasi dikembalikan ke kondisi awal.");
  }

  return (
    <div
      data-channel={activeSlug}
      className="ch-studio-shell bg-[var(--ch-channel-backdrop,var(--ch-bg-charcoal))] text-[var(--ch-channel-text)] min-h-dvh lg:h-dvh lg:overflow-hidden w-full px-2.5 py-2.5 sm:px-3.5 sm:py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] flex flex-col"
    >
      {/* Live Feedback Toast */}
      {toast ? (
        <div
          role="status"
          className="fixed top-4 left-1/2 -translate-x-1/2 z-[70] bg-[var(--ch-bg-charcoal-elevated)] border border-[var(--ch-approval-yellow)] rounded-[var(--ch-radius-sm)] px-4 py-2 text-xs font-semibold text-[#F6F1E7] shadow-[var(--ch-shadow-floating)]"
        >
          {toast}
        </div>
      ) : null}

      {/* Unified Studio Frame: Top HUD + Responsive 2-Column Creative Workspace */}
      <div className="mx-auto w-full max-w-[1600px] flex-1 min-h-0 flex flex-col gap-2.5">
        <TopHud
          activeChannel={activeSlug}
          channel={activeChannel}
          onSwitchChannel={(slug) => {
            setActiveSlug(slug);
            setSelectedAgentId(slug === "distriklol" ? "tifa" : "ekko");
          }}
        />

        {/* Workspace Grid: Mobile Tight Stack | Desktop 2-Column Fitted to Viewport */}
        <div className="lg:flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_380px] xl:grid-cols-[minmax(0,1fr)_420px] gap-2.5 items-stretch">
          {/* LEFT: Main Office Canvas Stage + Compact Production Bottom HUD */}
          <div className="flex flex-col min-h-0 gap-2.5">
            <div className="lg:flex-1 min-h-0 flex items-center justify-center">
              <IsometricOfficeCanvas
                channel={activeChannel}
                selectedAgentId={selectedAgentId}
                onSelectAgent={handleSelectAgent}
                handoffSignal={handoffSignal}
                className="w-full lg:w-auto lg:h-full max-w-full max-h-full"
              />
            </div>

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

          {/* RIGHT (Desktop Command Center — Employee Profile & Deliverables) */}
          <div className="hidden lg:block min-h-0 h-full">
            <InspectionPanel
              channel={activeChannel}
              selectedAgentId={selectedAgentId}
              onSelectAgent={setSelectedAgentId}
              onApprove={handleApprove}
              onRequestRevision={handleRequestRevision}
            />
          </div>
        </div>
      </div>

      {/* MOBILE PWA SLIDE-UP SHEET (< lg) */}
      {mobileSheetOpen ? (
        <div
          className="fixed inset-0 z-50 lg:hidden bg-black/65 backdrop-blur-[1px] flex items-end justify-center p-2"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobileSheetOpen(false);
          }}
        >
          <div className="w-full max-w-lg max-h-[85dvh] flex flex-col">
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

      {/* STUDIO MENU MODAL */}
      {menuOpen ? (
        <div
          className="fixed inset-0 z-[60] bg-black/65 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMenuOpen(false);
          }}
        >
          <div className="ch-surface bg-[var(--ch-channel-surface)] text-[var(--ch-channel-text)] border border-[var(--ch-channel-border)] shadow-[var(--ch-shadow-panel)] rounded-[var(--ch-radius-md)] w-full max-w-sm p-4 space-y-3.5">
            <div className="flex items-center justify-between pb-2.5 border-b border-[var(--ch-channel-border)]">
              <span className="ch-font-display text-[10px] text-[var(--ch-channel-accent)]">
                MENU CURIOHOUSE
              </span>
              <button
                type="button"
                onClick={() => setMenuOpen(false)}
                className="ch-btn px-2 py-1 text-xs font-semibold text-[var(--ch-channel-text-muted)] hover:text-[var(--ch-channel-text)] cursor-pointer"
                aria-label="Tutup menu"
              >
                ✕
              </button>
            </div>

            <p className="text-xs text-[var(--ch-channel-text-muted)] leading-relaxed">
              Mode <strong className="text-[var(--ch-channel-text)]">Simulasi Studio</strong>.
              Karyawan yang selesai bekerja akan beristirahat di area lounge atau
              coffee corner, dan aksi CEO memicu estafet langsung antar-meja.
            </p>

            <div className="grid grid-cols-1 gap-2">
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  handleStartNewMission();
                }}
                className="ch-btn min-h-[42px] bg-[var(--ch-success-green)] text-[#F6F1E7] text-xs font-bold cursor-pointer hover:brightness-105"
              >
                + Simulasi Misi Baru
              </button>
              <button
                type="button"
                onClick={handleResetDemo}
                className="ch-btn min-h-[42px] bg-[var(--ch-channel-surface-alt)] text-[var(--ch-channel-text)] border border-[var(--ch-channel-border)] text-xs font-semibold cursor-pointer hover:border-[var(--ch-channel-accent)]"
              >
                ↺ Reset Data Demo
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
