import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { RenderProps } from "../src/contracts";
import { buildHybrid25DFrameState } from "../src/distriklol/hybrid25d/adapter";
import {
  HYBRID25D_ENVIRONMENT_IDS,
  listHybrid25DEnvironments,
  resolveHybrid25DEnvironment,
} from "../src/distriklol/hybrid25d/environmentRegistry";
import {
  DEFAULT_PAK_KUMIS_VARIANT,
  PAK_KUMIS_EYE_SAFE_ZONE,
  PAK_KUMIS_MOUTH_SAFE_ZONE,
  PAK_KUMIS_SUPPORTED_VARIANTS,
  PakKumisHybridRigSvg,
  getPakKumisVariantSpec,
  rectsOverlap,
  resolvePakKumisAccessoryVariant,
} from "../src/distriklol/hybrid25d/pakKumisVariants";
import { HYBRID25D_ACTOR_IDS } from "../src/distriklol/hybrid25d/types";
import { ALL_VISEME_IDS, type RigPoseState } from "../src/distriklol/prototype/types";

const NEUTRAL_POSE: RigPoseState = {
  torsoTiltDeg: 0,
  torsoTranslateY: 0,
  squashX: 1,
  stretchY: 1,
  headTiltDeg: 0,
  headTranslateY: 0,
  leftUpperArmDeg: 0,
  leftForearmDeg: 0,
  rightUpperArmDeg: 0,
  rightForearmDeg: 0,
  leftThighDeg: 0,
  leftShinDeg: 0,
  rightThighDeg: 0,
  rightShinDeg: 0,
  drawstringSwayDeg: 0,
};

