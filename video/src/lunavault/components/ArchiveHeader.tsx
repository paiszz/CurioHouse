import React from "react";

export type ArchiveHeaderProps = {
  episodeCode: string;
  sceneIndex: number;
  totalScenes: number;
  currentSec: number;
};

/**
 * Editorial archival top bar for LunaVault (`LUNAVAULT // BERKAS #XXX`).
 * Positioned inside mobile vertical safe area with restrained noir palette.
 */
export const ArchiveHeader: React.FC<ArchiveHeaderProps> = ({
  episodeCode,
  sceneIndex,
  totalScenes,
  currentSec,
}) => {
  const sceneTag =
    sceneIndex >= 0 && totalScenes > 0
      ? `LOG ${String(sceneIndex + 1).padStart(2, "0")}/${String(totalScenes).padStart(2, "0")}`
      : "ARCHIVE RECORD";

  const minutes = Math.floor(Math.max(0, currentSec) / 60);
  const seconds = Math.floor(Math.max(0, currentSec) % 60);
  const timecode = `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;

  return (
    <div
      style={{
        position: "absolute",
        top: 84,
        left: 56,
        right: 56,
        display: "flex",
        flexDirection: "column",
        gap: 10,
        zIndex: 30,
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          padding: "14px 22px",
          backgroundColor: "rgba(12, 15, 22, 0.86)",
          borderTop: "2px solid #8E2A2A",
          borderBottom: "1px solid rgba(217, 205, 184, 0.25)",
        }}
      >
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 4,
          }}
        >
          <span
            style={{
              fontFamily: "monospace",
              fontSize: 18,
              letterSpacing: 3,
              color: "#A99B84",
              textTransform: "uppercase",
            }}
          >
            ARCHIVE RECORD · CASE FILE
          </span>
          <span
            style={{
              fontFamily: "monospace",
              fontSize: 30,
              fontWeight: 700,
              letterSpacing: 2.5,
              color: "#F2ECE1",
            }}
          >
            {episodeCode}
          </span>
        </div>

        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-end",
            gap: 4,
            fontFamily: "monospace",
          }}
        >
          <span
            style={{
              fontSize: 17,
              letterSpacing: 2,
              color: "#C85A53",
              fontWeight: 700,
            }}
          >
            {`INVESTIGATION · ${sceneTag}`}
          </span>
          <span
            style={{
              fontSize: 20,
              letterSpacing: 2,
              color: "#C5B9A5",
            }}
          >
            {`TC ${timecode}`}
          </span>
        </div>
      </div>
    </div>
  );
};
