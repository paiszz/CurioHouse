/**
 * Deterministic Multi-Character Staging, Interaction, Camera, & Prop Orchestrator
 * for `DistriklolMultiCharPrototype` (Increment 2).
 *
 * Pure TypeScript (zero React/DOM runtime) so every stage coordinate, depth order,
 * speaker gate, reaction beat, and prop placement across all 411 frames (`13.70s`)
 * is 100% deterministic and unit-testable.
 */

import type { RenderWordTimestamp } from "../../contracts";
import { easeInOutSine, easeOutCubic } from "../../shared/easing";
import type { BaraExpressionId, BaraFaceState } from "./BaraRigSvg";
import type {
  PakKumisExpressionId,
  PakKumisFaceState,
} from "./PakKumisRigSvg";
import {
  EP9002_INC1_DIRECTION_BEATS,
  evaluateDirectionBeatAndPose,
} from "./poseLibrary";
import type {
  EyeGazeTarget,
  RigFaceState,
  RigPoseState,
  SpeakerSegment,
} from "./types";
import {
  evaluateActorVisemeAtFrame,
  evaluateAutoBlink,
  evaluateEyeGaze,
} from "./visemeMapper";

export type StagePlacement = {
  /** Horizontal center X on the 1080px canvas. */
  centerX: number;
  /** Distance from canvas bottom edge to character shoe baseline. */
  bottomPx: number;
  /** Depth perspective scale (`foreground > midground > background`). */
  scale: number;
  /** Explicit depth z-order (`1` = background, `2` = midground, `3` = foreground). */
  zIndex: number;
};

export type PrototypeStageCameraState = {
  scale: number;
  panX: number;
  panY: number;
  portalRattleDeg: number;
};

export type WaterGallonStageState = {
  centerX: number;
  bottomPx: number;
  width: number;
  height: number;
  tiltDeg: number;
  bounceY: number;
  zIndex: number;
};

export type MultiCharFrameState = {
  camera: PrototypeStageCameraState;
  kiko: {
    placement: StagePlacement;
    pose: RigPoseState;
    face: RigFaceState;
    isSpeaking: boolean;
  };
  pakKumis: {
    placement: StagePlacement;
    pose: RigPoseState;
    face: PakKumisFaceState;
    isSpeaking: boolean;
    holdClipboard: boolean;
  };
  bara: {
    placement: StagePlacement;
    pose: RigPoseState;
    face: BaraFaceState;
    isSpeaking: false;
    handsInPockets: boolean;
  };
  gallon: WaterGallonStageState;
};

type PakKumisGestureId =
  | "stop_command"
  | "point_interrogate"
  | "listen_skeptical"
  | "head_shake_dismiss"
  | "clipboard_lecture";

type PakKumisBeat = {
  startSec: number;
  endSec: number;
  expression: PakKumisExpressionId;
  gesture: PakKumisGestureId;
  gaze: EyeGazeTarget;
};

type BaraBeat = {
  startSec: number;
  endSec: number;
  expression: BaraExpressionId;
  gaze: EyeGazeTarget;
  handsInPockets: boolean;
  leanDeg: number;
};

const PAK_KUMIS_BEATS: readonly PakKumisBeat[] = [
  {
    startSec: 0.0,
    endSec: 1.45,
    expression: "tegas",
    gesture: "stop_command",
    gaze: { x: -0.85, y: 0.04 },
  },
  {
    startSec: 1.45,
    endSec: 5.2,
    expression: "tegas",
    gesture: "point_interrogate",
    gaze: { x: -0.82, y: 0.05 },
  },
  {
    startSec: 5.2,
    endSec: 7.45,
    expression: "curiga",
    gesture: "listen_skeptical",
    gaze: { x: -0.8, y: 0.06 },
  },
  {
    startSec: 7.45,
    endSec: 9.55,
    expression: "curiga",
    gesture: "listen_skeptical",
    gaze: { x: -0.88, y: 0.08 },
  },
  {
    startSec: 9.55,
    endSec: 12.15,
    expression: "geleng",
    gesture: "head_shake_dismiss",
    gaze: { x: -0.7, y: 0.02 },
  },
  {
    startSec: 12.15,
    endSec: 13.8,
    expression: "tegas",
    gesture: "clipboard_lecture",
    gaze: { x: -0.85, y: 0.05 },
  },
] as const;

