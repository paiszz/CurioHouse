/**
 * Production Camera Plan -> Hybrid 2.5D 3D Perspective Camera Mapping
 * (Increment 3.6C — Production Camera Mapping to Hybrid 2.5D).
 *
 * Delegates timing, 12 canonical presets, easing, holdRatio, subBeats, and
 * legacyCamera fallback directly to Production's `evaluateDistriklolCamera()`
 * (`video/src/distriklol/camera/evaluator.ts`), then projects the resulting
 * clamped logical camera into safe 9:16 3D perspective coordinates
 * (`Hybrid3DCameraState`) aware of environment and 1/2/3-character framing.
 *
 * Pure TypeScript: zero React hooks, DOM, Three.js runtime, timers, or randomness.
 */

import { evaluateDistriklolCamera } from "../camera/evaluator";
import type {
  DistriklolCameraPlan,
  DistriklolCameraPreset,
  DistriklolCameraState,
} from "../camera/types";
import type { DistriklolEnvironmentId } from "../locationMatcher";
import type {
  Hybrid3DCameraState,
  Vec3,
} from "../prototype/hybrid3d/hybrid3dMath";
import type { PrototypeSpeakerId } from "../prototype/types";
import { classifySpeakerLabel } from "./speakerGating";
import type { Hybrid25DActorId, Hybrid25DSpeakerSegment } from "./types";

/** Safe 3D perspective camera bounds calibrated for 1080×1920 vertical framing. */
export const HYBRID25D_CAMERA_Z_MIN = 6.8;
export const HYBRID25D_CAMERA_Z_MAX = 11.2;
export const HYBRID25D_CAMERA_Y_MIN = 1.85;
export const HYBRID25D_CAMERA_Y_MAX = 2.65;
export const HYBRID25D_LOOKAT_Y_MIN = 0.66;
export const HYBRID25D_LOOKAT_Y_MAX = 1.05;
export const HYBRID25D_CAMERA_FOV_MIN = 36;
export const HYBRID25D_CAMERA_FOV_MAX = 42;
export const HYBRID25D_BASE_FOV = 40;

/** Smooth speaker-focus transition duration (seconds) using ease-in-out sine. */
export const SPEAKER_CAMERA_BLEND_SEC = 0.45;
/**
 * Inter-turn gap hysteresis threshold (seconds): brief pauses between consecutive
 * speaker turns hold the current speaker focus instead of oscillating back to center.
 */
export const SPEAKER_CAMERA_GAP_HYSTERESIS_SEC = 0.35;

type EnvironmentCameraEnvelope = Readonly<{
  zPad: number;
  baseY: number;
  baseLookAtY: number;
}>;

/**
 * Subtle per-environment camera framing envelopes for the 5 Production environments
 * (without creating a full environment registry, which is scoped to Increment 3.6D).
 */
const ENVIRONMENT_CAMERA_ENVELOPES: Readonly<
  Record<DistriklolEnvironmentId, EnvironmentCameraEnvelope>
> = {
  guard_post: { zPad: 0.0, baseY: 2.25, baseLookAtY: 0.74 },
  house_yard: { zPad: 0.15, baseY: 2.28, baseLookAtY: 0.76 },
  living_room: { zPad: -0.25, baseY: 2.16, baseLookAtY: 0.78 },
  shop_warung: { zPad: 0.05, baseY: 2.22, baseLookAtY: 0.75 },
  sidewalk_street: { zPad: 0.2, baseY: 2.26, baseLookAtY: 0.74 },
};

export type Hybrid25DActorCameraAnchor = {
  actorId: Hybrid25DActorId;
  visible: boolean;
  groundPos: Vec3;
};

