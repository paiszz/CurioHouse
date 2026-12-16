import assert from "node:assert/strict";
import test from "node:test";
import type { RenderWordTimestamp } from "../src/contracts";
import { PROTOTYPE_SUBTITLE_LAYOUT } from "../src/distriklol/prototype/KikoPrototypeComposition";
import {
  HYBRID3D_GROUND_Y,
  HYBRID3D_SHADOW_Y,
} from "../src/distriklol/prototype/hybrid3d/hybrid3dMath";
import {
  MULTI3D_STAGE_LANDMARKS,
  SIDEWALK_SURFACE_Y,
  computeMultiCharDepthOrder,
  evaluateHybrid3DMultiCharFrame,
  projectWorldPointToScreenXY,
} from "../src/distriklol/prototype/hybrid3d/multiChar3dMath";
import type { VisemeId } from "../src/distriklol/prototype/types";
import {
  EP9002_INC12_AUDIO_START_SEC,
  EP9002_INC12_WINDOW_DURATION_SEC,
  EP9002_INC1_SPEAKER_TIMELINE,
  offsetSpeakerTimelineToWindow,
  offsetWordTimestampsToWindow,
} from "../src/distriklol/prototype/visemeMapper";

const EP9002_WINDOW_SOURCE_WORDS: readonly RenderWordTimestamp[] = [
  { word: "Stop", offsetTicks: 111032500, durationTicks: 6365830, startSec: 11.1032, endSec: 11.7398, durationSec: 0.6366 },
  { word: "Sebelum", offsetTicks: 125231660, durationTicks: 3240410, startSec: 12.5232, endSec: 12.8472, durationSec: 0.324 },
  { word: "portal", offsetTicks: 128472080, durationTicks: 2662080, startSec: 12.8472, endSec: 13.1134, durationSec: 0.2662 },
  { word: "dibuka", offsetTicks: 131134160, durationTicks: 5787080, startSec: 13.1134, endSec: 13.6921, durationSec: 0.5787 },
  { word: "sebutkan", offsetTicks: 139236250, durationTicks: 4282080, startSec: 13.9236, endSec: 14.3518, durationSec: 0.4282 },
  { word: "alasan", offsetTicks: 143518330, durationTicks: 3356660, startSec: 14.3518, endSec: 14.6875, durationSec: 0.3357 },
  { word: "lo", offsetTicks: 146875000, durationTicks: 925830, startSec: 14.6875, endSec: 14.7801, durationSec: 0.0926 },
  { word: "hidup", offsetTicks: 147800830, durationTicks: 2893330, startSec: 14.7801, endSec: 15.0694, durationSec: 0.2893 },
  { word: "di", offsetTicks: 150694580, durationTicks: 810000, startSec: 15.0695, endSec: 15.1505, durationSec: 0.081 },
  { word: "dunia", offsetTicks: 151504580, durationTicks: 2199160, startSec: 15.1505, endSec: 15.3704, durationSec: 0.2199 },
  { word: "ini", offsetTicks: 153703750, durationTicks: 3935000, startSec: 15.3704, endSec: 15.7639, durationSec: 0.3935 },
  { word: "Kiko", offsetTicks: 165652910, durationTicks: 3240410, startSec: 16.5653, endSec: 16.8893, durationSec: 0.324 },
  { word: "keringat", offsetTicks: 168893330, durationTicks: 3356660, startSec: 16.8893, endSec: 17.225, durationSec: 0.3357 },
  { word: "dingin", offsetTicks: 172250000, durationTicks: 5092500, startSec: 17.225, endSec: 17.7342, durationSec: 0.5092 },
  { word: "Saya", offsetTicks: 185106660, durationTicks: 3356250, startSec: 18.5107, endSec: 18.8463, durationSec: 0.3356 },
  { word: "cuma", offsetTicks: 188462910, durationTicks: 2083330, startSec: 18.8463, endSec: 19.0546, durationSec: 0.2083 },
  { word: "mau", offsetTicks: 190546250, durationTicks: 1388750, startSec: 19.0546, endSec: 19.1935, durationSec: 0.1389 },
  { word: "beli", offsetTicks: 191935000, durationTicks: 1504580, startSec: 19.1935, endSec: 19.344, durationSec: 0.1505 },
  { word: "galon", offsetTicks: 193440000, durationTicks: 4861250, startSec: 19.344, endSec: 19.8301, durationSec: 0.4861 },
  { word: "Pak", offsetTicks: 200615830, durationTicks: 4166660, startSec: 20.0616, endSec: 20.4782, durationSec: 0.4167 },
  { word: "Pak", offsetTicks: 213694580, durationTicks: 2662080, startSec: 21.3695, endSec: 21.6357, durationSec: 0.2662 },
  { word: "Kumis", offsetTicks: 216356660, durationTicks: 3009160, startSec: 21.6357, endSec: 21.9366, durationSec: 0.3009 },
  { word: "geleng-geleng", offsetTicks: 219365830, durationTicks: 6828750, startSec: 21.9366, endSec: 22.6195, durationSec: 0.6829 },
  { word: "Galon", offsetTicks: 233940000, durationTicks: 3125000, startSec: 23.394, endSec: 23.7065, durationSec: 0.3125 },
  { word: "bisa", offsetTicks: 237065000, durationTicks: 2083330, startSec: 23.7065, endSec: 23.9148, durationSec: 0.2083 },
  { word: "diisi", offsetTicks: 239148330, durationTicks: 2661660, startSec: 23.9148, endSec: 24.181, durationSec: 0.2662 },
  { word: "ulang", offsetTicks: 241810000, durationTicks: 4282500, startSec: 24.181, endSec: 24.6092, durationSec: 0.4283 },
];

