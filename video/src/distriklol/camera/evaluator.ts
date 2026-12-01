/**
 * Deterministic Camera Evaluator for Distriklol Cinematic 3D Comedy Camera System
 * (Phase 3.9 Step 1).
 *
 * Design guarantees:
 * - 100% pure & deterministic: identical `(frame, fps, sceneDurationSec, ...)` inputs
 *   always yield identical `rig3D` and `puppet25D` states.
 * - Single-source evaluation: `rig3D` and `puppet25D` are projected from the same
 *   clamped logical camera coordinates.
 * - Safe against invalid inputs (`NaN`, `Infinity`, `fps <= 0`, `sceneDurationSec <= 0`,
 *   out-of-range progress/subBeats).
 *
 * IMPORTANT CALIBRATION NOTE:
 * Mathematical clamping bounds below enforce finite, safe numerical envelopes aligned
 * with `docs/BLUEPRINT.md` (Section 10.2), but do NOT by themselves guarantee zero
 * visual clipping on every asset/environment combination. Visual 2.5D ↔ 3D calibration
 * is deferred to Step 2 integration.
 */

import { parseCameraPreset } from "../../shared/camera";
import {
  VALID_EASING_NAMES,
  applyEasing,
  clamp,
  clamp01,
  lerp,
  round4,
  safeFinite,
  type EasingName,
} from "../../shared/easing";
import {
  BASE_CAMERA_FOV,
  BASE_CAMERA_LOOK_AT,
  BASE_CAMERA_POSITION,
} from "../scene/sceneConfig";
import type {
  DistriklolCameraInput,
  DistriklolCameraPlan,
  DistriklolCameraPreset,
  DistriklolCameraState,
  DistriklolCameraSubBeat,
  DistriklolCameraTarget,
  DistriklolCharacterFraming,
  DistriklolPuppet25DState,
  DistriklolRig3DState,
  DistriklolShotType,
} from "./types";

export const DEFAULT_FPS = 30;

// Clamping envelopes (BLUEPRINT §10.2 baseline)
export const CAMERA_Z_MIN = 5.2;
export const CAMERA_Z_MAX = 9.2;
export const CAMERA_FOV_MIN = 34;
export const CAMERA_FOV_MAX = 48;

export const PUPPET_SCALE_MIN = 0.88;
export const PUPPET_SCALE_MAX = 1.32;
export const PUPPET_MAX_TRANSLATE_X_PX = 180;
export const PUPPET_MAX_TRANSLATE_Y_PX = 90;
export const PUPPET_MAX_ROTATE_DEG = 6;

export const DISTRIKLOL_CAMERA_PRESETS: readonly DistriklolCameraPreset[] = [
  "static",
  "wide_shot",
  "medium_shot",
  "close_up",
  "slow_zoom_in",
  "slow_zoom_out",
  "pan_left",
  "pan_right",
  "snap_zoom_in",
  "reaction_shake",
  "off_center_left",
  "off_center_right",
] as const;

const VALID_PRESET_SET = new Set<string>(DISTRIKLOL_CAMERA_PRESETS);
const VALID_EASING_SET = new Set<string>(VALID_EASING_NAMES);

type PresetMotionProfile = {
  startScale: number;
  endScale: number;
  startOffsetXPx: number;
  endOffsetXPx: number;
  startOffsetYPx: number;
  endOffsetYPx: number;
  defaultEasing: EasingName;
  defaultHoldRatio: number;
  shakeAmplitudePx?: number;
  shakeRotateDeg?: number;
  shakeCycles?: number;
};

