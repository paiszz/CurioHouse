/**
 * Type contracts for the Distriklol Cinematic 3D Comedy Camera System (Phase 3.9 Step 1).
 *
 * Aligned with `docs/BLUEPRINT.md` (Section 10.4).
 * Pure TypeScript definitions — does NOT alter `video/src/contracts.ts` or `schemaVersion: 1`.
 */

import type { EasingName } from "../../shared/easing";

export type DistriklolCameraPreset =
  | "static"
  | "wide_shot"
  | "medium_shot"
  | "close_up"
  | "slow_zoom_in"
  | "slow_zoom_out"
  | "pan_left"
  | "pan_right"
  | "snap_zoom_in"
  | "reaction_shake"
  | "off_center_left"
  | "off_center_right";

export type DistriklolShotType = "wide" | "medium" | "close_up" | "reaction";

export type DistriklolCameraTarget =
  | "character_center"
  | "character_face"
  | "environment_wide"
  | "left_third"
  | "right_third";

export type DistriklolCharacterFraming = "center" | "left" | "right";

export type DistriklolCameraTransition = "hard_cut" | "punch_cut";

export type DistriklolCameraEasing = EasingName;

export type DistriklolCameraSubBeat = {
  atProgress: number;
  preset: DistriklolCameraPreset;
  durationSec?: number;
};

export type DistriklolCameraPlan = {
  shotType?: DistriklolShotType;
  preset?: DistriklolCameraPreset;
  target?: DistriklolCameraTarget;
  movementDurationSec?: number;
  easing?: DistriklolCameraEasing;
  holdRatio?: number;
  characterFraming?: DistriklolCharacterFraming;
  transition?: DistriklolCameraTransition;
  subBeats?: readonly DistriklolCameraSubBeat[];
};

export type DistriklolCameraInput = {
  frame: number;
  fps: number;
  sceneDurationSec: number;
  sceneStartSec?: number;
  /** Optional pre-computed progress in `[0, 1]`; overrides frame-derived progress if finite. */
  sceneProgress?: number;
  legacyCamera?: string | null;
  cameraPlan?: DistriklolCameraPlan | null;
};

export type DistriklolRig3DState = {
  position: [number, number, number];
  lookAt: [number, number, number];
  fov: number;
};

export type DistriklolPuppet25DState = {
  scale: number;
  translateXPx: number;
  translateYPx: number;
  rotateDeg: number;
  cssTransform: string;
};

export type DistriklolCameraState = {
  activePreset: DistriklolCameraPreset;
  usedFallback: boolean;
  isHolding: boolean;
  activeSubBeatIndex: number;
  rawProgress: number;
  easedProgress: number;
  rig3D: DistriklolRig3DState;
  puppet25D: DistriklolPuppet25DState;
};
