import assert from "node:assert/strict";
import test from "node:test";
import type { RenderProps } from "../src/contracts";
import { DISTRIKLOL_CAMERA_PRESETS } from "../src/distriklol/camera/evaluator";
import type { DistriklolCameraPlan, DistriklolCameraPreset } from "../src/distriklol/camera/types";
import { buildHybrid25DFrameState } from "../src/distriklol/hybrid25d/adapter";
import {
  HYBRID25D_CAMERA_FOV_MAX,
  HYBRID25D_CAMERA_FOV_MIN,
  HYBRID25D_CAMERA_Y_MAX,
  HYBRID25D_CAMERA_Y_MIN,
  HYBRID25D_CAMERA_Z_MAX,
  HYBRID25D_CAMERA_Z_MIN,
  HYBRID25D_LOOKAT_Y_MAX,
  HYBRID25D_LOOKAT_Y_MIN,
  mapProductionCameraToHybrid3D,
  type Hybrid25DActorCameraAnchor,
} from "../src/distriklol/hybrid25d/cameraMapping";
import type { DistriklolEnvironmentId } from "../src/distriklol/locationMatcher";
import { PROTOTYPE_SUBTITLE_LAYOUT } from "../src/distriklol/prototype/KikoPrototypeComposition";
import { projectWorldPointToScreenXY } from "../src/distriklol/prototype/hybrid3d/multiChar3dMath";

const ALL_ENVIRONMENTS: readonly DistriklolEnvironmentId[] = [
  "guard_post",
  "house_yard",
  "living_room",
  "shop_warung",
  "sidewalk_street",
] as const;

const ONE_CHAR_ANCHORS: readonly Hybrid25DActorCameraAnchor[] = [
  { actorId: "kiko", visible: true, groundPos: [-0.88, 0, 1.35] },
  { actorId: "pak_kumis", visible: false, groundPos: [0.98, 0, -0.35] },
  { actorId: "bara", visible: false, groundPos: [0.14, 0, -2.05] },
];

const TWO_CHAR_ANCHORS: readonly Hybrid25DActorCameraAnchor[] = [
  { actorId: "kiko", visible: true, groundPos: [-0.88, 0, 1.35] },
  { actorId: "pak_kumis", visible: true, groundPos: [0.98, 0, -0.35] },
  { actorId: "bara", visible: false, groundPos: [0.14, 0, -2.05] },
];

const THREE_CHAR_ANCHORS: readonly Hybrid25DActorCameraAnchor[] = [
  { actorId: "kiko", visible: true, groundPos: [-0.88, 0, 1.35] },
  { actorId: "pak_kumis", visible: true, groundPos: [0.98, 0, -0.35] },
  { actorId: "bara", visible: true, groundPos: [0.14, 0, -2.05] },
];

const SUBTITLE_TOP_GUARD_Y = 1920 - PROTOTYPE_SUBTITLE_LAYOUT.bottomPx - 110; // 1360px

function createCameraProps(cameraPlan?: DistriklolCameraPlan | null, legacyCamera = "medium_shot"): RenderProps {
  return {
    schemaVersion: 1,
    episode: {
      id: "1d8388e2-d86d-4a77-9f7e-f9c4cae6e778",
      channelSlug: "distriklol",
      episodeNumber: 9002,
      styleType: "hybrid_25d",
    },
    video: {
      width: 1080,
      height: 1920,
      fps: 30,
      durationSec: 3.0,
      totalFrames: 90,
    },
    audio: {
      localPath: "C:\\work\\ep9002\\final_audio.mp3",
      timestampsPath: "C:\\work\\ep9002\\timestamps.json",
      durationSec: 3.0,
      voiceId: "id-ID-ArdiNeural",
      wordCount: 2,
    },
    storyboard: [
      {
        index: 0,
        timeRange: "00:00-00:03",
        durationSec: 3.0,
        location: "Pos Satpam Portal Komplek",
        character: "Kiko",
        expressionOrPose: "datar",
        camera: legacyCamera,
        highlightText: "TEST CAM",
        ...(cameraPlan ? { cameraPlan } : {}),
      },
    ],
    timeline: [
      {
        sceneIndex: 0,
        startSec: 0.0,
        endSec: 3.0,
        durationSec: 3.0,
        originalDurationSec: 3.0,
        timeRange: "00:00-00:03",
        location: "Pos Satpam Portal Komplek",
        character: "Kiko",
        expressionOrPose: "datar",
        camera: legacyCamera,
        highlightText: "TEST CAM",
        ...(cameraPlan ? { cameraPlan } : {}),
      },
    ],
    words: [
      { word: "Saya", offsetTicks: 2000000, durationTicks: 8000000, startSec: 0.2, endSec: 1.0, durationSec: 0.8 },
      { word: "galon", offsetTicks: 12000000, durationTicks: 10000000, startSec: 1.2, endSec: 2.2, durationSec: 1.0 },
    ],
  };
}

