/**
 * Pure 3D Coordinate, Ground-Contact, Billboard Yaw, Occlusion & Camera Orbit Math
 * for `DistriklolHybrid3DProof` (Increment 3.1 — True Hybrid 2.5D Technical Proof).
 *
 * Pure TypeScript (zero React/Three runtime) so all 3D placement, foot-ground
 * calibration, depth ordering, and camera trajectories are 100% deterministic
 * and unit-testable under `node --test`.
 */

import { easeInOutSine } from "../../../shared/easing";

export const HYBRID3D_GROUND_Y = 0;
export const HYBRID3D_SHADOW_Y = 0.015;
export const HYBRID3D_SVG_WIDTH = 512;
export const HYBRID3D_SVG_HEIGHT = 768;
/** Bottom of Kiko's sneaker soles in `KikoRigSvg` (`y = 716` out of `768`). */
export const KIKO_SHOE_BOTTOM_SVG_Y = 716;

export const KIKO_WORLD_HEIGHT = 2.6;
export const KIKO_WORLD_WIDTH =
  Math.round(((KIKO_WORLD_HEIGHT * HYBRID3D_SVG_WIDTH) / HYBRID3D_SVG_HEIGHT) * 10_000) /
  10_000;

export type Vec3 = readonly [number, number, number];

export type Hybrid3DCameraState = {
  position: [number, number, number];
  lookAt: [number, number, number];
  fov: number;
  phaseLabel: string;
};

export type Hybrid3DActorWorldTransform = {
  /** World ground anchor where the character's shoes rest (`y = 0`). */
  groundAnchor: [number, number, number];
  /** Exact 3D mesh center so the sneaker soles touch `y = 0` with zero floating. */
  planeCenter: [number, number, number];
  planeWidth: number;
  planeHeight: number;
  /** World coordinate of the character's shoe soles (always `0.0` on flat ground). */
  shoeSoleWorldY: number;
  /** Cylindrical Y-axis yaw (radians) facing the camera while staying upright. */
  billboardYawRad: number;
  /** Contact shadow disc center directly beneath the character's feet. */
  shadowCenter: [number, number, number];
  shadowRadiusX: number;
  shadowRadiusZ: number;
};

/** Canonical 3D landmarks in the Increment 3.1.1 Visual Refinement scene. */
export const HYBRID3D_PROOF_LANDMARKS = {
  kikoGround: [0.0, HYBRID3D_GROUND_Y, 0.0] as Vec3,
  /** Foreground 3D boom barrier placed IN FRONT of Kiko (`z = +1.35`) to prove real WebGL occlusion. */
  boomBarrierArm: [0.0, 0.84, 1.35] as Vec3,
  /** Foreground 3D traffic cone IN FRONT of Kiko (`z = +2.25`, offset left to frame depth cleanly). */
  foregroundCone: [-1.18, HYBRID3D_GROUND_Y, 2.25] as Vec3,
  /** 3D water gallon beside Kiko (`z = +0.28`). */
  gallonProp: [-1.22, HYBRID3D_GROUND_Y, 0.28] as Vec3,
  /** Background 3D Pos Satpam building BEHIND Kiko (`z = -3.55`). */
  guardPostCenter: [1.75, HYBRID3D_GROUND_Y, -3.55] as Vec3,
  /** Background 3D complex wall BEHIND Pos Satpam (`z = -5.10`). */
  perimeterWall: [0.0, HYBRID3D_GROUND_Y, -5.1] as Vec3,
} as const;

type CameraSegment3D = {
  startSec: number;
  endSec: number;
  fromPos: Vec3;
  toPos: Vec3;
  fromLookAt: Vec3;
  toLookAt: Vec3;
  fromFov: number;
  toFov: number;
  label: string;
};

/**
 * Calibrated Multi-Angle 3D Cinema Camera Trajectory across `13.70s` (`411 frames` @ 30 FPS):
 *
 * Calibrated for 1080×1920 vertical shorts (Option C+ safe framing):
 * - Lower `lookAt.y` (`0.42..0.52`) elevates Kiko, the boom barrier, and ground contact shadow
 *   cleanly into the upper-middle visual band (`y < 1290px`) so centered subtitles (`bottom: 430px`)
 *   NEVER cover Kiko's shoes, torso, face, or the portal across all 411 frames.
 * - Camera distances (`5.6..7.6` units) prevent awkward cropping while showcasing true 3D depth.
 */