const REL_WORDS = offsetWordTimestampsToWindow(
  EP9002_WINDOW_SOURCE_WORDS,
  EP9002_INC12_AUDIO_START_SEC,
  EP9002_INC12_WINDOW_DURATION_SEC
);
const REL_TIMELINE = offsetSpeakerTimelineToWindow(
  EP9002_INC1_SPEAKER_TIMELINE,
  EP9002_INC12_AUDIO_START_SEC,
  EP9002_INC12_WINDOW_DURATION_SEC
);

test("multi3d ground contact and shadow co-location for all 3 characters (asphalt y=0 & sidewalk y=0.18)", () => {
  for (const frame of [0, 78, 180, 250, 328, 410]) {
    const s = evaluateHybrid3DMultiCharFrame({
      frame,
      fps: 30,
      relativeWords: REL_WORDS,
      relativeSpeakerTimeline: REL_TIMELINE,
    });

    // Kiko & Pak Kumis stand flush on asphalt y = 0.000
    assert.ok(Math.abs(s.kiko.transform.shoeSoleWorldY - HYBRID3D_GROUND_Y) < 1e-3);
    assert.ok(Math.abs(s.pakKumis.transform.shoeSoleWorldY - HYBRID3D_GROUND_Y) < 1e-3);
    assert.equal(s.kiko.transform.shadowCenter[1], HYBRID3D_SHADOW_Y);
    assert.equal(s.pakKumis.transform.shadowCenter[1], HYBRID3D_SHADOW_Y);

    // Bara stands flush on raised sidewalk y = 0.180
    assert.ok(Math.abs(s.bara.transform.shoeSoleWorldY - SIDEWALK_SURFACE_Y) < 1e-3);
    assert.ok(
      Math.abs(s.bara.transform.shadowCenter[1] - (SIDEWALK_SURFACE_Y + HYBRID3D_SHADOW_Y)) < 1e-3
    );

    // Every character's billboard yaw is finite and tracks the camera cleanly
    assert.ok(Number.isFinite(s.kiko.transform.billboardYawRad));
    assert.ok(Number.isFinite(s.pakKumis.transform.billboardYawRad));
    assert.ok(Number.isFinite(s.bara.transform.billboardYawRad));
  }
});

test("multi3d bidirectional depth & occlusion order across all 411 frames: Kiko < Barrier < Pak Kumis < Bara < Pos Satpam", () => {
  for (let f = 0; f < 411; f += 1) {
    const s = evaluateHybrid3DMultiCharFrame({
      frame: f,
      fps: 30,
      relativeWords: REL_WORDS,
      relativeSpeakerTimeline: REL_TIMELINE,
    });
    const d = computeMultiCharDepthOrder(s);

    assert.ok(d.dKiko < d.dBarrier, `Frame ${f}: Kiko (${d.dKiko}) must be in front of barrier (${d.dBarrier})`);
    assert.ok(d.dBarrier < d.dPakKumis, `Frame ${f}: Barrier (${d.dBarrier}) must be in front of Pak Kumis (${d.dPakKumis})`);
    assert.ok(d.dPakKumis < d.dBara, `Frame ${f}: Pak Kumis (${d.dPakKumis}) must be in front of Bara (${d.dBara})`);
    assert.ok(d.dBara < d.dGuardPost, `Frame ${f}: Bara (${d.dBara}) must be in front of Pos Satpam (${d.dGuardPost})`);
  }
});

