/**
 * Increment 2 Multi-Character 2.5D Prototype Composition: `DistriklolMultiCharPrototype`.
 *
 * Brings together:
 * - Kiko (`KikoRigSvg` — unchanged from Increment 1.2)
 * - Pak Kumis (`PakKumisRigSvg` — modular rig + satpam cap/badge + clipboard + 8-viseme mouth)
 * - Bara (`BaraRigSvg` — modular rig + deadpan reactions, strictly REST mouth)
 * - Water Gallon (`WaterGallonPropSvg`) & Guard Post 2.5D Stage (`GuardPostStage25D`)
 * - Authentic EP #9002 audio window (`11.00–24.70s`, `411 frames` @ 30 FPS) with single offset
 * - Symmetric `X = 540px` clean 2–4 word subtitles (`PROTOTYPE_SUBTITLE_LAYOUT`)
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
import { CHARACTER_DISPLAY_HEIGHT } from "../layoutConfig";
import { BaraRigSvg } from "./BaraRigSvg";
import { GuardPostStage25D } from "./GuardPostStage25D";
import {
  DEFAULT_KIKO_PROTOTYPE_PROPS,
  PROTOTYPE_DEFAULT_FPS,
  PROTOTYPE_DEFAULT_FRAMES,
  PROTOTYPE_SUBTITLE_LAYOUT,
} from "./KikoPrototypeComposition";
import { KikoRigSvg } from "./KikoRigSvg";
import { PakKumisRigSvg } from "./PakKumisRigSvg";
import { WaterGallonPropSvg } from "./StagePropsSvg";
import { evaluateMultiCharFrame } from "./multiCharStaging";
import type { KikoPrototypeProps } from "./types";
import {
  EP9002_INC12_AUDIO_START_SEC,
  EP9002_INC1_SPEAKER_TIMELINE,
  offsetSpeakerTimelineToWindow,
  offsetWordTimestampsToWindow,
} from "./visemeMapper";

export const DEFAULT_MULTI_CHAR_PROTOTYPE_PROPS: KikoPrototypeProps = {
  ...DEFAULT_KIKO_PROTOTYPE_PROPS,
};

export const MultiCharPrototypeComposition: React.FC<KikoPrototypeProps> = (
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

  // Single audio window offset applied ONCE to <Audio>, words, and speakerTimeline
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

  const stage = evaluateMultiCharFrame({
    frame,
    fps: effectiveFps,
    relativeWords,
    relativeSpeakerTimeline,
  });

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
  const baseRigHeight = CHARACTER_DISPLAY_HEIGHT;
  const baseRigWidth = Math.round((CHARACTER_DISPLAY_HEIGHT * 512) / 768);

  const baraW = Math.round(baseRigWidth * stage.bara.placement.scale);
  const baraH = Math.round(baseRigHeight * stage.bara.placement.scale);
  const pkW = Math.round(baseRigWidth * stage.pakKumis.placement.scale);
  const pkH = Math.round(baseRigHeight * stage.pakKumis.placement.scale);
  const kikoW = Math.round(baseRigWidth * stage.kiko.placement.scale);
  const kikoH = Math.round(baseRigHeight * stage.kiko.placement.scale);

  return (
    <AbsoluteFill style={{ backgroundColor: "#7DD3FC", overflow: "hidden" }}>
      {safeAudioFile ? (
        <Audio src={staticFile(safeAudioFile)} startFrom={audioStartFrame} />
      ) : null}

      {/* Layer 1: 2.5D Comic-Outlined Guard Post Environment with Parallax */}
      <GuardPostStage25D
        cameraPanX={stage.camera.panX}
        cameraPanY={stage.camera.panY}
        cameraScale={stage.camera.scale}
        portalRattleDeg={stage.camera.portalRattleDeg}
      />

      {/* Layer 2: Multi-Character & Props World Stage coupled to 2.5D camera zoom/pan */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          transformOrigin: "540px 1020px",
          transform: `scale(${stage.camera.scale})`,
          pointerEvents: "none",
        }}
      >
        {/* Background Depth Layer (z=1, 0.72× parallax): Bara observing casually */}
        <div
          style={{
            position: "absolute",
            left: Math.round(
              stage.bara.placement.centerX - baraW / 2 + stage.camera.panX * 0.72
            ),
            bottom: Math.round(
              stage.bara.placement.bottomPx - stage.camera.panY * 0.72
            ),
            width: baraW,
            height: baraH,
            zIndex: stage.bara.placement.zIndex,
          }}
        >
          <BaraRigSvg
            pose={stage.bara.pose}
            face={stage.bara.face}
            handsInPockets={stage.bara.handsInPockets}
            width={baraW}
            height={baraH}
            showGroundShadow
          />
        </div>

        {/* Midground Depth Layer (z=2, 0.92× parallax): Pak Kumis + Clipboard */}
        <div
          style={{
            position: "absolute",
            left: Math.round(
              stage.pakKumis.placement.centerX -
                pkW / 2 +
                stage.camera.panX * 0.92
            ),
            bottom: Math.round(
              stage.pakKumis.placement.bottomPx - stage.camera.panY * 0.92
            ),
            width: pkW,
            height: pkH,
            zIndex: stage.pakKumis.placement.zIndex,
          }}
        >
          <PakKumisRigSvg
            pose={stage.pakKumis.pose}
            face={stage.pakKumis.face}
            width={pkW}
            height={pkH}
            showSatpamAccessory
            holdClipboard={stage.pakKumis.holdClipboard}
            showGroundShadow
          />
        </div>

        {/* Foreground Depth Layer (z=3, 1.0× parallax): Kiko (Increment 1.2 rig) */}
        <div
          style={{
            position: "absolute",
            left: Math.round(
              stage.kiko.placement.centerX - kikoW / 2 + stage.camera.panX
            ),
            bottom: Math.round(
              stage.kiko.placement.bottomPx - stage.camera.panY
            ),
            width: kikoW,
            height: kikoH,
            zIndex: stage.kiko.placement.zIndex,
          }}
        >
          <KikoRigSvg
            pose={stage.kiko.pose}
            face={stage.kiko.face}
            width={kikoW}
            height={kikoH}
            showGroundShadow
          />
        </div>

        {/* Foreground Prop Layer (z=4, 1.0× parallax): Water Gallon beside Kiko */}
        <div
          style={{
            position: "absolute",
            left: Math.round(
              stage.gallon.centerX -
                stage.gallon.width / 2 +
                stage.camera.panX
            ),
            bottom: Math.round(stage.gallon.bottomPx - stage.camera.panY),
            width: stage.gallon.width,
            height: stage.gallon.height,
            zIndex: stage.gallon.zIndex,
          }}
        >
          <WaterGallonPropSvg
            width={stage.gallon.width}
            height={stage.gallon.height}
            tiltDeg={stage.gallon.tiltDeg}
            bounceY={stage.gallon.bounceY}
          />
        </div>
      </div>

      {/* Subtle lower readability scrim behind clean phrase subtitles */}
      <AbsoluteFill
        style={{
          background:
            "linear-gradient(180deg, rgba(15,23,42,0.0) 66%, rgba(15,23,42,0.42) 100%)",
          pointerEvents: "none",
          zIndex: 15,
        }}
      />

      {/* Clean 2–4 Word Phrase Subtitles — Reusing Symmetric X = 540px Layout */}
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