export const HYBRID3D_PROOF_CAMERA_SEGMENTS: readonly CameraSegment3D[] = [
  {
    startSec: 0.0,
    endSec: 4.5,
    fromPos: [-2.65, 2.35, 7.55],
    toPos: [-1.55, 2.15, 6.85],
    fromLookAt: [0.15, 0.62, -0.25],
    toLookAt: [0.05, 0.62, -0.1],
    fromFov: 39,
    toFov: 39,
    label: "Front-Left 3/4 Establishing (Pak Kumis speaks, Kiko REST)",
  },
  {
    startSec: 4.5,
    endSec: 7.5,
    fromPos: [-1.55, 2.15, 6.85],
    toPos: [2.35, 2.22, 6.75],
    fromLookAt: [0.05, 0.62, -0.1],
    toLookAt: [-0.05, 0.64, 0.0],
    fromFov: 39,
    toFov: 39,
    label: "3D Orbit Sweep Left-to-Right (Narator, Kiko REST)",
  },
  {
    startSec: 7.5,
    endSec: 9.8,
    fromPos: [2.35, 2.22, 6.75],
    toPos: [0.95, 2.02, 6.05],
    fromLookAt: [-0.05, 0.64, 0.0],
    toLookAt: [0.0, 0.78, 0.0],
    fromFov: 39,
    toFov: 38,
    label: "3D Push-In Medium Shot (Kiko authentic dialogue)",
  },
  {
    startSec: 9.8,
    endSec: 13.8,
    fromPos: [0.95, 2.02, 6.05],
    toPos: [-2.15, 2.9, 8.2],
    fromLookAt: [0.0, 0.78, 0.0],
    toLookAt: [0.15, 0.62, -0.45],
    fromFov: 38,
    toFov: 40,
    label: "3D Pull-Back High Crane (Post-dialogue REST + Shock)",
  },
] as const;

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * clamp(t, 0, 1);
}

function round4(v: number): number {
  const r = Math.round(v * 10_000) / 10_000;
  return Object.is(r, -0) ? 0 : r;
}

/**
 * Computes exact 3D plane center Y so a character SVG's sneaker soles (`shoeBottomSvgY`)
 * rest flush on `groundY` (`0.000`) without floating or sinking.
 */
export function computeGroundedPlaneCenterY(params: {
  groundY?: number;
  planeHeight: number;
  svgHeight?: number;
  shoeBottomSvgY?: number;
}): number {
  const groundY = params.groundY ?? HYBRID3D_GROUND_Y;
  const svgHeight = params.svgHeight ?? HYBRID3D_SVG_HEIGHT;
  const shoeBottomSvgY = params.shoeBottomSvgY ?? KIKO_SHOE_BOTTOM_SVG_Y;
  const bottomPaddingFraction = (svgHeight - shoeBottomSvgY) / svgHeight;
  const planeCenterY =
    groundY + params.planeHeight * (0.5 - bottomPaddingFraction);
  return round4(planeCenterY);
}

/**
 * Computes cylindrical Y-axis billboard yaw (radians) so a 2D plane standing upright
 * at `actorPos` faces `cameraPos` horizontally without pitching backward.
 */
export function computeBillboardYawRad(cameraPos: Vec3, actorPos: Vec3): number {
  const dx = cameraPos[0] - actorPos[0];
  const dz = cameraPos[2] - actorPos[2];
  if (Math.abs(dx) < 1e-6 && Math.abs(dz) < 1e-6) {
    return 0;
  }
  return round4(Math.atan2(dx, dz));
}

/** Euclidean 3D distance from camera to a world point (used to verify depth & occlusion). */
export function distance3D(a: Vec3, b: Vec3): number {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  return round4(Math.sqrt(dx * dx + dy * dy + dz * dz));
}

/**
 * Pure pinhole 3D-to-2D screen Y projection (matching Three.js `PerspectiveCamera`
 * right-handed `lookAt` with `up = [0, 1, 0]`) for verifying vertical framing &
 * subtitle safe-zone clearance in unit tests.
 */
