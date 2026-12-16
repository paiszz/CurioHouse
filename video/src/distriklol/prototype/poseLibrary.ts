/**
 * Deterministic Joint-Angle Pose & Gesture Library for `DistriklolRigPrototype` (Increment 1).
 *
 * Pure TypeScript (zero React/DOM runtime). Evaluates articulated joint rotations
 * for Kiko's torso, head, 2-segment arms, 2-segment legs, squash & stretch,
 * and secondary drawstring sway with smooth easing between direction beats.
 */

import { easeOutCubic } from "../../shared/easing";
import type {
  KikoDirectionBeat,
  KikoGestureId,
  RigPoseState,
} from "./types";

const TRANSITION_DURATION_SEC = 0.28;

/**
 * Default direction beats in RELATIVE composition time (`0.00–13.50s`),
 * aligned to the authentic EP #9002 window (`11.00–24.50s` source time):
 * - `0.00–4.85s`: Pak Kumis shouts "Stop! Sebelum portal dibuka..." -> Kiko listener (`REST`)
 * - `4.85–7.45s`: Narator "Kiko keringat dingin." -> Kiko nervous listener (`REST`)
 * - `7.45–9.52s`: Kiko authentic dialogue "Saya cuma mau beli galon, Pak!" -> Kiko speaks!
 * - `9.52–12.10s`: Silence + Narator "Pak Kumis geleng-geleng." -> Kiko back to `REST`
 * - `12.10–13.60s`: Pak Kumis "Galon bisa diisi ulang..." -> Kiko shock listener (`REST`)
 */
export const EP9002_INC1_DIRECTION_BEATS: readonly KikoDirectionBeat[] = [
  {
    startSec: 0.0,
    endSec: 1.45,
    expression: "kaget",
    gesture: "shock_recoil",
    gaze: { x: 0.85, y: -0.08 },
    showSweat: true,
    showShockLines: true,
    label: "Pak Kumis 'Stop!' (Kiko shock listener, REST)",
  },
  {
    startSec: 1.45,
    endSec: 5.2,
    expression: "bingung",
    gesture: "idle_breathe",
    gaze: { x: 0.8, y: -0.04 },
    showSweat: true,
    label: "Pak Kumis demands life purpose (Kiko stunned listener, REST)",
  },
  {
    startSec: 5.2,
    endSec: 7.45,
    expression: "bingung",
    gesture: "hands_on_hips",
    gaze: { x: 0.25, y: 0.08 },
    showSweat: true,
    label: "Narator 'Kiko keringat dingin.' (Kiko nervous listener, REST)",
  },
  {
    startSec: 7.45,
    endSec: 8.65,
    expression: "datar",
    gesture: "talk_explain",
    gaze: { x: 0.72, y: -0.03 },
    showSweat: true,
    label: "Kiko authentic dialogue part 1: 'Saya cuma mau beli...'",
  },
  {
    startSec: 8.65,
    endSec: 9.52,
    expression: "senyum",
    gesture: "point_forward",
    gaze: { x: 0.75, y: -0.04 },
    showSweat: false,
    label: "Kiko authentic dialogue part 2: '...galon, Pak!'",
  },
  {
    startSec: 9.52,
    endSec: 12.1,
    expression: "datar",
    gesture: "idle_breathe",
    gaze: { x: 0.78, y: 0.0 },
    showSweat: false,
    label: "Post-dialogue silence + Narator 'Pak Kumis geleng-geleng.' (Kiko REST)",
  },
  {
    startSec: 12.1,
    endSec: 13.8,
    expression: "kaget",
    gesture: "shock_recoil",
    gaze: { x: 0.85, y: -0.06 },
    showSweat: true,
    showShockLines: true,
    label: "Pak Kumis 'Galon bisa diisi ulang...' (Kiko shock listener, REST)",
  },
] as const;

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function round3(v: number): number {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
}

/**
 * Evaluates a single gesture's pose at `(timeSec, beatLocalSec, isSpeaking)`.
 * In `idle_breathe` at `t = 0`, all joint angles sit near `0°` so Kiko matches
 * the original `kiko/datar.svg` silhouette closely.
 */