const BARA_BEATS: readonly BaraBeat[] = [
  {
    startSec: 0.0,
    endSec: 2.6,
    expression: "datar",
    gaze: { x: 0.55, y: 0.05 },
    handsInPockets: true,
    leanDeg: -1.5,
  },
  {
    startSec: 2.6,
    endSec: 5.4,
    expression: "malas",
    gaze: { x: 0.72, y: 0.04 },
    handsInPockets: true,
    leanDeg: 1.8,
  },
  {
    startSec: 5.4,
    endSec: 7.45,
    expression: "datar",
    gaze: { x: -0.68, y: 0.08 },
    handsInPockets: true,
    leanDeg: -2.0,
  },
  {
    startSec: 7.45,
    endSec: 9.6,
    expression: "angkat_alis",
    gaze: { x: -0.78, y: 0.06 },
    handsInPockets: false,
    leanDeg: -3.2,
  },
  {
    startSec: 9.6,
    endSec: 12.15,
    expression: "sinis",
    gaze: { x: 0.7, y: 0.02 },
    handsInPockets: true,
    leanDeg: 2.4,
  },
  {
    startSec: 12.15,
    endSec: 13.8,
    expression: "sinis",
    gaze: { x: -0.35, y: 0.04 },
    handsInPockets: true,
    leanDeg: 3.0,
  },
] as const;

type CameraSegment = {
  startSec: number;
  endSec: number;
  fromScale: number;
  toScale: number;
  fromPanX: number;
  toPanX: number;
  fromPanY: number;
  toPanY: number;
};

const CAMERA_SEGMENTS: readonly CameraSegment[] = [
  {
    startSec: 0.0,
    endSec: 1.45,
    fromScale: 1.0,
    toScale: 1.06,
    fromPanX: 0,
    toPanX: -14,
    fromPanY: 0,
    toPanY: 6,
  },
  {
    startSec: 1.45,
    endSec: 5.2,
    fromScale: 1.06,
    toScale: 1.08,
    fromPanX: -14,
    toPanX: -22,
    fromPanY: 6,
    toPanY: 8,
  },
  {
    startSec: 5.2,
    endSec: 7.45,
    fromScale: 1.08,
    toScale: 1.07,
    fromPanX: -22,
    toPanX: 24,
    fromPanY: 8,
    toPanY: 4,
  },
  {
    startSec: 7.45,
    endSec: 9.6,
    fromScale: 1.07,
    toScale: 1.04,
    fromPanX: 24,
    toPanX: 12,
    fromPanY: 4,
    toPanY: 2,
  },
  {
    startSec: 9.6,
    endSec: 12.15,
    fromScale: 1.04,
    toScale: 1.06,
    fromPanX: 12,
    toPanX: -18,
    fromPanY: 2,
    toPanY: 5,
  },
  {
    startSec: 12.15,
    endSec: 13.8,
    fromScale: 1.06,
    toScale: 1.1,
    fromPanX: -18,
    toPanX: -10,
    fromPanY: 5,
    toPanY: 10,
  },
] as const;

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * clamp(t, 0, 1);
}

function round3(v: number): number {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
}

const MULTI_BEAT_BLEND_SEC = 0.26;

function blendRigPose(a: RigPoseState, b: RigPoseState, t: number): RigPoseState {
  const k = clamp(t, 0, 1);
  return {
    torsoTiltDeg: round3(lerp(a.torsoTiltDeg, b.torsoTiltDeg, k)),
    torsoTranslateY: round3(lerp(a.torsoTranslateY, b.torsoTranslateY, k)),
    squashX: round3(lerp(a.squashX, b.squashX, k)),
    stretchY: round3(lerp(a.stretchY, b.stretchY, k)),
    headTiltDeg: round3(lerp(a.headTiltDeg, b.headTiltDeg, k)),
    headTranslateY: round3(lerp(a.headTranslateY, b.headTranslateY, k)),
    leftUpperArmDeg: round3(lerp(a.leftUpperArmDeg, b.leftUpperArmDeg, k)),
    leftForearmDeg: round3(lerp(a.leftForearmDeg, b.leftForearmDeg, k)),
    rightUpperArmDeg: round3(lerp(a.rightUpperArmDeg, b.rightUpperArmDeg, k)),
    rightForearmDeg: round3(lerp(a.rightForearmDeg, b.rightForearmDeg, k)),
    leftThighDeg: round3(lerp(a.leftThighDeg, b.leftThighDeg, k)),
    leftShinDeg: round3(lerp(a.leftShinDeg, b.leftShinDeg, k)),
    rightThighDeg: round3(lerp(a.rightThighDeg, b.rightThighDeg, k)),
    rightShinDeg: round3(lerp(a.rightShinDeg, b.rightShinDeg, k)),
    drawstringSwayDeg: round3(lerp(a.drawstringSwayDeg, b.drawstringSwayDeg, k)),
  };
}