function assertAllNumbersFinite(value: unknown, path = "root"): void {
  if (typeof value === "number") {
    assert.ok(Number.isFinite(value), `Non-finite number (${String(value)}) at ${path}`);
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertAllNumbersFinite(value[i], `${path}[${i}]`);
    }
    return;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      assertAllNumbersFinite(v, `${path}.${k}`);
    }
  }
}

test("3.6C [1-5]: all 12 Production presets map cleanly; static is still; wide > medium > close_up distance; close_up preserves face", () => {
  assert.equal(DISTRIKLOL_CAMERA_PRESETS.length, 12);

  for (const preset of DISTRIKLOL_CAMERA_PRESETS) {
    const res = mapProductionCameraToHybrid3D({
      frame: 45,
      fps: 30,
      sceneDurationSec: 3.0,
      sceneStartSec: 0,
      sceneProgress: 0.5,
      cameraPlan: { preset },
      environmentId: "guard_post",
      actors: THREE_CHAR_ANCHORS,
      activeSpeaker: "kiko",
    });
    assert.equal(res.activePreset, preset);
    assert.equal(res.usedCameraFallback, false);
    assertAllNumbersFinite(res, `preset_${preset}`);
  }

  // 2. static produces zero movement across frames
  const staticStart = mapProductionCameraToHybrid3D({
    frame: 0,
    fps: 30,
    sceneDurationSec: 3.0,
    sceneStartSec: 0,
    sceneProgress: 0,
    cameraPlan: { preset: "static" },
    environmentId: "guard_post",
    actors: THREE_CHAR_ANCHORS,
    activeSpeaker: "none",
  });
  const staticEnd = mapProductionCameraToHybrid3D({
    frame: 89,
    fps: 30,
    sceneDurationSec: 3.0,
    sceneStartSec: 0,
    sceneProgress: 1,
    cameraPlan: { preset: "static" },
    environmentId: "guard_post",
    actors: THREE_CHAR_ANCHORS,
    activeSpeaker: "none",
  });
  assert.deepEqual(staticStart.camera, staticEnd.camera);

  // 3-5. wide_shot > medium_shot > close_up camera distance, and close_up keeps speaker face uncropped
  const wide = mapProductionCameraToHybrid3D({
    frame: 45,
    fps: 30,
    sceneDurationSec: 3.0,
    sceneStartSec: 0,
    sceneProgress: 0.5,
    cameraPlan: { preset: "wide_shot" },
    environmentId: "guard_post",
    actors: ONE_CHAR_ANCHORS,
    activeSpeaker: "kiko",
  });
  const medium = mapProductionCameraToHybrid3D({
    frame: 45,
    fps: 30,
    sceneDurationSec: 3.0,
    sceneStartSec: 0,
    sceneProgress: 0.5,
    cameraPlan: { preset: "medium_shot" },
    environmentId: "guard_post",
    actors: ONE_CHAR_ANCHORS,
    activeSpeaker: "kiko",
  });
  const closeUp = mapProductionCameraToHybrid3D({
    frame: 45,
    fps: 30,
    sceneDurationSec: 3.0,
    sceneStartSec: 0,
    sceneProgress: 0.5,
    cameraPlan: { preset: "close_up" },
    environmentId: "guard_post",
    actors: ONE_CHAR_ANCHORS,
    activeSpeaker: "kiko",
  });

  assert.ok(wide.camera.position[2] > medium.camera.position[2], "wide_shot must be farther than medium_shot");
  assert.ok(medium.camera.position[2] > closeUp.camera.position[2], "medium_shot must be farther than close_up");

  const kikoHeadCloseUp = projectWorldPointToScreenXY({
    worldPoint: [-0.88, 2.0, 1.35],
    camera: closeUp.camera,
  });
  assert.ok(kikoHeadCloseUp.x > 120 && kikoHeadCloseUp.x < 960, `close_up head X clipped: ${kikoHeadCloseUp.x}`);
  assert.ok(kikoHeadCloseUp.y > 140 && kikoHeadCloseUp.y < SUBTITLE_TOP_GUARD_Y - 120, `close_up head Y unsafe: ${kikoHeadCloseUp.y}`);
});

