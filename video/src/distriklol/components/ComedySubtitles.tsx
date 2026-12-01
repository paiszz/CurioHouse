import React from "react";
import {
  SUBTITLE_BANNER_FONT_SIZE,
  SUBTITLE_FONT_SIZE,
  SUBTITLE_GAP_PX,
  SUBTITLE_LEFT_PX,
  SUBTITLE_MIN_HEIGHT_PX,
  SUBTITLE_RIGHT_PX,
  SUBTITLE_SAFE_BOTTOM_PX,
} from "../layoutConfig";
import type { DistriklolSubtitleState } from "../viewModel";

export type ComedySubtitlesProps = {
  subtitle: DistriklolSubtitleState;
};

/**
 * Bold 1-word pop-in comedy subtitle overlay for Distriklol portrait shorts.
 *
 * - Strictly driven by `vm.subtitle` (sourced from `shared/subtitles.ts`).
 * - Renders nothing for the active word during silence gaps (never shows stale words).
 * - Positioned via centralized `layoutConfig.ts` (Option C+ cross-platform safe zone).
 */
export const ComedySubtitles: React.FC<ComedySubtitlesProps> = ({
  subtitle,
}) => {
  return (
    <div
      style={{
        position: "absolute",
        left: SUBTITLE_LEFT_PX,
        right: SUBTITLE_RIGHT_PX,
        bottom: SUBTITLE_SAFE_BOTTOM_PX,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: SUBTITLE_GAP_PX,
        pointerEvents: "none",
        zIndex: 35,
      }}
    >
      {/* Active spoken punchy caption (hidden cleanly during gaps) */}
      <div
        style={{
          minHeight: SUBTITLE_MIN_HEIGHT_PX,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          maxWidth: "100%",
        }}
      >
        {subtitle.activeWordText ? (
          <div
            style={{
              fontFamily: "sans-serif",
              fontSize: SUBTITLE_FONT_SIZE,
              fontWeight: 900,
              lineHeight: 1.08,
              letterSpacing: 1.5,
              textTransform: "uppercase",
              textAlign: "center",
              color: "#FACC15",
              WebkitTextStroke: "4px #111827",
              textShadow:
                "0 6px 0 #111827, 0 10px 22px rgba(15, 23, 42, 0.62)",
              padding: "4px 12px",
              wordBreak: "break-word",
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
            padding: "8px 20px",
            borderRadius: 14,
            backgroundColor: "rgba(17, 24, 39, 0.9)",
            border: "3px solid #F4C430",
            fontFamily: "sans-serif",
            fontSize: SUBTITLE_BANNER_FONT_SIZE,
            fontWeight: 800,
            letterSpacing: 1.0,
            color: "#F8FAFC",
            textAlign: "center",
            maxWidth: "96%",
            boxShadow: "0 4px 0 rgba(17, 24, 39, 0.65)",
          }}
        >
          {subtitle.highlightText}
        </div>
      ) : null}
    </div>
  );
};