test("multi3d strict speaker gating across all 411 frames: Pak Kumis, Kiko, Bara (always REST), and Narator", () => {
  const kikoVisemes = new Set<VisemeId>();
  const pkVisemes = new Set<VisemeId>();

  for (let f = 0; f < 411; f += 1) {
    const t = f / 30;
    const s = evaluateHybrid3DMultiCharFrame({
      frame: f,
      fps: 30,
      relativeWords: REL_WORDS,
      relativeSpeakerTimeline: REL_TIMELINE,
    });

    kikoVisemes.add(s.kiko.face.viseme);
    pkVisemes.add(s.pakKumis.face.viseme);

    // Bara NEVER speaks (zero dialogue in 11.00–24.70s)
    assert.equal(s.bara.isSpeaking, false);
    assert.equal(s.bara.face.viseme, "REST");

    // Kiko speaks ONLY during 7.5107–9.4782s
    const inKiko = t >= 7.5107 - 1e-4 && t <= 9.4782 + 1e-4;
    if (!inKiko) {
      assert.equal(s.kiko.isSpeaking, false, `Frame ${f}: Kiko leaked speaking`);
      assert.equal(s.kiko.face.viseme, "REST");
    }

    // Pak Kumis speaks ONLY during 0.1032–4.7639s and 12.3940–13.6092s
    const inPk =
      (t >= 0.1032 - 1e-4 && t <= 4.7639 + 1e-4) ||
      (t >= 12.394 - 1e-4 && t <= 13.61 + 1e-4);
    if (!inPk) {
      assert.equal(s.pakKumis.isSpeaking, false, `Frame ${f}: Pak Kumis leaked speaking`);
      assert.equal(s.pakKumis.face.viseme, "REST");
    }

    // Never two speakers simultaneously
    assert.ok(!(s.kiko.isSpeaking && s.pakKumis.isSpeaking));

    // Narator segments -> ALL 3 characters strictly REST
    const inNarrator =
      (t >= 5.5653 && t <= 6.7342) || (t >= 10.3695 && t <= 11.6195);
    if (inNarrator) {
      assert.equal(s.kiko.face.viseme, "REST");
      assert.equal(s.pakKumis.face.viseme, "REST");
      assert.equal(s.bara.face.viseme, "REST");
    }
  }

  assert.ok(kikoVisemes.size >= 6, `Expected Kiko >= 6 visemes, got ${kikoVisemes.size}`);
  assert.ok(pkVisemes.size >= 6, `Expected Pak Kumis >= 6 visemes, got ${pkVisemes.size}`);
});

test("multi3d screen-space staging: all 3 characters remain distinct, uncropped, and faces stay above subtitles across all 411 frames", () => {
  const subtitleTopGuardY = 1920 - PROTOTYPE_SUBTITLE_LAYOUT.bottomPx - 110; // 1360px
  let baraVisibleClearFrames = 0;

  for (let f = 0; f < 411; f += 1) {
    const s = evaluateHybrid3DMultiCharFrame({
      frame: f,
      fps: 30,
      relativeWords: REL_WORDS,
      relativeSpeakerTimeline: REL_TIMELINE,
    });

    const kikoHead = projectWorldPointToScreenXY({
      worldPoint: [s.kiko.transform.groundAnchor[0], 2.0, s.kiko.transform.groundAnchor[2]],
      camera: s.camera,
    });
    const pkHead = projectWorldPointToScreenXY({
      worldPoint: [s.pakKumis.transform.groundAnchor[0], 2.05, s.pakKumis.transform.groundAnchor[2]],
      camera: s.camera,
    });
    const baraHead = projectWorldPointToScreenXY({
      worldPoint: [s.bara.transform.groundAnchor[0], SIDEWALK_SURFACE_Y + 2.0, s.bara.transform.groundAnchor[2]],
      camera: s.camera,
    });

    // Distinct left-to-right ordering on screen: Kiko (left) < Bara (center gap) < Pak Kumis (right)
    assert.ok(
      kikoHead.x < baraHead.x && baraHead.x < pkHead.x,
      `Frame ${f}: expected kikoX (${kikoHead.x}) < baraX (${baraHead.x}) < pkX (${pkHead.x})`
    );

    // All three heads stay comfortably inside horizontal bounds (80..1000px) and above subtitles
    for (const [label, pt] of [
      ["kiko", kikoHead],
      ["pakKumis", pkHead],
      ["bara", baraHead],
    ] as const) {
      assert.ok(pt.x > 80 && pt.x < 1000, `Frame ${f}: ${label} X out of bounds (${pt.x})`);
      assert.ok(pt.y > 200 && pt.y < subtitleTopGuardY - 120, `Frame ${f}: ${label} head Y unsafe (${pt.y})`);
    }

    // Bara maintains clear horizontal gap from both Kiko and Pak Kumis (never permanently hidden)
    if (baraHead.x - kikoHead.x >= 110 && pkHead.x - baraHead.x >= 110) {
      baraVisibleClearFrames += 1;
    }
  }

  assert.ok(
    baraVisibleClearFrames >= 380,
    `Expected Bara clearly visible in >= 380/411 frames, got ${baraVisibleClearFrames}`
  );
});