function createProductionPropsForLocation(
  location: string,
  accessoryId?: string | null
): RenderProps {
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
        location,
        character: "Pak Kumis",
        expressionOrPose: "tegas",
        camera: "medium_shot",
        highlightText: "HALO WARGA",
      },
    ],
    timeline: [
      {
        sceneIndex: 0,
        startSec: 0,
        endSec: 3,
        durationSec: 3,
        originalDurationSec: 3,
        timeRange: "00:00-00:03",
        location,
        character: "Pak Kumis",
        expressionOrPose: "tegas",
        camera: "medium_shot",
        highlightText: "HALO WARGA",
        ...(accessoryId !== undefined
          ? {
              assets: {
                characterId: "pak_kumis",
                characterName: "Pak Kumis",
                variantId: "base",
                characterAsset: {
                  assetId: "pak_kumis_base",
                  publicPath: "assets/distriklol/characters/pak_kumis/base.svg",
                  format: "svg",
                  width: 512,
                  height: 768,
                  hasAlpha: true,
                },
                accessoryId,
                accessoryAsset: null,
                usedCharacterFallback: false,
                usedVariantFallback: false,
                fallbackReasons: [],
              },
            }
          : {}),
      },
    ],
    words: [
      { word: "Halo", offsetTicks: 2000000, durationTicks: 8000000, startSec: 0.2, endSec: 1.0, durationSec: 0.8 },
      { word: "warga", offsetTicks: 11000000, durationTicks: 9000000, startSec: 1.1, endSec: 2.0, durationSec: 0.9 },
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

test("3.6D [1-10]: all 5 environments exist with valid anchors, finite lighting, safe fallback, and immutability", () => {
  const all = listHybrid25DEnvironments();
  assert.equal(all.length, 5);
  assert.deepEqual(
    all.map((e) => e.id),
    [...HYBRID25D_ENVIRONMENT_IDS]
  );

  for (const env of all) {
    assert.ok(env.label.length > 0);
    assert.ok(env.description.length > 0);
    assert.ok(env.props.length >= 3);

    // 3-6. Every environment has valid finite anchors for Kiko, Pak Kumis, and Bara
    for (const actorId of HYBRID25D_ACTOR_IDS) {
      const anchor = env.actors[actorId];
      assert.equal(anchor.actorId, actorId);
      assert.equal(anchor.groundPos[1], anchor.groundY);
      assert.ok(anchor.worldHeight > 2.0 && anchor.worldHeight < 3.0);
      assert.ok(anchor.shadowRadiusX > 0 && anchor.shadowRadiusZ > 0);
    }

    // Actors must not overlap each other on X/Z
    assert.ok(env.actors.kiko.groundPos[0] < env.actors.bara.groundPos[0]);
    assert.ok(env.actors.bara.groundPos[0] < env.actors.pak_kumis.groundPos[0]);

    // 7. Balanced, finite lighting intensities
    assert.ok(env.lighting.ambientIntensity >= 0.2 && env.lighting.ambientIntensity <= 0.6);
    assert.ok(env.lighting.directionalIntensity >= 0.7 && env.lighting.directionalIntensity <= 1.4);
    assert.ok(env.lighting.hemisphereIntensity >= 0.5 && env.lighting.hemisphereIntensity <= 1.1);
    assertAllNumbersFinite(env, `env_${env.id}`);
  }

  // 8-9. Fallback on unknown or invalid environmentId
  const unknownEnv = resolveHybrid25DEnvironment("planet_mars_99");
  assert.equal(unknownEnv.config.id, "sidewalk_street");
  assert.equal(unknownEnv.usedEnvironmentFallback, true);

  const nullEnv = resolveHybrid25DEnvironment(null);
  assert.equal(nullEnv.config.id, "sidewalk_street");
  assert.equal(nullEnv.usedEnvironmentFallback, true);

  // 10. Registry cannot be mutated through output adapter or returned config
  const props = createProductionPropsForLocation("Pos Satpam Portal Komplek");
  const state = buildHybrid25DFrameState(props, 15, 30);
  state.environment.actors.kiko.groundPos[0] = 9999;
  state.environment.lighting.ambientIntensity = 9999;
  const fresh = resolveHybrid25DEnvironment("guard_post");
  assert.notEqual(fresh.config.actors.kiko.groundPos[0], 9999);
  assert.notEqual(fresh.config.lighting.ambientIntensity, 9999);
});

test("3.6D [11-17]: staging anchors support 1/2/3 actors, grounding, billboard yaw, and speaker priority", () => {
  const locations = [
    ["Pos Satpam", "guard_post"],
    ["Halaman Rumah", "house_yard"],
    ["Ruang Tamu", "living_room"],
    ["Warung Kopi", "shop_warung"],
    ["Trotoar Distrik", "sidewalk_street"],
  ] as const;

  for (const [loc, expectedEnv] of locations) {
    const props = createProductionPropsForLocation(loc);

    // 11. Solo Kiko (no verified speaker -> only Kiko visible)
    const solo = buildHybrid25DFrameState(props, 15, 30);
    assert.equal(solo.environmentId, expectedEnv);
    assert.equal(solo.actors.kiko.visible, true);
    assert.equal(solo.actors.pak_kumis.visible, false);
    assert.equal(solo.actors.bara.visible, false);

    // 12-17. Multi-character with verified Pak Kumis speaker -> grounding, yaw, and speaker priority intact
    const multi = buildHybrid25DFrameState(props, 15, 30, {
      speakerTimeline: [{ speaker: "pak_kumis", startSec: 0, endSec: 3 }],
    });
    assert.equal(multi.speaker.activeSpeaker, "pak_kumis");
    assert.equal(multi.actors.pak_kumis.isSpeaking, true);
    assert.equal(multi.actors.kiko.isSpeaking, false);
    assert.equal(multi.actors.bara.isSpeaking, false);

    for (const id of HYBRID25D_ACTOR_IDS) {
      const slot = multi.actors[id];
      const expectedGroundY = multi.environment.actors[id].groundY;
      assert.equal(slot.transform.shoeSoleWorldY, expectedGroundY);
      assert.ok(Number.isFinite(slot.transform.billboardYawRad));
      assert.ok(Math.abs(slot.transform.billboardYawRad) < Math.PI / 2);
    }
  }
});

test("3.6D [18-26]: all 4 Pak Kumis variants resolve, fallback to satpam, clear eye/mouth zones, and preserve visemes & identity", () => {
  assert.deepEqual([...PAK_KUMIS_SUPPORTED_VARIANTS], ["satpam", "pak_rt", "pedagang", "bos"]);
  assert.equal(DEFAULT_PAK_KUMIS_VARIANT, "satpam");

  // 18-21. All 4 variants resolve cleanly
  for (const variant of PAK_KUMIS_SUPPORTED_VARIANTS) {
    const res = resolvePakKumisAccessoryVariant(variant);
    assert.equal(res.variant, variant);
    assert.equal(res.usedVariantFallback, false);

    // 23-24. Accessories NEVER overlap eyes or mouth safe zones
    const spec = getPakKumisVariantSpec(variant);
    if (spec.headwearBounds) {
      assert.equal(
        rectsOverlap(spec.headwearBounds, PAK_KUMIS_EYE_SAFE_ZONE),
        false,
        `${variant} headwear overlaps eyes`
      );
      assert.equal(
        rectsOverlap(spec.headwearBounds, PAK_KUMIS_MOUTH_SAFE_ZONE),
        false,
        `${variant} headwear overlaps mouth`
      );
    }
    if (spec.chestBounds) {
      assert.equal(
        rectsOverlap(spec.chestBounds, PAK_KUMIS_EYE_SAFE_ZONE),
        false,
        `${variant} chest accessory overlaps eyes`
      );
      assert.equal(
        rectsOverlap(spec.chestBounds, PAK_KUMIS_MOUTH_SAFE_ZONE),
        false,
        `${variant} chest accessory overlaps mouth`
      );
    }

    // 25-26. All 8 visemes render cleanly and preserve Pak Kumis base identity (mustache + head)
    for (const viseme of ALL_VISEME_IDS) {
      const markup = renderToStaticMarkup(
        React.createElement(PakKumisHybridRigSvg, {
          accessoryVariant: variant,
          pose: NEUTRAL_POSE,
          face: {
            expression: "tegas",
            viseme,
            jawOpen: viseme === "REST" ? 0 : 0.6,
            blinkProgress: 0,
            gaze: { x: 0, y: 0 },
          },
        })
      );
      assert.ok(markup.includes(`data-pak-kumis-variant="${variant}"`));
      // Base signature mustache path from PakKumisRigSvg.tsx preserved
      assert.ok(markup.includes("M192 298 C206 272 238 272 256 286"));
    }
  }

  // 22. Unknown variant falls back deterministically to satpam
  const unknownVar = resolvePakKumisAccessoryVariant("astronot_tidak_dikenal");
  assert.equal(unknownVar.variant, "satpam");
  assert.equal(unknownVar.usedVariantFallback, true);
});

test("3.6D [27-32]: adapter integration, unknown variant fallback, determinism, zero mutation, and 3.6A-3.6C compatibility", () => {
  const warungProps = createProductionPropsForLocation("Warung Kopi Distrik", "pedagang");
  const snapshot = JSON.stringify(warungProps);

  const a = buildHybrid25DFrameState(warungProps, 15, 30, {
    speakerTimeline: [{ speaker: "pak_kumis", startSec: 0, endSec: 3 }],
  });
  const b = buildHybrid25DFrameState(warungProps, 15, 30, {
    speakerTimeline: [{ speaker: "pak_kumis", startSec: 0, endSec: 3 }],
  });

  // 27-28. Environment & accessory variant propagate into frame state
  assert.equal(a.environmentId, "shop_warung");
  assert.equal(a.environment.id, "shop_warung");
  assert.equal(a.actors.pak_kumis.accessoryVariant, "pedagang");
  assert.equal(a.actors.kiko.accessoryVariant, "none");
  assert.equal(a.actors.bara.accessoryVariant, "none");
  assert.equal(a.usedFallback, false);

  // Unknown accessory variant propagates usedFallback = true and defaults to satpam
  const badVarState = buildHybrid25DFrameState(warungProps, 15, 30, {
    pakKumisAccessoryVariant: "profesi_tidak_valid",
  });
  assert.equal(badVarState.actors.pak_kumis.accessoryVariant, "satpam");
  assert.equal(badVarState.usedFallback, true);

  // 29-31. Finite numbers, determinism, and zero input mutation
  assertAllNumbersFinite(a);
  assertAllNumbersFinite(badVarState);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(warungProps), snapshot);

  // 32. 3.6B speaker gating & 3.6C camera mapping remain intact
  assert.equal(a.speaker.activeSpeaker, "pak_kumis");
  assert.equal(a.cameraPreset, "medium_shot");
});

