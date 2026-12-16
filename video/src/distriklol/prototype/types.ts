/**
 * Local type contracts for `DistriklolRigPrototype` (Increment 1 — Isolated).
 *
 * Strictly local to `video/src/distriklol/prototype/` so Production
 * `video/src/contracts.ts` (`schemaVersion: 1`) remains completely untouched.
 */

import type { RenderWordTimestamp } from "../../contracts";

export type VisemeId =
  | "REST"
  | "AA"
  | "EE"
  | "OO"
  | "MBP"
  | "FV"
  | "LNT"
  | "WIDE";

export const ALL_VISEME_IDS: readonly VisemeId[] = [
  "REST",
  "AA",
  "EE",
  "OO",
  "MBP",
  "FV",
  "LNT",
  "WIDE",
] as const;

export type PrototypeSpeakerId =
  | "kiko"
  | "pak_kumis"
  | "bara"
  | "narrator"
  | "none";

/**
 * Manual prototype speaker timeline entry.
 *
 * `timestamps.json` produced by Edge-TTS contains word boundaries only and does
 * NOT include speaker diarization; speaker ownership is configured explicitly here.
 */
export type SpeakerSegment = {
  actorId: PrototypeSpeakerId;
  startSec: number;
  endSec: number;
  note?: string;
};

export type KikoExpressionId = "datar" | "senyum" | "bingung" | "kaget";

export type KikoGestureId =
  | "idle_breathe"
  | "talk_explain"
  | "point_forward"
  | "hands_on_hips"
  | "shock_recoil";

export type EyeGazeTarget = {
  /** Horizontal gaze in `[-1, 1]` (`-1` = screen left, `0` = center, `+1` = screen right). */
  x: number;
  /** Vertical gaze in `[-1, 1]` (`-1` = up, `0` = level, `+1` = down). */
  y: number;
};

export type KikoDirectionBeat = {
  startSec: number;
  endSec: number;
  expression: KikoExpressionId;
  gesture: KikoGestureId;
  gaze: EyeGazeTarget;
  showSweat?: boolean;
  showShockLines?: boolean;
  label?: string;
};

export type VisemeEvaluationResult = {
  viseme: VisemeId;
  isSpeaking: boolean;
  jawOpen: number;
  activeSpeaker: PrototypeSpeakerId;
  activeWord: string | null;
};

export type RigFaceState = {
  expression: KikoExpressionId;
  viseme: VisemeId;
  jawOpen: number;
  /** Blink closure in `[0, 1]` (`0` = fully open, `1` = fully closed). */
  blinkProgress: number;
  gaze: EyeGazeTarget;
  showSweat: boolean;
  showShockLines: boolean;
};

export type RigPoseState = {
  torsoTiltDeg: number;
  torsoTranslateY: number;
  squashX: number;
  stretchY: number;
  headTiltDeg: number;
  headTranslateY: number;
  leftUpperArmDeg: number;
  leftForearmDeg: number;
  rightUpperArmDeg: number;
  rightForearmDeg: number;
  leftThighDeg: number;
  leftShinDeg: number;
  rightThighDeg: number;
  rightShinDeg: number;
  drawstringSwayDeg: number;
};

export type KikoPrototypeProps = {
  audioFileName: string | null;
  /**
   * Start offset (seconds) into the source EP #9002 audio & timestamps window.
   * Applied ONCE to `<Audio startFrom>`, `words`, and `speakerTimeline` so all
   * timing uses a single consistent relative composition clock (`0..durationSec`).
   */
  audioStartSec?: number;
  fps: number;
  totalFrames: number;
  words: readonly RenderWordTimestamp[];
  speakerTimeline?: readonly SpeakerSegment[];
  directionBeats?: readonly KikoDirectionBeat[];
};