test("3.6C [6-13]: zoom interpolation, pan direction, snap_zoom_in easing, controlled reaction_shake, off_center safe area, and sub-beat transition", () => {
  // 6. slow_zoom_in smoothly decreases Z
  const zinStart = mapProductionCameraToHybrid3D({
    frame: 0, fps: 30, sceneDurationSec: 3.0, sceneStartSec: 0, sceneProgress: 0,
    cameraPlan: { preset: "slow_zoom_in" }, environmentId: "guard_post", actors: THREE_CHAR_ANCHORS, activeSpeaker: "kiko",
  });
  const zinMid = mapProductionCameraToHybrid3D({
    frame: 40, fps: 30, sceneDurationSec: 3.0, sceneStartSec: 0, sceneProgress: 0.45,
    cameraPlan: { preset: "slow_zoom_in" }, environmentId: "guard_post", actors: THREE_CHAR_ANCHORS, activeSpeaker: "kiko",
  });
  const zinEnd = mapProductionCameraToHybrid3D({
    frame: 81, fps: 30, sceneDurationSec: 3.0, sceneStartSec: 0, sceneProgress: 0.9,
    cameraPlan: { preset: "slow_zoom_in" }, environmentId: "guard_post", actors: THREE_CHAR_ANCHORS, activeSpeaker: "kiko",
  });
  assert.ok(zinStart.camera.position[2] > zinMid.camera.position[2] && zinMid.camera.position[2] > zinEnd.camera.position[2]);

  // 7. slow_zoom_out smoothly increases Z
  const zoutStart = mapProductionCameraToHybrid3D({
    frame: 0, fps: 30, sceneDurationSec: 3.0, sceneStartSec: 0, sceneProgress: 0,
    cameraPlan: { preset: "slow_zoom_out" }, environmentId: "guard_post", actors: THREE_CHAR_ANCHORS, activeSpeaker: "kiko",
  });
  const zoutEnd = mapProductionCameraToHybrid3D({
    frame: 81, fps: 30, sceneDurationSec: 3.0, sceneStartSec: 0, sceneProgress: 0.9,
    cameraPlan: { preset: "slow_zoom_out" }, environmentId: "guard_post", actors: THREE_CHAR_ANCHORS, activeSpeaker: "kiko",
  });
  assert.ok(zoutEnd.camera.position[2] > zoutStart.camera.position[2]);

  // 8-9. pan_left decreases camX, pan_right increases camX
  const panL0 = mapProductionCameraToHybrid3D({
    frame: 0, fps: 30, sceneDurationSec: 3.0, sceneStartSec: 0, sceneProgress: 0,
    cameraPlan: { preset: "pan_left" }, environmentId: "guard_post", actors: THREE_CHAR_ANCHORS, activeSpeaker: "none",
  });
  const panL1 = mapProductionCameraToHybrid3D({
    frame: 75, fps: 30, sceneDurationSec: 3.0, sceneStartSec: 0, sceneProgress: 0.85,
    cameraPlan: { preset: "pan_left" }, environmentId: "guard_post", actors: THREE_CHAR_ANCHORS, activeSpeaker: "none",
  });
  assert.ok(panL1.camera.position[0] < panL0.camera.position[0], "pan_left must move camera left");

  const panR0 = mapProductionCameraToHybrid3D({
    frame: 0, fps: 30, sceneDurationSec: 3.0, sceneStartSec: 0, sceneProgress: 0,
    cameraPlan: { preset: "pan_right" }, environmentId: "guard_post", actors: THREE_CHAR_ANCHORS, activeSpeaker: "none",
  });
  const panR1 = mapProductionCameraToHybrid3D({
    frame: 75, fps: 30, sceneDurationSec: 3.0, sceneStartSec: 0, sceneProgress: 0.85,
    cameraPlan: { preset: "pan_right" }, environmentId: "guard_post", actors: THREE_CHAR_ANCHORS, activeSpeaker: "none",
  });
  assert.ok(panR1.camera.position[0] > panR0.camera.position[0], "pan_right must move camera right");

  // 10. snap_zoom_in completes fast and holds during holdRatio (0.72)
  const snapHoldA = mapProductionCameraToHybrid3D({
    frame: 45, fps: 30, sceneDurationSec: 3.0, sceneStartSec: 0, sceneProgress: 0.5,
    cameraPlan: { preset: "snap_zoom_in" }, environmentId: "guard_post", actors: ONE_CHAR_ANCHORS, activeSpeaker: "kiko",
  });
  const snapHoldB = mapProductionCameraToHybrid3D({
    frame: 85, fps: 30, sceneDurationSec: 3.0, sceneStartSec: 0, sceneProgress: 0.95,
    cameraPlan: { preset: "snap_zoom_in" }, environmentId: "guard_post", actors: ONE_CHAR_ANCHORS, activeSpeaker: "kiko",
  });
  assert.equal(snapHoldA.productionCameraState.isHolding, true);
  assert.deepEqual(snapHoldA.camera, snapHoldB.camera);

  // 11. reaction_shake stays bounded and readable
  let maxShakeX = 0;
  for (let f = 0; f < 45; f += 1) {
    const sh = mapProductionCameraToHybrid3D({
      frame: f, fps: 30, sceneDurationSec: 3.0, sceneStartSec: 0, sceneProgress: f / 90,
      cameraPlan: { preset: "reaction_shake" }, environmentId: "guard_post", actors: THREE_CHAR_ANCHORS, activeSpeaker: "kiko",
    });
    maxShakeX = Math.max(maxShakeX, Math.abs(sh.camera.position[0]));
  }
  assert.ok(maxShakeX < 0.75, `reaction_shake amplitude too large: ${maxShakeX}`);

  // 12. off_center_left vs off_center_right shift symmetrically while protecting safe area
  const offL = mapProductionCameraToHybrid3D({
    frame: 60, fps: 30, sceneDurationSec: 3.0, sceneStartSec: 0, sceneProgress: 0.66,
    cameraPlan: { preset: "off_center_left" }, environmentId: "guard_post", actors: ONE_CHAR_ANCHORS, activeSpeaker: "kiko",
  });
  const offR = mapProductionCameraToHybrid3D({
    frame: 60, fps: 30, sceneDurationSec: 3.0, sceneStartSec: 0, sceneProgress: 0.66,
    cameraPlan: { preset: "off_center_right" }, environmentId: "guard_post", actors: ONE_CHAR_ANCHORS, activeSpeaker: "kiko",
  });
  assert.ok(offL.camera.position[0] < offR.camera.position[0]);

  // 13. Sub-beat preset transition has bounded FOV delta without extreme jumps
  let prevFov = -1;
  for (let f = 0; f < 90; f += 1) {
    const sb = mapProductionCameraToHybrid3D({
      frame: f, fps: 30, sceneDurationSec: 3.0, sceneStartSec: 0, sceneProgress: f / 90,
      cameraPlan: {
        preset: "wide_shot",
        subBeats: [{ atProgress: 0.5, preset: "snap_zoom_in", durationSec: 0.5 }],
      },
      environmentId: "guard_post",
      actors: THREE_CHAR_ANCHORS,
      activeSpeaker: "kiko",
    });
    if (prevFov > 0) {
      assert.ok(Math.abs(sb.camera.fov - prevFov) <= 2.5, `Extreme FOV jump at frame ${f}`);
    }
    prevFov = sb.camera.fov;
  }
});