test("multi3d frame determinism, single audio offset, and centered X=540 subtitles", () => {
  const a = evaluateHybrid3DMultiCharFrame({
    frame: 250,
    fps: 30,
    relativeWords: REL_WORDS,
    relativeSpeakerTimeline: REL_TIMELINE,
  });
  const b = evaluateHybrid3DMultiCharFrame({
    frame: 250,
    fps: 30,
    relativeWords: REL_WORDS,
    relativeSpeakerTimeline: REL_TIMELINE,
  });
  assert.deepEqual(a, b);
  assert.equal(Math.round(EP9002_INC12_AUDIO_START_SEC * 30), 330);
  assert.equal(REL_WORDS[0].startSec, 0.1032);
  assert.equal(REL_WORDS[REL_WORDS.length - 1].endSec, 13.6092);
  assert.equal(PROTOTYPE_SUBTITLE_LAYOUT.centerXPx, 540);
});

test("multi3d Increment 3.3 spacing (frame 250 fix) & unclipped gallon/cone prop framing across all 411 frames", () => {
  const gallonCenter: [number, number, number] = [
    MULTI3D_STAGE_LANDMARKS.gallonProp[0],
    0.45,
    MULTI3D_STAGE_LANDMARKS.gallonProp[2],
  ];
  const coneCenter: [number, number, number] = [
    MULTI3D_STAGE_LANDMARKS.foregroundCone[0],
    0.35,
    MULTI3D_STAGE_LANDMARKS.foregroundCone[2],
  ];

  let minKikoBaraGapPx = Infinity;
  let minBaraPkGapPx = Infinity;

  for (let f = 0; f < 411; f += 1) {
    const s = evaluateHybrid3DMultiCharFrame({
      frame: f,
      fps: 30,
      relativeWords: REL_WORDS,
      relativeSpeakerTimeline: REL_TIMELINE,
    });

    const kikoHead = projectWorldPointToScreenXY({
      worldPoint: [s.kiko.transform.groundAnchor[0], 2.0, s.kiko.transform.groundAnchor[2]],
      camera: s.camera,
    });
    const pkHead = projectWorldPointToScreenXY({
      worldPoint: [s.pakKumis.transform.groundAnchor[0], 2.05, s.pakKumis.transform.groundAnchor[2]],
      camera: s.camera,
    });
    const baraHead = projectWorldPointToScreenXY({
      worldPoint: [s.bara.transform.groundAnchor[0], SIDEWALK_SURFACE_Y + 2.0, s.bara.transform.groundAnchor[2]],
      camera: s.camera,
    });

    const kikoBaraGap = baraHead.x - kikoHead.x;
    const baraPkGap = pkHead.x - baraHead.x;
    minKikoBaraGapPx = Math.min(minKikoBaraGapPx, kikoBaraGap);
    minBaraPkGapPx = Math.min(minBaraPkGapPx, baraPkGap);

    if (f === 250) {
      assert.ok(
        kikoBaraGap >= 160,
        `Frame 250 Kiko-Bara gap must be >= 160px to clear beanie/ear, got ${kikoBaraGap.toFixed(1)}px`
      );
      assert.ok(
        baraPkGap >= 160,
        `Frame 250 Bara-PakKumis gap must be >= 160px, got ${baraPkGap.toFixed(1)}px`
      );
    }

    const gallonScreen = projectWorldPointToScreenXY({
      worldPoint: gallonCenter,
      camera: s.camera,
    });
    const coneScreen = projectWorldPointToScreenXY({
      worldPoint: coneCenter,
      camera: s.camera,
    });

    assert.ok(
      gallonScreen.x >= 60 && gallonScreen.x <= 1020 && gallonScreen.y >= 200 && gallonScreen.y <= 1850,
      `Frame ${f}: Water gallon clipped or out of bounds (${gallonScreen.x.toFixed(1)}, ${gallonScreen.y.toFixed(1)})`
    );
    assert.ok(
      coneScreen.x >= 60 && coneScreen.x <= 1020 && coneScreen.y >= 200 && coneScreen.y <= 1850,
      `Frame ${f}: Traffic cone clipped or out of bounds (${coneScreen.x.toFixed(1)}, ${coneScreen.y.toFixed(1)})`
    );

    // Neither foreground prop should overlap the centered subtitle focal zone (X = 540, bottom band)
    assert.ok(
      !(gallonScreen.y > 1420 && Math.abs(gallonScreen.x - 540) < 160),
      `Frame ${f}: Water gallon collides with centered subtitle zone`
    );
    assert.ok(
      !(coneScreen.y > 1420 && Math.abs(coneScreen.x - 540) < 160),
      `Frame ${f}: Traffic cone collides with centered subtitle zone`
    );
  }

  assert.ok(
    minKikoBaraGapPx >= 140,
    `Expected min Kiko-Bara horizontal head gap >= 140px across all frames, got ${minKikoBaraGapPx.toFixed(1)}px`
  );
  assert.ok(
    minBaraPkGapPx >= 130,
    `Expected min Bara-PakKumis horizontal head gap >= 130px across all frames, got ${minBaraPkGapPx.toFixed(1)}px`
  );
});

