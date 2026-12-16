import assert from "node:assert/strict";
import test from "node:test";
import { PROTOTYPE_SUBTITLE_LAYOUT } from "../src/distriklol/prototype/KikoPrototypeComposition";
import {
  HYBRID3D_GROUND_Y,
  HYBRID3D_PROOF_LANDMARKS,
  HYBRID3D_SHADOW_Y,
  KIKO_WORLD_HEIGHT,
  KIKO_WORLD_WIDTH,
  computeBillboardYawRad,
  computeGroundedPlaneCenterY,
  distance3D,
  evaluateHybrid3DProofCamera,
  evaluateKikoWorldTransform,
  projectWorldPointToScreenY,
} from "../src/distriklol/prototype/hybrid3d/hybrid3dMath";
import {
  EP9002_INC12_AUDIO_START_SEC,
  EP9002_INC12_WINDOW_DURATION_SEC,
  EP9002_INC1_SPEAKER_TIMELINE,
  offsetSpeakerTimelineToWindow,
} from "../src/distriklol/prototype/visemeMapper";

test("hybrid3d foot grounding and shadow co-location: Kiko sneaker soles rest flush on y=0", () => {
  const cam = evaluateHybrid3DProofCamera(0, 30);
  const kiko = evaluateKikoWorldTransform({ cameraPos: cam.position });

  // Sneaker soles sit flush on ground y = 0.000 (zero floating, zero sinking)
  assert.ok(Math.abs(kiko.shoeSoleWorldY - HYBRID3D_GROUND_Y) < 1e-3);
  assert.equal(kiko.planeHeight, KIKO_WORLD_HEIGHT);
  assert.equal(kiko.planeWidth, KIKO_WORLD_WIDTH);

  // Contact shadow disc sits directly beneath Kiko's shoes at y = 0.015
  assert.equal(kiko.shadowCenter[0], kiko.groundAnchor[0]);
  assert.equal(kiko.shadowCenter[2], kiko.groundAnchor[2]);
  assert.equal(kiko.shadowCenter[1], HYBRID3D_SHADOW_Y);

  // Helper consistency
  assert.equal(
    kiko.planeCenter[1],
    computeGroundedPlaneCenterY({ planeHeight: KIKO_WORLD_HEIGHT })
  );
});

test("hybrid3d billboard yaw faces camera across left, center, and right 3D orbit angles", () => {
  const yawLeft = computeBillboardYawRad([-2.5, 2.0, 6.0], [0, 0, 0]);
  const yawFront = computeBillboardYawRad([0, 2.0, 6.0], [0, 0, 0]);
  const yawRight = computeBillboardYawRad([2.5, 2.0, 6.0], [0, 0, 0]);

  assert.ok(yawLeft < -0.35, `Expected negative yaw when camera is left, got ${yawLeft}`);
  assert.equal(yawFront, 0);
  assert.ok(yawRight > 0.35, `Expected positive yaw when camera is right, got ${yawRight}`);
});