export function evaluateGesturePose(params: {
  gesture: KikoGestureId;
  timeSec: number;
  beatLocalSec: number;
  isSpeaking: boolean;
}): RigPoseState {
  const t = Number.isFinite(params.timeSec) ? params.timeSec : 0;
  const localT = Math.max(0, Number.isFinite(params.beatLocalSec) ? params.beatLocalSec : 0);
  const breathe = Math.sin(t * 2.4);
  const speakWave = params.isSpeaking ? Math.sin(t * 11.5) : 0;
  const speakSlow = params.isSpeaking ? Math.sin(t * 5.2) : 0;

  // Base neutral pose matching original kiko/datar.svg proportions
  let pose: RigPoseState = {
    torsoTiltDeg: breathe * 0.8,
    torsoTranslateY: breathe * 2.2,
    squashX: 1.0 - breathe * 0.008,
    stretchY: 1.0 + breathe * 0.008,
    headTiltDeg: breathe * 1.1 + speakSlow * 2.2,
    headTranslateY: breathe * 1.2 + (params.isSpeaking ? Math.abs(speakWave) * 1.6 : 0),
    leftUpperArmDeg: 2 + breathe * 1.8,
    leftForearmDeg: -4 + breathe * 1.5,
    rightUpperArmDeg: -2 - breathe * 1.8,
    rightForearmDeg: 4 - breathe * 1.5,
    leftThighDeg: 0,
    leftShinDeg: 0,
    rightThighDeg: 0,
    rightShinDeg: 0,
    drawstringSwayDeg: Math.sin(t * 2.4 - 0.5) * 2.8,
  };

  if (params.gesture === "talk_explain") {
    const gesturePulse = Math.sin(t * 6.2);
    pose = {
      ...pose,
      torsoTiltDeg: 1.8 + speakSlow * 2.2,
      torsoTranslateY: breathe * 2.0 - (params.isSpeaking ? 2.5 : 0),
      headTiltDeg: 2.5 + speakSlow * 3.8,
      leftUpperArmDeg: 22 + gesturePulse * 8,
      leftForearmDeg: -68 + gesturePulse * 14,
      rightUpperArmDeg: -26 - gesturePulse * 10,
      rightForearmDeg: 72 - gesturePulse * 16,
      drawstringSwayDeg: -pose.torsoTiltDeg * 1.2 + Math.sin(t * 6.2 - 0.6) * 4.5,
    };
  } else if (params.gesture === "point_forward") {
    // Subtle overshoot settling into an expressive pointing gesture
    const settle = Math.min(1, localT / 0.32);
    const overshoot = Math.sin(settle * Math.PI) * 5.0;
    pose = {
      ...pose,
      torsoTiltDeg: -3.2 + speakSlow * 1.4,
      headTiltDeg: -4.0 + speakSlow * 2.5,
      leftUpperArmDeg: 14 + breathe * 2.0,
      leftForearmDeg: -24,
      rightUpperArmDeg: -68 - overshoot + speakWave * 3.0,
      rightForearmDeg: 18 + speakWave * 3.5,
      leftThighDeg: -3,
      rightThighDeg: 3,
      drawstringSwayDeg: 5.5 + Math.sin(t * 4.5) * 3.0,
    };
  } else if (params.gesture === "hands_on_hips") {
    pose = {
      ...pose,
      torsoTiltDeg: -1.5 + breathe * 1.0,
      headTiltDeg: 5.5 + breathe * 1.6,
      leftUpperArmDeg: 34 + breathe * 1.5,
      leftForearmDeg: -68 - breathe * 1.5,
      rightUpperArmDeg: -34 - breathe * 1.5,
      rightForearmDeg: 68 + breathe * 1.5,
      leftThighDeg: -2,
      rightThighDeg: 2,
      drawstringSwayDeg: 2.2 + breathe * 2.0,
    };
  } else if (params.gesture === "shock_recoil") {
    // Immediate snappy squash & stretch recoil with defensive raised hands in front of chest
    const recoilPhase = clamp(localT / 0.22, 0, 1);
    const recoilPop = Math.sin(recoilPhase * Math.PI);
    const tremble = Math.sin(t * 28.0) * 1.8;
    pose = {
      ...pose,
      torsoTiltDeg: -7.5 - recoilPop * 4.0 + tremble * 0.4,
      torsoTranslateY: -6.0 * recoilPop + Math.abs(tremble) * 0.8,
      squashX: 1.0 - recoilPop * 0.06,
      stretchY: 1.0 + recoilPop * 0.07,
      headTiltDeg: -6.5 + tremble * 0.8,
      headTranslateY: -5.0 * recoilPop,
      leftUpperArmDeg: 42 + recoilPop * 14 + tremble,
      leftForearmDeg: -108 - recoilPop * 10,
      rightUpperArmDeg: -42 - recoilPop * 14 - tremble,
      rightForearmDeg: 108 + recoilPop * 10,
      leftThighDeg: -6,
      leftShinDeg: 8,
      rightThighDeg: 6,
      rightShinDeg: -8,
      drawstringSwayDeg: 11.0 + recoilPop * 8.0 + tremble * 1.2,
    };
  }

  return clampPose(pose);
}