export function projectWorldPointToScreenY(params: {
  worldPoint: Vec3;
  camera: Hybrid3DCameraState;
  viewportHeight?: number;
}): number {
  const vh = params.viewportHeight ?? 1920;
  const { position: c, lookAt: l, fov } = params.camera;
  const p = params.worldPoint;

  // Camera forward unit vector f = normalize(lookAt - pos)
  const fx = l[0] - c[0];
  const fy = l[1] - c[1];
  const fz = l[2] - c[2];
  const fLen = Math.sqrt(fx * fx + fy * fy + fz * fz) || 1;
  const fnx = fx / fLen;
  const fny = fy / fLen;
  const fnz = fz / fLen;

  // Right vector r = normalize(cross(f, worldUp(0,1,0))) = normalize([-fnz, 0, fnx])
  const rx = -fnz;
  const rz = fnx;
  const rLen = Math.sqrt(rx * rx + rz * rz) || 1;
  const rnx = rx / rLen;
  const rnz = rz / rLen;

  // Camera true up vector u = cross(r, f)
  const ux = -rnz * fny;
  const uy = rnz * fnx - rnx * fnz;
  const uz = rnx * fny;

  // Vector from camera to worldPoint
  const dx = p[0] - c[0];
  const dy = p[1] - c[1];
  const dz = p[2] - c[2];

  const camZ = dx * fnx + dy * fny + dz * fnz; // forward depth (> 0 in front of camera)
  const camY = dx * ux + dy * uy + dz * uz;
  if (camZ <= 1e-4) {
    return vh;
  }

  const halfHeightAtUnitZ = Math.tan(((fov * Math.PI) / 180) * 0.5);
  const ndcY = camY / (camZ * halfHeightAtUnitZ);
  return round4((1 - ndcY) * 0.5 * vh);
}

/** Evaluates the deterministic 3D proof camera at `(frame, fps)`. */
export function evaluateHybrid3DProofCamera(
  frame: number,
  fps: number = 30
): Hybrid3DCameraState {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const safeFrame = Math.max(0, Number.isFinite(frame) ? frame : 0);
  const timeSec = safeFrame / safeFps;

  let seg = HYBRID3D_PROOF_CAMERA_SEGMENTS[HYBRID3D_PROOF_CAMERA_SEGMENTS.length - 1];
  for (let i = 0; i < HYBRID3D_PROOF_CAMERA_SEGMENTS.length; i += 1) {
    const candidate = HYBRID3D_PROOF_CAMERA_SEGMENTS[i];
    if (timeSec >= candidate.startSec && timeSec < candidate.endSec) {
      seg = candidate;
      break;
    }
    if (timeSec < candidate.startSec) {
      seg = HYBRID3D_PROOF_CAMERA_SEGMENTS[Math.max(0, i - 1)];
      break;
    }
  }

  const dur = Math.max(0.001, seg.endSec - seg.startSec);
  const t = easeInOutSine(clamp((timeSec - seg.startSec) / dur, 0, 1));

  return {
    position: [
      round4(lerp(seg.fromPos[0], seg.toPos[0], t)),
      round4(lerp(seg.fromPos[1], seg.toPos[1], t)),
      round4(lerp(seg.fromPos[2], seg.toPos[2], t)),
    ],
    lookAt: [
      round4(lerp(seg.fromLookAt[0], seg.toLookAt[0], t)),
      round4(lerp(seg.fromLookAt[1], seg.toLookAt[1], t)),
      round4(lerp(seg.fromLookAt[2], seg.toLookAt[2], t)),
    ],
    fov: round4(lerp(seg.fromFov, seg.toFov, t)),
    phaseLabel: seg.label,
  };
}

/**
 * Evaluates Kiko's complete 3D grounded billboard transform & shadow anchor
 * relative to the active 3D camera.
 */
export function evaluateKikoWorldTransform(params: {
  cameraPos: Vec3;
  groundAnchor?: Vec3;
  worldHeight?: number;
  squashX?: number;
}): Hybrid3DActorWorldTransform {
  const anchor = params.groundAnchor ?? HYBRID3D_PROOF_LANDMARKS.kikoGround;
  const planeHeight = params.worldHeight ?? KIKO_WORLD_HEIGHT;
  const planeWidth = round4(
    (planeHeight * HYBRID3D_SVG_WIDTH) / HYBRID3D_SVG_HEIGHT
  );
  const planeCenterY = computeGroundedPlaneCenterY({
    groundY: anchor[1],
    planeHeight,
  });
  const bottomPaddingWorld =
    planeHeight *
    ((HYBRID3D_SVG_HEIGHT - KIKO_SHOE_BOTTOM_SVG_Y) / HYBRID3D_SVG_HEIGHT);
  const shoeSoleWorldY = round4(
    planeCenterY - planeHeight * 0.5 + bottomPaddingWorld
  );
  const squashX = clamp(params.squashX ?? 1, 0.85, 1.15);

  return {
    groundAnchor: [anchor[0], anchor[1], anchor[2]],
    planeCenter: [anchor[0], planeCenterY, anchor[2]],
    planeWidth,
    planeHeight,
    shoeSoleWorldY,
    billboardYawRad: computeBillboardYawRad(params.cameraPos, anchor),
    shadowCenter: [anchor[0], round4(anchor[1] + HYBRID3D_SHADOW_Y), anchor[2]],
    shadowRadiusX: round4(0.54 * squashX),
    shadowRadiusZ: 0.28,
  };
}
