/**
 * Pure 3D Multi-Character Staging, Ground Contact, Occlusion & Camera Orbit Math
 * for `DistriklolHybrid3DMultiChar` (Increment 3.2 — True 3D Multi-Character Environment).
 *
 * Pure TypeScript (zero React/Three runtime) so every 3D position, foot-ground contact,
 * billboard yaw, depth/occlusion order, screen-space non-overlap check, and speaker
 * gate across all 411 frames (`13.70s`) is 100% deterministic and unit-testable.
 */

import type { RenderWordTimestamp } from "../../../contracts";
import { easeInOutSine, easeOutCubic } from "../../../shared/easing";
import {
  evaluateMultiCharFrame,
  type MultiCharFrameState,
} from "../multiCharStaging";
import type { SpeakerSegment } from "../types";
import {
  HYBRID3D_GROUND_Y,
  HYBRID3D_SHADOW_Y,
  HYBRID3D_SVG_HEIGHT,
  HYBRID3D_SVG_WIDTH,
  KIKO_SHOE_BOTTOM_SVG_Y,
  computeBillboardYawRad,
  computeGroundedPlaneCenterY,
  distance3D,
  type Hybrid3DActorWorldTransform,
  type Hybrid3DCameraState,
  type Vec3,
} from "./hybrid3dMath";

export const SIDEWALK_SURFACE_Y = 0.18;

/** Standardized world heights matching Distriklol proportions (`512×768` SVG). */
export const MULTI3D_ACTOR_HEIGHTS = {
  kiko: 2.46,
  pakKumis: 2.54,
  bara: 2.46,
} as const;