function clampPose(p: RigPoseState): RigPoseState {
  return {
    torsoTiltDeg: round3(clamp(p.torsoTiltDeg, -18, 18)),
    torsoTranslateY: round3(clamp(p.torsoTranslateY, -24, 24)),
    squashX: round3(clamp(p.squashX, 0.88, 1.12)),
    stretchY: round3(clamp(p.stretchY, 0.88, 1.12)),
    headTiltDeg: round3(clamp(p.headTiltDeg, -22, 22)),
    headTranslateY: round3(clamp(p.headTranslateY, -16, 16)),
    leftUpperArmDeg: round3(clamp(p.leftUpperArmDeg, -110, 110)),
    leftForearmDeg: round3(clamp(p.leftForearmDeg, -135, 135)),
    rightUpperArmDeg: round3(clamp(p.rightUpperArmDeg, -110, 110)),
    rightForearmDeg: round3(clamp(p.rightForearmDeg, -135, 135)),
    leftThighDeg: round3(clamp(p.leftThighDeg, -45, 45)),
    leftShinDeg: round3(clamp(p.leftShinDeg, -45, 45)),
    rightThighDeg: round3(clamp(p.rightThighDeg, -45, 45)),
    rightShinDeg: round3(clamp(p.rightShinDeg, -45, 45)),
    drawstringSwayDeg: round3(clamp(p.drawstringSwayDeg, -25, 25)),
  };
}

function blendPose(a: RigPoseState, b: RigPoseState, t: number): RigPoseState {
  const k = clamp(t, 0, 1);
  return clampPose({
    torsoTiltDeg: lerp(a.torsoTiltDeg, b.torsoTiltDeg, k),
    torsoTranslateY: lerp(a.torsoTranslateY, b.torsoTranslateY, k),
    squashX: lerp(a.squashX, b.squashX, k),
    stretchY: lerp(a.stretchY, b.stretchY, k),
    headTiltDeg: lerp(a.headTiltDeg, b.headTiltDeg, k),
    headTranslateY: lerp(a.headTranslateY, b.headTranslateY, k),
    leftUpperArmDeg: lerp(a.leftUpperArmDeg, b.leftUpperArmDeg, k),
    leftForearmDeg: lerp(a.leftForearmDeg, b.leftForearmDeg, k),
    rightUpperArmDeg: lerp(a.rightUpperArmDeg, b.rightUpperArmDeg, k),
    rightForearmDeg: lerp(a.rightForearmDeg, b.rightForearmDeg, k),
    leftThighDeg: lerp(a.leftThighDeg, b.leftThighDeg, k),
    leftShinDeg: lerp(a.leftShinDeg, b.leftShinDeg, k),
    rightThighDeg: lerp(a.rightThighDeg, b.rightThighDeg, k),
    rightShinDeg: lerp(a.rightShinDeg, b.rightShinDeg, k),
    drawstringSwayDeg: lerp(a.drawstringSwayDeg, b.drawstringSwayDeg, k),
  });
}

/**
 * Resolves the active `KikoDirectionBeat` and smoothly blends pose transitions
 * from the previous beat over `TRANSITION_DURATION_SEC`.
 */
export function evaluateDirectionBeatAndPose(params: {
  beats: readonly KikoDirectionBeat[];
  frame: number;
  fps: number;
  isSpeaking: boolean;
}): { beat: KikoDirectionBeat; pose: RigPoseState } {
  const safeFps = Number.isFinite(params.fps) && params.fps > 0 ? params.fps : 30;
  const safeFrame = Math.max(0, Number.isFinite(params.frame) ? params.frame : 0);
  const timeSec = safeFrame / safeFps;

  const beats =
    Array.isArray(params.beats) && params.beats.length > 0
      ? params.beats
      : EP9002_INC1_DIRECTION_BEATS;

  let activeIndex = beats.length - 1;
  for (let i = 0; i < beats.length; i += 1) {
    if (timeSec >= beats[i].startSec && timeSec < beats[i].endSec) {
      activeIndex = i;
      break;
    }
    if (timeSec < beats[i].startSec) {
      activeIndex = Math.max(0, i - 1);
      break;
    }
  }

  const activeBeat = beats[activeIndex];
  const localSec = Math.max(0, timeSec - activeBeat.startSec);
  const targetPose = evaluateGesturePose({
    gesture: activeBeat.gesture,
    timeSec,
    beatLocalSec: localSec,
    isSpeaking: params.isSpeaking,
  });

  if (activeIndex > 0 && localSec < TRANSITION_DURATION_SEC) {
    const prevBeat = beats[activeIndex - 1];
    const prevPose = evaluateGesturePose({
      gesture: prevBeat.gesture,
      timeSec,
      beatLocalSec: Math.max(0, timeSec - prevBeat.startSec),
      isSpeaking: params.isSpeaking,
    });
    const rawT = clamp(localSec / TRANSITION_DURATION_SEC, 0, 1);
    const easedT = easeOutCubic(rawT);
    return {
      beat: activeBeat,
      pose: blendPose(prevPose, targetPose, easedT),
    };
  }

  return {
    beat: activeBeat,
    pose: targetPose,
  };
}
