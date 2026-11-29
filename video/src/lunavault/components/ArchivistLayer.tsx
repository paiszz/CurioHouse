import React from "react";
import { Img, interpolate, staticFile } from "remotion";
import type { LunaVaultArchivistState } from "../viewModel";

export type ArchivistLayerProps = {
  archivist: LunaVaultArchivistState;
  sceneProgress: number;
};

/**
 * Sang Arsiparis transparent PNG layer.
 * Preserves RGBA alpha over the archive collage and transitions smoothly per scene.
 */
export const ArchivistLayer: React.FC<ArchivistLayerProps> = ({
  archivist,
  sceneProgress,
}) => {
  const entranceOpacity = interpolate(sceneProgress, [0, 0.14], [0.2, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const entranceY = interpolate(sceneProgress, [0, 0.16], [16, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const subtleDriftScale = interpolate(sceneProgress, [0, 1], [1.0, 1.025], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const displayHeight = 880;
  const displayWidth = Math.round(
    (displayHeight * archivist.width) / Math.max(1, archivist.height)
  );

  return (
    <div
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 330,
        display: "flex",
        justifyContent: "center",
        alignItems: "flex-end",
        pointerEvents: "none",
        zIndex: 20,
      }}
    >
      <div
        style={{
          position: "relative",
          width: displayWidth,
          height: displayHeight,
          opacity: entranceOpacity,
          transform: `translate3d(0px, ${entranceY}px, 0) scale(${subtleDriftScale})`,
          transformOrigin: "bottom center",
          display: "flex",
          alignItems: "flex-end",
          justifyContent: "center",
        }}
      >
        {archivist.publicPath ? (
          <Img
            src={staticFile(archivist.publicPath)}
            style={{
              width: "100%",
              height: "100%",
              objectFit: "contain",
            }}
          />
        ) : (
          <div
            style={{
              width: 340,
              height: 460,
              borderRadius: 18,
              border: "1px solid rgba(217, 205, 184, 0.28)",
              backgroundColor: "rgba(12, 15, 22, 0.72)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontFamily: "monospace",
              fontSize: 22,
              letterSpacing: 2,
              color: "#A99B84",
              textTransform: "uppercase",
            }}
          >
            {archivist.characterName}
          </div>
        )}
      </div>
    </div>
  );
};