function resolveBeatByTime<T extends { startSec: number; endSec: number }>(
  beats: readonly T[],
  timeSec: number
): { beat: T; index: number; localSec: number } {
  let idx = beats.length - 1;
  for (let i = 0; i < beats.length; i += 1) {
    if (timeSec >= beats[i].startSec && timeSec < beats[i].endSec) {
      idx = i;
      break;
    }
    if (timeSec < beats[i].startSec) {
      idx = Math.max(0, i - 1);
      break;
    }
  }
  const beat = beats[idx];
  return { beat, index: idx, localSec: Math.max(0, timeSec - beat.startSec) };
}

function evaluateCamera(timeSec: number): PrototypeStageCameraState {
  const { beat: seg, localSec } = resolveBeatByTime(CAMERA_SEGMENTS, timeSec);
  const segDur = Math.max(0.01, seg.endSec - seg.startSec);
  const eased = easeInOutSine(clamp(localSec / segDur, 0, 1));

  // Punchy impact micro-rattle on "Stop!" (`0.10–0.75s`)
  const stopImpact =
    timeSec >= 0.08 && timeSec <= 0.78
      ? Math.sin((timeSec - 0.08) * 38.0) * (1 - (timeSec - 0.08) / 0.7)
      : 0;

  // Subtle ambient breeze + rattle on boom barrier portal
  const portalRattleDeg =
    stopImpact * 2.2 + Math.sin(timeSec * 1.6) * 0.35;

  return {
    scale: round3(lerp(seg.fromScale, seg.toScale, eased)),
    panX: round3(lerp(seg.fromPanX, seg.toPanX, eased) + stopImpact * 4.5),
    panY: round3(lerp(seg.fromPanY, seg.toPanY, eased) + Math.abs(stopImpact) * 2.5),
    portalRattleDeg: round3(portalRattleDeg),
  };
}

