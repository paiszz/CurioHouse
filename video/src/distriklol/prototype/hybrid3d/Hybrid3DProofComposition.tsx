/**
 * Increment 3.1 Remotion Composition: `DistriklolHybrid3DProof`.
 *
 * True Hybrid 2.5D Technical Proof:
 * - Real 3D stylized Pos Satpam environment + lighting + shadows (`Hybrid3DProofScene`)
 * - Real 3D multi-angle camera orbit & dolly (`evaluateHybrid3DProofCamera`)
 * - 2D articulated `<KikoRigSvg>` integrated into 3D world space via deterministic
 *   SVG-to-CanvasTexture billboard (`useDeterministicSvgTexture` + `SvgBillboardMesh3D`)
 * - Authentic EP #9002 audio window (`11.00–24.70s`, `411 frames` @ 30 FPS), single offset,
 *   preserved speaker gating (`EP9002_INC1_SPEAKER_TIMELINE`), and centered `X = 540px` subtitles.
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
import {
  DEFAULT_KIKO_PROTOTYPE_PROPS,
  PROTOTYPE_DEFAULT_FPS,
  PROTOTYPE_DEFAULT_FRAMES,
  PROTOTYPE_SUBTITLE_LAYOUT,
} from "../KikoPrototypeComposition";
import { KikoRigSvg } from "../KikoRigSvg";
import {
  EP9002_INC1_DIRECTION_BEATS,
  evaluateDirectionBeatAndPose,
} from "../poseLibrary";
import type { KikoPrototypeProps, RigFaceState } from "../types";
import {
  EP9002_INC12_AUDIO_START_SEC,
  EP9002_INC1_SPEAKER_TIMELINE,
  evaluateActorVisemeAtFrame,
  evaluateAutoBlink,
  evaluateEyeGaze,
  offsetSpeakerTimelineToWindow,
  offsetWordTimestampsToWindow,
} from "../visemeMapper";
import { Hybrid3DProofScene } from "./Hybrid3DProofScene";
import { useDeterministicSvgTexture } from "./SvgBillboard3D";
import {
  HYBRID3D_SVG_HEIGHT,
  HYBRID3D_SVG_WIDTH,
  evaluateHybrid3DProofCamera,
  evaluateKikoWorldTransform,
} from "./hybrid3dMath";

export const DEFAULT_HYBRID3D_PROOF_PROPS: KikoPrototypeProps = {
  ...DEFAULT_KIKO_PROTOTYPE_PROPS,
};

export const Hybrid3DProofComposition: React.FC<KikoPrototypeProps> = (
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
  const directionBeats =
    props.directionBeats && props.directionBeats.length > 0
      ? props.directionBeats
      : EP9002_INC1_DIRECTION_BEATS;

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

  // Kiko lip-sync, expression, blink, gaze, and articulated pose (reusing Increment 1.2)
  const preBeat = evaluateDirectionBeatAndPose({
    beats: directionBeats,
    frame,
    fps: effectiveFps,
    isSpeaking: false,
  }).beat;

  const visemeRes = evaluateActorVisemeAtFrame({
    actorId: "kiko",
    frame,
    fps: effectiveFps,
    words: relativeWords,
    speakerTimeline: relativeSpeakerTimeline,
    expression: preBeat.expression,
  });

  const { beat, pose } = evaluateDirectionBeatAndPose({
    beats: directionBeats,
    frame,
    fps: effectiveFps,
    isSpeaking: visemeRes.isSpeaking,
  });

  const face: RigFaceState = {
    expression: beat.expression,
    viseme: visemeRes.viseme,
    jawOpen: visemeRes.jawOpen,
    blinkProgress: evaluateAutoBlink({
      frame,
      fps: effectiveFps,
      expression: beat.expression,
      actorSeed: 17,
    }),
    gaze: evaluateEyeGaze({
      target: beat.gaze,
      frame,
      fps: effectiveFps,
    }),
    showSweat: Boolean(beat.showSweat),
    showShockLines: Boolean(beat.showShockLines),
  };

  // Evaluate 3D camera orbit & Kiko grounded 3D billboard transform
  const camera3D = evaluateHybrid3DProofCamera(frame, effectiveFps);
  const kikoTransform = evaluateKikoWorldTransform({
    cameraPos: camera3D.position,
    squashX: pose.squashX,
  });

  // Deterministic React SVG -> 3D CanvasTexture (ground shadow handled in 3D space!)
  const kikoSvgElement = useMemo(
    () => (
      <KikoRigSvg
        pose={pose}
        face={face}
        width={HYBRID3D_SVG_WIDTH}
        height={HYBRID3D_SVG_HEIGHT}
        showGroundShadow={false}
      />
    ),
    [pose, face]
  );

  const { texture: kikoTexture, revision: kikoRevision } =
    useDeterministicSvgTexture(
      kikoSvgElement,
      HYBRID3D_SVG_WIDTH,
      HYBRID3D_SVG_HEIGHT,
      "kiko-3d-proof"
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
    <AbsoluteFill style={{ backgroundColor: "#B8E1FF", overflow: "hidden" }}>
      {safeAudioFile ? (
        <Audio src={staticFile(safeAudioFile)} startFrom={audioStartFrame} />
      ) : null}

      {/* Layer 1: True 3D Stylized Environment + Integrated 2D Kiko Billboard */}
      <Hybrid3DProofScene
        width={width}
        height={height}
        camera={camera3D}
        kikoTexture={kikoTexture}
        kikoRevision={kikoRevision}
        kikoTransform={kikoTransform}
      />

      {/* Layer 2: Soft lower gradient scrim behind centered subtitles (clear of Kiko & portal) */}
      <AbsoluteFill
        style={{
          background:
            "linear-gradient(180deg, rgba(15,23,42,0.0) 70%, rgba(15,23,42,0.48) 100%)",
          pointerEvents: "none",
          zIndex: 15,
        }}
      />

      {/* Layer 3: Centered 2–4 Word Phrase Subtitles (`X = 540px`, strictly below feet/portal) */}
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
