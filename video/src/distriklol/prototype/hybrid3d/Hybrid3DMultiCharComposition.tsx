/**
 * Increment 3.2 Remotion Composition: `DistriklolHybrid3DMultiChar`.
 *
 * True Hybrid 2.5D Multi-Character Scene:
 * - Reuses existing 2D articulated rigs (`KikoRigSvg`, `PakKumisRigSvg`, `BaraRigSvg`)
 *   with zero rig duplication via `useDeterministicSvgTexture` + `SvgBillboardMesh3D`
 * - Integrates all 3 characters into the stylized 3D Pos Satpam world (`Hybrid3DMultiCharScene`)
 *   with real WebGL depth occlusion, perspective scaling, grounded feet, and cast shadows
 * - Preserves authentic EP #9002 audio (`11.00–24.70s`, `411 frames` @ 30 FPS), single offset,
 *   strict speaker gating (`Pak Kumis`, `Kiko`, `Narator`, `Bara` strictly `REST`), and
 *   centered `X = 540px` subtitles (`PROTOTYPE_SUBTITLE_LAYOUT`).
 */

import React, { useMemo } from "react";
import {
  AbsoluteFill,
  Audio,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { extractSafeAudioFileName } from "../../../contracts";
import {
  groupWordsIntoSubtitleLines,
  resolveActiveSubtitleLineAtFrame,
} from "../../../shared/subtitles";
import { BaraRigSvg } from "../BaraRigSvg";
import {
  DEFAULT_KIKO_PROTOTYPE_PROPS,
  PROTOTYPE_DEFAULT_FPS,
  PROTOTYPE_DEFAULT_FRAMES,
  PROTOTYPE_SUBTITLE_LAYOUT,
} from "../KikoPrototypeComposition";
import { KikoRigSvg } from "../KikoRigSvg";
import { PakKumisRigSvg } from "../PakKumisRigSvg";
import type { KikoPrototypeProps } from "../types";
import {
  EP9002_INC12_AUDIO_START_SEC,
  EP9002_INC1_SPEAKER_TIMELINE,
  offsetSpeakerTimelineToWindow,
  offsetWordTimestampsToWindow,
} from "../visemeMapper";
import { Hybrid3DMultiCharScene } from "./Hybrid3DMultiCharScene";
import { useDeterministicSvgTexture } from "./SvgBillboard3D";
import { HYBRID3D_SVG_HEIGHT, HYBRID3D_SVG_WIDTH } from "./hybrid3dMath";
import { evaluateHybrid3DMultiCharFrame } from "./multiChar3dMath";

export const DEFAULT_HYBRID3D_MULTICHAR_PROPS: KikoPrototypeProps = {
  ...DEFAULT_KIKO_PROTOTYPE_PROPS,
};

export const Hybrid3DMultiCharComposition: React.FC<KikoPrototypeProps> = (
  props
) => {
  const frame = useCurrentFrame();
  const { width, height, fps, durationInFrames } = useVideoConfig();
  const effectiveFps = fps > 0 ? fps : props.fps || PROTOTYPE_DEFAULT_FPS;
  const effectiveTotalFrames =
    durationInFrames > 0
      ? durationInFrames
      : props.totalFrames || PROTOTYPE_DEFAULT_FRAMES;
  const windowDurationSec = effectiveTotalFrames / effectiveFps;

  // Single audio window offset applied ONCE (`11.00s` -> frame 330)
  const audioStartSec =
    typeof props.audioStartSec === "number" &&
    Number.isFinite(props.audioStartSec) &&
    props.audioStartSec >= 0
      ? props.audioStartSec
      : EP9002_INC12_AUDIO_START_SEC;
  const audioStartFrame = Math.round(audioStartSec * effectiveFps);

  const sourceSpeakerTimeline =
    props.speakerTimeline && props.speakerTimeline.length > 0
      ? props.speakerTimeline
      : EP9002_INC1_SPEAKER_TIMELINE;

  const relativeWords = useMemo(
    () =>
      offsetWordTimestampsToWindow(
        props.words,
        audioStartSec,
        windowDurationSec
      ),
    [props.words, audioStartSec, windowDurationSec]
  );

  const relativeSpeakerTimeline = useMemo(
    () =>
      offsetSpeakerTimelineToWindow(
        sourceSpeakerTimeline,
        audioStartSec,
        windowDurationSec
      ),
    [sourceSpeakerTimeline, audioStartSec, windowDurationSec]
  );

  const state = evaluateHybrid3DMultiCharFrame({
    frame,
    fps: effectiveFps,
    relativeWords,
    relativeSpeakerTimeline,
  });

  // 1. Kiko SVG -> Persistent 3D CanvasTexture (ground shadow handled in 3D)
  const kikoSvg = useMemo(
    () => (
      <KikoRigSvg
        pose={state.kiko.pose}
        face={state.kiko.face}
        width={HYBRID3D_SVG_WIDTH}
        height={HYBRID3D_SVG_HEIGHT}
        showGroundShadow={false}
      />
    ),
    [state.kiko.pose, state.kiko.face]
  );
  const kikoTex = useDeterministicSvgTexture(
    kikoSvg,
    HYBRID3D_SVG_WIDTH,
    HYBRID3D_SVG_HEIGHT,
    "kiko-3d-multi"
  );

  // 2. Pak Kumis SVG (Satpam cap + badge + clipboard) -> Persistent 3D CanvasTexture
  const pakKumisSvg = useMemo(
    () => (
      <PakKumisRigSvg
        pose={state.pakKumis.pose}
        face={state.pakKumis.face}
        width={HYBRID3D_SVG_WIDTH}
        height={HYBRID3D_SVG_HEIGHT}
        showSatpamAccessory
        holdClipboard={state.pakKumis.holdClipboard}
        showGroundShadow={false}
      />
    ),
    [state.pakKumis.pose, state.pakKumis.face, state.pakKumis.holdClipboard]
  );
  const pakKumisTex = useDeterministicSvgTexture(
    pakKumisSvg,
    HYBRID3D_SVG_WIDTH,
    HYBRID3D_SVG_HEIGHT,
    "pak-kumis-3d-multi"
  );

  // 3. Bara SVG (strictly REST mouth, reactive gaze/expression) -> Persistent 3D CanvasTexture
  const baraSvg = useMemo(
    () => (
      <BaraRigSvg
        pose={state.bara.pose}
        face={state.bara.face}
        handsInPockets={state.bara.handsInPockets}
        width={HYBRID3D_SVG_WIDTH}
        height={HYBRID3D_SVG_HEIGHT}
        showGroundShadow={false}
      />
    ),
    [state.bara.pose, state.bara.face, state.bara.handsInPockets]
  );
  const baraTex = useDeterministicSvgTexture(
    baraSvg,
    HYBRID3D_SVG_WIDTH,
    HYBRID3D_SVG_HEIGHT,
    "bara-3d-multi"
  );

  // Clean centered 2–4 word phrase subtitles (`X = 540px`)
  const subtitleLines = useMemo(
    () =>
      groupWordsIntoSubtitleLines(relativeWords, {
        minWordsPerLine: 2,
        maxWordsPerLine: 4,
        maxPauseGapSec: 0.55,
      }),
    [relativeWords]
  );

  const activeSubLine = resolveActiveSubtitleLineAtFrame(
    subtitleLines,
    frame,
    effectiveFps
  );

  const safeAudioFile = extractSafeAudioFileName(props.audioFileName);

  return (
    <AbsoluteFill style={{ backgroundColor: "#A8DAFF", overflow: "hidden" }}>
      {safeAudioFile ? (
        <Audio src={staticFile(safeAudioFile)} startFrom={audioStartFrame} />
      ) : null}

      {/* Layer 1: True 3D Multi-Character Environment + 3 Integrated 2D Billboards */}
      <Hybrid3DMultiCharScene
        width={width}
        height={height}
        camera={state.camera}
        portalRattleDeg={state.portalRattleDeg}
        gallonTiltRad={state.gallonTiltRad}
        gallonBounceY={state.gallonBounceY}
        kiko={{
          texture: kikoTex.texture,
          revision: kikoTex.revision,
          transform: state.kiko.transform,
        }}
        pakKumis={{
          texture: pakKumisTex.texture,
          revision: pakKumisTex.revision,
          transform: state.pakKumis.transform,
        }}
        bara={{
          texture: baraTex.texture,
          revision: baraTex.revision,
          transform: state.bara.transform,
        }}
      />

      {/* Layer 2: Soft lower gradient scrim behind centered subtitles */}
      <AbsoluteFill
        style={{
          background:
            "linear-gradient(180deg, rgba(15,23,42,0.0) 70%, rgba(15,23,42,0.46) 100%)",
          pointerEvents: "none",
          zIndex: 15,
        }}
      />

      {/* Layer 3: Centered 2–4 Word Phrase Subtitles (`X = 540px`) */}
      <div
        style={{
          position: "absolute",
          left: PROTOTYPE_SUBTITLE_LAYOUT.outerLeftPx,
          right: PROTOTYPE_SUBTITLE_LAYOUT.outerRightPx,
          bottom: PROTOTYPE_SUBTITLE_LAYOUT.bottomPx,
          paddingLeft: PROTOTYPE_SUBTITLE_LAYOUT.symmetricPaddingXPx,
          paddingRight: PROTOTYPE_SUBTITLE_LAYOUT.symmetricPaddingXPx,
          boxSizing: "border-box",
          display: "flex",
          justifyContent: "center",
          alignItems: "center",
          minHeight: 108,
          pointerEvents: "none",
          zIndex: 30,
        }}
      >
        {activeSubLine.line ? (
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "center",
              gap: "0 14px",
              fontFamily: "sans-serif",
              fontSize: 50,
              fontWeight: 900,
              lineHeight: 1.2,
              textAlign: "center",
              width: "100%",
              maxWidth: PROTOTYPE_SUBTITLE_LAYOUT.innerMaxWidthPx,
              margin: "0 auto",
            }}
          >
            {activeSubLine.line.words.map((lw, idx) => {
              const isCurrent = idx === activeSubLine.activeWordIndexInLine;
              return (
                <span
                  key={`${lw.sanitizedIndex}-${lw.word.word}`}
                  style={{
                    color: isCurrent ? "#FACC15" : "#FFFFFF",
                    WebkitTextStroke: "3.2px #111827",
                    textShadow:
                      "0 5px 0 #111827, 0 8px 20px rgba(15, 23, 42, 0.62)",
                    transform: isCurrent ? "scale(1.06)" : "scale(1)",
                    display: "inline-block",
                  }}
                >
                  {lw.word.word}
                </span>
              );
            })}
          </div>
        ) : null}
      </div>
    </AbsoluteFill>
  );
};
