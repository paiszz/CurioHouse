/**
 * Isolated Increment 1 Remotion Composition: `DistriklolRigPrototype`.
 *
 * Proves:
 * - Single-character Kiko modular articulated SVG rig preserving original identity
 * - Manual speaker timeline gating (strict `REST` when Kiko is not the speaker)
 * - 8-viseme Indonesian lip-sync from EP #9002 word-level `timestamps.json`
 * - Natural auto-blink, eye gaze, expressions, and articulated body gestures
 * - Clean 2–4 word phrase subtitles with zero debug HUD
 *
 * Does NOT touch Production `DistriklolComposition`, Three.js, `contracts.ts`, or Worker.
 */

import React, { useMemo } from "react";
import {
  AbsoluteFill,
  Audio,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { extractSafeAudioFileName } from "../../contracts";
import {
  groupWordsIntoSubtitleLines,
  resolveActiveSubtitleLineAtFrame,
} from "../../shared/subtitles";
import {
  CHARACTER_BOTTOM_PX,
  CHARACTER_DISPLAY_HEIGHT,
  DISTRIKLOL_CANVAS_WIDTH,
  SUBTITLE_RIGHT_PX,
  SUBTITLE_SAFE_BOTTOM_PX,
} from "../layoutConfig";
import { KikoRigSvg } from "./KikoRigSvg";
import {
  EP9002_INC1_DIRECTION_BEATS,
  evaluateDirectionBeatAndPose,
} from "./poseLibrary";
import type { KikoPrototypeProps, RigFaceState } from "./types";
import {
  EP9002_INC12_AUDIO_START_SEC,
  EP9002_INC1_SPEAKER_TIMELINE,
  evaluateActorVisemeAtFrame,
  evaluateAutoBlink,
  evaluateEyeGaze,
  offsetSpeakerTimelineToWindow,
  offsetWordTimestampsToWindow,
} from "./visemeMapper";

export const PROTOTYPE_DEFAULT_FPS = 30;
export const PROTOTYPE_DEFAULT_FRAMES = 411; // 13.70 seconds @ 30 FPS (11.00–24.70s EP #9002)

/**
 * Symmetric horizontal centering layout for prototype subtitles on 1080×1920 canvas.
 *
 * Fixes Increment 1's -40px leftward shift caused by asymmetric margins (`left: 90, right: 170`):
 * - Outer container spans `left: 0, right: 0` (width = 1080px, center = X 540px).
 * - Symmetric horizontal safe padding (`170px` left & right) preserves the TikTok/Reels/Shorts
 *   right rail clearance while keeping the inner content box (`740px`) dead-center at `X = 540px`.
 */
export const PROTOTYPE_SUBTITLE_LAYOUT = {
  canvasWidthPx: DISTRIKLOL_CANVAS_WIDTH,
  outerLeftPx: 0,
  outerRightPx: 0,
  symmetricPaddingXPx: SUBTITLE_RIGHT_PX,
  innerMaxWidthPx: DISTRIKLOL_CANVAS_WIDTH - SUBTITLE_RIGHT_PX * 2,
  centerXPx: DISTRIKLOL_CANVAS_WIDTH / 2,
  bottomPx: SUBTITLE_SAFE_BOTTOM_PX,
} as const;

export const DEFAULT_KIKO_PROTOTYPE_PROPS: KikoPrototypeProps = {
  audioFileName: null,
  audioStartSec: EP9002_INC12_AUDIO_START_SEC,
  fps: PROTOTYPE_DEFAULT_FPS,
  totalFrames: PROTOTYPE_DEFAULT_FRAMES,
  words: [],
  speakerTimeline: EP9002_INC1_SPEAKER_TIMELINE,
  directionBeats: EP9002_INC1_DIRECTION_BEATS,
};

export const KikoPrototypeComposition: React.FC<KikoPrototypeProps> = (
  props
) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const effectiveFps = fps > 0 ? fps : props.fps || PROTOTYPE_DEFAULT_FPS;
  const effectiveTotalFrames =
    durationInFrames > 0
      ? durationInFrames
      : props.totalFrames || PROTOTYPE_DEFAULT_FRAMES;
  const windowDurationSec = effectiveTotalFrames / effectiveFps;

  // Single source of truth for audio window offset (applied ONCE to Audio, words, speakerTimeline)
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

  // Resolve current direction beat first so expression informs viseme & blink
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

  const blinkProgress = evaluateAutoBlink({
    frame,
    fps: effectiveFps,
    expression: beat.expression,
    actorSeed: 17,
  });

  const gaze = evaluateEyeGaze({
    target: beat.gaze,
    frame,
    fps: effectiveFps,
  });

  const face: RigFaceState = {
    expression: beat.expression,
    viseme: visemeRes.viseme,
    jawOpen: visemeRes.jawOpen,
    blinkProgress,
    gaze,
    showSweat: Boolean(beat.showSweat),
    showShockLines: Boolean(beat.showShockLines),
  };

  // Clean 2–4 word phrase subtitles reusing `shared/subtitles.ts` on relativeWords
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
  const rigDisplayWidth = Math.round((CHARACTER_DISPLAY_HEIGHT * 512) / 768);

  return (
    <AbsoluteFill
      style={{
        background:
          "linear-gradient(180deg, #CFE8FF 0%, #EAF4FF 56%, #CBD5E1 56%, #94A3B8 100%)",
        overflow: "hidden",
      }}
    >
      {safeAudioFile ? (
        <Audio src={staticFile(safeAudioFile)} startFrom={audioStartFrame} />
      ) : null}

      {/* Subtle studio horizon line for grounded 2D staging */}
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: "56%",
          height: 6,
          backgroundColor: "#475569",
          opacity: 0.35,
          pointerEvents: "none",
        }}
      />

      {/* Soft lower readability scrim behind clean phrase subtitles */}
      <AbsoluteFill
        style={{
          background:
            "linear-gradient(180deg, rgba(15,23,42,0.0) 64%, rgba(15,23,42,0.36) 100%)",
          pointerEvents: "none",
        }}
      />

      {/* Kiko Modular Articulated Rig centered at X = 540px (Option C+ vertical framing) */}
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: CHARACTER_BOTTOM_PX,
          display: "flex",
          justifyContent: "center",
          alignItems: "flex-end",
          pointerEvents: "none",
        }}
      >
        <KikoRigSvg
          pose={pose}
          face={face}
          width={rigDisplayWidth}
          height={CHARACTER_DISPLAY_HEIGHT}
          showGroundShadow
        />
      </div>

      {/* Clean 2–4 Word Phrase Subtitles — Symmetric X = 540px Canvas Center */}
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
          minHeight: 110,
          pointerEvents: "none",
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
              fontSize: 54,
              fontWeight: 900,
              lineHeight: 1.18,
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
                    WebkitTextStroke: "3.5px #111827",
                    textShadow:
                      "0 5px 0 #111827, 0 8px 18px rgba(15, 23, 42, 0.55)",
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