test("Increment 3.6M-G-H1: GuardPost & ShopWarung props sit inside 9:16 viewport and boom_barrier sits cleanly behind Bara", async () => {
  const { projectWorldPointToScreenXY } = await import(
    "../src/distriklol/prototype/hybrid3d/multiChar3dMath"
  );
  const { GuardPostEnv } = await import(
    "../src/distriklol/scene/environments/GuardPostEnv"
  );
  const { ShopWarungEnv } = await import(
    "../src/distriklol/scene/environments/ShopWarungEnv"
  );

  // 1. GuardPost registry & viewport visibility check
  const guardEnv = resolveHybrid25DEnvironment("guard_post").config;
  const barrier = guardEnv.props.find((p) => p.propId === "boom_barrier");
  const gallon = guardEnv.props.find((p) => p.propId === "water_gallon");
  const cone = guardEnv.props.find((p) => p.propId === "traffic_cone");
  assert.ok(barrier && gallon && cone, "GuardPost must define boom_barrier, water_gallon, and traffic_cone");
  assert.ok(
    barrier.position[2] < guardEnv.actors.bara.groundPos[2] - 0.5,
    `boom_barrier (z=${barrier.position[2]}) must sit cleanly behind Bara (z=${guardEnv.actors.bara.groundPos[2]})`
  );

  const guardState = buildHybrid25DFrameState(
    createProductionPropsForLocation("Pos Satpam Distrik"),
    15,
    30,
    { visibleActors: ["kiko", "pak_kumis", "bara"] }
  );
  const gallonScreen = projectWorldPointToScreenXY({
    worldPoint: [gallon.position[0], 0.3, gallon.position[2]],
    camera: guardState.camera,
  });
  const coneScreen = projectWorldPointToScreenXY({
    worldPoint: [cone.position[0], 0.3, cone.position[2]],
    camera: guardState.camera,
  });
  assert.ok(
    gallonScreen.x >= 40 && gallonScreen.x <= 1040 && gallonScreen.y >= 1150 && gallonScreen.y <= 1860,
    `water_gallon out of 9:16 foreground viewport: (${gallonScreen.x}, ${gallonScreen.y})`
  );
  assert.ok(
    coneScreen.x >= 40 && coneScreen.x <= 1040 && coneScreen.y >= 1150 && coneScreen.y <= 1860,
    `traffic_cone out of 9:16 foreground viewport: (${coneScreen.x}, ${coneScreen.y})`
  );

  // 2. ShopWarung registry & viewport visibility check
  const warungEnv = resolveHybrid25DEnvironment("shop_warung").config;
  const stool = warungEnv.props.find((p) => p.propId === "plastic_stool");
  assert.ok(stool, "ShopWarung must define plastic_stool");
  const warungState = buildHybrid25DFrameState(
    createProductionPropsForLocation("Warung Kopi Distrik"),
    15,
    30,
    { visibleActors: ["kiko", "pak_kumis", "bara"] }
  );
  const stoolScreen = projectWorldPointToScreenXY({
    worldPoint: [stool.position[0], 0.25, stool.position[2]],
    camera: warungState.camera,
  });
  assert.ok(
    stoolScreen.x >= 40 && stoolScreen.x <= 1040 && stoolScreen.y >= 1150 && stoolScreen.y <= 1860,
    `plastic_stool out of 9:16 foreground viewport: (${stoolScreen.x}, ${stoolScreen.y})`
  );

  // 3. Component structure check (React element tree renders cleanly with expected prop groups)
  const guardTree = JSON.stringify(GuardPostEnv({}));
  assert.ok(guardTree.includes("prop-water-gallon"));
  assert.ok(guardTree.includes("prop-traffic-cone"));
  assert.ok(guardTree.includes("prop-boom-barrier"));

  const warungTree = JSON.stringify(ShopWarungEnv({}));
  assert.ok(warungTree.includes("prop-plastic-stool-left"));
  assert.ok(warungTree.includes("prop-plastic-stool-right"));
  assert.ok(warungTree.includes("prop-warung-signboard"));
});

