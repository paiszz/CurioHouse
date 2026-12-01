/**
 * Comprehensive unit tests for Phase 3.9 Step 1 — Shared Easing & Distriklol Deterministic Camera Evaluator.
 *
 * Uses Node.js built-in `node:test` + `node:assert/strict` (zero new dependencies).
 * Tests mathematical values, determinism, all 12 presets, easing, camera hold, sub-beats,
 * legacy fallback, boundary/invalid inputs, clamping envelopes, single-source rig3D/puppet25D
 * projection, and confirms LunaVault viewModel remains untouched.
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  applyEasing,
  clamp,
  clamp01,
  easeInOutSine,
  easeOutCubic,
  lerp,
  linear,
  snapOut,
} from "../src/shared/easing";
import {
  CAMERA_FOV_MAX,
  CAMERA_FOV_MIN,
  CAMERA_Z_MAX,
  CAMERA_Z_MIN,
  DISTRIKLOL_CAMERA_PRESETS,
  PUPPET_MAX_ROTATE_DEG,
  PUPPET_MAX_TRANSLATE_X_PX,
  PUPPET_MAX_TRANSLATE_Y_PX,
  PUPPET_SCALE_MAX,
  PUPPET_SCALE_MIN,
  evaluateDistriklolCamera,
  resolveDistriklolPreset,
} from "../src/distriklol/camera/evaluator";
import type {
  DistriklolCameraInput,
  DistriklolCameraPreset,
  DistriklolCameraState,
} from "../src/distriklol/camera/types";
import { BASE_CAMERA_POSITION } from "../src/distriklol/scene/sceneConfig";
import { DEFAULT_SMOKE_RENDER_PROPS } from "../src/contracts";
import { buildLunaVaultFrameViewModel } from "../src/lunavault/viewModel";

function assertAllFiniteAndWithinClamps(state: DistriklolCameraState): void {
  const nums: number[] = [
    state.rawProgress,
    state.easedProgress,
    ...state.rig3D.position,
    ...state.rig3D.lookAt,
    state.rig3D.fov,
    state.puppet25D.scale,
    state.puppet25D.translateXPx,
    state.puppet25D.translateYPx,
    state.puppet25D.rotateDeg,
  ];
  for (const n of nums) {
    assert.equal(Number.isFinite(n), true, `Expected finite number, got ${n}`);
    assert.equal(Number.isNaN(n), false, `Unexpected NaN in camera state`);
  }

  assert.ok(
    state.rig3D.position[2] >= CAMERA_Z_MIN && state.rig3D.position[2] <= CAMERA_Z_MAX,
    `camera Z ${state.rig3D.position[2]} out of [${CAMERA_Z_MIN}, ${CAMERA_Z_MAX}]`
  );
  assert.ok(
    state.rig3D.fov >= CAMERA_FOV_MIN && state.rig3D.fov <= CAMERA_FOV_MAX,
    `camera FOV ${state.rig3D.fov} out of [${CAMERA_FOV_MIN}, ${CAMERA_FOV_MAX}]`
  );
  assert.ok(
    state.puppet25D.scale >= PUPPET_SCALE_MIN &&
      state.puppet25D.scale <= PUPPET_SCALE_MAX,
    `puppet scale ${state.puppet25D.scale} out of [${PUPPET_SCALE_MIN}, ${PUPPET_SCALE_MAX}]`
  );
  assert.ok(
    Math.abs(state.puppet25D.translateXPx) <= PUPPET_MAX_TRANSLATE_X_PX,
    `puppet translateXPx ${state.puppet25D.translateXPx} exceeds ±${PUPPET_MAX_TRANSLATE_X_PX}`
  );
  assert.ok(
    Math.abs(state.puppet25D.translateYPx) <= PUPPET_MAX_TRANSLATE_Y_PX,
    `puppet translateYPx ${state.puppet25D.translateYPx} exceeds ±${PUPPET_MAX_TRANSLATE_Y_PX}`
  );
  assert.ok(
    Math.abs(state.puppet25D.rotateDeg) <= PUPPET_MAX_ROTATE_DEG,
    `puppet rotateDeg ${state.puppet25D.rotateDeg} exceeds ±${PUPPET_MAX_ROTATE_DEG}`
  );
}

test("1. Shared easing utilities: pure math, monotonicity, and invalid input safety", () => {
  assert.equal(clamp(5, 0, 10), 5);
  assert.equal(clamp(-3, 0, 10), 0);
  assert.equal(clamp(99, 0, 10), 10);
  assert.equal(clamp(5, 10, 0), 5); // inverted min/max handled safely
  assert.equal(clamp(Number.NaN, 2, 8), 2);
  assert.equal(clamp01(Number.POSITIVE_INFINITY), 0);

  assert.equal(lerp(10, 20, 0.25), 12.5);
  assert.equal(lerp(10, 20, -1), 10);
  assert.equal(lerp(10, 20, 2), 20);

  // Endpoints & relative acceleration curves at t=0.5
  assert.equal(linear(0), 0);
  assert.equal(linear(0.5), 0.5);
  assert.equal(linear(1), 1);

  assert.equal(easeOutCubic(0), 0);
  assert.equal(easeOutCubic(0.5), 0.875);
  assert.equal(easeOutCubic(1), 1);

  assert.equal(easeInOutSine(0), 0);
  assert.equal(easeInOutSine(0.5), 0.5);
  assert.equal(easeInOutSine(1), 1);

  assert.equal(snapOut(0), 0);
  assert.equal(snapOut(0.5), 0.9688);
  assert.equal(snapOut(1), 1);

  // snapOut reaches target faster than easeOutCubic and linear at t=0.25
  assert.ok(snapOut(0.25) > easeOutCubic(0.25));
  assert.ok(easeOutCubic(0.25) > linear(0.25));

  // Unknown easing falls back to linear
  assert.equal(applyEasing("unknown_curve", 0.4), 0.4);
  assert.equal(applyEasing("snap_out", Number.NaN), 0);
});

test("2. Determinism: identical inputs always produce deeply identical outputs", () => {
  const input: DistriklolCameraInput = {
    frame: 27,
    fps: 30,
    sceneStartSec: 0.5,
    sceneDurationSec: 2.0,
    cameraPlan: {
      preset: "reaction_shake",
      holdRatio: 0.4,
      characterFraming: "left",
    },
  };
  const a = evaluateDistriklolCamera(input);
  const b = evaluateDistriklolCamera(input);
  assert.deepEqual(a, b);
  assertAllFiniteAndWithinClamps(a);
});

test("3. All 8 legacy presets + 4 new presets evaluate cleanly with expected directional motion", () => {
  const legacyPresets: DistriklolCameraPreset[] = [
    "static",
    "wide_shot",
    "medium_shot",
    "close_up",
    "slow_zoom_in",
    "slow_zoom_out",
    "pan_left",
    "pan_right",
  ];
  const newPresets: DistriklolCameraPreset[] = [
    "snap_zoom_in",
    "reaction_shake",
    "off_center_left",
    "off_center_right",
  ];
  assert.equal(DISTRIKLOL_CAMERA_PRESETS.length, 12);

  for (const preset of [...legacyPresets, ...newPresets]) {
    const start = evaluateDistriklolCamera({
      frame: 0,
      fps: 30,
      sceneDurationSec: 2.0,
      cameraPlan: { preset },
    });
    const mid = evaluateDistriklolCamera({
      frame: 15,
      fps: 30,
      sceneDurationSec: 2.0,
      cameraPlan: { preset },
    });
    const end = evaluateDistriklolCamera({
      frame: 60,
      fps: 30,
      sceneDurationSec: 2.0,
      cameraPlan: { preset },
    });

    assert.equal(start.activePreset, preset);
    assert.equal(start.usedFallback, false);
    assertAllFiniteAndWithinClamps(start);
    assertAllFiniteAndWithinClamps(mid);
    assertAllFiniteAndWithinClamps(end);
  }

  // Directional checks on key presets
  const wide = evaluateDistriklolCamera({
    frame: 0,
    fps: 30,
    sceneDurationSec: 2.0,
    cameraPlan: { preset: "wide_shot" },
  });
  assert.ok(wide.puppet25D.scale < 1.0);
  assert.ok(wide.rig3D.position[2] > BASE_CAMERA_POSITION[2]);

  const closeUp = evaluateDistriklolCamera({
    frame: 60,
    fps: 30,
    sceneDurationSec: 2.0,
    cameraPlan: { preset: "close_up" },
  });
  assert.ok(closeUp.puppet25D.scale > 1.15);
  assert.ok(closeUp.rig3D.position[2] < BASE_CAMERA_POSITION[2]);

  const panLeftStart = evaluateDistriklolCamera({
    frame: 0,
    fps: 30,
    sceneDurationSec: 2.0,
    cameraPlan: { preset: "pan_left" },
  });
  const panLeftEnd = evaluateDistriklolCamera({
    frame: 60,
    fps: 30,
    sceneDurationSec: 2.0,
    cameraPlan: { preset: "pan_left" },
  });
  assert.ok(panLeftStart.puppet25D.translateXPx > 0);
  assert.ok(panLeftEnd.puppet25D.translateXPx < 0);

  const offLeft = evaluateDistriklolCamera({
    frame: 60,
    fps: 30,
    sceneDurationSec: 2.0,
    cameraPlan: { preset: "off_center_left" },
  });
  const offRight = evaluateDistriklolCamera({
    frame: 60,
    fps: 30,
    sceneDurationSec: 2.0,
    cameraPlan: { preset: "off_center_right" },
  });
  assert.ok(offLeft.puppet25D.translateXPx < -90);
  assert.ok(offRight.puppet25D.translateXPx > 90);

  // reaction_shake oscillates mid-motion and settles cleanly to 0 rotation at hold/end
  const shakeMid = evaluateDistriklolCamera({
    frame: 4,
    fps: 30,
    sceneDurationSec: 2.0,
    cameraPlan: { preset: "reaction_shake", holdRatio: 0.5 },
  });
  const shakeEnd = evaluateDistriklolCamera({
    frame: 60,
    fps: 30,
    sceneDurationSec: 2.0,
    cameraPlan: { preset: "reaction_shake", holdRatio: 0.5 },
  });
  assert.notEqual(shakeMid.puppet25D.rotateDeg, 0);
  assert.equal(shakeEnd.puppet25D.rotateDeg, 0);
  assert.equal(shakeEnd.isHolding, true);
});

test("4. Camera hold: movement completes before hold window and stays constant during hold", () => {
  // 2.0s scene with movementDurationSec = 0.5s -> moves over progress 0..0.25, holds 0.25..1.0
  const moving = evaluateDistriklolCamera({
    frame: 6, // 0.2s -> rawProgress 0.1
    fps: 30,
    sceneDurationSec: 2.0,
    cameraPlan: {
      preset: "snap_zoom_in",
      movementDurationSec: 0.5,
      easing: "snap_out",
    },
  });
  const holdStart = evaluateDistriklolCamera({
    frame: 18, // 0.6s -> rawProgress 0.3 (inside hold)
    fps: 30,
    sceneDurationSec: 2.0,
    cameraPlan: {
      preset: "snap_zoom_in",
      movementDurationSec: 0.5,
      easing: "snap_out",
    },
  });
  const holdEnd = evaluateDistriklolCamera({
    frame: 60, // 2.0s -> rawProgress 1.0 (end of hold)
    fps: 30,
    sceneDurationSec: 2.0,
    cameraPlan: {
      preset: "snap_zoom_in",
      movementDurationSec: 0.5,
      easing: "snap_out",
    },
  });

  assert.equal(moving.isHolding, false);
  assert.ok(moving.puppet25D.scale < holdStart.puppet25D.scale);
  assert.equal(holdStart.isHolding, true);
  assert.equal(holdEnd.isHolding, true);
  assert.deepEqual(holdStart.rig3D, holdEnd.rig3D);
  assert.deepEqual(holdStart.puppet25D, holdEnd.puppet25D);
});

test("5. Sub-beat transitions: deterministically switch preset mid-scene and settle", () => {
  const plan = {
    preset: "medium_shot" as const,
    holdRatio: 0.5,
    subBeats: [
      { atProgress: 0.5, preset: "snap_zoom_in" as const, durationSec: 0.4 },
    ],
  };

  const beforeBeat = evaluateDistriklolCamera({
    frame: 24, // 0.8s / 2.0s = 0.40
    fps: 30,
    sceneDurationSec: 2.0,
    cameraPlan: plan,
  });
  const duringBeat = evaluateDistriklolCamera({
    frame: 33, // 1.1s / 2.0s = 0.55
    fps: 30,
    sceneDurationSec: 2.0,
    cameraPlan: plan,
  });
  const afterBeat = evaluateDistriklolCamera({
    frame: 54, // 1.8s / 2.0s = 0.90
    fps: 30,
    sceneDurationSec: 2.0,
    cameraPlan: plan,
  });

  assert.equal(beforeBeat.activePreset, "medium_shot");
  assert.equal(beforeBeat.activeSubBeatIndex, -1);

  assert.equal(duringBeat.activePreset, "snap_zoom_in");
  assert.equal(duringBeat.activeSubBeatIndex, 0);
  assert.ok(duringBeat.puppet25D.scale > beforeBeat.puppet25D.scale);

  assert.equal(afterBeat.activePreset, "snap_zoom_in");
  assert.equal(afterBeat.isHolding, true);
  assert.ok(afterBeat.puppet25D.scale >= duringBeat.puppet25D.scale);
  assertAllFiniteAndWithinClamps(beforeBeat);
  assertAllFiniteAndWithinClamps(duringBeat);
  assertAllFiniteAndWithinClamps(afterBeat);
});

test("6. Legacy camera string fallback works without cameraPlan", () => {
  assert.deepEqual(resolveDistriklolPreset(undefined, "Close-Up"), {
    preset: "close_up",
    usedFallback: false,
  });
  assert.deepEqual(resolveDistriklolPreset(null, "Medium Shot"), {
    preset: "medium_shot",
    usedFallback: false,
  });
  assert.deepEqual(resolveDistriklolPreset(null, "Slow Zoom-In"), {
    preset: "slow_zoom_in",
    usedFallback: false,
  });
  assert.deepEqual(resolveDistriklolPreset(null, "Snap Zoom"), {
    preset: "snap_zoom_in",
    usedFallback: false,
  });
  assert.deepEqual(resolveDistriklolPreset(null, "??? unknown ???"), {
    preset: "static",
    usedFallback: true,
  });

  const legacyState = evaluateDistriklolCamera({
    frame: 30,
    fps: 30,
    sceneDurationSec: 2.0,
    legacyCamera: "Close-Up",
  });
  assert.equal(legacyState.activePreset, "close_up");
  assert.equal(legacyState.usedFallback, false);
  assert.ok(legacyState.puppet25D.scale > 1.1);
  assertAllFiniteAndWithinClamps(legacyState);
});

test("7. Boundary, zero duration, invalid FPS, and out-of-range inputs produce zero NaN/Infinity", () => {
  const edgeCases: Array<DistriklolCameraInput | null | undefined> = [
    null,
    undefined,
    { frame: 0, fps: 30, sceneDurationSec: 0, legacyCamera: "Close-Up" },
    { frame: 10, fps: 0, sceneDurationSec: 2.0, legacyCamera: "Pan Left" },
    { frame: -50, fps: -30, sceneDurationSec: -5, legacyCamera: "Wide Shot" },
    {
      frame: Number.NaN,
      fps: Number.POSITIVE_INFINITY,
      sceneDurationSec: Number.NaN,
      sceneProgress: Number.POSITIVE_INFINITY,
      cameraPlan: {
        preset: "off_center_right",
        characterFraming: "right",
        target: "right_third",
        holdRatio: 999,
        movementDurationSec: -100,
        subBeats: [
          { atProgress: Number.NaN, preset: "snap_zoom_in" },
          { atProgress: 5, preset: "reaction_shake", durationSec: 0 },
        ],
      },
    },
    {
      frame: 999999,
      fps: 30,
      sceneDurationSec: 2.0,
      sceneProgress: 10,
      cameraPlan: {
        preset: "snap_zoom_in",
        characterFraming: "left",
        target: "character_face",
      },
    },
  ];

  for (const input of edgeCases) {
    const state = evaluateDistriklolCamera(input);
    assertAllFiniteAndWithinClamps(state);
    assert.ok(state.rawProgress >= 0 && state.rawProgress <= 1);
    assert.ok(state.easedProgress >= 0 && state.easedProgress <= 1);
  }
});

test("8. Single-source projection: rig3D and puppet25D move coherently from the same evaluation", () => {
  const wide = evaluateDistriklolCamera({
    frame: 0,
    fps: 30,
    sceneDurationSec: 2.0,
    cameraPlan: { preset: "wide_shot" },
  });
  const snap = evaluateDistriklolCamera({
    frame: 60,
    fps: 30,
    sceneDurationSec: 2.0,
    cameraPlan: { preset: "snap_zoom_in" },
  });
  // Higher puppet scale MUST correspond to closer 3D camera Z
  assert.ok(snap.puppet25D.scale > wide.puppet25D.scale);
  assert.ok(snap.rig3D.position[2] < wide.rig3D.position[2]);

  // Left vs right off-center framing moves both puppet25D.translateXPx and rig3D.position[0] coherently
  const left = evaluateDistriklolCamera({
    frame: 60,
    fps: 30,
    sceneDurationSec: 2.0,
    cameraPlan: { preset: "off_center_left" },
  });
  const right = evaluateDistriklolCamera({
    frame: 60,
    fps: 30,
    sceneDurationSec: 2.0,
    cameraPlan: { preset: "off_center_right" },
  });
  assert.ok(left.puppet25D.translateXPx < right.puppet25D.translateXPx);
  assert.ok(left.rig3D.position[0] > right.rig3D.position[0]);
});

test("9. LunaVault isolation: LunaVault viewModel behavior is completely unaffected", () => {
  const vm = buildLunaVaultFrameViewModel(DEFAULT_SMOKE_RENDER_PROPS, 15, 30);
  assert.equal(vm.fps, 30);
  assert.equal(vm.cameraTransform.preset, "static");
  assert.equal(vm.cameraTransform.scale, 1);

  // Even if a timeline scene carries cameraPlan, LunaVault ignores it and preserves legacy camera
  const withPlan = {
    ...DEFAULT_SMOKE_RENDER_PROPS,
    episode: { ...DEFAULT_SMOKE_RENDER_PROPS.episode, channelSlug: "lunavault" as const },
    timeline: [
      {
        sceneIndex: 0,
        startSec: 0,
        endSec: 3,
        durationSec: 3,
        originalDurationSec: 3,
        timeRange: "00:00-00:03",
        location: "Ruang Arsip",
        character: "Sang Arsiparis",
        expressionOrPose: "memegang_map_arsip",
        camera: "Slow Zoom-In",
        highlightText: "ARSIP",
        cameraPlan: { preset: "snap_zoom_in" as const, easing: "snap_out" as const },
      },
    ],
  };
  const withoutPlan = {
    ...withPlan,
    timeline: [{ ...withPlan.timeline[0], cameraPlan: undefined }],
  };
  const vmWith = buildLunaVaultFrameViewModel(withPlan, 30, 30);
  const vmWithout = buildLunaVaultFrameViewModel(withoutPlan, 30, 30);
  assert.deepEqual(vmWith.cameraTransform, vmWithout.cameraTransform);
  assert.equal(vmWith.cameraTransform.preset, "slow_zoom_in");
});

test("10. Phase 3.9 Step 4A defensive guards: array cameraPlan, unknown preset, and unknown easing fallback", () => {
  // 1. Array cameraPlan is treated as invalid and falls back to legacyCamera
  const arrayPlan = [] as unknown as DistriklolCameraInput["cameraPlan"];
  assert.deepEqual(resolveDistriklolPreset(arrayPlan, "Close-Up"), {
    preset: "close_up",
    usedFallback: false,
  });
  const arrayState = evaluateDistriklolCamera({
    frame: 30,
    fps: 30,
    sceneDurationSec: 2.0,
    legacyCamera: "Close-Up",
    cameraPlan: arrayPlan,
  });
  assert.equal(arrayState.activePreset, "close_up");
  assert.equal(arrayState.usedFallback, false);
  assertAllFiniteAndWithinClamps(arrayState);

  // 2. Unknown preset in cameraPlan falls back cleanly (to legacyCamera, or static if legacy also unknown)
  const unknownPresetWithLegacy = evaluateDistriklolCamera({
    frame: 30,
    fps: 30,
    sceneDurationSec: 2.0,
    legacyCamera: "Wide Shot",
    cameraPlan: { preset: "orbit_360" as unknown as "static" },
  });
  assert.equal(unknownPresetWithLegacy.activePreset, "wide_shot");
  assert.equal(unknownPresetWithLegacy.usedFallback, false);
  assertAllFiniteAndWithinClamps(unknownPresetWithLegacy);

  const unknownPresetNoLegacy = evaluateDistriklolCamera({
    frame: 30,
    fps: 30,
    sceneDurationSec: 2.0,
    legacyCamera: "??? unknown ???",
    cameraPlan: { preset: "orbit_360" as unknown as "static" },
  });
  assert.equal(unknownPresetNoLegacy.activePreset, "static");
  assert.equal(unknownPresetNoLegacy.usedFallback, true);
  assertAllFiniteAndWithinClamps(unknownPresetNoLegacy);

  // 3. Unknown easing falls back to baseProfile.defaultEasing (NOT linear)
  // For snap_zoom_in, defaultEasing is "snap_out", which at motionT=0.25 differs sharply from "linear"
  const snapDefault = evaluateDistriklolCamera({
    frame: 4, // ~0.133s out of 0.56s move window (rawProgress ~0.0667 / moveRatio 0.28)
    fps: 30,
    sceneDurationSec: 2.0,
    cameraPlan: { preset: "snap_zoom_in" },
  });
  const snapUnknownEasing = evaluateDistriklolCamera({
    frame: 4,
    fps: 30,
    sceneDurationSec: 2.0,
    cameraPlan: {
      preset: "snap_zoom_in",
      easing: "bounce_extreme" as unknown as "linear",
    },
  });
  const snapLinear = evaluateDistriklolCamera({
    frame: 4,
    fps: 30,
    sceneDurationSec: 2.0,
    cameraPlan: { preset: "snap_zoom_in", easing: "linear" },
  });

  assert.deepEqual(snapUnknownEasing, snapDefault);
  assert.notEqual(snapUnknownEasing.easedProgress, snapLinear.easedProgress);
  assertAllFiniteAndWithinClamps(snapUnknownEasing);
});