test("multi3d Increment 3.3 smooth beat-boundary pose blending for Pak Kumis and Bara", () => {
  let prev = evaluateHybrid3DMultiCharFrame({
    frame: 0,
    fps: 30,
    relativeWords: REL_WORDS,
    relativeSpeakerTimeline: REL_TIMELINE,
  });

  for (let f = 1; f < 411; f += 1) {
    const curr = evaluateHybrid3DMultiCharFrame({
      frame: f,
      fps: 30,
      relativeWords: REL_WORDS,
      relativeSpeakerTimeline: REL_TIMELINE,
    });

    const pkLeftArmDelta = Math.abs(
      curr.pakKumis.pose.leftUpperArmDeg - prev.pakKumis.pose.leftUpperArmDeg
    );
    const pkRightArmDelta = Math.abs(
      curr.pakKumis.pose.rightUpperArmDeg - prev.pakKumis.pose.rightUpperArmDeg
    );
    const pkHeadDelta = Math.abs(
      curr.pakKumis.pose.headTiltDeg - prev.pakKumis.pose.headTiltDeg
    );
    const baraLeftArmDelta = Math.abs(
      curr.bara.pose.leftUpperArmDeg - prev.bara.pose.leftUpperArmDeg
    );
    const baraRightArmDelta = Math.abs(
      curr.bara.pose.rightUpperArmDeg - prev.bara.pose.rightUpperArmDeg
    );

    assert.ok(
      pkLeftArmDelta <= 18,
      `Frame ${f}: Pak Kumis leftUpperArm jumped ${pkLeftArmDelta.toFixed(2)} deg`
    );
    assert.ok(
      pkRightArmDelta <= 18,
      `Frame ${f}: Pak Kumis rightUpperArm jumped ${pkRightArmDelta.toFixed(2)} deg`
    );
    assert.ok(
      pkHeadDelta <= 8,
      `Frame ${f}: Pak Kumis headTilt jumped ${pkHeadDelta.toFixed(2)} deg`
    );
    assert.ok(
      baraLeftArmDelta <= 18,
      `Frame ${f}: Bara leftUpperArm jumped ${baraLeftArmDelta.toFixed(2)} deg`
    );
    assert.ok(
      baraRightArmDelta <= 18,
      `Frame ${f}: Bara rightUpperArm jumped ${baraRightArmDelta.toFixed(2)} deg`
    );

    prev = curr;
  }
});
