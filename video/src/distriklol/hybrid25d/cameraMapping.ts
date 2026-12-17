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
import type { Hybrid25DActorId } from "./types";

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

  const group = resolveGroupFocus(input.actors, input.activeSpeaker);
  const { scale, translateXPx, translateYPx, rotateDeg } = prodState.puppet25D;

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
  const rawCamZ = group.baseZ + envEnvelope.zPad - zoomDelta * zoomStrength;
  const camZ = round4(
    clamp(rawCamZ, HYBRID25D_CAMERA_Z_MIN, HYBRID25D_CAMERA_Z_MAX)
  );
  const fovZoomScale = isTrioSnapZoomIn ? 3.5 : 7.5;
  const fov = round4(
    clamp(
      HYBRID25D_BASE_FOV - zoomDelta * fovZoomScale,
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
  const baseTargetX =
    group.speakerX !== null
      ? lerp(group.focusX, group.speakerX, closeFocusWeight)
      : group.focusX;

  // 3. Controlled deterministic reaction shake (from Production rotateDeg -6..+6)
  const normShake = clamp(rotateDeg / 6, -1, 1);
  const shakeX = normShake * 0.14;
  const shakeY = Math.abs(normShake) * 0.08;

  // 4. Vertical framing (protect top head clearance and bottom subtitle safe area)
  const normY = clamp(translateYPx / 90, -1, 1);
  // Negative translateYPx in Production means zooming up toward character face
  const rawLookAtY = envEnvelope.baseLookAtY - normY * 0.24 + shakeY * 0.5;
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
      ? lerp(group.focusZ, group.speakerZ, closeFocusWeight * 0.5)
      : group.focusZ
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