const PRESET_PROFILES: Record<DistriklolCameraPreset, PresetMotionProfile> = {
  static: {
    startScale: 1.0,
    endScale: 1.0,
    startOffsetXPx: 0,
    endOffsetXPx: 0,
    startOffsetYPx: 0,
    endOffsetYPx: 0,
    defaultEasing: "linear",
    defaultHoldRatio: 1.0,
  },
  wide_shot: {
    startScale: 0.9,
    endScale: 0.94,
    startOffsetXPx: 0,
    endOffsetXPx: 0,
    startOffsetYPx: 12,
    endOffsetYPx: 6,
    defaultEasing: "ease_in_out_sine",
    defaultHoldRatio: 0.35,
  },
  medium_shot: {
    startScale: 1.0,
    endScale: 1.04,
    startOffsetXPx: 0,
    endOffsetXPx: 0,
    startOffsetYPx: 0,
    endOffsetYPx: -6,
    defaultEasing: "ease_in_out_sine",
    defaultHoldRatio: 0.35,
  },
  close_up: {
    startScale: 1.14,
    endScale: 1.2,
    startOffsetXPx: 0,
    endOffsetXPx: 0,
    startOffsetYPx: -24,
    endOffsetYPx: -36,
    defaultEasing: "ease_out_cubic",
    defaultHoldRatio: 0.45,
  },
  slow_zoom_in: {
    startScale: 1.0,
    endScale: 1.16,
    startOffsetXPx: 0,
    endOffsetXPx: 0,
    startOffsetYPx: 0,
    endOffsetYPx: -22,
    defaultEasing: "ease_in_out_sine",
    defaultHoldRatio: 0.1,
  },
  slow_zoom_out: {
    startScale: 1.16,
    endScale: 1.0,
    startOffsetXPx: 0,
    endOffsetXPx: 0,
    startOffsetYPx: -20,
    endOffsetYPx: 0,
    defaultEasing: "ease_in_out_sine",
    defaultHoldRatio: 0.1,
  },
  pan_left: {
    startScale: 1.06,
    endScale: 1.06,
    startOffsetXPx: 54,
    endOffsetXPx: -54,
    startOffsetYPx: 0,
    endOffsetYPx: 0,
    defaultEasing: "ease_in_out_sine",
    defaultHoldRatio: 0.15,
  },
  pan_right: {
    startScale: 1.06,
    endScale: 1.06,
    startOffsetXPx: -54,
    endOffsetXPx: 54,
    startOffsetYPx: 0,
    endOffsetYPx: 0,
    defaultEasing: "ease_in_out_sine",
    defaultHoldRatio: 0.15,
  },
  snap_zoom_in: {
    startScale: 1.0,
    endScale: 1.26,
    startOffsetXPx: 0,
    endOffsetXPx: 0,
    startOffsetYPx: 0,
    endOffsetYPx: -44,
    defaultEasing: "snap_out",
    defaultHoldRatio: 0.72,
  },
  reaction_shake: {
    startScale: 1.08,
    endScale: 1.12,
    startOffsetXPx: 0,
    endOffsetXPx: 0,
    startOffsetYPx: -14,
    endOffsetYPx: -16,
    defaultEasing: "ease_out_cubic",
    defaultHoldRatio: 0.55,
    shakeAmplitudePx: 22,
    shakeRotateDeg: 2.8,
    shakeCycles: 3,
  },
  off_center_left: {
    startScale: 1.04,
    endScale: 1.06,
    startOffsetXPx: -110,
    endOffsetXPx: -120,
    startOffsetYPx: -6,
    endOffsetYPx: -8,
    defaultEasing: "ease_out_cubic",
    defaultHoldRatio: 0.5,
  },
  off_center_right: {
    startScale: 1.04,
    endScale: 1.06,
    startOffsetXPx: 110,
    endOffsetXPx: 120,
    startOffsetYPx: -6,
    endOffsetYPx: -8,
    defaultEasing: "ease_out_cubic",
    defaultHoldRatio: 0.5,
  },
};

type LogicalCameraSample = {
  scale: number;
  offsetXPx: number;
  offsetYPx: number;
  rotateDeg: number;
};

function isValidPreset(value: unknown): value is DistriklolCameraPreset {
  return typeof value === "string" && VALID_PRESET_SET.has(value);
}

function isValidEasing(value: unknown): value is EasingName {
  return typeof value === "string" && VALID_EASING_SET.has(value);
}