export type Hybrid25DCameraMappingInput = {
  frame: number;
  fps: number;
  sceneDurationSec: number;
  sceneStartSec: number;
  sceneProgress: number;
  legacyCamera?: string | null;
  cameraPlan?: DistriklolCameraPlan | null;
  environmentId: DistriklolEnvironmentId;
  actors: readonly Hybrid25DActorCameraAnchor[];
  activeSpeaker: PrototypeSpeakerId;
  /** Optional composition time in seconds for smooth speaker camera transitions. */
  currentSec?: number;
  /** Optional verified speaker timeline for deterministic speaker camera interpolation. */
  speakerTimeline?: readonly Hybrid25DSpeakerSegment[] | null;
  /** Optional audio duration bound used when validating `speakerTimeline`. */
  audioDurationSec?: number;
};

export type Hybrid25DCameraMappingResult = {
  camera: Hybrid3DCameraState;
  productionCameraState: DistriklolCameraState;
  activePreset: DistriklolCameraPreset;
  usedCameraFallback: boolean;
};

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.max(min, Math.min(max, value));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * clamp(t, 0, 1);
}

function easeInOutSine(t: number): number {
  const k = clamp(t, 0, 1);
  return 0.5 - 0.5 * Math.cos(Math.PI * k);
}

type SpeakerFocusTarget = {
  focusX: number;
  focusZ: number;
  zoomPullZ: number;
  fovPull: number;
  lookAtYBoost: number;
};

type ValidVerifiedActorSegment = {
  actorId: Hybrid25DActorId;
  startSec: number;
  endSec: number;
};

function computeStaticSpeakerTarget(
  speakerId: PrototypeSpeakerId,
  centerX: number,
  avgZ: number,
  visible: readonly Hybrid25DActorCameraAnchor[]
): SpeakerFocusTarget {
  if (visible.length <= 1 || speakerId === "none") {
    return {
      focusX: centerX,
      focusZ: avgZ,
      zoomPullZ: 0,
      fovPull: 0,
      lookAtYBoost: 0,
    };
  }

  const anchor = visible.find((a) => a.actorId === speakerId) ?? null;
  if (!anchor) {
    return {
      focusX: centerX,
      focusZ: avgZ,
      zoomPullZ: 0,
      fovPull: 0,
      lookAtYBoost: 0,
    };
  }

  const isBackRow = anchor.groundPos[2] < -1.0;

  if (visible.length === 2) {
    return {
      focusX: lerp(centerX, anchor.groundPos[0], 0.28),
      focusZ: lerp(avgZ, anchor.groundPos[2], 0.22),
      zoomPullZ: isBackRow ? 0.8 : 0.35,
      fovPull: isBackRow ? 1.2 : 0.7,
      lookAtYBoost: isBackRow ? 0.06 : 0,
    };
  }

  // Trio framing: emphasize speaker gently while keeping all 3 actors inside 9:16 viewport
  // across all 5 environments (including tight `living_room` with `zPad = -0.25`).
  // Back-row speaker (Bara, z < -1.0) gets calibrated depth compensation without clipping sides.
  return {
    focusX: lerp(centerX, anchor.groundPos[0], isBackRow ? 0.22 : 0.15),
    focusZ: lerp(avgZ, anchor.groundPos[2], isBackRow ? 0.3 : 0.16),
    zoomPullZ: isBackRow ? 0.72 : 0.22,
    fovPull: isBackRow ? 1.05 : 0.45,
    lookAtYBoost: isBackRow ? 0.07 : 0,
  };
}

function lerpSpeakerTarget(
  a: SpeakerFocusTarget,
  b: SpeakerFocusTarget,
  t: number
): SpeakerFocusTarget {
  const k = clamp(t, 0, 1);
  return {
    focusX: lerp(a.focusX, b.focusX, k),
    focusZ: lerp(a.focusZ, b.focusZ, k),
    zoomPullZ: lerp(a.zoomPullZ, b.zoomPullZ, k),
    fovPull: lerp(a.fovPull, b.fovPull, k),
    lookAtYBoost: lerp(a.lookAtYBoost, b.lookAtYBoost, k),
  };
}

