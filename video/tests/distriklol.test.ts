/**
 * Unit tests for Milestone 2.3.5 Step 1 — Distriklol ViewModel, Location Matcher & Puppet Motion.
 *
 * Uses Node.js built-in `node:test` + `node:assert/strict` (zero new dependencies).
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_SMOKE_RENDER_PROPS,
  type RenderProps,
} from "../src/contracts";
import {
  DEFAULT_DISTRIKLOL_ENVIRONMENT,
  matchDistriklolLocation,
} from "../src/distriklol/locationMatcher";
import {
  computeAnticipationEntrance,
  computeExpressionMotion,
  computeIdleBreathing,
  computeSpeechBobbing,
  evaluatePuppetMotion,
} from "../src/distriklol/puppetMotion";
import {
  buildDistriklolFrameViewModel,
  formatDistriklolEpisodeTag,
} from "../src/distriklol/viewModel";
import {
  BASE_CAMERA_FOV,
  BASE_CAMERA_LOOK_AT,
  BASE_CAMERA_POSITION,
  CONTACT_SHADOW_POSITION,
  DISTRIKLOL_ENVIRONMENT_IDS,
  GROUND_Y,
  MAX_SHADOW_MAP_SIZE,
  THREE_CANVAS_DPR,
  computeDistriklolCameraRig,
  resolveSafeEnvironmentId,
} from "../src/distriklol/scene/sceneConfig";
import {
  CHARACTER_BOTTOM_PX,
  CHARACTER_DISPLAY_HEIGHT,
  CHARACTER_TRANSFORM_ORIGIN,
  SUBTITLE_FONT_SIZE,
  SUBTITLE_LEFT_PX,
  SUBTITLE_RIGHT_PX,
  SUBTITLE_SAFE_BOTTOM_PX,
  TOP_HUD_LEFT_PX,
  TOP_HUD_RIGHT_PX,
  TOP_HUD_TOP_PX,
} from "../src/distriklol/layoutConfig";
import { evaluateCameraMotion } from "../src/shared/camera";

function makeDistriklolProps(overrides?: Partial<RenderProps>): RenderProps {
  return {
    schemaVersion: 1,
    episode: {
      id: "66666666-6666-4666-8666-666666666666",
      channelSlug: "distriklol",
      episodeNumber: 7,
      styleType: "hybrid_25d",
    },
    video: {
      width: 1080,
      height: 1920,
      fps: 30,
      durationSec: 6.0,
      totalFrames: 180,
    },
    audio: {
      localPath: "final_audio.mp3",
      timestampsPath: "timestamps.json",
      durationSec: 6.0,
      voiceId: "id-ID-ArdiNeural",
      wordCount: 4,
    },
    storyboard: [],
    timeline: [
      {
        sceneIndex: 0,
        startSec: 0.0,
        endSec: 2.0,
        durationSec: 2.0,
        originalDurationSec: 2.0,
        timeRange: "00:00-00:02",
        location: "Halaman depan rumah Kiko",
        character: "Kiko",
        expressionOrPose: "kaget melotot",
        camera: "Close-Up",
        highlightText: "LOH KOK BISA?!",
        assets: {
          characterId: "kiko",
          characterName: "Kiko",
          variantId: "kaget_melotot",
          characterAsset: {
            assetId: "kaget_melotot",
            publicPath: "assets/distriklol/characters/kiko/kaget_melotot.svg",
            format: "svg",
            width: 512,
            height: 768,
            hasAlpha: false,
          },
          accessoryId: null,
          accessoryAsset: null,
          usedCharacterFallback: false,
          usedVariantFallback: false,
          fallbackReasons: [],
        },
      },
      {
        sceneIndex: 1,
        startSec: 2.0,
        endSec: 4.0,
        durationSec: 2.0,
        originalDurationSec: 2.0,
        timeRange: "00:02-00:04",
        location: "Warung Pak Kumis di pinggir jalan",
        character: "Pak Kumis (Satpam)",
        expressionOrPose: "jaga pos",
        camera: "Medium Shot",
        highlightText: "BAYAR PARKIR DULU!",
        assets: {
          characterId: "pak_kumis",
          characterName: "Pak Kumis",
          variantId: "base",
          characterAsset: {
            assetId: "base",
            publicPath: "assets/distriklol/characters/pak_kumis/base.svg",
            format: "svg",
            width: 512,
            height: 768,
            hasAlpha: false,
          },
          accessoryId: "satpam",
          accessoryAsset: {
            assetId: "satpam",
            publicPath: "assets/distriklol/accessories/satpam.svg",
            format: "svg",
            width: 512,
            height: 768,
            hasAlpha: false,
          },
          usedCharacterFallback: false,
          usedVariantFallback: false,
          fallbackReasons: [],
        },
      },
      {
        sceneIndex: 2,
        startSec: 4.0,
        endSec: 6.0,
        durationSec: 2.0,
        originalDurationSec: 2.0,
        timeRange: "00:04-00:06",
        location: "Trotoar Distrik",
        character: "Bara",
        expressionOrPose: "sarkas",
        camera: "Static",
        highlightText: "YA BEGITULAH.",
        assets: {
          characterId: "bara",
          characterName: "Bara",
          variantId: "datar",
          characterAsset: {
            assetId: "datar",
            publicPath: "assets/distriklol/characters/bara/datar.svg",
            format: "svg",
            width: 512,
            height: 768,
            hasAlpha: false,
          },
          accessoryId: null,
          accessoryAsset: null,
          usedCharacterFallback: false,
          usedVariantFallback: false,
          fallbackReasons: [],
        },
      },
    ],
    words: [
      { word: "Loh", offsetTicks: 0, durationTicks: 4_000_000, startSec: 0.2, endSec: 0.6, durationSec: 0.4 },
      { word: "kok", offsetTicks: 0, durationTicks: 4_000_000, startSec: 0.7, endSec: 1.1, durationSec: 0.4 },
      { word: "bisa?!", offsetTicks: 0, durationTicks: 5_000_000, startSec: 2.2, endSec: 2.7, durationSec: 0.5 },
      { word: "Bayar!", offsetTicks: 0, durationTicks: 5_000_000, startSec: 4.2, endSec: 4.7, durationSec: 0.5 },
    ],
    assets: {
      stagingSubdir: "assets",
      elements: {},
    },
    ...overrides,
  };
}

// =============================================================================
// 1. Location Matcher Tests
// =============================================================================

test("locationMatcher: matches all 5 known Distriklol environments accurately", () => {
  assert.equal(matchDistriklolLocation("Halaman rumah").environmentId, "house_yard");
  assert.equal(matchDistriklolLocation("Ruang tamu").environmentId, "living_room");
  assert.equal(matchDistriklolLocation("Warung kopi").environmentId, "shop_warung");
  assert.equal(matchDistriklolLocation("Pos satpam").environmentId, "guard_post");
  assert.equal(matchDistriklolLocation("Trotoar Distrik").environmentId, "sidewalk_street");
  assert.equal(matchDistriklolLocation("Warung kopi").isFallback, false);
});

test("locationMatcher: disambiguates multi-keyword locations deterministically", () => {
  // Tier 1 'halaman depan' beats Tier 2 'rumah'
  const yard = matchDistriklolLocation("Halaman depan rumah Kiko");
  assert.equal(yard.environmentId, "house_yard");
  assert.equal(yard.isFallback, false);

  // Tier 1 'warung' beats Tier 2 'pinggir jalan'
  const warung = matchDistriklolLocation("Warung Pak Kumis di pinggir jalan");
  assert.equal(warung.environmentId, "shop_warung");
  assert.equal(warung.isFallback, false);

  // Tier 1 'pos penjagaan' beats Tier 2 'distrik'
  const pos = matchDistriklolLocation("Pos Penjagaan Distrik");
  assert.equal(pos.environmentId, "guard_post");

  // Tier 1 'ruang tamu' beats Tier 2 'rumah'
  const room = matchDistriklolLocation("Ruang Tamu Rumah Kiko");
  assert.equal(room.environmentId, "living_room");

  // Multiple keywords belonging to the SAME environment are not ambiguous
  const sameEnv = matchDistriklolLocation("Toko dan warung");
  assert.equal(sameEnv.environmentId, "shop_warung");
  assert.equal(sameEnv.isFallback, false);
});

test("locationMatcher: maps portal variations consistently to guard_post without regressing other locations", () => {
  for (const portalLoc of [
    "Depan Portal Gang Distrik",
    "Celah Samping Portal Gang",
    "Sisi Luar Portal Gang",
    "Portal",
  ]) {
    const match = matchDistriklolLocation(portalLoc);
    assert.equal(
      match.environmentId,
      "guard_post",
      `Expected '${portalLoc}' to map to guard_post`
    );
    assert.equal(match.isFallback, false);
  }

  // Non-regression: street/gang without portal stays sidewalk_street
  const street = matchDistriklolLocation("Jalan Gang di Belakang Motor Kiko");
  assert.equal(street.environmentId, "sidewalk_street");
  assert.equal(street.isFallback, false);

  // Non-regression: existing environments unchanged
  assert.equal(matchDistriklolLocation("Warung Pak Kumis").environmentId, "shop_warung");
  assert.equal(matchDistriklolLocation("Rumah Kiko").environmentId, "living_room");
  assert.equal(matchDistriklolLocation("Ruang Tamu").environmentId, "living_room");
  assert.equal(matchDistriklolLocation("Halaman depan").environmentId, "house_yard");
});

test("locationMatcher: truly ambiguous equal-priority ties fall back safely instead of alphabetical tie-break", () => {
  // Tier 1 tie: 'teras' (house_yard, len 5) vs 'dapur' (living_room, len 5)
  const tie1 = matchDistriklolLocation("Teras atau dapur");
  assert.equal(tie1.environmentId, DEFAULT_DISTRIKLOL_ENVIRONMENT);
  assert.equal(tie1.isFallback, true);
  assert.equal(tie1.matchedKeyword, null);

  // Tier 1 tie: 'warung' (shop_warung, len 6) vs 'satpam' (guard_post, len 6)
  const tie2 = matchDistriklolLocation("Warung dekat satpam");
  assert.equal(tie2.environmentId, DEFAULT_DISTRIKLOL_ENVIRONMENT);
  assert.equal(tie2.isFallback, true);
  assert.equal(tie2.matchedKeyword, null);

  // Tier 2 tie: 'jalan' (sidewalk_street, len 5) vs 'rumah' (living_room, len 5)
  const tie3 = matchDistriklolLocation("Jalan di rumah");
  assert.equal(tie3.environmentId, DEFAULT_DISTRIKLOL_ENVIRONMENT);
  assert.equal(tie3.isFallback, true);
  assert.equal(tie3.matchedKeyword, null);
});

test("locationMatcher: unknown, empty, and non-string locations fall back safely", () => {
  for (const input of ["Planet Mars 3000", "", "   ", null, undefined, 123]) {
    const res = matchDistriklolLocation(input);
    assert.equal(res.environmentId, DEFAULT_DISTRIKLOL_ENVIRONMENT);
    assert.equal(res.isFallback, true);
    assert.equal(res.matchedKeyword, null);
  }
});

// =============================================================================
// 2. Puppet Motion Primitives Tests
// =============================================================================

test("puppetMotion: deterministic across identical frames and responsive to frame/expression/speech", () => {
  const input = {
    frame: 18,
    fps: 30,
    sceneProgress: 0.3,
    variantId: "marah_berapi",
    isSpeaking: true,
  };
  const a = evaluatePuppetMotion(input);
  const b = evaluatePuppetMotion(input);
  assert.deepEqual(a, b);

  // Speaking bobbing vs silent
  const speaking = computeSpeechBobbing(0.11, true);
  const silent = computeSpeechBobbing(0.11, false);
  assert.ok(speaking.translateYPx < 0);
  assert.equal(silent.translateYPx, 0);

  // Entrance anticipation vs settled
  const squash = computeAnticipationEntrance(0.01);
  const settled = computeAnticipationEntrance(0.5);
  assert.ok(squash.scaleY < 1);
  assert.equal(settled.scaleY, 1);
  assert.equal(settled.translateYPx, 0);

  // Idle breathing varies across frames
  const breath0 = computeIdleBreathing(0);
  const breathPeak = computeIdleBreathing(0.55);
  assert.notEqual(breath0.scaleY, breathPeak.scaleY);

  // Expression differentiation
  const angry = computeExpressionMotion("marah_berapi", 0.03, 0.4);
  const resigned = computeExpressionMotion("pasrah", 0.5, 0.5);
  const deadpan = computeExpressionMotion("datar", 0.5, 0.5);
  assert.notEqual(angry.translateXPx, 0);
  assert.ok(resigned.translateYPx > 0);
  assert.equal(deadpan.translateXPx, 0);
  assert.equal(deadpan.translateYPx, 0);
});

test("puppetMotion: invalid inputs (NaN, Infinity, negative) stay finite and clamped", () => {
  for (const bad of [
    { frame: Number.NaN, fps: 0, sceneProgress: Number.POSITIVE_INFINITY, variantId: "marah_berapi", isSpeaking: true },
    { frame: -999, fps: -30, sceneProgress: -5, variantId: null, isSpeaking: false },
    { frame: 10_000_000, fps: Number.NaN, sceneProgress: 99, variantId: "kaget_melotot", isSpeaking: true },
  ]) {
    const st = evaluatePuppetMotion(bad);
    assert.ok(Number.isFinite(st.translateXPx));
    assert.ok(Number.isFinite(st.translateYPx));
    assert.ok(Number.isFinite(st.scaleX));
    assert.ok(Number.isFinite(st.scaleY));
    assert.ok(Number.isFinite(st.rotateDeg));
    assert.ok(Number.isFinite(st.shadowScaleX));
    assert.ok(Number.isFinite(st.shadowOpacity));
    assert.ok(st.scaleX >= 0.75 && st.scaleX <= 1.25);
    assert.ok(st.scaleY >= 0.75 && st.scaleY <= 1.25);
    assert.ok(st.rotateDeg >= -15 && st.rotateDeg <= 15);
  }
});

// =============================================================================
// 3. Distriklol ViewModel Tests
// =============================================================================

test("viewModel: valid Distriklol props resolve scenes, characters, accessories, locations, and speech", () => {
  const props = makeDistriklolProps();

  // Frame 12 (t=0.4s): Scene 0 Kiko kaget_melotot, house_yard, speaking "Loh"
  const vm0 = buildDistriklolFrameViewModel(props, 12, 30);
  assert.equal(vm0.episodeTag, "DISTRIKLOL // EP #07");
  assert.equal(vm0.audioFileName, "final_audio.mp3");
  assert.equal(vm0.timelineState.sceneIndex, 0);
  assert.equal(vm0.locationMatch.environmentId, "house_yard");
  assert.equal(vm0.character.characterId, "kiko");
  assert.equal(vm0.character.variantId, "kaget_melotot");
  assert.equal(
    vm0.character.characterPublicPath,
    "assets/distriklol/characters/kiko/kaget_melotot.svg"
  );
  assert.equal(vm0.character.accessoryPublicPath, null);
  assert.equal(vm0.subtitle.activeWordText, "Loh");
  assert.equal(vm0.subtitle.isSpeaking, true);

  // Frame 75 (t=2.5s): Scene 1 Pak Kumis + Satpam accessory, shop_warung, speaking "bisa?!"
  const vm1 = buildDistriklolFrameViewModel(props, 75, 30);
  assert.equal(vm1.timelineState.sceneIndex, 1);
  assert.equal(vm1.locationMatch.environmentId, "shop_warung");
  assert.equal(vm1.character.characterId, "pak_kumis");
  assert.equal(vm1.character.accessoryId, "satpam");
  assert.equal(
    vm1.character.accessoryPublicPath,
    "assets/distriklol/accessories/satpam.svg"
  );
  assert.equal(vm1.subtitle.activeWordText, "bisa?!");

  // Frame 105 (t=3.5s): silence gap -> isSpeaking false, no wrong word shown
  const vmGap = buildDistriklolFrameViewModel(props, 105, 30);
  assert.equal(vmGap.subtitle.activeWordText, null);
  assert.equal(vmGap.subtitle.isSpeaking, false);

  // Determinism check
  assert.deepEqual(
    buildDistriklolFrameViewModel(props, 75, 30),
    vm1
  );
  assert.equal(formatDistriklolEpisodeTag(12), "DISTRIKLOL // EP #12");
});

test("viewModel: handles DEFAULT_SMOKE_RENDER_PROPS, null input, and blocks unsafe paths", () => {
  const emptyVm = buildDistriklolFrameViewModel(DEFAULT_SMOKE_RENDER_PROPS, 0, 30);
  assert.equal(emptyVm.episodeTag, "DISTRIKLOL // EP #00");
  assert.equal(emptyVm.audioFileName, null);
  assert.equal(emptyVm.locationMatch.environmentId, "sidewalk_street");
  assert.equal(emptyVm.locationMatch.isFallback, true);
  assert.equal(emptyVm.character.characterPublicPath, null);

  const nullVm = buildDistriklolFrameViewModel(null, -10, 0);
  assert.equal(nullVm.timelineState.scene, null);
  assert.ok(Number.isFinite(nullVm.puppetMotion.scaleX));

  // Unsafe paths must be rejected to null
  const badProps = makeDistriklolProps({
    audio: {
      localPath: "file:///C:/secret.mp3",
      timestampsPath: "timestamps.json",
      durationSec: 6.0,
      voiceId: "id-ID-ArdiNeural",
      wordCount: 0,
    },
  });
  badProps.timeline[0].assets!.characterAsset.publicPath = "../escape.svg";
  badProps.timeline[1].assets!.accessoryAsset!.publicPath = "https://evil.example/satpam.svg";

  const vmBad0 = buildDistriklolFrameViewModel(badProps, 10, 30);
  const vmBad1 = buildDistriklolFrameViewModel(badProps, 70, 30);
  assert.equal(vmBad0.audioFileName, null);
  assert.equal(vmBad0.character.characterPublicPath, null);
  assert.equal(vmBad1.character.accessoryPublicPath, null);
});

// =============================================================================
// 4. Step 2B — Scene Config, Environment Selection & 3D Camera Rig Tests
// =============================================================================

test("sceneConfig: environment IDs are consistent with locationMatcher and fall back safely", () => {
  assert.deepEqual(DISTRIKLOL_ENVIRONMENT_IDS, [
    "house_yard",
    "living_room",
    "shop_warung",
    "guard_post",
    "sidewalk_street",
  ]);
  for (const id of DISTRIKLOL_ENVIRONMENT_IDS) {
    assert.equal(resolveSafeEnvironmentId(id), id);
  }
  for (const invalid of ["unknown_place", "", null, undefined, 42]) {
    assert.equal(
      resolveSafeEnvironmentId(invalid),
      DEFAULT_DISTRIKLOL_ENVIRONMENT
    );
  }
  assert.equal(GROUND_Y, 0);
  assert.ok(CONTACT_SHADOW_POSITION[1] > GROUND_Y);
  assert.equal(THREE_CANVAS_DPR, 1);
  assert.ok(MAX_SHADOW_MAP_SIZE <= 1024);
});

test("sceneConfig: 3D camera rig calculation is deterministic, responsive, and finite on invalid inputs", () => {
  const staticCam = evaluateCameraMotion("Static", 0.5);
  const rigStaticA = computeDistriklolCameraRig(staticCam);
  const rigStaticB = computeDistriklolCameraRig(staticCam);
  assert.deepEqual(rigStaticA, rigStaticB);
  assert.deepEqual(rigStaticA.position, [...BASE_CAMERA_POSITION]);
  assert.equal(rigStaticA.fov, BASE_CAMERA_FOV);

  // Close-Up (scale 1.12) dollies closer on Z than Wide Shot (scale 0.96)
  const closeUpRig = computeDistriklolCameraRig(evaluateCameraMotion("Close-Up", 1.0));
  const wideRig = computeDistriklolCameraRig(evaluateCameraMotion("Wide Shot", 0.0));
  assert.ok(closeUpRig.position[2] < rigStaticA.position[2]);
  assert.ok(wideRig.position[2] > rigStaticA.position[2]);

  // Invalid / NaN / Infinity inputs stay finite and clamped
  for (const bad of [
    null,
    undefined,
    { scale: Number.NaN, translateXPct: Number.POSITIVE_INFINITY, translateYPct: Number.NEGATIVE_INFINITY },
    { scale: 999, translateXPct: -999, translateYPct: 999 },
  ]) {
    const rig = computeDistriklolCameraRig(bad);
    assert.ok(rig.position.every((n) => Number.isFinite(n)));
    assert.ok(rig.lookAt.every((n) => Number.isFinite(n)));
    assert.ok(rig.position[2] >= 5.8 && rig.position[2] <= 9.0);
  }
});

// =============================================================================
// 5. Step 2C — All Kiko Expressions, Pak Kumis Overlays & Subtitle Frame Boundaries
// =============================================================================

test("step2c: all 8 Kiko expressions switch cleanly with consistent 512x768 proportions", () => {
  const kikoExpressions = [
    "datar",
    "kaget_melotot",
    "mata_bintang",
    "nangis_1_tetes",
    "marah_berapi",
    "keringat_dingin",
    "senyum_pede",
    "pasrah",
  ] as const;

  const timeline = kikoExpressions.map((expr, idx) => ({
    sceneIndex: idx,
    startSec: idx * 1.0,
    endSec: (idx + 1) * 1.0,
    durationSec: 1.0,
    originalDurationSec: 1.0,
    timeRange: `${idx}-${idx + 1}`,
    location: "Halaman depan rumah Kiko",
    character: "Kiko",
    expressionOrPose: expr,
    camera: "Medium Shot",
    highlightText: expr.toUpperCase(),
    assets: {
      characterId: "kiko",
      characterName: "Kiko",
      variantId: expr,
      characterAsset: {
        assetId: expr,
        publicPath: `assets/distriklol/characters/kiko/${expr}.svg`,
        format: "svg" as const,
        width: 512,
        height: 768,
        hasAlpha: false,
      },
      accessoryId: null,
      accessoryAsset: null,
      usedCharacterFallback: false,
      usedVariantFallback: false,
      fallbackReasons: [],
    },
  }));

  const props = makeDistriklolProps({
    video: { width: 1080, height: 1920, fps: 30, durationSec: 8.0, totalFrames: 240 },
    timeline,
  });

  kikoExpressions.forEach((expr, idx) => {
    const vm = buildDistriklolFrameViewModel(props, idx * 30 + 15, 30);
    assert.equal(vm.character.characterId, "kiko");
    assert.equal(vm.character.variantId, expr);
    assert.equal(
      vm.character.characterPublicPath,
      `assets/distriklol/characters/kiko/${expr}.svg`
    );
    assert.equal(vm.character.width, 512);
    assert.equal(vm.character.height, 768);
    assert.equal(vm.character.accessoryPublicPath, null);
  });
});

test("step2c: all 4 Pak Kumis overlays resolve alongside base SVG without layout shift", () => {
  const accessories = ["pak_rt", "penjual", "satpam", "bos_kasir"] as const;
  const timeline = accessories.map((acc, idx) => ({
    sceneIndex: idx,
    startSec: idx * 1.0,
    endSec: (idx + 1) * 1.0,
    durationSec: 1.0,
    originalDurationSec: 1.0,
    timeRange: `${idx}-${idx + 1}`,
    location: "Pos satpam",
    character: `Pak Kumis (${acc})`,
    expressionOrPose: "base",
    camera: "Static",
    highlightText: acc.toUpperCase(),
    assets: {
      characterId: "pak_kumis",
      characterName: "Pak Kumis",
      variantId: "base",
      characterAsset: {
        assetId: "base",
        publicPath: "assets/distriklol/characters/pak_kumis/base.svg",
        format: "svg" as const,
        width: 512,
        height: 768,
        hasAlpha: false,
      },
      accessoryId: acc,
      accessoryAsset: {
        assetId: acc,
        publicPath: `assets/distriklol/accessories/${acc}.svg`,
        format: "svg" as const,
        width: 512,
        height: 768,
        hasAlpha: false,
      },
      usedCharacterFallback: false,
      usedVariantFallback: false,
      fallbackReasons: [],
    },
  }));

  const props = makeDistriklolProps({
    video: { width: 1080, height: 1920, fps: 30, durationSec: 4.0, totalFrames: 120 },
    timeline,
  });

  accessories.forEach((acc, idx) => {
    const vm = buildDistriklolFrameViewModel(props, idx * 30 + 10, 30);
    assert.equal(vm.character.characterId, "pak_kumis");
    assert.equal(
      vm.character.characterPublicPath,
      "assets/distriklol/characters/pak_kumis/base.svg"
    );
    assert.equal(vm.character.accessoryId, acc);
    assert.equal(
      vm.character.accessoryPublicPath,
      `assets/distriklol/accessories/${acc}.svg`
    );
    assert.equal(vm.character.width, 512);
    assert.equal(vm.character.height, 768);
  });
});

test("step2c: active subtitle word respects exact frame boundaries (before, active, gap, after)", () => {
  const props = makeDistriklolProps();
  // Word 0: "Loh" (0.2s..0.6s -> frames 6..18 @ 30fps)
  assert.equal(buildDistriklolFrameViewModel(props, 3, 30).subtitle.activeWordText, null);
  assert.equal(buildDistriklolFrameViewModel(props, 9, 30).subtitle.activeWordText, "Loh");
  // Gap between 0.6s and 0.7s -> frame 19 (0.633s)
  assert.equal(buildDistriklolFrameViewModel(props, 19, 30).subtitle.activeWordText, null);
  // Word 1: "kok" (0.7s..1.1s -> frame 24 = 0.8s)
  assert.equal(buildDistriklolFrameViewModel(props, 24, 30).subtitle.activeWordText, "kok");
  // After last word (ends 4.7s -> frame 150 = 5.0s)
  assert.equal(buildDistriklolFrameViewModel(props, 150, 30).subtitle.activeWordText, null);
});

test("phase3.9-step2: viewModel drives unified rig3D and puppet25D from evaluateDistriklolCamera while preserving puppetMotion", () => {
  const props = makeDistriklolProps();
  props.timeline[0].camera = "Close-Up";
  props.timeline[1].camera = "Wide Shot";
  const vmClose = buildDistriklolFrameViewModel(props, 30, 30); // t=1.0s (Scene 0: Close-Up)
  const vmWide = buildDistriklolFrameViewModel(props, 90, 30); // t=3.0s (Scene 1: Wide Shot)

  assert.equal(vmClose.cameraState.activePreset, "close_up");
  assert.equal(vmWide.cameraState.activePreset, "wide_shot");

  // rig3D and puppet25D move coherently from the single evaluator
  assert.ok(vmClose.cameraState.puppet25D.scale > vmWide.cameraState.puppet25D.scale);
  assert.ok(vmClose.cameraState.rig3D.position[2] < vmWide.cameraState.rig3D.position[2]);
  assert.ok(vmClose.cameraState.puppet25D.cssTransform.includes("scale("));

  // Existing puppetMotion (breathing / speech bobbing / shadow) remains intact
  assert.ok(vmClose.puppetMotion.cssTransform.includes("translate3d("));
  assert.ok(Number.isFinite(vmClose.puppetMotion.shadowScaleX));
  assert.ok(Number.isFinite(vmClose.puppetMotion.shadowOpacity));

  // New camera string presets resolve via legacyCamera without requiring cameraPlan
  const snapProps = makeDistriklolProps();
  snapProps.timeline[0].camera = "Snap Zoom";
  snapProps.timeline[1].camera = "Off Center Left";
  const vmSnapHold = buildDistriklolFrameViewModel(snapProps, 45, 30);
  const vmOffLeft = buildDistriklolFrameViewModel(snapProps, 90, 30);
  assert.equal(vmSnapHold.cameraState.activePreset, "snap_zoom_in");
  assert.equal(vmSnapHold.cameraState.isHolding, true);
  assert.equal(vmOffLeft.cameraState.activePreset, "off_center_left");
  assert.ok(vmOffLeft.cameraState.puppet25D.translateXPx < -90);
});

test("phase3.9-step3: Option C+ layoutConfig enforces cross-platform safe zones and calibrated 3D ground lookAt", () => {
  // Character Option C+ constants
  assert.equal(CHARACTER_DISPLAY_HEIGHT, 780);
  assert.equal(CHARACTER_BOTTOM_PX, 595);
  assert.equal(CHARACTER_TRANSFORM_ORIGIN, "50% 94%");

  // Subtitle Option C+ safe zone (clear of 440px bottom UI & 170px right rail)
  assert.equal(SUBTITLE_SAFE_BOTTOM_PX, 450);
  assert.equal(SUBTITLE_LEFT_PX, 90);
  assert.equal(SUBTITLE_RIGHT_PX, 170);
  assert.equal(SUBTITLE_FONT_SIZE, 64);

  // Top HUD Option C+ safe zone (clear of top overlays & right rail)
  assert.equal(TOP_HUD_TOP_PX, 225);
  assert.equal(TOP_HUD_LEFT_PX, 64);
  assert.equal(TOP_HUD_RIGHT_PX, 170);

  // Vertical separation: character sits comfortably above subtitle safe bottom
  assert.ok(CHARACTER_BOTTOM_PX > SUBTITLE_SAFE_BOTTOM_PX + 100);

  // Calibrated 3D ground camera lookAt for raised Option C+ character
  assert.equal(BASE_CAMERA_LOOK_AT[1], 0.45);
});

test("phase3.9-step4a: ViewModel forwards active scene cameraPlan to evaluator, overrides legacyCamera, and preserves legacy fallback", () => {
  // Scene 0 (0..2.0s): legacyCamera="Static", cameraPlan overrides with snap_zoom_in + subBeat
  // Scene 1 (2.0..5.0s): NO cameraPlan, legacyCamera="Wide Shot" -> must NOT inherit Scene 0 cameraPlan
  const props = makeDistriklolProps();
  props.timeline[0].camera = "Static";
  props.timeline[0].cameraPlan = {
    preset: "snap_zoom_in",
    easing: "snap_out",
    holdRatio: 0.7,
    subBeats: [{ atProgress: 0.6, preset: "reaction_shake", durationSec: 0.5 }],
  };
  props.timeline[1].camera = "Wide Shot";
  delete props.timeline[1].cameraPlan;

  // Frame 24 (t=0.8s, progress=0.4 in Scene 0): snap_zoom_in active & holding, overriding "Static"
  const vmS0Snap = buildDistriklolFrameViewModel(props, 24, 30);
  assert.equal(vmS0Snap.timelineState.sceneIndex, 0);
  assert.equal(vmS0Snap.cameraState.activePreset, "snap_zoom_in");
  assert.equal(vmS0Snap.cameraState.usedFallback, false);
  assert.equal(vmS0Snap.cameraState.isHolding, true);
  assert.ok(vmS0Snap.cameraState.puppet25D.scale > 1.2);
  assert.ok(vmS0Snap.cameraState.rig3D.position[2] < BASE_CAMERA_POSITION[2] - 1.5);

  // Frame 42 (t=1.4s, progress=0.7 in Scene 0): subBeat reaction_shake activates
  const vmS0SubBeat = buildDistriklolFrameViewModel(props, 42, 30);
  assert.equal(vmS0SubBeat.cameraState.activePreset, "reaction_shake");
  assert.equal(vmS0SubBeat.cameraState.activeSubBeatIndex, 0);
  assert.ok(Number.isFinite(vmS0SubBeat.cameraState.puppet25D.rotateDeg));

  // Frame 90 (t=3.0s in Scene 1): no cameraPlan -> falls back cleanly to Scene 1 legacy "Wide Shot"
  const vmS1Legacy = buildDistriklolFrameViewModel(props, 90, 30);
  assert.equal(vmS1Legacy.timelineState.sceneIndex, 1);
  assert.equal(vmS1Legacy.cameraState.activePreset, "wide_shot");
  assert.equal(vmS1Legacy.cameraState.usedFallback, false);
  assert.ok(vmS1Legacy.cameraState.puppet25D.scale < 1.0);
  assert.ok(vmS1Legacy.cameraState.rig3D.position[2] > BASE_CAMERA_POSITION[2]);

  // Array/malformed cameraPlan on active scene does not crash and falls back to legacyCamera
  const badPlanProps = makeDistriklolProps();
  badPlanProps.timeline[0].camera = "Close-Up";
  (badPlanProps.timeline[0] as unknown as Record<string, unknown>).cameraPlan = [
    "not-an-object",
  ];
  const vmBadPlan = buildDistriklolFrameViewModel(badPlanProps, 30, 30);
  assert.equal(vmBadPlan.cameraState.activePreset, "close_up");
  assert.equal(vmBadPlan.cameraState.usedFallback, false);
  assert.ok(Number.isFinite(vmBadPlan.cameraState.puppet25D.scale));
  assert.ok(vmBadPlan.cameraState.rig3D.position.every((n) => Number.isFinite(n)));
});