test("hybrid3d occlusion & depth ordering across all 411 frames: foreground occluders < Kiko < Pos Satpam", () => {
  let minCamX = Infinity;
  let maxCamX = -Infinity;
  let minCamZ = Infinity;
  let maxCamZ = -Infinity;

  for (let f = 0; f < 411; f += 1) {
    const cam = evaluateHybrid3DProofCamera(f, 30);
    const kiko = evaluateKikoWorldTransform({ cameraPos: cam.position });

    minCamX = Math.min(minCamX, cam.position[0]);
    maxCamX = Math.max(maxCamX, cam.position[0]);
    minCamZ = Math.min(minCamZ, cam.position[2]);
    maxCamZ = Math.max(maxCamZ, cam.position[2]);

    const dBarrier = distance3D(cam.position, HYBRID3D_PROOF_LANDMARKS.boomBarrierArm);
    const dKiko = distance3D(cam.position, kiko.groundAnchor);
    const dGuardPost = distance3D(cam.position, HYBRID3D_PROOF_LANDMARKS.guardPostCenter);

    // Real 3D occlusion proof: foreground 3D boom barrier is ALWAYS closer to camera than Kiko,
    // and Kiko is ALWAYS closer to camera than the background 3D Pos Satpam building.
    assert.ok(
      dBarrier < dKiko,
      `Frame ${f}: expected barrier (${dBarrier}) closer than Kiko (${dKiko})`
    );
    assert.ok(
      dKiko < dGuardPost,
      `Frame ${f}: expected Kiko (${dKiko}) closer than Pos Satpam (${dGuardPost})`
    );
    assert.ok(Number.isFinite(kiko.billboardYawRad));
  }

  // Camera performs true 3D multi-angle orbit & push-in (sweeps left<->right and near<->far)
  assert.ok(minCamX < -2.0 && maxCamX > 2.0, `Expected wide X orbit, got [${minCamX}, ${maxCamX}]`);
  assert.ok(maxCamZ - minCamZ > 2.0, `Expected real Z dolly depth, got [${minCamZ}, ${maxCamZ}]`);
});

test("hybrid3d proof preserves deterministic camera, single audio offset, speaker timeline, and X=540 subtitles", () => {
  const c1 = evaluateHybrid3DProofCamera(240, 30);
  const c2 = evaluateHybrid3DProofCamera(240, 30);
  assert.deepEqual(c1, c2);

  const relTimeline = offsetSpeakerTimelineToWindow(
    EP9002_INC1_SPEAKER_TIMELINE,
    EP9002_INC12_AUDIO_START_SEC,
    EP9002_INC12_WINDOW_DURATION_SEC
  );
  const kikoSeg = relTimeline.find((s) => s.actorId === "kiko");
  assert.ok(kikoSeg);
  assert.equal(kikoSeg.startSec, 7.5107);
  assert.equal(kikoSeg.endSec, 9.4782);
  assert.equal(PROTOTYPE_SUBTITLE_LAYOUT.centerXPx, 540);
});

test("hybrid3d refined camera framing keeps Kiko head inside frame and shoes/portal strictly above subtitle zone across all 411 frames", () => {
  // Subtitle container sits at bottom: 450px (minHeight ~108px -> top edge around Y = 1362px)
  const subtitleTopGuardY = 1920 - PROTOTYPE_SUBTITLE_LAYOUT.bottomPx - 110; // 1360px
  let maxShoeScreenY = -Infinity;
  let minHeadScreenY = Infinity;

  for (let f = 0; f < 411; f += 1) {
    const cam = evaluateHybrid3DProofCamera(f, 30);
    const shoeY = projectWorldPointToScreenY({
      worldPoint: HYBRID3D_PROOF_LANDMARKS.kikoGround,
      camera: cam,
      viewportHeight: 1920,
    });
    const headTopY = projectWorldPointToScreenY({
      worldPoint: [0, 2.45, 0],
      camera: cam,
      viewportHeight: 1920,
    });
    const barrierY = projectWorldPointToScreenY({
      worldPoint: HYBRID3D_PROOF_LANDMARKS.boomBarrierArm,
      camera: cam,
      viewportHeight: 1920,
    });

    maxShoeScreenY = Math.max(maxShoeScreenY, shoeY);
    minHeadScreenY = Math.min(minHeadScreenY, headTopY);

    assert.ok(
      headTopY > 180,
      `Frame ${f}: Kiko head too close to top edge (headTopY=${headTopY})`
    );
    assert.ok(
      shoeY < subtitleTopGuardY,
      `Frame ${f}: Kiko shoes (Y=${shoeY}) encroach into subtitle zone (top=${subtitleTopGuardY})`
    );
    assert.ok(
      barrierY < subtitleTopGuardY,
      `Frame ${f}: Boom barrier (Y=${barrierY}) encroaches into subtitle zone (top=${subtitleTopGuardY})`
    );
  }

  assert.ok(minHeadScreenY > 180 && maxShoeScreenY < subtitleTopGuardY);
});
