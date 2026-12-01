import React from "react";
import {
  AbsoluteFill,
  Audio,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import type { RenderProps } from "../contracts";
import { CharacterPuppetLayer } from "./components/CharacterPuppetLayer";
import { ComedySubtitles } from "./components/ComedySubtitles";
import { DistriklolTopHud } from "./components/DistriklolTopHud";
import { DistriklolScene3D } from "./scene/DistriklolScene3D";
import { buildDistriklolFrameViewModel } from "./viewModel";

/**
 * Production Hybrid 2.5D Comedy Composition for Distriklol.
 *
 * - 1080 × 1920 @ 30 FPS, `RenderProps` (`schemaVersion: 1`)
 * - 3D stylized procedural world (`DistriklolScene3D` via `@remotion/three`)
 * - 2D SVG cutout puppet layer (`CharacterPuppetLayer` with `puppetMotion`)
 * - Bold 1-word comedy subtitles (`ComedySubtitles`) & minimal Top HUD (`DistriklolTopHud`)
 * - 100% frame-driven & deterministic (zero wall-clock time, zero network calls)
 */
export const DistriklolComposition: React.FC<RenderProps> = (props) => {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();

  const vm = buildDistriklolFrameViewModel(props, frame, fps);
  const totalScenes = Array.isArray(props.timeline) ? props.timeline.length : 0;

  return (
    <AbsoluteFill
      style={{
        backgroundColor: vm.locationMatch.theme.skyColor,
        overflow: "hidden",
      }}
    >
      {/* Validated local audio via staticFile() */}
      {vm.audioFileName ? <Audio src={staticFile(vm.audioFileName)} /> : null}

      {/* Layer 1: 3D Stylized Low-Poly World + Deterministic 3D Camera Rig */}
      <DistriklolScene3D
        width={width}
        height={height}
        locationMatch={vm.locationMatch}
        rig3D={vm.cameraState.rig3D}
      />

      {/* Layer 2: Subtle lower readability scrim behind Option C+ comedy subtitles */}
      <AbsoluteFill
        style={{
          background:
            "linear-gradient(180deg, rgba(15,23,42,0.0) 60%, rgba(15,23,42,0.46) 100%)",
          pointerEvents: "none",
          zIndex: 15,
        }}
      />

      {/* Layer 3: 2D Cartoon Cutout Puppet coupled to 2.5D camera framing */}
      <CharacterPuppetLayer
        character={vm.character}
        puppetMotion={vm.puppetMotion}
        puppet25D={vm.cameraState.puppet25D}
      />

      {/* Layer 4: Minimal Distriklol Top HUD */}
      <DistriklolTopHud
        episodeTag={vm.episodeTag}
        sceneIndex={vm.timelineState.sceneIndex}
        totalScenes={totalScenes}
      />

      {/* Layer 5: Bold 1-word Comedy Subtitles + Highlight Banner */}
      <ComedySubtitles subtitle={vm.subtitle} />
    </AbsoluteFill>
  );
};
