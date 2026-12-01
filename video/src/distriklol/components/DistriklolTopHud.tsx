import React from "react";
import {
  TOP_HUD_LEFT_PX,
  TOP_HUD_RIGHT_PX,
  TOP_HUD_TOP_PX,
} from "../layoutConfig";

export type DistriklolTopHudProps = {
  episodeTag: string;
  sceneIndex: number;
  totalScenes: number;
};

/**
 * Compact comic channel badge for Distriklol inside the mobile vertical safe area.
 * Minimal footprint so it never crowds the 3D environment or character cutout.
 */
export const DistriklolTopHud: React.FC<DistriklolTopHudProps> = ({
  episodeTag,
  sceneIndex,
  totalScenes,
}) => {
  const sceneLabel =
    sceneIndex >= 0 && totalScenes > 0
      ? `SC ${String(sceneIndex + 1).padStart(2, "0")}/${String(totalScenes).padStart(2, "0")}`
      : "DISTRIK";

  return (
    <div
      style={{
        position: "absolute",
        top: TOP_HUD_TOP_PX,
        left: TOP_HUD_LEFT_PX,
        right: TOP_HUD_RIGHT_PX,
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        pointerEvents: "none",
        zIndex: 30,
      }}
    >
      <div
        style={{
          padding: "10px 20px",
          borderRadius: 12,
          backgroundColor: "#F4C430",
          border: "3px solid #111827",
          boxShadow: "0 4px 0 #111827",
          fontFamily: "sans-serif",
          fontSize: 24,
          fontWeight: 900,
          letterSpacing: 1.2,
          color: "#111827",
        }}
      >
        {episodeTag}
      </div>

      <div
        style={{
          padding: "10px 18px",
          borderRadius: 12,
          backgroundColor: "rgba(17, 24, 39, 0.86)",
          border: "2px solid #F4C430",
          fontFamily: "monospace",
          fontSize: 20,
          fontWeight: 700,
          letterSpacing: 1.5,
          color: "#F8FAFC",
        }}
      >
        {sceneLabel}
      </div>
    </div>
  );
};