test("3.6C [14-18]: 12 presets x 5 environments x 1/2/3 characters preserve framing & subtitle safe area", () => {
  const actorConfigs: Array<[string, readonly Hybrid25DActorCameraAnchor[]]> = [
    ["1-char", ONE_CHAR_ANCHORS],
    ["2-char", TWO_CHAR_ANCHORS],
    ["3-char", THREE_CHAR_ANCHORS],
  ];

  for (const envId of ALL_ENVIRONMENTS) {
    for (const preset of DISTRIKLOL_CAMERA_PRESETS) {
      for (const [label, anchors] of actorConfigs) {
        const res = mapProductionCameraToHybrid3D({
          frame: 45,
          fps: 30,
          sceneDurationSec: 3.0,
          sceneStartSec: 0,
          sceneProgress: 0.5,
          cameraPlan: { preset: preset as DistriklolCameraPreset },
          environmentId: envId,
          actors: anchors,
          activeSpeaker: "kiko",
        });

        const cam = res.camera;
        assert.ok(cam.position[2] >= HYBRID25D_CAMERA_Z_MIN && cam.position[2] <= HYBRID25D_CAMERA_Z_MAX);
        assert.ok(cam.position[1] >= HYBRID25D_CAMERA_Y_MIN && cam.position[1] <= HYBRID25D_CAMERA_Y_MAX);
        assert.ok(cam.lookAt[1] >= HYBRID25D_LOOKAT_Y_MIN && cam.lookAt[1] <= HYBRID25D_LOOKAT_Y_MAX);
        assert.ok(cam.fov >= HYBRID25D_CAMERA_FOV_MIN && cam.fov <= HYBRID25D_CAMERA_FOV_MAX);

        // Verify visible speaker/actor heads stay inside vertical bounds & strictly above subtitle safe area
        const visibleActors = anchors.filter((a) => a.visible);
        const kikoHead = projectWorldPointToScreenXY({
          worldPoint: [visibleActors[0].groundPos[0], 2.0, visibleActors[0].groundPos[2]],
          camera: cam,
        });
        assert.ok(
          kikoHead.y > 80 && kikoHead.y < SUBTITLE_TOP_GUARD_Y - 120,
          `${envId}/${preset}/${label}: Kiko head Y=${kikoHead.y.toFixed(1)} violates subtitle safe area`
        );

        // For 3-char staging, verify Kiko < Bara < Pak Kumis horizontal order remains intact
        if (visibleActors.length === 3) {
          const baraHead = projectWorldPointToScreenXY({
            worldPoint: [0.14, 2.0, -2.05],
            camera: cam,
          });
          const pkHead = projectWorldPointToScreenXY({
            worldPoint: [0.98, 2.05, -0.35],
            camera: cam,
          });
          assert.ok(
            kikoHead.x < baraHead.x && baraHead.x < pkHead.x,
            `${envId}/${preset}/3-char: Bara ordering broken (${kikoHead.x}, ${baraHead.x}, ${pkHead.x})`
          );
          assert.ok(baraHead.y > 80 && baraHead.y < SUBTITLE_TOP_GUARD_Y - 120);
          assert.ok(pkHead.y > 80 && pkHead.y < SUBTITLE_TOP_GUARD_Y - 120);
        }
      }
    }
  }
});

