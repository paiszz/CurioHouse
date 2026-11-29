import React from "react";
import type { DistriklolSubtitleState } from "../viewModel";

export type ComedySubtitlesProps = {
  subtitle: DistriklolSubtitleState;
};

/**
 * Bold 1-word pop-in comedy subtitle overlay for Distriklol portrait shorts.
 *
 * - Strictly driven by `vm.subtitle` (sourced from `shared/subtitles.ts`).
 * - Renders nothing for the active word during silence gaps (never shows stale words).
 * - High-contrast yellow/white typography with crisp dark outline inside mobile safe area.
 */
export const ComedySubtitles: React.FC<ComedySubtitlesProps> = ({
  subtitle,
}) => {
  return (
    <div
      style={{
        position: "absolute",
        left: 48,
        right: 48,
        bottom: 112,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 14,
        pointerEvents: "none",
        zIndex: 35,
      }}
    >
      {/* Active spoken 1-word punchy caption (hidden cleanly during gaps) */}
      <div
        style={{
          minHeight: 110,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          maxWidth: "96%",
        }}
      >
        {subtitle.activeWordText ? (
          <div
            style={{
              fontFamily: "sans-serif",
              fontSize: 78,
              fontWeight: 900,
              lineHeight: 1.08,
              letterSpacing: 1.5,
              textTransform: "uppercase",
              textAlign: "center",
              color: "#FACC15",
              WebkitTextStroke: "4px #111827",
              textShadow:
                "0 6px 0 #111827, 0 10px 22px rgba(15, 23, 42, 0.55)",
              padding: "4px 16px",
            }}
          >
            {subtitle.activeWordText}
          </div>
        ) : null}
      </div>

      {/* Compact comic punchline highlight banner from timeline[i].highlightText */}
      {subtitle.highlightText ? (
        <div
          style={{
            padding: "10px 24px",
            borderRadius: 14,
            backgroundColor: "rgba(17, 24, 39, 0.9)",
            border: "3px solid #F4C430",
            fontFamily: "sans-serif",
            fontSize: 28,
            fontWeight: 800,
            letterSpacing: 1.0,
            color: "#F8FAFC",
            textAlign: "center",
            maxWidth: "92%",
            boxShadow: "0 4px 0 rgba(17, 24, 39, 0.65)",
          }}
        >
          {subtitle.highlightText}
        </div>
      ) : null}
    </div>
  );
};