test("Increment 3.6M-G-H3E: Pak Kumis accessory alias compatibility ('penjual' -> 'pedagang')", () => {
  // 1. Explicit alias 'penjual' resolves to canonical 'pedagang' without fallback
  const aliasRes = resolvePakKumisAccessoryVariant("penjual");
  assert.equal(aliasRes.variant, "pedagang");
  assert.equal(aliasRes.spec.id, "pedagang");
  assert.equal(aliasRes.usedVariantFallback, false);

  const aliasTrimmedRes = resolvePakKumisAccessoryVariant("  Penjual  ");
  assert.equal(aliasTrimmedRes.variant, "pedagang");
  assert.equal(aliasTrimmedRes.usedVariantFallback, false);

  // 2. Canonical 'pedagang' remains 'pedagang'
  const pedagangRes = resolvePakKumisAccessoryVariant("pedagang");
  assert.equal(pedagangRes.variant, "pedagang");
  assert.equal(pedagangRes.usedVariantFallback, false);

  // 3. Canonical 'satpam' remains 'satpam'
  const satpamRes = resolvePakKumisAccessoryVariant("satpam");
  assert.equal(satpamRes.variant, "satpam");
  assert.equal(satpamRes.usedVariantFallback, false);

  // 4. Unknown alias preserves deterministic fallback to 'satpam' with usedVariantFallback = true
  const unknownRes = resolvePakKumisAccessoryVariant("kasir_tidak_dikenal");
  assert.equal(unknownRes.variant, "satpam");
  assert.equal(unknownRes.usedVariantFallback, true);

  // 5 & 7. Real Ekko visibleActorAssets ('penjual') in shop_warung resolves Pak Kumis to 'pedagang'
  // while Kiko and Bara remain completely unaffected
  const baseWarung = createProductionPropsForLocation("Warung Kopi Distrik");
  const dummyAsset = {
    assetId: "base",
    format: "svg" as const,
    hasAlpha: false,
    height: 768,
    publicPath: "assets/distriklol/characters/pak_kumis/base.svg",
    width: 512,
  };
  baseWarung.timeline[0].visibleActors = ["kiko", "pak_kumis", "bara"];
  baseWarung.timeline[0].assets = {
    characterId: "bara",
    characterName: "Bara",
    variantId: "datar",
    accessoryId: null,
    characterAsset: dummyAsset,
    accessoryAsset: null,
    usedCharacterFallback: false,
    usedVariantFallback: false,
    fallbackReasons: [],
    visibleActorAssets: [
      {
        actorId: "kiko",
        characterId: "kiko",
        characterName: "Kiko",
        variantId: "datar",
        accessoryId: null,
        characterAsset: dummyAsset,
        accessoryAsset: null,
        usedVariantFallback: false,
        fallbackReasons: [],
      },
      {
        actorId: "pak_kumis",
        characterId: "pak_kumis",
        characterName: "Pak Kumis",
        variantId: "base",
        accessoryId: "penjual",
        characterAsset: dummyAsset,
        accessoryAsset: null,
        usedVariantFallback: false,
        fallbackReasons: [],
      },
      {
        actorId: "bara",
        characterId: "bara",
        characterName: "Bara",
        variantId: "datar",
        accessoryId: null,
        characterAsset: dummyAsset,
        accessoryAsset: null,
        usedVariantFallback: false,
        fallbackReasons: [],
      },
    ],
  };

  const warungState = buildHybrid25DFrameState(baseWarung, 15, 30);
  assert.equal(warungState.environmentId, "shop_warung");
  assert.equal(warungState.actors.pak_kumis.accessoryVariant, "pedagang");
  assert.equal(warungState.actors.kiko.accessoryVariant, "none");
  assert.equal(warungState.actors.bara.accessoryVariant, "none");
  assert.equal(warungState.usedFallback, false);

  // Direct SVG render with 'penjual' alias produces canonical pedagang markup
  const markup = renderToStaticMarkup(
    React.createElement(PakKumisHybridRigSvg, {
      accessoryVariant: "penjual",
      pose: NEUTRAL_POSE,
      face: {
        expression: "datar",
        viseme: "REST",
        jawOpen: 0,
        blinkProgress: 0,
        gaze: { x: 0, y: 0 },
      },
    })
  );
  assert.ok(markup.includes('data-pak-kumis-variant="pedagang"'));

  // 6 & 7. guard_post with staged 'satpam' accessory remains 'satpam', Kiko/Bara unaffected
  const baseGuard = createProductionPropsForLocation("Pos Satpam Distrik", "satpam");
  baseGuard.timeline[0].visibleActors = ["kiko", "pak_kumis", "bara"];
  const guardState = buildHybrid25DFrameState(baseGuard, 15, 30);
  assert.equal(guardState.environmentId, "guard_post");
  assert.equal(guardState.actors.pak_kumis.accessoryVariant, "satpam");
  assert.equal(guardState.actors.kiko.accessoryVariant, "none");
  assert.equal(guardState.actors.bara.accessoryVariant, "none");
  assert.equal(guardState.usedFallback, false);
});
