import React, { useMemo } from "react";
import {
  AbsoluteFill,
  Audio,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import type { RenderProps } from "../contracts";
import { groupWordsIntoSubtitleLines } from "../shared/subtitles";
import { ArchiveHeader } from "./components/ArchiveHeader";
import { ArchivistLayer } from "./components/ArchivistLayer";
import { CinematicSubtitles } from "./components/CinematicSubtitles";
import { EvidenceBoard } from "./components/EvidenceBoard";
import { buildLunaVaultFrameViewModel } from "./viewModel";

/**
 * Production Documentary Collage / Dark Motion Graphics composition for LunaVault.
 *
 * - 1080 × 1920 @ 30 FPS, schemaVersion: 1 (`RenderProps`)
 * - 100% frame-driven & deterministic (no network calls, no CSS wall-clock animations)
 * - Safe against missing/invalid assets, empty timelines, or legacy smoke props
 */
export const LunaVaultComposition: React.FC<RenderProps> = (props) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const subtitleLines = useMemo(
    () => groupWordsIntoSubtitleLines(props.words),
    [props.words]
  );

  const vm = buildLunaVaultFrameViewModel(props, frame, fps, subtitleLines);
  const totalScenes = Array.isArray(props.timeline) ? props.timeline.length : 0;

  return (
    <AbsoluteFill
      style={{
        backgroundColor: "#0B0D13",
        color: "#F4EFE6",
        overflow: "hidden",
      }}
    >
      {/* Validated local audio via staticFile() */}
      {vm.audioFileName ? <Audio src={staticFile(vm.audioFileName)} /> : null}

      {/* Layer 1: Archive board, documentary collage evidence, red string, and stamps */}
      <EvidenceBoard
        elements={vm.elements}
        collageVariant={vm.collageVariant}
        sceneProgress={vm.timelineState.sceneProgress}
        cameraCssTransform={vm.cameraTransform.cssTransform}
      />

      {/* Layer 2: Subtle dark lower gradient for Archivist grounding & subtitle legibility */}
      <AbsoluteFill
        style={{
          background:
            "linear-gradient(180deg, rgba(11,13,19,0.52) 0%, rgba(11,13,19,0.0) 24%, rgba(11,13,19,0.08) 58%, rgba(8,10,15,0.88) 88%, rgba(8,10,15,0.96) 100%)",
          pointerEvents: "none",
          zIndex: 15,
        }}
      />

      {/* Layer 3: Sang Arsiparis transparent PNG layer synced to timeline */}
      <ArchivistLayer
        archivist={vm.archivist}
        sceneProgress={vm.timelineState.sceneProgress}
      />

      {/* Layer 4: Archival editorial header (`LUNAVAULT // BERKAS #XXX`) */}
      <ArchiveHeader
        episodeCode={vm.episodeCode}
        sceneIndex={vm.timelineState.sceneIndex}
        totalScenes={totalScenes}
        currentSec={vm.timelineState.currentSec}
      />

      {/* Layer 5: Word-level cinematic subtitles (3–5 words/line) + case highlight */}
      <CinematicSubtitles
        subtitleState={vm.subtitleState}
        highlightText={vm.highlightText}
      />
    </AbsoluteFill>
  );
};
