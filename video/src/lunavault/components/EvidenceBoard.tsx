import React from "react";
import { AbsoluteFill, Img, interpolate, staticFile } from "remotion";
import type {
  CollagePlacement,
  LunaVaultCollageVariant,
  LunaVaultElementsState,
} from "../viewModel";
import { RedString } from "./RedString";

export type EvidenceBoardProps = {
  elements: LunaVaultElementsState;
  collageVariant: LunaVaultCollageVariant;
  sceneProgress: number;
  cameraCssTransform: string;
};

function placementStyle(
  placement: CollagePlacement,
  extraTransform: string,
  opacityFactor: number
): React.CSSProperties {
  return {
    position: "absolute",
    top: placement.top,
    ...(placement.left !== undefined ? { left: placement.left } : {}),
    ...(placement.right !== undefined ? { right: placement.right } : {}),
    width: placement.width,
    height: placement.height,
    objectFit: "contain",
    opacity: placement.opacity * opacityFactor,
    transform: `rotate(${placement.rotateDeg}deg) ${extraTransform}`,
  };
}

/**
 * Layered dark documentary archive board + evidence collage + red investigation string.
 * All public paths are already validated via `validateSafeAssetPublicPath()` before reaching `staticFile()`.
 */
export const EvidenceBoard: React.FC<EvidenceBoardProps> = ({
  elements,
  collageVariant,
  sceneProgress,
  cameraCssTransform,
}) => {
  const evidenceEntrance = interpolate(sceneProgress, [0, 0.18], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const stampEntrance = interpolate(sceneProgress, [0.1, 0.28], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const stampScale = interpolate(sceneProgress, [0.1, 0.26], [1.12, 1.0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const driftPx = interpolate(sceneProgress, [0, 1], [-4, 6], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  return (
    <AbsoluteFill
      style={{
        backgroundColor: "#0E1118",
        transform: cameraCssTransform,
        transformOrigin: "center center",
      }}
    >
      {/* 1. Base Archive Board texture */}
      {elements.archiveBoardPath ? (
        <AbsoluteFill style={{ opacity: 0.48 }}>
          <Img
            src={staticFile(elements.archiveBoardPath)}
            style={{
              width: "100%",
              height: "100%",
              objectFit: "cover",
            }}
          />
        </AbsoluteFill>
      ) : (
        <AbsoluteFill
          style={{
            background:
              "radial-gradient(circle at 50% 35%, #1A1F2C 0%, #0E1118 72%, #080A0F 100%)",
          }}
        />
      )}

      {/* Subtle dark vignette for investigative depth (lightweight gradient, zero blur filter) */}
      <AbsoluteFill
        style={{
          background:
            "radial-gradient(circle at 50% 42%, rgba(14,17,24,0.08) 25%, rgba(8,10,15,0.72) 100%)",
        }}
      />

      {/* 2. Documentary collage evidence layers */}
      {elements.newspaperClippingPath ? (
        <Img
          src={staticFile(elements.newspaperClippingPath)}
          style={placementStyle(
            collageVariant.newspaper,
            `translate3d(0px, ${driftPx}px, 0)`,
            evidenceEntrance
          )}
        />
      ) : null}

      {elements.sepiaMapPath ? (
        <Img
          src={staticFile(elements.sepiaMapPath)}
          style={placementStyle(
            collageVariant.sepiaMap,
            `translate3d(0px, ${-driftPx}px, 0)`,
            evidenceEntrance
          )}
        />
      ) : null}

      {/* 3. Progressive SVG red string connecting evidence pins */}
      <RedString
        points={collageVariant.stringPoints}
        sceneProgress={sceneProgress}
      />

      {/* 4. Archival stamps & redaction bars */}
      {elements.rahasiaStampPath ? (
        <Img
          src={staticFile(elements.rahasiaStampPath)}
          style={placementStyle(
            collageVariant.rahasia,
            `scale(${stampScale})`,
            stampEntrance
          )}
        />
      ) : null}

      {elements.redactedBarPath ? (
        <Img
          src={staticFile(elements.redactedBarPath)}
          style={placementStyle(
            collageVariant.redacted,
            "translate3d(0px, 0px, 0)",
            stampEntrance
          )}
        />
      ) : null}
    </AbsoluteFill>
  );
};