function evaluatePakKumisPose(params: {
  gesture: PakKumisGestureId;
  timeSec: number;
  localSec: number;
  isSpeaking: boolean;
}): RigPoseState {
  const t = params.timeSec;
  const breathe = Math.sin(t * 2.1 + 0.7);
  const speechPulse = params.isSpeaking ? Math.sin(t * 9.5) : 0;
  const speechNod = params.isSpeaking ? Math.sin(t * 4.8) : 0;

  // Screen-right arm always holds clipboard steadily with gentle weight bob
  let pose: RigPoseState = {
    torsoTiltDeg: breathe * 0.7,
    torsoTranslateY: breathe * 1.8,
    squashX: 1.0 - breathe * 0.006,
    stretchY: 1.0 + breathe * 0.006,
    headTiltDeg: breathe * 1.0 + speechNod * 2.4,
    headTranslateY: breathe * 1.0 + (params.isSpeaking ? Math.abs(speechPulse) * 1.5 : 0),
    leftUpperArmDeg: 6 + breathe * 1.5,
    leftForearmDeg: -10,
    rightUpperArmDeg: -18 - breathe * 1.5,
    rightForearmDeg: 42 + breathe * 1.5,
    leftThighDeg: 0,
    leftShinDeg: 0,
    rightThighDeg: 0,
    rightShinDeg: 0,
    drawstringSwayDeg: 0,
  };

  if (params.gesture === "stop_command") {
    // Authoritative raised left arm ("Stop!") pointing/halting Kiko on screen-left
    const snap = easeInOutSine(clamp(params.localSec / 0.28, 0, 1));
    pose = {
      ...pose,
      torsoTiltDeg: -3.5 * snap,
      squashX: 1.0 + Math.sin(snap * Math.PI) * 0.03,
      stretchY: 1.0 - Math.sin(snap * Math.PI) * 0.03,
      headTiltDeg: -4.0 * snap + speechNod * 2.0,
      leftUpperArmDeg: lerp(8, 76, snap) + speechPulse * 3.5,
      leftForearmDeg: lerp(-10, -24, snap) + speechPulse * 4.0,
      rightUpperArmDeg: -22,
      rightForearmDeg: 46,
    };
  } else if (params.gesture === "point_interrogate") {
    // Rhythmic stern pointing toward Kiko while questioning life purpose
    const pointWave = Math.sin(t * 5.6);
    pose = {
      ...pose,
      torsoTiltDeg: -2.4 + speechNod * 1.5,
      headTiltDeg: -3.0 + speechNod * 3.5,
      leftUpperArmDeg: 62 + pointWave * 8,
      leftForearmDeg: -18 + pointWave * 10,
      rightUpperArmDeg: -24 - breathe * 1.5,
      rightForearmDeg: 50 + Math.sin(t * 3.4) * 4,
    };
  } else if (params.gesture === "listen_skeptical") {
    // Attentive unimpressed guard stance listening to Kiko's plea (mouth REST)
    pose = {
      ...pose,
      torsoTiltDeg: 1.6 + breathe * 0.8,
      headTiltDeg: 4.5 + Math.sin(t * 1.9) * 1.8,
      leftUpperArmDeg: 32 + breathe * 1.5,
      leftForearmDeg: -68 - breathe * 1.5,
      rightUpperArmDeg: -26,
      rightForearmDeg: 56 + breathe * 2.0,
    };
  } else if (params.gesture === "head_shake_dismiss") {
    // Clear rhythmic head-shake ("Pak Kumis geleng-geleng", mouth REST)
    const shake = Math.sin(params.localSec * 9.2);
    const decay = clamp(1 - params.localSec / 2.8, 0.35, 1);
    pose = {
      ...pose,
      torsoTiltDeg: 1.2 + shake * 1.4 * decay,
      headTiltDeg: shake * 11.5 * decay,
      headTranslateY: Math.abs(shake) * 1.5,
      leftUpperArmDeg: 28 + shake * 4 * decay,
      leftForearmDeg: -60,
      rightUpperArmDeg: -22,
      rightForearmDeg: 52,
    };
  } else if (params.gesture === "clipboard_lecture") {
    // Raises clipboard slightly while lecturing ("Galon bisa diisi ulang")
    const emphasis = Math.sin(t * 6.5);
    pose = {
      ...pose,
      torsoTiltDeg: -3.0 + speechNod * 1.8,
      headTiltDeg: -2.5 + speechNod * 3.2,
      leftUpperArmDeg: 54 + emphasis * 10,
      leftForearmDeg: -36 + emphasis * 12,
      rightUpperArmDeg: -36 + emphasis * 5,
      rightForearmDeg: 62 - emphasis * 6,
    };
  }

  return pose;
}

function evaluateBaraPose(params: {
  beat: BaraBeat;
  timeSec: number;
  isStrolling: boolean;
}): RigPoseState {
  const t = params.timeSec;
  // Slightly slower, detached breathing rhythm (non-mechanical, phase-shifted from Kiko/Pak Kumis)
  const breathe = Math.sin(t * 1.7 + 2.1);
  const walkCycle = params.isStrolling ? Math.sin(t * 7.2) : 0;

  return {
    torsoTiltDeg: round3(params.beat.leanDeg + breathe * 0.9),
    torsoTranslateY: round3(breathe * 1.6 + Math.abs(walkCycle) * -4.0),
    squashX: round3(1.0 - breathe * 0.005),
    stretchY: round3(1.0 + breathe * 0.005),
    headTiltDeg: round3(-params.beat.leanDeg * 0.8 + Math.sin(t * 1.2 + 1.1) * 2.2),
    headTranslateY: round3(breathe * 1.0),
    leftUpperArmDeg: params.beat.handsInPockets ? round3(breathe * 3) : round3(22 + breathe * 3),
    leftForearmDeg: params.beat.handsInPockets ? 0 : round3(-46 + breathe * 4),
    rightUpperArmDeg: params.beat.handsInPockets ? round3(-breathe * 3) : round3(-16 - breathe * 2),
    rightForearmDeg: params.beat.handsInPockets ? 0 : round3(32 - breathe * 3),
    leftThighDeg: round3(walkCycle * 11),
    leftShinDeg: round3(Math.max(0, -walkCycle) * 14),
    rightThighDeg: round3(-walkCycle * 11),
    rightShinDeg: round3(Math.max(0, walkCycle) * 14),
    drawstringSwayDeg: 0,
  };
}

