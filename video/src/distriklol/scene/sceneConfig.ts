/**
 * Canonical 3D coordinate system, camera rig math, and environment metadata
 * for Distriklol Three.js scenes (Milestone 2.3.5 Step 2B).
 *
 * Pure TypeScript (zero React/Three runtime) so all calculations are 100%
 * deterministic and directly unit-testable under `node --test`.
 *
 * Coordinate System (Portrait 1080×1920 @ FOV 40°):
 * - Ground plane: `y = 0`
 * - Road / rug surface overlays: `y = 0.01`
 * - Character ground contact shadow: `[0, 0.025, 1.35]`
 * - Reference character world height: `2.6` units (standing at `z = 1.35`)
 * - Base camera position: `[0, 2.15, 7.6]`, looking at `[0, 0.45, -1.5]`
 *   (calibrated for Option C+ `CHARACTER_BOTTOM_PX = 595px` so the 3D ground plane
 *    at `z = 1.35` projects directly beneath the 2D cutout shoes and contact shadow)
 */

import type { CameraTransformState } from "../../shared/camera";
import {
  DEFAULT_DISTRIKLOL_ENVIRONMENT,
  type DistriklolEnvironmentId,
} from "../locationMatcher";

export const GROUND_Y = 0;
export const SURFACE_OVERLAY_Y = 0.01;
export const CONTACT_SHADOW_POSITION: readonly [number, number, number] = [
  0, 0.025, 1.35,
];
export const CHARACTER_WORLD_HEIGHT_REF = 2.6;

export const BASE_CAMERA_POSITION: readonly [number, number, number] = [
  0, 2.15, 7.6,
];
export const BASE_CAMERA_LOOK_AT: readonly [number, number, number] = [
  0, 0.45, -1.5,
];
export const BASE_CAMERA_FOV = 40;

export const MAX_SHADOW_MAP_SIZE = 1024;
export const THREE_CANVAS_DPR = 1;

export const DISTRIKLOL_ENVIRONMENT_IDS: readonly DistriklolEnvironmentId[] = [
  "house_yard",
  "living_room",
  "shop_warung",
  "guard_post",
  "sidewalk_street",
] as const;

const VALID_ENV_SET = new Set<string>(DISTRIKLOL_ENVIRONMENT_IDS);

export type DistriklolCameraRigState = {
  position: [number, number, number];
  lookAt: [number, number, number];
  fov: number;
};

function safeFinite(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  const v = safeFinite(value, min);
  if (v < min) {
    return min;
  }
  if (v > max) {
    return max;
  }
  return v;
}

function round4(value: number): number {
  const r = Math.round(value * 10_000) / 10_000;
  return Object.is(r, -0) ? 0 : r;
}

/**
 * Safely normalizes an environment ID, falling back to `"sidewalk_street"`.
 */
export function resolveSafeEnvironmentId(
  environmentId: unknown
): DistriklolEnvironmentId {
  if (typeof environmentId === "string" && VALID_ENV_SET.has(environmentId)) {
    return environmentId as DistriklolEnvironmentId;
  }
  return DEFAULT_DISTRIKLOL_ENVIRONMENT;
}

/**
 * Deterministically maps `CameraTransformState` (from `shared/camera.ts`)
 * into a 3D perspective camera rig (`position`, `lookAt`, `fov`).
 *
 * - `scale` (`0.96..1.12`) maps smoothly to camera Z dolly (`7.92..6.64`).
 * - `translateXPct` (`-2..+2`) maps to horizontal pan (`±0.45` world units).
 * - `translateYPct` (`-2..+2`) maps to vertical crane (`±0.24` world units).
 */
export function computeDistriklolCameraRig(
  cameraTransform: Partial<CameraTransformState> | null | undefined
): DistriklolCameraRigState {
  const scale = clamp(safeFinite(cameraTransform?.scale, 1.0), 0.9, 1.2);
  const txPct = clamp(
    safeFinite(cameraTransform?.translateXPct, 0),
    -4.0,
    4.0
  );
  const tyPct = clamp(
    safeFinite(cameraTransform?.translateYPct, 0),
    -4.0,
    4.0
  );

  // Higher scale dollies camera forward toward the character/midground
  const zOffset = (scale - 1.0) * 8.0;
  const camX = round4(BASE_CAMERA_POSITION[0] - txPct * 0.225);
  const camY = round4(BASE_CAMERA_POSITION[1] - tyPct * 0.12);
  const camZ = round4(clamp(BASE_CAMERA_POSITION[2] - zOffset, 5.8, 9.0));

  const targetX = round4(BASE_CAMERA_LOOK_AT[0] - txPct * 0.12);
  const targetY = round4(BASE_CAMERA_LOOK_AT[1] - tyPct * 0.08);
  const targetZ = BASE_CAMERA_LOOK_AT[2];

  return {
    position: [camX, camY, camZ],
    lookAt: [targetX, targetY, targetZ],
    fov: BASE_CAMERA_FOV,
  };
}