test("3.6C [19-24]: negative frame, invalid FPS, invalid cameraPlan fallback, determinism, zero mutation, and 3.6B speaker preservation", () => {
  const props = createCameraProps({ preset: "pan_right" }, "medium_shot");
  const snapshot = JSON.stringify(props);

  // 19-20. Negative frame & invalid FPS via full adapter
  const neg = buildHybrid25DFrameState(props, -12, 30);
  const badFps = buildHybrid25DFrameState(props, 30, Number.NaN);
  assertAllNumbersFinite(neg, "negFrame");
  assertAllNumbersFinite(badFps, "badFps");
  assert.equal(neg.timing.frame, 0);

  // 21. Empty / invalid cameraPlan + unknown legacyCamera triggers deterministic fallback
  const badCamProps = createCameraProps(null, "unknown_crazy_camera_999");
  const fallbackState = buildHybrid25DFrameState(badCamProps, 30, 30);
  assert.equal(fallbackState.productionCameraState.usedFallback, true);
  assert.equal(fallbackState.usedFallback, true);
  assertAllNumbersFinite(fallbackState, "fallbackState");

  // 22. Determinism
  const a = buildHybrid25DFrameState(props, 45, 30, {
    speakerTimeline: [{ speaker: "kiko", startSec: 0, endSec: 3 }],
  });
  const b = buildHybrid25DFrameState(props, 45, 30, {
    speakerTimeline: [{ speaker: "kiko", startSec: 0, endSec: 3 }],
  });
  assert.deepEqual(a, b);

  // 23. Zero input mutation
  assert.equal(JSON.stringify(props), snapshot);

  // 24. Speaker gating (3.6B) is 100% preserved regardless of camera preset
  assert.equal(a.speaker.activeSpeaker, "kiko");
  assert.equal(a.actors.kiko.isSpeaking, true);
  assert.notEqual(a.actors.kiko.face.viseme, "REST");
  assert.equal(a.actors.pak_kumis.face.viseme, "REST");
  assert.equal(a.actors.bara.face.viseme, "REST");
  assert.equal(a.cameraPreset, "pan_right");
});