/**
 * Evaluates the complete 3-character + props + 2.5D camera state at `(frame, fps)`.
 *
 * Accepts ALREADY-RELATIVE `relativeWords` and `relativeSpeakerTimeline`
 * (single offset applied once in composition entry — never double-offset).
 */
export function evaluateMultiCharFrame(params: {
  frame: number;
  fps: number;
  relativeWords: readonly RenderWordTimestamp[];
  relativeSpeakerTimeline: readonly SpeakerSegment[];
}): MultiCharFrameState {
  const safeFps = Number.isFinite(params.fps) && params.fps > 0 ? params.fps : 30;
  const safeFrame = Math.max(0, Number.isFinite(params.frame) ? params.frame : 0);
  const timeSec = safeFrame / safeFps;

  const camera = evaluateCamera(timeSec);

  // === 1. KIKO (Foreground Left, zIndex = 3) ===
  const preKikoBeat = evaluateDirectionBeatAndPose({
    beats: EP9002_INC1_DIRECTION_BEATS,
    frame: safeFrame,
    fps: safeFps,
    isSpeaking: false,
  }).beat;

  const kikoViseme = evaluateActorVisemeAtFrame({
    actorId: "kiko",
    frame: safeFrame,
    fps: safeFps,
    words: params.relativeWords,
    speakerTimeline: params.relativeSpeakerTimeline,
    expression: preKikoBeat.expression,
  });

  const { beat: kikoBeat, pose: kikoPose } = evaluateDirectionBeatAndPose({
    beats: EP9002_INC1_DIRECTION_BEATS,
    frame: safeFrame,
    fps: safeFps,
    isSpeaking: kikoViseme.isSpeaking,
  });

  const kikoFace: RigFaceState = {
    expression: kikoBeat.expression,
    viseme: kikoViseme.viseme,
    jawOpen: kikoViseme.jawOpen,
    blinkProgress: evaluateAutoBlink({
      frame: safeFrame,
      fps: safeFps,
      expression: kikoBeat.expression,
      actorSeed: 17,
    }),
    gaze: evaluateEyeGaze({
      target: kikoBeat.gaze,
      frame: safeFrame,
      fps: safeFps,
    }),
    showSweat: Boolean(kikoBeat.showSweat),
    showShockLines: Boolean(kikoBeat.showShockLines),
  };

  // === 2. PAK KUMIS (Midground Right, zIndex = 2) ===
  const pkBeatInfo = resolveBeatByTime(PAK_KUMIS_BEATS, timeSec);
  const pkViseme = evaluateActorVisemeAtFrame({
    actorId: "pak_kumis",
    frame: safeFrame,
    fps: safeFps,
    words: params.relativeWords,
    speakerTimeline: params.relativeSpeakerTimeline,
    expression: pkBeatInfo.beat.expression === "tegas" ? "kaget" : "datar",
  });

  const targetPkPose = evaluatePakKumisPose({
    gesture: pkBeatInfo.beat.gesture,
    timeSec,
    localSec: pkBeatInfo.localSec,
    isSpeaking: pkViseme.isSpeaking,
  });
  const pkPose =
    pkBeatInfo.index > 0 && pkBeatInfo.localSec < MULTI_BEAT_BLEND_SEC
      ? blendRigPose(
          evaluatePakKumisPose({
            gesture: PAK_KUMIS_BEATS[pkBeatInfo.index - 1].gesture,
            timeSec,
            localSec: Math.max(
              0,
              timeSec - PAK_KUMIS_BEATS[pkBeatInfo.index - 1].startSec
            ),
            isSpeaking: pkViseme.isSpeaking,
          }),
          targetPkPose,
          easeOutCubic(clamp(pkBeatInfo.localSec / MULTI_BEAT_BLEND_SEC, 0, 1))
        )
      : targetPkPose;

  const pkFace: PakKumisFaceState = {
    expression: pkBeatInfo.beat.expression,
    viseme: pkViseme.viseme,
    jawOpen: pkViseme.jawOpen,
    blinkProgress: evaluateAutoBlink({
      frame: safeFrame,
      fps: safeFps,
      expression: "datar",
      actorSeed: 7,
    }),
    gaze: evaluateEyeGaze({
      target: pkBeatInfo.beat.gaze,
      frame: safeFrame,
      fps: safeFps,
    }),
  };

  // === 3. BARA (Background Center-Right Gap, zIndex = 1, ALWAYS REST) ===
  const baraBeatInfo = resolveBeatByTime(BARA_BEATS, timeSec);
  // Subtle casual stroll-in during first 2.2s, then settles cleanly in the visual gap
  const strollProgress = easeOutCubic(clamp(timeSec / 2.2, 0, 1));
  const baraCenterX = round3(lerp(608, 558, strollProgress));
  const baraIsStrolling = timeSec < 2.15;

  const targetBaraPose = evaluateBaraPose({
    beat: baraBeatInfo.beat,
    timeSec,
    isStrolling: baraIsStrolling,
  });
  const baraPose =
    baraBeatInfo.index > 0 && baraBeatInfo.localSec < MULTI_BEAT_BLEND_SEC
      ? blendRigPose(
          evaluateBaraPose({
            beat: BARA_BEATS[baraBeatInfo.index - 1],
            timeSec,
            isStrolling: baraIsStrolling,
          }),
          targetBaraPose,
          easeOutCubic(clamp(baraBeatInfo.localSec / MULTI_BEAT_BLEND_SEC, 0, 1))
        )
      : targetBaraPose;

  const baraFace: BaraFaceState = {
    expression: baraBeatInfo.beat.expression,
    viseme: "REST",
    blinkProgress: evaluateAutoBlink({
      frame: safeFrame,
      fps: safeFps,
      expression: "datar",
      actorSeed: 21,
    }),
    gaze: evaluateEyeGaze({
      target: baraBeatInfo.beat.gaze,
      frame: safeFrame,
      fps: safeFps,
    }),
  };

  // === 4. WATER GALLON PROP (Grounded Beside Kiko, Clear of Face & Subtitles) ===
  // Subtle reactive wobble when Pak Kumis shouts "Stop!" (`0.10–0.80s`) and when Kiko mentions "galon" (`8.35–9.05s`)
  const stopWobble =
    timeSec >= 0.1 && timeSec <= 0.85
      ? Math.sin((timeSec - 0.1) * 24) * 5.5 * (1 - (timeSec - 0.1) / 0.75)
      : 0;
  const galonMentionBounce =
    timeSec >= 8.3 && timeSec <= 9.05
      ? -Math.sin(((timeSec - 8.3) / 0.75) * Math.PI) * 9.0
      : 0;

  return {
    camera,
    kiko: {
      placement: {
        centerX: 325,
        bottomPx: 598,
        scale: 0.86,
        zIndex: 3,
      },
      pose: kikoPose,
      face: kikoFace,
      isSpeaking: kikoViseme.isSpeaking,
    },
    pakKumis: {
      placement: {
        centerX: 780,
        bottomPx: 626,
        scale: 0.8,
        zIndex: 2,
      },
      pose: pkPose,
      face: pkFace,
      isSpeaking: pkViseme.isSpeaking,
      holdClipboard: true,
    },
    bara: {
      placement: {
        centerX: baraCenterX,
        bottomPx: 724,
        scale: 0.56,
        zIndex: 1,
      },
      pose: baraPose,
      face: baraFace,
      isSpeaking: false,
      handsInPockets: baraBeatInfo.beat.handsInPockets,
    },
    gallon: {
      centerX: 146,
      bottomPx: 594,
      width: 126,
      height: 174,
      tiltDeg: round3(stopWobble),
      bounceY: round3(galonMentionBounce),
      zIndex: 4,
    },
  };
}