/** Canonical 3D world landmarks for Increment 3.3 Visual Polish (Balanced Multi-Char + Props). */
export const MULTI3D_STAGE_LANDMARKS = {
  /** Foreground-left Kiko standing on asphalt IN FRONT OF the closed boom barrier (`z = +1.35`). */
  kikoBase: [-0.88, HYBRID3D_GROUND_Y, 1.35] as Vec3,
  /** 3D Boom barrier separating Kiko (street) from Pak Kumis & Bara (complex entrance). */
  boomBarrierArm: [0.0, 0.84, 0.45] as Vec3,
  /** Midground-right Pak Kumis standing behind/beside portal on asphalt (`z = -0.35`). */
  pakKumisBase: [0.98, HYBRID3D_GROUND_Y, -0.35] as Vec3,
  /** Background Bara strolling onto raised sidewalk (`y = 0.18`) in the wider clear gap (`x = +0.14`). */
  baraStart: [0.42, SIDEWALK_SURFACE_Y, -2.05] as Vec3,
  baraSettle: [0.14, SIDEWALK_SURFACE_Y, -2.05] as Vec3,
  /** 3D Water gallon tucked cleanly beside Kiko so it stays fully inside 9:16 frame across all beats. */
  gallonProp: [-1.22, HYBRID3D_GROUND_Y, 0.98] as Vec3,
  /** 3D Traffic cone balancing the right foreground shoulder, cleanly visible & clear of subtitles. */
  foregroundCone: [1.14, HYBRID3D_GROUND_Y, 1.5] as Vec3,
  /** Background 3D Pos Satpam building (`z = -3.85`, sitting on `y = 0.18` sidewalk). */
  guardPostCenter: [1.9, SIDEWALK_SURFACE_Y, -3.85] as Vec3,
  /** Complex perimeter wall (`z = -5.45`). */
  perimeterWall: [0.0, HYBRID3D_GROUND_Y, -5.45] as Vec3,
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
 * Refined 5-Beat Cinematic Multi-Character 3D Camera Trajectory across `13.70s` (`411 frames` @ 30 FPS).
 *
 * Calibrated in Increment 3.3 for smooth, spacious 1080×1920 vertical framing so:
 * - All 3 characters stay well-separated (including frame 250 during Kiko's line)
 * - Both the left-side water gallon and right-side reflective cone stay cleanly framed
 * - Subtitles sit cleanly over the lower asphalt road without blocking faces or props
 */
export const MULTI3D_CAMERA_SEGMENTS: readonly CameraSegment3D[] = [
  {
    startSec: 0.0,
    endSec: 1.5,
    fromPos: [-1.15, 2.42, 9.95],
    toPos: [-0.75, 2.3, 9.5],
    fromLookAt: [0.02, 0.72, 0.12],
    toLookAt: [0.04, 0.72, 0.04],
    fromFov: 40,
    toFov: 40,
    label: "Wide 3-Char Establishing (Pak Kumis 'Stop!', Kiko recoil)",
  },
  {
    startSec: 1.5,
    endSec: 5.2,
    fromPos: [-0.75, 2.3, 9.5],
    toPos: [0.78, 2.24, 9.45],
    fromLookAt: [0.04, 0.72, 0.04],
    toLookAt: [0.06, 0.74, -0.06],
    fromFov: 40,
    toFov: 39.5,
    label: "3D Pan-Orbit Right (Pak Kumis interrogates over portal)",
  },
  {
    startSec: 5.2,
    endSec: 7.5,
    fromPos: [0.78, 2.24, 9.45],
    toPos: [-0.9, 2.18, 9.05],
    fromLookAt: [0.06, 0.74, -0.06],
    toLookAt: [-0.08, 0.76, 0.25],
    fromFov: 39.5,
    toFov: 39,
    label: "3D Orbit Left (Narator 'Kiko keringat dingin.', all REST)",
  },
  {
    startSec: 7.5,
    endSec: 9.8,
    fromPos: [-0.9, 2.18, 9.05],
    toPos: [-0.15, 2.1, 8.85],
    fromLookAt: [-0.08, 0.76, 0.25],
    toLookAt: [-0.04, 0.78, 0.2],
    fromFov: 39,
    toFov: 38.5,
    label: "3D Medium-Wide Two-Shot (Kiko authentic dialogue + reactions)",
  },
  {
    startSec: 9.8,
    endSec: 13.8,
    fromPos: [-0.15, 2.1, 8.85],
    toPos: [1.1, 2.54, 10.05],
    fromLookAt: [-0.04, 0.78, 0.2],
    toLookAt: [0.06, 0.7, -0.05],
    fromFov: 38.5,
    toFov: 40,
    label: "3D Swing Right & Crane Pull-Back (Head shake -> Pak Kumis lecture)",
  },
] as const;

export type ProjectedScreenPoint = {
  x: number;
  y: number;
  depth: number;
};

export type Hybrid3DMultiCharFrameState = {
  camera: Hybrid3DCameraState;
  portalRattleDeg: number;
  gallonTiltRad: number;
  gallonBounceY: number;
  kiko: {
    transform: Hybrid3DActorWorldTransform;
    pose: MultiCharFrameState["kiko"]["pose"];
    face: MultiCharFrameState["kiko"]["face"];
    isSpeaking: boolean;
  };
  pakKumis: {
    transform: Hybrid3DActorWorldTransform;
    pose: MultiCharFrameState["pakKumis"]["pose"];
    face: MultiCharFrameState["pakKumis"]["face"];
    isSpeaking: boolean;
    holdClipboard: boolean;
  };
  bara: {
    transform: Hybrid3DActorWorldTransform;
    pose: MultiCharFrameState["bara"]["pose"];
    face: MultiCharFrameState["bara"]["face"];
    isSpeaking: false;
    handsInPockets: boolean;
  };
};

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

/** Evaluates the deterministic 5-beat multi-character 3D camera at `(frame, fps)`. */
export function evaluateMultiChar3DCamera(
  frame: number,
  fps: number = 30
): Hybrid3DCameraState {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const safeFrame = Math.max(0, Number.isFinite(frame) ? frame : 0);
  const timeSec = safeFrame / safeFps;

  let seg = MULTI3D_CAMERA_SEGMENTS[MULTI3D_CAMERA_SEGMENTS.length - 1];
  for (let i = 0; i < MULTI3D_CAMERA_SEGMENTS.length; i += 1) {
    const candidate = MULTI3D_CAMERA_SEGMENTS[i];
    if (timeSec >= candidate.startSec && timeSec < candidate.endSec) {
      seg = candidate;
      break;
    }
    if (timeSec < candidate.startSec) {
      seg = MULTI3D_CAMERA_SEGMENTS[Math.max(0, i - 1)];
      break;
    }
  }

  const dur = Math.max(0.001, seg.endSec - seg.startSec);
  const t = easeInOutSine(clamp((timeSec - seg.startSec) / dur, 0, 1));

  // Subtle camera micro-jolt on Pak Kumis's initial "Stop!" (`0.10–0.65s`)
  const stopJolt =
    timeSec >= 0.09 && timeSec <= 0.65
      ? Math.sin((timeSec - 0.09) * 34.0) * (1 - (timeSec - 0.09) / 0.56) * 0.06
      : 0;

  return {
    position: [
      round4(lerp(seg.fromPos[0], seg.toPos[0], t) + stopJolt),
      round4(lerp(seg.fromPos[1], seg.toPos[1], t) + Math.abs(stopJolt) * 0.5),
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

/** Builds a grounded 3D billboard transform for any 512×768 Distriklol SVG character. */
export function buildGroundedActorTransform(params: {
  groundAnchor: Vec3;
  worldHeight: number;
  cameraPos: Vec3;
  squashX?: number;
  shadowRadiusX?: number;
  shadowRadiusZ?: number;
}): Hybrid3DActorWorldTransform {
  const planeHeight = params.worldHeight;
  const planeWidth = round4(
    (planeHeight * HYBRID3D_SVG_WIDTH) / HYBRID3D_SVG_HEIGHT
  );
  const planeCenterY = computeGroundedPlaneCenterY({
    groundY: params.groundAnchor[1],
    planeHeight,
    svgHeight: HYBRID3D_SVG_HEIGHT,
    shoeBottomSvgY: KIKO_SHOE_BOTTOM_SVG_Y,
  });
  const bottomPaddingWorld =
    planeHeight *
    ((HYBRID3D_SVG_HEIGHT - KIKO_SHOE_BOTTOM_SVG_Y) / HYBRID3D_SVG_HEIGHT);
  const shoeSoleWorldY = round4(
    planeCenterY - planeHeight * 0.5 + bottomPaddingWorld
  );
  const squashX = clamp(params.squashX ?? 1, 0.85, 1.15);

  return {
    groundAnchor: [
      params.groundAnchor[0],
      params.groundAnchor[1],
      params.groundAnchor[2],
    ],
    planeCenter: [params.groundAnchor[0], planeCenterY, params.groundAnchor[2]],
    planeWidth,
    planeHeight,
    shoeSoleWorldY,
    billboardYawRad: computeBillboardYawRad(
      params.cameraPos,
      params.groundAnchor
    ),
    shadowCenter: [
      params.groundAnchor[0],
      round4(params.groundAnchor[1] + HYBRID3D_SHADOW_Y),
      params.groundAnchor[2],
    ],
    shadowRadiusX: round4((params.shadowRadiusX ?? 0.52) * squashX),
    shadowRadiusZ: params.shadowRadiusZ ?? 0.27,
  };
}

/**
 * Pure pinhole 3D-to-2D screen `(x, y)` projection matching Three.js `PerspectiveCamera`
 * (`aspect = viewportWidth / viewportHeight`, right-handed `lookAt`).
 */
export function projectWorldPointToScreenXY(params: {
  worldPoint: Vec3;
  camera: Hybrid3DCameraState;
  viewportWidth?: number;
  viewportHeight?: number;
}): ProjectedScreenPoint {
  const vw = params.viewportWidth ?? 1080;
  const vh = params.viewportHeight ?? 1920;
  const aspect = vw / vh;
  const { position: c, lookAt: l, fov } = params.camera;
  const p = params.worldPoint;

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

  // Up vector u = cross(r, f)
  const ux = -rnz * fny;
  const uy = rnz * fnx - rnx * fnz;
  const uz = rnx * fny;

  const dx = p[0] - c[0];
  const dy = p[1] - c[1];
  const dz = p[2] - c[2];

  const camZ = dx * fnx + dy * fny + dz * fnz;
  const camX = dx * rnx + dz * rnz;
  const camY = dx * ux + dy * uy + dz * uz;
  if (camZ <= 1e-4) {
    return { x: vw * 0.5, y: vh, depth: 0 };
  }

  const halfH = Math.tan(((fov * Math.PI) / 180) * 0.5);
  const halfW = halfH * aspect;
  const ndcX = camX / (camZ * halfW);
  const ndcY = camY / (camZ * halfH);

  return {
    x: round4((ndcX + 1) * 0.5 * vw),
    y: round4((1 - ndcY) * 0.5 * vh),
    depth: round4(camZ),
  };
}

/**
 * Master deterministic evaluator for Increment 3.2 (`DistriklolHybrid3DMultiChar`).
 *
 * Reuses `evaluateMultiCharFrame()` for all character poses, expressions, blink/gaze,
 * and strict speaker gating so zero animation/gating logic is duplicated.
 */
export function evaluateHybrid3DMultiCharFrame(params: {
  frame: number;
  fps: number;
  relativeWords: readonly RenderWordTimestamp[];
  relativeSpeakerTimeline: readonly SpeakerSegment[];
}): Hybrid3DMultiCharFrameState {
  const safeFps = Number.isFinite(params.fps) && params.fps > 0 ? params.fps : 30;
  const safeFrame = Math.max(0, Number.isFinite(params.frame) ? params.frame : 0);
  const timeSec = safeFrame / safeFps;

  const camera = evaluateMultiChar3DCamera(safeFrame, safeFps);
  const anim = evaluateMultiCharFrame({
    frame: safeFrame,
    fps: safeFps,
    relativeWords: params.relativeWords,
    relativeSpeakerTimeline: params.relativeSpeakerTimeline,
  });

  // Bara strolls gently along the sidewalk from x=+0.32 -> -0.04 over first 2.4s
  const baraStrollT = easeOutCubic(clamp(timeSec / 2.4, 0, 1));
  const baraWorldX = round4(
    lerp(
      MULTI3D_STAGE_LANDMARKS.baraStart[0],
      MULTI3D_STAGE_LANDMARKS.baraSettle[0],
      baraStrollT
    )
  );
  const baraAnchor: Vec3 = [
    baraWorldX,
    SIDEWALK_SURFACE_Y,
    MULTI3D_STAGE_LANDMARKS.baraSettle[2],
  ];

  // Subtle recoil lean back on Kiko's world Z during initial "Stop!" & ending shock
  const kikoTransform = buildGroundedActorTransform({
    groundAnchor: MULTI3D_STAGE_LANDMARKS.kikoBase,
    worldHeight: MULTI3D_ACTOR_HEIGHTS.kiko,
    cameraPos: camera.position,
    squashX: anim.kiko.pose.squashX,
    shadowRadiusX: 0.52,
    shadowRadiusZ: 0.27,
  });

  const pakKumisTransform = buildGroundedActorTransform({
    groundAnchor: MULTI3D_STAGE_LANDMARKS.pakKumisBase,
    worldHeight: MULTI3D_ACTOR_HEIGHTS.pakKumis,
    cameraPos: camera.position,
    squashX: anim.pakKumis.pose.squashX,
    shadowRadiusX: 0.56,
    shadowRadiusZ: 0.28,
  });

  const baraTransform = buildGroundedActorTransform({
    groundAnchor: baraAnchor,
    worldHeight: MULTI3D_ACTOR_HEIGHTS.bara,
    cameraPos: camera.position,
    squashX: anim.bara.pose.squashX,
    shadowRadiusX: 0.5,
    shadowRadiusZ: 0.26,
  });

  // Reactive 3D gallon wobble on "Stop!" & gentle hop when Kiko says "galon"
  const gallonTiltRad = round4((anim.gallon.tiltDeg * Math.PI) / 180);
  const gallonBounceY = round4(-anim.gallon.bounceY * 0.006);

  return {
    camera,
    portalRattleDeg: anim.camera.portalRattleDeg,
    gallonTiltRad,
    gallonBounceY,
    kiko: {
      transform: kikoTransform,
      pose: anim.kiko.pose,
      face: anim.kiko.face,
      isSpeaking: anim.kiko.isSpeaking,
    },
    pakKumis: {
      transform: pakKumisTransform,
      pose: anim.pakKumis.pose,
      face: anim.pakKumis.face,
      isSpeaking: anim.pakKumis.isSpeaking,
      holdClipboard: anim.pakKumis.holdClipboard,
    },
    bara: {
      transform: baraTransform,
      pose: anim.bara.pose,
      face: anim.bara.face,
      isSpeaking: false,
      handsInPockets: anim.bara.handsInPockets,
    },
  };
}

/** Exposes 3D distance helper for occlusion & depth assertions in tests. */
export function computeMultiCharDepthOrder(state: Hybrid3DMultiCharFrameState): {
  dKiko: number;
  dBarrier: number;
  dPakKumis: number;
  dBara: number;
  dGuardPost: number;
} {
  const c = state.camera.position;
  return {
    dKiko: distance3D(c, state.kiko.transform.groundAnchor),
    dBarrier: distance3D(c, MULTI3D_STAGE_LANDMARKS.boomBarrierArm),
    dPakKumis: distance3D(c, state.pakKumis.transform.groundAnchor),
    dBara: distance3D(c, state.bara.transform.groundAnchor),
    dGuardPost: distance3D(c, MULTI3D_STAGE_LANDMARKS.guardPostCenter),
  };
}
