import React from "react";
import type { ActiveSubtitleLineResolution } from "../../shared/subtitles";

export type CinematicSubtitlesProps = {
  subtitleState: ActiveSubtitleLineResolution;
  highlightText: string | null;
};

/**
 * Mobile-safe cinematic documentary subtitle region (3–5 words per line).
 * - Renders nothing during silence / inter-line gaps so no wrong word appears.
 * - Highlights the exact spoken word in warm cream/crimson while preserving original text.
 */
export const CinematicSubtitles: React.FC<CinematicSubtitlesProps> = ({
  subtitleState,
  highlightText,
}) => {
  const activeLine = subtitleState.line;

  return (
    <div
      style={{
        position: "absolute",
        left: 56,
        right: 56,
        bottom: 108,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 16,
        zIndex: 35,
        pointerEvents: "none",
      }}
    >
      {/* Subtle editorial case highlight tag from timeline[i].highlightText */}
      {highlightText ? (
        <div
          style={{
            padding: "8px 20px",
            backgroundColor: "rgba(142, 34, 34, 0.84)",
            borderLeft: "4px solid #E6D8C3",
            fontFamily: "monospace",
            fontSize: 22,
            fontWeight: 700,
            letterSpacing: 1.8,
            color: "#F4EFE6",
            textTransform: "uppercase",
            textAlign: "center",
            maxWidth: "92%",
          }}
        >
          {highlightText}
        </div>
      ) : null}

      {/* Word-synchronized cinematic subtitle bar (hidden during silence/gaps) */}
      <div
        style={{
          minHeight: 112,
          width: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {activeLine ? (
          <div
            style={{
              padding: "18px 28px",
              borderRadius: 12,
              backgroundColor: "rgba(10, 12, 18, 0.86)",
              border: "1px solid rgba(217, 205, 184, 0.22)",
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "center",
              columnGap: 14,
              rowGap: 8,
              textAlign: "center",
              maxWidth: "100%",
            }}
          >
            {activeLine.words.map((item, idx) => {
              const isSpoken = idx === subtitleState.activeWordIndexInLine;
              return (
                <span
                  key={`${activeLine.lineIndex}-${item.sanitizedIndex}`}
                  style={{
                    fontFamily: "sans-serif",
                    fontSize: 44,
                    fontWeight: isSpoken ? 800 : 600,
                    lineHeight: 1.25,
                    letterSpacing: 0.4,
                    color: isSpoken ? "#E6B84C" : "#F4EFE6",
                    textShadow: "0 2px 6px rgba(0, 0, 0, 0.85)",
                    borderBottom: isSpoken
                      ? "3px solid #C85A53"
                      : "3px solid transparent",
                    paddingBottom: 2,
                  }}
                >
                  {item.word.word}
                </span>
              );
            })}
          </div>
        ) : null}
      </div>
    </div>
  );
};