function extractVerifiedVisibleSegments(
  speakerTimeline: readonly Hybrid25DSpeakerSegment[] | null | undefined,
  visible: readonly Hybrid25DActorCameraAnchor[],
  audioDurationSec?: number
): ValidVerifiedActorSegment[] {
  if (!Array.isArray(speakerTimeline) || speakerTimeline.length === 0) {
    return [];
  }
  const visibleIds = new Set<Hybrid25DActorId>(visible.map((a) => a.actorId));
  const hasAudioBound =
    typeof audioDurationSec === "number" &&
    Number.isFinite(audioDurationSec) &&
    audioDurationSec > 0;

  const result: ValidVerifiedActorSegment[] = [];
  for (const seg of speakerTimeline) {
    if (!seg || typeof seg !== "object" || seg.verified === false) {
      continue;
    }
    if (
      typeof seg.startSec !== "number" ||
      !Number.isFinite(seg.startSec) ||
      seg.startSec < 0 ||
      typeof seg.endSec !== "number" ||
      !Number.isFinite(seg.endSec) ||
      seg.endSec <= seg.startSec ||
      (hasAudioBound && seg.endSec > (audioDurationSec as number) + 1e-4)
    ) {
      continue;
    }
    const parsed = classifySpeakerLabel(seg.speaker);
    if (parsed.kind === "actor" && visibleIds.has(parsed.actorId)) {
      result.push({
        actorId: parsed.actorId,
        startSec: seg.startSec,
        endSec: seg.endSec,
      });
    }
  }

  result.sort((a, b) =>
    a.startSec !== b.startSec ? a.startSec - b.startSec : a.endSec - b.endSec
  );
  return result;
}

/**
 * Evaluates a C0-continuous, deterministic speaker focus target at `currentSec`
 * across verified `speakerTimeline` segments with hysteresis on short inter-turn gaps.
 */
function resolveDynamicSpeakerFocus(params: {
  currentSec: number;
  speakerTimeline: readonly Hybrid25DSpeakerSegment[] | null | undefined;
  audioDurationSec?: number;
  visible: readonly Hybrid25DActorCameraAnchor[];
  centerX: number;
  avgZ: number;
}): SpeakerFocusTarget | null {
  const segments = extractVerifiedVisibleSegments(
    params.speakerTimeline,
    params.visible,
    params.audioDurationSec
  );
  if (segments.length === 0) {
    return null;
  }

  const targetOf = (id: PrototypeSpeakerId): SpeakerFocusTarget =>
    computeStaticSpeakerTarget(id, params.centerX, params.avgZ, params.visible);

  const neutral = targetOf("none");
  const t = Math.max(0, params.currentSec);

  if (t < segments[0].startSec) {
    return neutral;
  }

  // Iteratively advance C0-continuous focus state up to `t`
  let stateAtBoundary = neutral;

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const segTarget = targetOf(seg.actorId);

    if (t <= seg.endSec) {
      const elapsed = Math.max(0, t - seg.startSec);
      const blend = easeInOutSine(elapsed / SPEAKER_CAMERA_BLEND_SEC);
      return lerpSpeakerTarget(stateAtBoundary, segTarget, blend);
    }

    // State reached at `seg.endSec`
    const segDuration = Math.max(0, seg.endSec - seg.startSec);
    const stateAtSegEnd = lerpSpeakerTarget(
      stateAtBoundary,
      segTarget,
      easeInOutSine(segDuration / SPEAKER_CAMERA_BLEND_SEC)
    );

    const nextSeg = i + 1 < segments.length ? segments[i + 1] : null;
    const gapSec = nextSeg ? Math.max(0, nextSeg.startSec - seg.endSec) : Infinity;

    if (nextSeg && t < nextSeg.startSec) {
      if (gapSec <= SPEAKER_CAMERA_GAP_HYSTERESIS_SEC) {
        // Hysteresis hold during brief inter-turn pause -> zero oscillation
        return stateAtSegEnd;
      }
      const gapElapsed = Math.max(0, t - seg.endSec);
      const returnBlend = easeInOutSine(gapElapsed / SPEAKER_CAMERA_BLEND_SEC);
      return lerpSpeakerTarget(stateAtSegEnd, neutral, returnBlend);
    }

    if (!nextSeg) {
      // After the final speaker segment -> smoothly return to neutral framing
      const afterElapsed = Math.max(0, t - seg.endSec);
      const returnBlend = easeInOutSine(afterElapsed / SPEAKER_CAMERA_BLEND_SEC);
      return lerpSpeakerTarget(stateAtSegEnd, neutral, returnBlend);
    }

    // Advance boundary state into `nextSeg.startSec`
    if (gapSec <= SPEAKER_CAMERA_GAP_HYSTERESIS_SEC) {
      stateAtBoundary = stateAtSegEnd;
    } else {
      const returnBlend = easeInOutSine(gapSec / SPEAKER_CAMERA_BLEND_SEC);
      stateAtBoundary = lerpSpeakerTarget(stateAtSegEnd, neutral, returnBlend);
    }
  }

  return neutral;
}