test("3.6K: snap_zoom_in trio framing keeps Pak Kumis uncropped while preserving Kiko focus and solo/duo/other presets", () => {
  // 1. Trio + snap_zoom_in + Kiko focus at peak zoom (hold window)
  const trioSnap = mapProductionCameraToHybrid3D({
    frame: 45,
    fps: 30,
    sceneDurationSec: 1.5,
    sceneStartSec: 4.5,
    sceneProgress: 0.65,
    cameraPlan: { preset: "snap_zoom_in", easing: "snap_out", holdRatio: 0.65 },
    environmentId: "guard_post",
    actors: THREE_CHAR_ANCHORS,
    activeSpeaker: "kiko",
  });
  const trioMedium = mapProductionCameraToHybrid3D({
    frame: 45,
    fps: 30,
    sceneDurationSec: 1.5,
    sceneStartSec: 4.5,
    sceneProgress: 0.65,
    cameraPlan: { preset: "medium_shot" },
    environmentId: "guard_post",
    actors: THREE_CHAR_ANCHORS,
    activeSpeaker: "kiko",
  });

  // Still pulls closer than medium_shot (preserves snap_zoom_in punch)
  assert.ok(
    trioSnap.camera.position[2] < trioMedium.camera.position[2],
    `Trio snap_zoom_in should still zoom closer than medium_shot (${trioSnap.camera.position[2]} vs ${trioMedium.camera.position[2]})`
  );

  // Kiko stays prioritized toward left-of-center
  assert.ok(trioSnap.camera.lookAt[0] < 0);

  // Project outer body edges (half-width ~0.44 world units) for Kiko (left) and Pak Kumis (right)
  const kikoLeftEdge = projectWorldPointToScreenXY({
    worldPoint: [THREE_CHAR_ANCHORS[0].groundPos[0] - 0.44, 1.2, THREE_CHAR_ANCHORS[0].groundPos[2]],
    camera: trioSnap.camera,
  });
  const pakKumisRightEdge = projectWorldPointToScreenXY({
    worldPoint: [THREE_CHAR_ANCHORS[1].groundPos[0] + 0.44, 1.2, THREE_CHAR_ANCHORS[1].groundPos[2]],
    camera: trioSnap.camera,
  });
  const baraCenter = projectWorldPointToScreenXY({
    worldPoint: [THREE_CHAR_ANCHORS[2].groundPos[0], 1.2, THREE_CHAR_ANCHORS[2].groundPos[2]],
    camera: trioSnap.camera,
  });

  assert.ok(kikoLeftEdge.x >= 40, `Kiko left edge too close to frame border: x=${kikoLeftEdge.x}`);
  assert.ok(
    pakKumisRightEdge.x <= 1065,
    `Pak Kumis right edge cropped at right border: x=${pakKumisRightEdge.x}`
  );
  assert.ok(
    baraCenter.x > kikoLeftEdge.x + 150 && baraCenter.x < pakKumisRightEdge.x - 150,
    `Bara should stay framed cleanly between Kiko and Pak Kumis (baraX=${baraCenter.x})`
  );

  // 2. Solo Kiko + snap_zoom_in still uses full solo zoom pull-in (unaffected)
  const soloSnap = mapProductionCameraToHybrid3D({
    frame: 45,
    fps: 30,
    sceneDurationSec: 1.5,
    sceneStartSec: 0,
    sceneProgress: 0.65,
    cameraPlan: { preset: "snap_zoom_in", easing: "snap_out", holdRatio: 0.65 },
    environmentId: "guard_post",
    actors: ONE_CHAR_ANCHORS,
    activeSpeaker: "kiko",
  });
  assert.ok(soloSnap.camera.position[2] < trioSnap.camera.position[2] - 0.5);
});