function normalizeLabel(raw: string | null | undefined): string {
  if (typeof raw !== "string") {
    return "";
  }
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function mapShotTypeToPreset(shotType: DistriklolShotType | unknown): DistriklolCameraPreset | null {
  switch (shotType) {
    case "wide":
      return "wide_shot";
    case "medium":
      return "medium_shot";
    case "close_up":
      return "close_up";
    case "reaction":
      return "snap_zoom_in";
    default:
      return null;
  }
}

/**
 * Resolves a Distriklol preset from optional structured `cameraPlan` or legacy
 * `timeline[i].camera` string (with full backward compatibility for all 8 legacy presets).
 */
export function resolveDistriklolPreset(
  cameraPlan: DistriklolCameraPlan | null | undefined,
  legacyCamera: string | null | undefined
): { preset: DistriklolCameraPreset; usedFallback: boolean } {
  if (cameraPlan && typeof cameraPlan === "object" && !Array.isArray(cameraPlan)) {
    if (isValidPreset(cameraPlan.preset)) {
      return { preset: cameraPlan.preset, usedFallback: false };
    }
    const fromShot = mapShotTypeToPreset(cameraPlan.shotType);
    if (fromShot !== null) {
      return { preset: fromShot, usedFallback: false };
    }
  }

  const normalized = normalizeLabel(legacyCamera);
  if (normalized) {
    const padded = ` ${normalized} `;
    if (
      padded.includes(" snap zoom ") ||
      padded.includes(" punch in ") ||
      padded.includes(" crash zoom ")
    ) {
      return { preset: "snap_zoom_in", usedFallback: false };
    }
    if (padded.includes(" reaction shake ") || padded.includes(" shake ")) {
      return { preset: "reaction_shake", usedFallback: false };
    }
    if (padded.includes(" off center left ") || padded.includes(" left third ")) {
      return { preset: "off_center_left", usedFallback: false };
    }
    if (padded.includes(" off center right ") || padded.includes(" right third ")) {
      return { preset: "off_center_right", usedFallback: false };
    }

    const legacySpec = parseCameraPreset(legacyCamera);
    return {
      preset: legacySpec.preset,
      usedFallback: legacySpec.isFallback,
    };
  }

  return { preset: "static", usedFallback: true };
}

function resolveFramingBias(
  framing: DistriklolCharacterFraming | unknown,
  target: DistriklolCameraTarget | unknown
): { biasXPx: number; biasYPx: number } {
  let biasXPx = 0;
  let biasYPx = 0;

  if (framing === "left" || target === "left_third") {
    biasXPx = -70;
  } else if (framing === "right" || target === "right_third") {
    biasXPx = 70;
  }

  if (target === "character_face") {
    biasYPx = -18;
  } else if (target === "environment_wide") {
    biasYPx = 12;
  }

  return { biasXPx, biasYPx };
}

function samplePreset(
  preset: DistriklolCameraPreset,
  motionT: number,
  easedT: number
): LogicalCameraSample {
  const profile = PRESET_PROFILES[preset];
  const scale = lerp(profile.startScale, profile.endScale, easedT);
  let offsetXPx = lerp(profile.startOffsetXPx, profile.endOffsetXPx, easedT);
  let offsetYPx = lerp(profile.startOffsetYPx, profile.endOffsetYPx, easedT);
  let rotateDeg = 0;

  if (
    profile.shakeAmplitudePx &&
    profile.shakeCycles &&
    motionT > 0 &&
    motionT < 1
  ) {
    // Damped deterministic sine wave: cleanly 0 at motionT=0 and motionT=1
    const decay = (1 - motionT) * (1 - motionT);
    const wave = Math.sin(motionT * Math.PI * 2 * profile.shakeCycles);
    offsetXPx += wave * profile.shakeAmplitudePx * decay;
    offsetYPx +=
      Math.cos(motionT * Math.PI * 2 * profile.shakeCycles) *
      (profile.shakeAmplitudePx * 0.35) *
      decay;
    rotateDeg = wave * (profile.shakeRotateDeg ?? 0) * decay;
  }

  return {
    scale: round4(scale),
    offsetXPx: round4(offsetXPx),
    offsetYPx: round4(offsetYPx),
    rotateDeg: round4(rotateDeg),
  };
}

function computeMotionPhase(
  rawProgress: number,
  sceneDurationSec: number,
  plan: DistriklolCameraPlan | null | undefined,
  defaultHoldRatio: number
): { motionT: number; isHolding: boolean } {
  let moveRatio: number;

  if (
    plan &&
    typeof plan.movementDurationSec === "number" &&
    Number.isFinite(plan.movementDurationSec) &&
    sceneDurationSec > 0
  ) {
    moveRatio = clamp01(Math.max(0, plan.movementDurationSec) / sceneDurationSec);
  } else if (
    plan &&
    typeof plan.holdRatio === "number" &&
    Number.isFinite(plan.holdRatio)
  ) {
    moveRatio = clamp01(1 - clamp01(plan.holdRatio));
  } else {
    moveRatio = clamp01(1 - clamp01(defaultHoldRatio));
  }

  if (moveRatio <= 0) {
    return { motionT: 1, isHolding: true };
  }
  if (rawProgress >= moveRatio) {
    return { motionT: 1, isHolding: true };
  }
  return {
    motionT: round4(clamp01(rawProgress / moveRatio)),
    isHolding: false,
  };
}

function sanitizeSubBeats(
  rawSubBeats: readonly DistriklolCameraSubBeat[] | undefined
): Array<{ index: number; atProgress: number; preset: DistriklolCameraPreset; durationSec: number | null }> {
  if (!Array.isArray(rawSubBeats) || rawSubBeats.length === 0) {
    return [];
  }
  const valid: Array<{
    index: number;
    atProgress: number;
    preset: DistriklolCameraPreset;
    durationSec: number | null;
  }> = [];
  for (let i = 0; i < rawSubBeats.length; i += 1) {
    const sb = rawSubBeats[i];
    if (!sb || typeof sb !== "object" || !isValidPreset(sb.preset)) {
      continue;
    }
    if (typeof sb.atProgress !== "number" || !Number.isFinite(sb.atProgress)) {
      continue;
    }
    const atProgress = clamp01(sb.atProgress);
    const durationSec =
      typeof sb.durationSec === "number" &&
      Number.isFinite(sb.durationSec) &&
      sb.durationSec > 0
        ? sb.durationSec
        : null;
    valid.push({ index: i, atProgress, preset: sb.preset, durationSec });
  }
  valid.sort((a, b) => a.atProgress - b.atProgress || a.index - b.index);
  return valid;
}

function projectToRig3DAndPuppet25D(
  logical: LogicalCameraSample
): { rig3D: DistriklolRig3DState; puppet25D: DistriklolPuppet25DState } {
  const clampedScale = round4(
    clamp(logical.scale, PUPPET_SCALE_MIN, PUPPET_SCALE_MAX)
  );
  // Tighten horizontal envelope as puppet zooms in to reduce edge-clipping risk
  const zoomExcess = Math.max(0, clampedScale - 1.0);
  const dynamicMaxTx = Math.max(
    60,
    PUPPET_MAX_TRANSLATE_X_PX * (1 - zoomExcess * 1.1)
  );
  const clampedTxPx = round4(
    clamp(logical.offsetXPx, -dynamicMaxTx, dynamicMaxTx)
  );
  const clampedTyPx = round4(
    clamp(logical.offsetYPx, -PUPPET_MAX_TRANSLATE_Y_PX, PUPPET_MAX_TRANSLATE_Y_PX)
  );
  const clampedRotDeg = round4(
    clamp(logical.rotateDeg, -PUPPET_MAX_ROTATE_DEG, PUPPET_MAX_ROTATE_DEG)
  );

  // Project the same clamped logical camera into 3D Three.js perspective space
  const zOffset = (clampedScale - 1.0) * 8.5;
  const camZ = round4(clamp(BASE_CAMERA_POSITION[2] - zOffset, CAMERA_Z_MIN, CAMERA_Z_MAX));
  const normX = clampedTxPx / PUPPET_MAX_TRANSLATE_X_PX; // -1..+1
  const normY = clampedTyPx / PUPPET_MAX_TRANSLATE_Y_PX; // -1..+1

  const camX = round4(BASE_CAMERA_POSITION[0] - normX * 0.95);
  const camY = round4(BASE_CAMERA_POSITION[1] - normY * 0.35);
  const targetX = round4(BASE_CAMERA_LOOK_AT[0] - normX * 0.45);
  const targetY = round4(BASE_CAMERA_LOOK_AT[1] - normY * 0.22);
  const targetZ = BASE_CAMERA_LOOK_AT[2];
  const fov = round4(clamp(BASE_CAMERA_FOV, CAMERA_FOV_MIN, CAMERA_FOV_MAX));

  const cssTransform = `translate3d(${clampedTxPx}px, ${clampedTyPx}px, 0) scale(${clampedScale}) rotate(${clampedRotDeg}deg)`;

  return {
    rig3D: {
      position: [camX, camY, camZ],
      lookAt: [targetX, targetY, targetZ],
      fov,
    },
    puppet25D: {
      scale: clampedScale,
      translateXPx: clampedTxPx,
      translateYPx: clampedTyPx,
      rotateDeg: clampedRotDeg,
      cssTransform,
    },
  };
}

/**
 * Evaluates the deterministic Distriklol camera state for a single frame.
 */
export function evaluateDistriklolCamera(
  input: DistriklolCameraInput | null | undefined
): DistriklolCameraState {
  const safeInput = input && typeof input === "object" ? input : ({} as Partial<DistriklolCameraInput>);
  const fps =
    typeof safeInput.fps === "number" && Number.isFinite(safeInput.fps) && safeInput.fps > 0
      ? safeInput.fps
      : DEFAULT_FPS;
  const frame = Math.max(0, safeFinite(safeInput.frame, 0));
  const sceneDurationSec = Math.max(0, safeFinite(safeInput.sceneDurationSec, 0));
  const sceneStartSec = Math.max(0, safeFinite(safeInput.sceneStartSec, 0));

  let rawProgress: number;
  if (
    typeof safeInput.sceneProgress === "number" &&
    Number.isFinite(safeInput.sceneProgress)
  ) {
    rawProgress = round4(clamp01(safeInput.sceneProgress));
  } else if (sceneDurationSec <= 0) {
    rawProgress = 0;
  } else {
    const localSec = frame / fps - sceneStartSec;
    rawProgress = round4(clamp01(localSec / sceneDurationSec));
  }

  const plan =
    safeInput.cameraPlan &&
    typeof safeInput.cameraPlan === "object" &&
    !Array.isArray(safeInput.cameraPlan)
      ? safeInput.cameraPlan
      : null;

  const { preset: basePreset, usedFallback } = resolveDistriklolPreset(
    plan,
    safeInput.legacyCamera
  );
  const baseProfile = PRESET_PROFILES[basePreset];
  const easingName: EasingName = isValidEasing(plan?.easing)
    ? plan.easing
    : baseProfile.defaultEasing;

  const { motionT: baseMotionT, isHolding: baseIsHolding } = computeMotionPhase(
    rawProgress,
    sceneDurationSec,
    plan,
    baseProfile.defaultHoldRatio
  );
  const baseEased = applyEasing(easingName, baseMotionT);
  const baseSample = samplePreset(basePreset, baseMotionT, baseEased);
  const { biasXPx, biasYPx } = resolveFramingBias(
    plan?.characterFraming,
    plan?.target
  );

  let logical: LogicalCameraSample = {
    scale: baseSample.scale,
    offsetXPx: baseSample.offsetXPx + biasXPx,
    offsetYPx: baseSample.offsetYPx + biasYPx,
    rotateDeg: baseSample.rotateDeg,
  };
  let activePreset: DistriklolCameraPreset = basePreset;
  let isHolding = baseIsHolding;
  let easedProgress = baseEased;
  let activeSubBeatIndex = -1;

  // Evaluate deterministic sub-beats if configured
  const subBeats = sanitizeSubBeats(plan?.subBeats);
  let matchedBeat: (typeof subBeats)[number] | null = null;
  for (const sb of subBeats) {
    if (rawProgress >= sb.atProgress) {
      matchedBeat = sb;
    }
  }

  if (matchedBeat !== null) {
    const sbProfile = PRESET_PROFILES[matchedBeat.preset];
    const sbSpanProgress =
      matchedBeat.durationSec !== null && sceneDurationSec > 0
        ? clamp(matchedBeat.durationSec / sceneDurationSec, 0.01, 1.0)
        : 0.25;
    const sbElapsed = Math.max(0, rawProgress - matchedBeat.atProgress);
    const sbRawT = clamp01(sbElapsed / sbSpanProgress);
    const sbEased = applyEasing(sbProfile.defaultEasing, sbRawT);
    const sbSample = samplePreset(matchedBeat.preset, sbRawT, sbEased);

    logical = {
      scale: lerp(logical.scale, sbSample.scale, sbEased),
      offsetXPx: lerp(logical.offsetXPx, sbSample.offsetXPx + biasXPx, sbEased),
      offsetYPx: lerp(logical.offsetYPx, sbSample.offsetYPx + biasYPx, sbEased),
      rotateDeg: round4(sbSample.rotateDeg),
    };
    activePreset = matchedBeat.preset;
    activeSubBeatIndex = matchedBeat.index;
    easedProgress = sbEased;
    isHolding = sbRawT >= 1;
  }

  const { rig3D, puppet25D } = projectToRig3DAndPuppet25D(logical);

  return {
    activePreset,
    usedFallback,
    isHolding,
    activeSubBeatIndex,
    rawProgress,
    easedProgress,
    rig3D,
    puppet25D,
  };
}