function round4(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const r = Math.round(value * 10_000) / 10_000;
  return Object.is(r, -0) ? 0 : r;
}

function resolveGroupFocus(
  actors: readonly Hybrid25DActorCameraAnchor[],
  activeSpeaker: PrototypeSpeakerId
): {
  focusX: number;
  focusZ: number;
  baseZ: number;
  speakerX: number | null;
  speakerZ: number | null;
  visibleCount: number;
} {
  const visible = actors.filter((a) => a.visible);
  if (visible.length === 0) {
    return {
      focusX: 0,
      focusZ: 0,
      baseZ: 9.4,
      speakerX: null,
      speakerZ: null,
      visibleCount: 0,
    };
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  let sumX = 0;
  let sumZ = 0;

  let speakerAnchor: Hybrid25DActorCameraAnchor | null = null;
  for (const actor of visible) {
    const [ax, , az] = actor.groundPos;
    minX = Math.min(minX, ax);
    maxX = Math.max(maxX, ax);
    maxZ = Math.max(maxZ, az);
    sumX += ax;
    sumZ += az;
    if (actor.actorId === activeSpeaker) {
      speakerAnchor = actor;
    }
  }

  if (visible.length === 1) {
    const solo = visible[0];
    return {
      focusX: solo.groundPos[0],
      focusZ: solo.groundPos[2],
      baseZ: solo.groundPos[2] + 7.75,
      speakerX: solo.groundPos[0],
      speakerZ: solo.groundPos[2],
      visibleCount: 1,
    };
  }

  const centerX = (minX + maxX) / 2;
  const avgZ = sumZ / visible.length;
  const spanX = Math.max(0, maxX - minX);

  // Subtle speaker priority bias (22%) without pushing listeners out of 9:16 frame
  const focusX =
    speakerAnchor !== null
      ? lerp(centerX, speakerAnchor.groundPos[0], 0.22)
      : centerX;

  // Ensure enough camera distance for 2 or 3 horizontally separated characters
  const spanDistance = visible.length >= 3 ? 8.15 : 7.8 + spanX * 0.22;
  const baseZ = Math.max(9.15, maxZ + spanDistance);

  return {
    focusX,
    focusZ: avgZ,
    baseZ,
    speakerX: speakerAnchor ? speakerAnchor.groundPos[0] : sumX / visible.length,
    speakerZ: speakerAnchor ? speakerAnchor.groundPos[2] : avgZ,
    visibleCount: visible.length,
  };
}

/**
 * Evaluates Production's `evaluateDistriklolCamera()` and maps its deterministic
 * logical camera state into a bounded 3D perspective `Hybrid3DCameraState`.
 */
export function mapProductionCameraToHybrid3D(
  input: Hybrid25DCameraMappingInput
): Hybrid25DCameraMappingResult {
  const safeFrame =
    typeof input.frame === "number" && Number.isFinite(input.frame) && input.frame >= 0
      ? Math.floor(input.frame)
      : 0;
  const safeFps =
    typeof input.fps === "number" && Number.isFinite(input.fps) && input.fps > 0
      ? input.fps
      : 30;
  const safeDur =
    typeof input.sceneDurationSec === "number" &&
    Number.isFinite(input.sceneDurationSec) &&
    input.sceneDurationSec > 0
      ? input.sceneDurationSec
      : 0;

  const prodState = evaluateDistriklolCamera({
    frame: safeFrame,
    fps: safeFps,
    sceneDurationSec: safeDur,
    sceneStartSec: Number.isFinite(input.sceneStartSec) ? input.sceneStartSec : 0,
    sceneProgress: Number.isFinite(input.sceneProgress) ? input.sceneProgress : 0,
    legacyCamera: input.legacyCamera,
    cameraPlan: input.cameraPlan,
  });

  const envEnvelope =
    ENVIRONMENT_CAMERA_ENVELOPES[input.environmentId] ??
    ENVIRONMENT_CAMERA_ENVELOPES.sidewalk_street;

  const isStaticPreset = prodState.activePreset === "static";
  const group = resolveGroupFocus(
    input.actors,
    isStaticPreset ? "none" : input.activeSpeaker
  );
  const { scale, translateXPx, translateYPx, rotateDeg } = prodState.puppet25D;

  // Dynamic smooth speaker camera (pure & deterministic from speakerTimeline + currentSec).
  // Preserves `static` preset completely still and keeps legacy behavior when speakerTimeline is omitted.
  const visibleActors = input.actors.filter((a) => a.visible);
  const hasDynamicTimeline =
    !isStaticPreset &&
    visibleActors.length >= 2 &&
    typeof input.currentSec === "number" &&
    Number.isFinite(input.currentSec) &&
    Array.isArray(input.speakerTimeline) &&
    input.speakerTimeline.length > 0;

  let centerX = group.focusX;
  let avgZ = group.focusZ;
  if (hasDynamicTimeline) {
    let minX = Infinity;
    let maxX = -Infinity;
    let sumZ = 0;
    for (const a of visibleActors) {
      minX = Math.min(minX, a.groundPos[0]);
      maxX = Math.max(maxX, a.groundPos[0]);
      sumZ += a.groundPos[2];
    }
    centerX = (minX + maxX) / 2;
    avgZ = sumZ / visibleActors.length;
  }

  const dynamicFocus = hasDynamicTimeline
    ? resolveDynamicSpeakerFocus({
        currentSec: input.currentSec as number,
        speakerTimeline: input.speakerTimeline,
        audioDurationSec: input.audioDurationSec,
        visible: visibleActors,
        centerX,
        avgZ,
      })
    : null;

  // 1. Zoom & perspective FOV from Production scale (0.88..1.32, neutral 1.0)
  const zoomDelta = clamp(scale - 1.0, -0.12, 0.32);
  const isClosePreset =
    prodState.activePreset === "close_up" ||
    prodState.activePreset === "snap_zoom_in";
  const isTrioSnapZoomIn =
    prodState.activePreset === "snap_zoom_in" && group.visibleCount >= 3;

  // Stronger zoom pull-in on solo/speaker close-ups while keeping trio snap_zoom_in uncropped
  const zoomStrength =
    group.visibleCount <= 1
      ? 5.0
      : isTrioSnapZoomIn
        ? 2.1
        : isClosePreset
          ? 4.4
          : 3.8;
  // Disable extra speaker zoom on trio `snap_zoom_in` to preserve Increment 3.6K framing guarantee
  const speakerZoomPullZ =
    dynamicFocus !== null && !isTrioSnapZoomIn ? dynamicFocus.zoomPullZ : 0;
  const speakerFovPull =
    dynamicFocus !== null && !isTrioSnapZoomIn ? dynamicFocus.fovPull : 0;
  const speakerLookAtYBoost =
    dynamicFocus !== null && !isTrioSnapZoomIn ? dynamicFocus.lookAtYBoost : 0;

  const rawCamZ =
    group.baseZ + envEnvelope.zPad - zoomDelta * zoomStrength - speakerZoomPullZ;
  const camZ = round4(
    clamp(rawCamZ, HYBRID25D_CAMERA_Z_MIN, HYBRID25D_CAMERA_Z_MAX)
  );
  const fovZoomScale = isTrioSnapZoomIn ? 3.5 : 7.5;
  const fov = round4(
    clamp(
      HYBRID25D_BASE_FOV - zoomDelta * fovZoomScale - speakerFovPull,
      HYBRID25D_CAMERA_FOV_MIN,
      HYBRID25D_CAMERA_FOV_MAX
    )
  );

  // 2. Horizontal pan / off-center + speaker close-up focus
  const normX = clamp(translateXPx / 180, -1, 1);
  const maxPanX = group.visibleCount >= 3 ? 0.72 : 0.9;
  const panOffsetX = normX * maxPanX;

  // On close_up / snap_zoom_in with an active speaker, smoothly prioritize speaker X
  // while capping horizontal pull on 3-character snap_zoom_in so side actors never clip
  const maxCloseFocusWeight = isTrioSnapZoomIn ? 0.18 : 0.65;
  const closeFocusWeight =
    isClosePreset && group.speakerX !== null
      ? clamp(zoomDelta / 0.22, 0, maxCloseFocusWeight)
      : 0;
  const effectiveFocusX = dynamicFocus !== null ? dynamicFocus.focusX : group.focusX;
  const effectiveFocusZ = dynamicFocus !== null ? dynamicFocus.focusZ : group.focusZ;
  const baseTargetX =
    group.speakerX !== null
      ? lerp(effectiveFocusX, group.speakerX, closeFocusWeight)
      : effectiveFocusX;

  // 3. Controlled deterministic reaction shake (from Production rotateDeg -6..+6)
  const normShake = clamp(rotateDeg / 6, -1, 1);
  const shakeX = normShake * 0.14;
  const shakeY = Math.abs(normShake) * 0.08;

  // 4. Vertical framing (protect top head clearance and bottom subtitle safe area)
  const normY = clamp(translateYPx / 90, -1, 1);
  // Negative translateYPx in Production means zooming up toward character face
  const rawLookAtY =
    envEnvelope.baseLookAtY - normY * 0.24 + shakeY * 0.5 + speakerLookAtYBoost;
  const lookAtY = round4(
    clamp(rawLookAtY, HYBRID25D_LOOKAT_Y_MIN, HYBRID25D_LOOKAT_Y_MAX)
  );
  const rawCamY = envEnvelope.baseY - normY * 0.16 + shakeY;
  const camY = round4(
    clamp(rawCamY, HYBRID25D_CAMERA_Y_MIN, HYBRID25D_CAMERA_Y_MAX)
  );

  const camX = round4(baseTargetX + panOffsetX + shakeX);
  const lookAtX = round4(baseTargetX + panOffsetX * 0.45 + shakeX * 0.35);
  const lookAtZ = round4(
    group.speakerZ !== null
      ? lerp(effectiveFocusZ, group.speakerZ, closeFocusWeight * 0.5)
      : effectiveFocusZ
  );

  const camera: Hybrid3DCameraState = {
    position: [camX, camY, camZ],
    lookAt: [lookAtX, lookAtY, lookAtZ],
    fov,
    phaseLabel: `hybrid25d:${prodState.activePreset}`,
  };

  return {
    camera,
    productionCameraState: prodState,
    activePreset: prodState.activePreset,
    usedCameraFallback: prodState.usedFallback,
  };
}