test("Increment 3.6M-G-F: Dynamic speaker camera interpolates smoothly, holds short gaps, emphasizes Bara without clipping Trio, and respects bounds & static preset", () => {
  const timeline = [
    { speaker: "kiko", startSec: 1.0, endSec: 3.0, verified: true },
    { speaker: "pak_kumis", startSec: 3.16, endSec: 5.0, verified: true }, // 160ms inter-turn gap (<= hysteresis)
    { speaker: "bara", startSec: 5.16, endSec: 7.5, verified: true },
  ];

  const evalAt = (sec: number, preset: DistriklolCameraPreset = "medium_shot", actors = THREE_CHAR_ANCHORS) => {
    const frame = Math.round(sec * 30);
    const activeSpeaker =
      sec >= 1.0 && sec <= 3.0
        ? "kiko"
        : sec >= 3.16 && sec <= 5.0
          ? "pak_kumis"
          : sec >= 5.16 && sec <= 7.5
            ? "bara"
            : "none";
    return mapProductionCameraToHybrid3D({
      frame,
      fps: 30,
      sceneDurationSec: 9.0,
      sceneStartSec: 0,
      sceneProgress: Math.min(1, sec / 9.0),
      cameraPlan: { preset },
      environmentId: "guard_post",
      actors,
      activeSpeaker,
      currentSec: sec,
      speakerTimeline: timeline,
      audioDurationSec: 9.0,
    });
  };

  // 1. Frame-by-frame continuity across entire 0..8.5s timeline (zero hard jump / snap)
  let prevCam = evalAt(0).camera;
  for (let f = 1; f <= 255; f += 1) {
    const cur = evalAt(f / 30).camera;
    assertAllNumbersFinite(cur, `gf_frame_${f}`);
    // Enforce camera bounds
    assert.ok(cur.position[2] >= HYBRID25D_CAMERA_Z_MIN && cur.position[2] <= HYBRID25D_CAMERA_Z_MAX);
    assert.ok(cur.position[1] >= HYBRID25D_CAMERA_Y_MIN && cur.position[1] <= HYBRID25D_CAMERA_Y_MAX);
    assert.ok(cur.lookAt[1] >= HYBRID25D_LOOKAT_Y_MIN && cur.lookAt[1] <= HYBRID25D_LOOKAT_Y_MAX);
    assert.ok(cur.fov >= HYBRID25D_CAMERA_FOV_MIN && cur.fov <= HYBRID25D_CAMERA_FOV_MAX);

    const dx = Math.abs(cur.position[0] - prevCam.position[0]);
    const dz = Math.abs(cur.position[2] - prevCam.position[2]);
    const dfov = Math.abs(cur.fov - prevCam.fov);
    assert.ok(dx < 0.08, `Hard X jump at frame ${f}: dx=${dx}`);
    assert.ok(dz < 0.14, `Hard Z jump at frame ${f}: dz=${dz}`);
    assert.ok(dfov < 0.25, `Hard FOV jump at frame ${f}: dfov=${dfov}`);
    prevCam = cur;
  }

  // 2. Hysteresis on 160ms inter-turn gap (3.00s -> 3.16s): camera holds Kiko focus without oscillating back to center
  const endKiko = evalAt(3.0).camera;
  const midGap = evalAt(3.08).camera;
  assert.ok(
    Math.abs(midGap.position[0] - endKiko.position[0]) < 0.01,
    `Camera oscillated during short inter-turn gap: endKikoX=${endKiko.position[0]}, midGapX=${midGap.position[0]}`
  );

  // 3. Speaker emphasis: Kiko shifts left, Pak Kumis shifts right, Bara pulls closer & tighter FOV
  const narratorCam = evalAt(0.5).camera;
  const kikoCam = evalAt(2.2).camera;
  const pkCam = evalAt(4.2).camera;
  const baraCam = evalAt(6.5).camera;

  assert.ok(kikoCam.position[0] < narratorCam.position[0] - 0.1, "Kiko speaking should shift focus left");
  assert.ok(pkCam.position[0] > narratorCam.position[0] + 0.1, "Pak Kumis speaking should shift focus right");
  assert.ok(
    baraCam.position[2] < narratorCam.position[2] - 0.6,
    `Bara speaking must pull camera noticeably closer (narratorZ=${narratorCam.position[2]}, baraZ=${baraCam.position[2]})`
  );
  assert.ok(baraCam.fov < narratorCam.fov - 0.8, "Bara speaking should tighten FOV subtly");

  // 4. Zero clipping on ALL 3 characters during Kiko, Pak Kumis, and Bara speaking across ALL 5 environments
  for (const envId of ALL_ENVIRONMENTS) {
    for (const sec of [0.5, 2.2, 4.2, 6.5]) {
      const res = mapProductionCameraToHybrid3D({
        frame: Math.round(sec * 30),
        fps: 30,
        sceneDurationSec: 9.0,
        sceneStartSec: 0,
        sceneProgress: sec / 9.0,
        cameraPlan: { preset: "medium_shot" },
        environmentId: envId,
        actors: THREE_CHAR_ANCHORS,
        activeSpeaker: sec === 2.2 ? "kiko" : sec === 4.2 ? "pak_kumis" : sec === 6.5 ? "bara" : "none",
        currentSec: sec,
        speakerTimeline: timeline,
        audioDurationSec: 9.0,
      });
      const kikoLeft = projectWorldPointToScreenXY({
        worldPoint: [THREE_CHAR_ANCHORS[0].groundPos[0] - 0.38, 1.3, THREE_CHAR_ANCHORS[0].groundPos[2]],
        camera: res.camera,
      });
      const pkRight = projectWorldPointToScreenXY({
        worldPoint: [THREE_CHAR_ANCHORS[1].groundPos[0] + 0.38, 1.3, THREE_CHAR_ANCHORS[1].groundPos[2]],
        camera: res.camera,
      });
      const baraHead = projectWorldPointToScreenXY({
        worldPoint: [THREE_CHAR_ANCHORS[2].groundPos[0], 2.1, THREE_CHAR_ANCHORS[2].groundPos[2]],
        camera: res.camera,
      });
      assert.ok(kikoLeft.x >= 20, `Clipping Kiko left in ${envId} at t=${sec}s: x=${kikoLeft.x}`);
      assert.ok(pkRight.x <= 1060, `Clipping Pak Kumis right in ${envId} at t=${sec}s: x=${pkRight.x}`);
      assert.ok(
        baraHead.x > 160 && baraHead.x < 920 && baraHead.y > 120 && baraHead.y < SUBTITLE_TOP_GUARD_Y,
        `Bara head unsafe in ${envId} at t=${sec}s: (${baraHead.x}, ${baraHead.y})`
      );
    }
  }

  // 5. `static` preset stays 100% motionless even with active speakerTimeline
  const static0 = evalAt(0.5, "static").camera;
  const staticBara = evalAt(6.5, "static").camera;
  assert.deepEqual(static0.position, staticBara.position);
  assert.equal(static0.fov, staticBara.fov);

  // 6. Duo framing keeps both actors comfortably inside viewport
  const duoKiko = evalAt(2.2, "medium_shot", TWO_CHAR_ANCHORS).camera;
  const duoKikoHead = projectWorldPointToScreenXY({
    worldPoint: [TWO_CHAR_ANCHORS[0].groundPos[0], 2.0, TWO_CHAR_ANCHORS[0].groundPos[2]],
    camera: duoKiko,
  });
  const duoPkHead = projectWorldPointToScreenXY({
    worldPoint: [TWO_CHAR_ANCHORS[1].groundPos[0], 2.0, TWO_CHAR_ANCHORS[1].groundPos[2]],
    camera: duoKiko,
  });
  assert.ok(duoKikoHead.x >= 100 && duoKikoHead.x <= 980);
  assert.ok(duoPkHead.x >= 100 && duoPkHead.x <= 980);
});
