"use client";

import { useEffect, useRef, useState } from "react";
import type { AgentId, AgentState, ChannelSlug } from "@/lib/studio-mock";
import {
  CREATIVE_DESK_ANCHORS,
  OFFICE_LOGICAL_H,
  OFFICE_LOGICAL_W,
  configureHiDpiCanvas,
  createStaticOfficeCache,
  drawCreativeChair,
  drawCreativeDesk,
  officeIsoToScreen,
  officeLogicalToPercent,
  renderDepthSortedScene,
  type DepthSortableItem,
} from "@/lib/creative-office-renderer";

const AGENT_IDS: AgentId[] = [
  "boss",
  "nolan",
  "tifa",
  "rohan",
  "marika",
  "ekko",
  "evelyn",
];

const PREVIEW_STATES: Record<AgentId, AgentState> = {
  boss: "waiting_approval",
  nolan: "working",
  tifa: "on_fire",
  rohan: "working",
  marika: "working",
  ekko: "on_fire",
  evelyn: "working",
};

export function CreativeOfficePreview() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cacheRef = useRef(createStaticOfficeCache());
  const [slug, setSlug] = useState<ChannelSlug>("distriklol");
  const [showLabels, setShowLabels] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    configureHiDpiCanvas(canvas, dpr);

    let rafId = 0;
    let lastTime = 0;
    let tick = 0;
    const STEP_MS = 180;

    const renderFrame = () => {
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      ctx.imageSmoothingEnabled = false;
      cacheRef.current.drawCachedRoom(ctx, slug, dpr);

      const queue: DepthSortableItem[] = [];
      for (const id of AGENT_IDS) {
        const anchor = CREATIVE_DESK_ANCHORS[id];
        const seatPt = officeIsoToScreen(anchor.seatU, anchor.seatV);
        const deskPt = officeIsoToScreen(anchor.deskU, anchor.deskV);

        queue.push({
          y: seatPt.y - 2,
          draw: () => drawCreativeChair(ctx, anchor, slug),
        });

        queue.push({
          y: deskPt.y + 8,
          draw: () =>
            drawCreativeDesk(ctx, anchor, slug, PREVIEW_STATES[id], tick),
        });
      }

      renderDepthSortedScene(queue);
    };

    const loop = (now: number) => {
      if (!document.hidden && now - lastTime >= STEP_MS) {
        lastTime = now;
        tick += 1;
        renderFrame();
      }
      rafId = window.requestAnimationFrame(loop);
    };

    renderFrame();
    rafId = window.requestAnimationFrame(loop);

    return () => window.cancelAnimationFrame(rafId);
  }, [slug]);

  return (
    <main
      data-channel={slug}
      className="min-h-dvh w-full bg-[var(--ch-bg-charcoal)] text-[var(--ch-text-on-dark)] px-4 py-6 flex flex-col items-center justify-center gap-4"
    >
      {/* Top Preview Controls */}
      <header className="w-full max-w-[960px] flex flex-wrap items-center justify-between gap-3 bg-[var(--ch-bg-charcoal-elevated)] border border-[var(--ch-border-strong)] px-4 py-3 rounded-[var(--ch-radius-md)]">
        <div>
          <p className="ch-font-display text-[11px] text-[var(--ch-approval-yellow)]">
            CURIOHOUSE · PHASE 1.2.1 PREVIEW
          </p>
          <p className="ch-font-ui text-xs text-[#b8bdc7] mt-1">
            Isolated visual preview for{" "}
            <code className="ch-font-meta text-[11px] text-[var(--ch-wall-ivory)]">
              creative-office-renderer.ts
            </code>{" "}
            (640×520 HiDPI · Offscreen Static Cache)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSlug("distriklol")}
            className={`px-3 py-2 text-xs font-semibold rounded-[var(--ch-radius-sm)] border transition-colors cursor-pointer ${
              slug === "distriklol"
                ? "bg-[var(--ch-accent-blue)] text-[var(--ch-text-on-accent)] border-[var(--ch-wall-ivory)]"
                : "bg-[var(--ch-bg-charcoal)] text-[#b8bdc7] border-[var(--ch-neutral-dark)] hover:text-white"
            }`}
          >
            Distriklol (Warm Oak)
          </button>
          <button
            type="button"
            onClick={() => setSlug("lunavault")}
            className={`px-3 py-2 text-xs font-semibold rounded-[var(--ch-radius-sm)] border transition-colors cursor-pointer ${
              slug === "lunavault"
                ? "bg-[var(--ch-accent-blue)] text-[var(--ch-text-on-accent)] border-[var(--ch-wall-ivory)]"
                : "bg-[var(--ch-bg-charcoal)] text-[#b8bdc7] border-[var(--ch-neutral-dark)] hover:text-white"
            }`}
          >
            LunaVault (Dark Noir)
          </button>
          <button
            type="button"
            onClick={() => setShowLabels((v) => !v)}
            className={`px-3 py-2 text-xs font-semibold rounded-[var(--ch-radius-sm)] border transition-colors cursor-pointer ${
              showLabels
                ? "bg-[var(--ch-approval-yellow)] text-[var(--ch-bg-charcoal)] border-[var(--ch-bg-charcoal)]"
                : "bg-[var(--ch-bg-charcoal)] text-[#b8bdc7] border-[var(--ch-neutral-dark)] hover:text-white"
            }`}
          >
            {showLabels ? "Sembunyikan Label" : "Tampilkan Label Meja"}
          </button>
        </div>
      </header>

      {/* Canvas Preview Stage */}
      <section className="relative w-full max-w-[960px] aspect-[640/520] overflow-hidden border-2 border-[var(--ch-neutral-dark)] rounded-[var(--ch-radius-sm)] shadow-[var(--ch-shadow-ambient)] bg-[var(--ch-bg-charcoal)]">
        <canvas
          ref={canvasRef}
          width={OFFICE_LOGICAL_W}
          height={OFFICE_LOGICAL_H}
          className="pixel-art block w-full h-full"
          aria-label={`Preview Modern Isometric Creative Office tema ${slug}`}
        />

        {/* Optional Workstation Anchor Overlay for Visual Audit */}
        {showLabels
          ? AGENT_IDS.map((id) => {
              const anchor = CREATIVE_DESK_ANCHORS[id];
              const pt = officeIsoToScreen(anchor.deskU, anchor.deskV);
              const pos = officeLogicalToPercent(pt.x, pt.y - 44);
              return (
                <div
                  key={id}
                  style={{ left: `${pos.xPct}%`, top: `${pos.yPct}%` }}
                  className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 bg-[#1E1F24]/90 border border-[#E6B84C] px-2 py-0.5 text-[10px] font-mono text-[#F6F1E7] whitespace-nowrap"
                >
                  {anchor.shortLabel} · {anchor.deskType}
                </div>
              );
            })
          : null}
      </section>

      {/* Compact Zone Legend */}
      <footer className="w-full max-w-[960px] grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px] ch-font-ui">
        <div className="bg-[var(--ch-bg-charcoal-elevated)] border border-[var(--ch-neutral-dark)] px-2.5 py-1.5 rounded-[var(--ch-radius-sm)]">
          <span className="font-bold text-[var(--ch-approval-yellow)]">1. CEO Area</span>
          <p className="text-[#b8bdc7]">Bos + Planning Board</p>
        </div>
        <div className="bg-[var(--ch-bg-charcoal-elevated)] border border-[var(--ch-neutral-dark)] px-2.5 py-1.5 rounded-[var(--ch-radius-sm)]">
          <span className="font-bold text-[var(--ch-accent-blue)]">2. Research &amp; Write</span>
          <p className="text-[#b8bdc7]">Nolan + Tifa + Rak</p>
        </div>
        <div className="bg-[var(--ch-bg-charcoal-elevated)] border border-[var(--ch-neutral-dark)] px-2.5 py-1.5 rounded-[var(--ch-radius-sm)]">
          <span className="font-bold text-[var(--ch-success-green)]">3. Visual &amp; Audio</span>
          <p className="text-[#b8bdc7]">Rohan + Marika (Glass)</p>
        </div>
        <div className="bg-[var(--ch-bg-charcoal-elevated)] border border-[var(--ch-neutral-dark)] px-2.5 py-1.5 rounded-[var(--ch-radius-sm)]">
          <span className="font-bold text-[var(--ch-error-red)]">4. Edit &amp; Publish</span>
          <p className="text-[#b8bdc7]">Ekko + Evelyn Counter</p>
        </div>
        <div className="bg-[var(--ch-bg-charcoal-elevated)] border border-[var(--ch-neutral-dark)] px-2.5 py-1.5 rounded-[var(--ch-radius-sm)] col-span-2 sm:col-span-1">
          <span className="font-bold text-[var(--ch-floor-oak)]">5. Common Area</span>
          <p className="text-[#b8bdc7]">Sofa + Coffee Corner</p>
        </div>
      </footer>
    </main>
  );
}
