import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type * as THREE from "three";
import { DISTRIKLOL_CAMERA_PRESETS } from "../src/distriklol/camera/evaluator";
import {
  Hybrid25DCompositionView,
  buildHybrid25DDiagnostics,
  type Hybrid25DCompositionProps,
} from "../src/distriklol/hybrid25d/Hybrid25DComposition";
import type { Hybrid25DSceneProps } from "../src/distriklol/hybrid25d/Hybrid25DScene";
import { PAK_KUMIS_SUPPORTED_VARIANTS } from "../src/distriklol/hybrid25d/pakKumisVariants";
import {
  SvgTextureCache,
  buildHybrid25DActorVisualKey,
} from "../src/distriklol/hybrid25d/svgTextureCache";
import {
  HYBRID25D_ACTOR_IDS,
  type Hybrid25DFrameState,
} from "../src/distriklol/hybrid25d/types";
import { PROTOTYPE_SUBTITLE_LAYOUT } from "../src/distriklol/prototype/KikoPrototypeComposition";
import { projectWorldPointToScreenXY } from "../src/distriklol/prototype/hybrid3d/multiChar3dMath";

/**
 * Generic non-EP9002 Production `RenderProps` fixture proving ZERO hard-coded
 * EP #9002 dependency in `Hybrid25DComposition`.
 */
function createGenericEpisodeProps(
  overrides?: Partial<Hybrid25DCompositionProps>
): Hybrid25DCompositionProps {
  return {
    schemaVersion: 1,
    episode: {
      id: "aaaa1111-bbbb-4ccc-8ddd-eeee22223333",
      channelSlug: "distriklol",
      episodeNumber: 42,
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
      localPath: "C:\\render_work\\ep042\\ep042_mix.mp3",
      timestampsPath: "C:\\render_work\\ep042\\timestamps.json",
      durationSec: 6.0,
      voiceId: "id-ID-ArdiNeural",
      wordCount: 4,
    },
    storyboard: [
      {
        index: 0,
        timeRange: "00:00-00:03",
        durationSec: 3.0,
        location: "Warung Kopi Distrik",
        character: "Kiko",
        expressionOrPose: "datar",
        camera: "wide_shot",
        highlightText: "KOPI PANAS",
      },
      {
        index: 1,
        timeRange: "00:03-00:06",
        durationSec: 3.0,
        location: "Halaman Rumah Kiko",
        character: "Pak Kumis",
        expressionOrPose: "tegas",
        camera: "medium_shot",
        highlightText: "BAYAR DULU",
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
        location: "Warung Kopi Distrik",
        character: "Kiko",
        expressionOrPose: "datar",
        camera: "wide_shot",
        highlightText: "KOPI PANAS",
      },
      {
        sceneIndex: 1,
        startSec: 3,
        endSec: 6,
        durationSec: 3,
        originalDurationSec: 3,
        timeRange: "00:03-00:06",
        location: "Halaman Rumah Kiko",
        character: "Pak Kumis",
        expressionOrPose: "tegas",
        camera: "medium_shot",
        highlightText: "BAYAR DULU",
      },
    ],
    words: [
      { word: "Bang", offsetTicks: 2000000, durationTicks: 6000000, startSec: 0.2, endSec: 0.8, durationSec: 0.6 },
      { word: "kopi", offsetTicks: 9000000, durationTicks: 7000000, startSec: 0.9, endSec: 1.6, durationSec: 0.7 },
      { word: "Bayar", offsetTicks: 32000000, durationTicks: 6000000, startSec: 3.2, endSec: 3.8, durationSec: 0.6 },
      { word: "dulu", offsetTicks: 39000000, durationTicks: 7000000, startSec: 3.9, endSec: 4.6, durationSec: 0.7 },
    ],
    ...overrides,
  };
}

function renderCompositionForTest(params: {
  props: Hybrid25DCompositionProps | null | undefined;
  frame: number;
  fps?: number;
  cache?: SvgTextureCache<THREE.CanvasTexture>;
}): {
  html: string;
  sceneProps: Hybrid25DSceneProps | null;
  frameState: Hybrid25DFrameState | null;
} {
  let capturedScene: Hybrid25DSceneProps | null = null;
  let capturedState: Hybrid25DFrameState | null = null;

  const html = renderToStaticMarkup(
    React.createElement(Hybrid25DCompositionView, {
      props: params.props,
      frame: params.frame,
      fps: params.fps ?? 30,
      width: 1080,
      height: 1920,
      textureCache: params.cache,
      renderScene: (sp, st) => {
        capturedScene = sp;
        capturedState = st;
        return React.createElement("div", {
          "data-mock-scene": "true",
          "data-env": sp.environment.id,
          "data-kiko-visible": String(sp.kiko.visible),
          "data-pk-visible": String(sp.pakKumis.visible),
          "data-bara-visible": String(sp.bara.visible),
        });
      },
      renderAudio: (fileName, startFrom) =>
        React.createElement("audio", {
          "data-hybrid25d-audio": fileName,
          "data-start-from": String(startFrom),
        }),
    })
  );

  return { html, sceneProps: capturedScene, frameState: capturedState };
}

test("3.6F [1-6]: composition accepts generic RenderProps, forwards frame/fps, handles empty/null safely, and cleans up cache", () => {
  const cache = new SvgTextureCache<THREE.CanvasTexture>(12);
  const props = createGenericEpisodeProps();

  // 1-4. Accepts non-EP9002 RenderProps and forwards frame=15, fps=30 -> 0.5s
  const { html, sceneProps, frameState } = renderCompositionForTest({
    props,
    frame: 15,
    fps: 30,
    cache,
  });

  assert.ok(html.includes('data-hybrid25d-composition="true"'));
  assert.ok(!html.includes("ep9002") && !html.includes("final_audio.mp3"));
  assert.ok(!html.includes('data-hybrid25d-diagnostics="true"'), "Diagnostics must be OFF by default");
  assert.ok(sceneProps !== null && frameState !== null);
  assert.equal(frameState.episode.episodeNumber, 42);
  assert.equal(frameState.timing.frame, 15);
  assert.equal(frameState.timing.fps, 30);

  // Diagnostics enabled explicitly
  const diagRes = renderCompositionForTest({
    props: createGenericEpisodeProps({ showDiagnostics: true }),
    frame: 15,
    fps: 30,
    cache,
  });
  assert.ok(diagRes.html.includes('data-hybrid25d-diagnostics="true"'));
  const diagObj = buildHybrid25DDiagnostics(frameState, cache.getStats());
  assert.equal(diagObj.environmentId, "shop_warung");
  assert.equal(diagObj.activeSpeaker, "none");

  // 5. Empty / null props do not crash
  const nullRes = renderCompositionForTest({ props: null, frame: 0, fps: 30, cache });
  assert.ok(nullRes.frameState !== null);
  assert.equal(nullRes.frameState.environmentId, "sidewalk_street");
  assert.equal(nullRes.frameState.usedFallback, true);

  // 6. Cache cleanup disposes all entries cleanly
  let disposedCount = 0;
  cache.storeAndAcquire({
    key: "test_cleanup_key",
    texture: {} as THREE.CanvasTexture,
    svgMarkup: "<svg/>",
    onDispose: () => {
      disposedCount += 1;
    },
  });
  cache.release("test_cleanup_key");
  cache.disposeAll();
  assert.equal(disposedCount, 1);
  assert.equal(cache.getStats().activeEntries, 0);
});

test("3.6F [7-17]: all 5 environments, fallback, lighting/props, 1/2/3 actors, and all 4 Pak Kumis variants integrate cleanly", () => {
  const envCases = [
    ["Pos Satpam Portal", "guard_post"],
    ["Halaman Rumah", "house_yard"],
    ["Ruang Tamu", "living_room"],
    ["Warung Kopi", "shop_warung"],
    ["Trotoar Distrik", "sidewalk_street"],
  ] as const;

  // 7, 9, 10. All 5 environments propagate anchors, lighting, and props into sceneProps
  for (const [loc, expectedId] of envCases) {
    const props = createGenericEpisodeProps({
      timeline: [
        {
          sceneIndex: 0, startSec: 0, endSec: 3, durationSec: 3, originalDurationSec: 3,
          timeRange: "00:00-00:03", location: loc, character: "Kiko",
          expressionOrPose: "datar", camera: "medium_shot", highlightText: "LOC",
        },
      ],
    });
    const { sceneProps, frameState } = renderCompositionForTest({ props, frame: 15 });
    assert.ok(sceneProps !== null && frameState !== null);
    assert.equal(sceneProps.environment.id, expectedId);
    assert.ok(sceneProps.environment.props.length >= 3);
    assert.ok(sceneProps.environment.lighting.directionalIntensity > 0);
    assert.deepEqual(
      sceneProps.kiko.transform.groundAnchor,
      sceneProps.environment.actors.kiko.groundPos
    );
  }

  // 8. Unknown environment falls back to sidewalk_street
  const unknownLocProps = createGenericEpisodeProps({
    timeline: [
      {
        sceneIndex: 0, startSec: 0, endSec: 3, durationSec: 3, originalDurationSec: 3,
        timeRange: "00:00-00:03", location: "Planet Tanpa Keyword", character: "Kiko",
        expressionOrPose: "datar", camera: "medium_shot", highlightText: "",
      },
    ],
  });
  const fb = renderCompositionForTest({ props: unknownLocProps, frame: 15 });
  assert.equal(fb.frameState?.environmentId, "sidewalk_street");
  assert.equal(fb.frameState?.usedFallback, true);

  // 11-16. 1-char (solo Kiko when no speaker) vs explicit 3-char ensemble
  const soloRes = renderCompositionForTest({ props: createGenericEpisodeProps(), frame: 15 });
  assert.equal(soloRes.sceneProps?.kiko.visible, true);
  assert.equal(soloRes.sceneProps?.pakKumis.visible, false);
  assert.equal(soloRes.sceneProps?.bara.visible, false);

  const multiRes = renderCompositionForTest({
    props: createGenericEpisodeProps({
      visibleActors: ["kiko", "pak_kumis", "bara"],
      speakerTimeline: [{ speaker: "kiko", startSec: 0, endSec: 3 }],
    }),
    frame: 15,
  });
  assert.equal(multiRes.sceneProps?.kiko.visible, true);
  assert.equal(multiRes.sceneProps?.pakKumis.visible, true);
  assert.equal(multiRes.sceneProps?.bara.visible, true);

  // 17. All 4 Pak Kumis variants propagate cleanly
  for (const variant of PAK_KUMIS_SUPPORTED_VARIANTS) {
    const vRes = renderCompositionForTest({
      props: createGenericEpisodeProps({ pakKumisAccessoryVariant: variant }),
      frame: 15,
    });
    assert.equal(vRes.frameState?.actors.pak_kumis.accessoryVariant, variant);
    assert.ok(vRes.html.includes(`data-pak-kumis-variant="${variant}"`));
  }
});

test("3.6F [18-24]: fail-closed speaker gating inside composition (none, Kiko, Pak Kumis, listener, narrator, overlap, unknown)", () => {
  // 18. No verified speaker timeline -> all REST even though subtitle "Bang" is active
  const noSpeaker = renderCompositionForTest({
    props: createGenericEpisodeProps(),
    frame: 15, // 0.5s, word "Bang" active
  });
  assert.equal(noSpeaker.frameState?.subtitle.activeWordText, "Bang");
  assert.equal(noSpeaker.frameState?.speaker.activeSpeaker, "none");
  for (const id of HYBRID25D_ACTOR_IDS) {
    assert.equal(noSpeaker.frameState?.actors[id].face.viseme, "REST");
  }

  // 19 & 21. Verified Kiko -> only Kiko speaks; Pak Kumis & Bara REST listeners
  const kikoSpk = renderCompositionForTest({
    props: createGenericEpisodeProps({
      speakerTimeline: [{ speaker: "kiko", startSec: 0, endSec: 3 }],
    }),
    frame: 15,
  });
  assert.equal(kikoSpk.frameState?.speaker.activeSpeaker, "kiko");
  assert.equal(kikoSpk.frameState?.actors.kiko.isSpeaking, true);
  assert.notEqual(kikoSpk.frameState?.actors.kiko.face.viseme, "REST");
  assert.equal(kikoSpk.frameState?.actors.pak_kumis.face.viseme, "REST");
  assert.equal(kikoSpk.frameState?.actors.bara.face.viseme, "REST");

  // 20. Verified Pak Kumis -> only Pak Kumis speaks
  const pkSpk = renderCompositionForTest({
    props: createGenericEpisodeProps({
      speakerTimeline: [{ speaker: "pak_kumis", startSec: 3, endSec: 6 }],
    }),
    frame: 105, // 3.5s, word "Bayar"
  });
  assert.equal(pkSpk.frameState?.speaker.activeSpeaker, "pak_kumis");
  assert.equal(pkSpk.frameState?.actors.pak_kumis.isSpeaking, true);
  assert.equal(pkSpk.frameState?.actors.kiko.face.viseme, "REST");

  // 22-24. Narrator, overlapping conflicting speakers, and unknown speaker -> fail-closed REST
  for (const badTimeline of [
    [{ speaker: "narrator", startSec: 0, endSec: 3 }],
    [
      { speaker: "kiko", startSec: 0, endSec: 2 },
      { speaker: "pak_kumis", startSec: 0.2, endSec: 2.5 },
    ],
    [{ speaker: "alien_unknown", startSec: 0, endSec: 3 }],
  ]) {
    const res = renderCompositionForTest({
      props: createGenericEpisodeProps({ speakerTimeline: badTimeline }),
      frame: 15,
    });
    assert.equal(res.frameState?.speaker.activeSpeaker, "none");
    for (const id of HYBRID25D_ACTOR_IDS) {
      assert.equal(res.frameState?.actors[id].face.viseme, "REST");
    }
  }
});

test("3.6F [25-28]: all 12 camera presets work deterministically with safe subtitle clearance and finite values", () => {
  const subtitleTopGuardY = 1920 - PROTOTYPE_SUBTITLE_LAYOUT.bottomPx - 110;

  for (const preset of DISTRIKLOL_CAMERA_PRESETS) {
    const props = createGenericEpisodeProps({
      timeline: [
        {
          sceneIndex: 0, startSec: 0, endSec: 3, durationSec: 3, originalDurationSec: 3,
          timeRange: "00:00-00:03", location: "Pos Satpam", character: "Kiko",
          expressionOrPose: "datar", camera: preset, cameraPlan: { preset }, highlightText: "CAM",
        },
      ],
    });
    const a = renderCompositionForTest({ props, frame: 45 });
    const b = renderCompositionForTest({ props, frame: 45 });

    assert.equal(a.frameState?.cameraPreset, preset);
    assert.deepEqual(a.sceneProps?.camera, b.sceneProps?.camera);

    const cam = a.sceneProps!.camera;
    for (const v of [...cam.position, ...cam.lookAt, cam.fov]) {
      assert.ok(Number.isFinite(v), `Non-finite camera value on preset ${preset}`);
    }

    const kikoHead = projectWorldPointToScreenXY({
      worldPoint: [
        a.sceneProps!.kiko.transform.groundAnchor[0],
        2.0,
        a.sceneProps!.kiko.transform.groundAnchor[2],
      ],
      camera: cam,
    });
    assert.ok(kikoHead.y > 80 && kikoHead.y < subtitleTopGuardY - 120);
  }
});

test("3.6F [29-38]: SVG texture cache integration, audio path safety, subtitle sync, and zero word-based speaker inference", () => {
  // 29-34. Cache key reuse, viseme/variant differentiation, hidden actor skip, and cleanup
  const cache = new SvgTextureCache<THREE.CanvasTexture>(8);
  const propsA = createGenericEpisodeProps({
    speakerTimeline: [{ speaker: "kiko", startSec: 0, endSec: 3 }],
    pakKumisAccessoryVariant: "satpam",
  });
  const res1 = renderCompositionForTest({ props: propsA, frame: 15, cache });
  const res2 = renderCompositionForTest({ props: propsA, frame: 15, cache });
  assert.ok(res1.frameState && res2.frameState);

  const keyKiko1 = buildHybrid25DActorVisualKey({
    actorId: "kiko",
    width: 512,
    height: 768,
    face: res1.frameState.actors.kiko.face,
    pose: res1.frameState.actors.kiko.pose,
  });
  const keyKiko2 = buildHybrid25DActorVisualKey({
    actorId: "kiko",
    width: 512,
    height: 768,
    face: res2.frameState.actors.kiko.face,
    pose: res2.frameState.actors.kiko.pose,
  });
  assert.equal(keyKiko1, keyKiko2);

  // Accessory variant change produces distinct key
  const propsBos = createGenericEpisodeProps({
    speakerTimeline: [{ speaker: "kiko", startSec: 0, endSec: 3 }],
    pakKumisAccessoryVariant: "bos",
  });
  const resBos = renderCompositionForTest({ props: propsBos, frame: 15, cache });
  const keyPkSatpam = buildHybrid25DActorVisualKey({
    actorId: "pak_kumis",
    width: 512,
    height: 768,
    accessoryVariant: res1.frameState.actors.pak_kumis.accessoryVariant,
    face: res1.frameState.actors.pak_kumis.face,
    pose: res1.frameState.actors.pak_kumis.pose,
  });
  const keyPkBos = buildHybrid25DActorVisualKey({
    actorId: "pak_kumis",
    width: 512,
    height: 768,
    accessoryVariant: resBos.frameState!.actors.pak_kumis.accessoryVariant,
    face: resBos.frameState!.actors.pak_kumis.face,
    pose: resBos.frameState!.actors.pak_kumis.pose,
  });
  assert.notEqual(keyPkSatpam, keyPkBos);

  // 35-38. Audio follows safe RenderProps path (not EP #9002), unsafe path suppressed, subtitles follow frame/fps
  assert.equal(res1.frameState.audio.audioFileName, "ep042_mix.mp3");
  assert.equal(res1.frameState.audio.hasSafeAudio, true);
  assert.ok(res1.html.includes('data-hybrid25d-subtitle="true"'));
  assert.ok(res1.html.includes("Bang"));

  // Gap frame (2.5s = frame 75, between words 1.6s and 3.2s) -> no subtitle rendered
  const gapRes = renderCompositionForTest({ props: propsA, frame: 75, cache });
  assert.ok(!gapRes.html.includes('data-hybrid25d-subtitle="true"'));

  // Unsafe audio path -> suppressed safely without crashing
  const unsafeAudioRes = renderCompositionForTest({
    props: createGenericEpisodeProps({
      audio: {
        localPath: "https://evil.example/audio.mp3",
        timestampsPath: "timestamps.json",
        durationSec: 6,
        voiceId: "id-ID-ArdiNeural",
        wordCount: 4,
      },
    }),
    frame: 15,
    cache,
  });
  assert.equal(unsafeAudioRes.frameState?.audio.audioFileName, null);
  assert.equal(unsafeAudioRes.frameState?.audio.hasSafeAudio, false);

  cache.disposeAll();
  assert.equal(cache.getStats().activeEntries, 0);
});

test("3.6G Stage 2B-Fix [Tests 1-4]: Pak Kumis & Kiko active speech and inter-word gaps keep all 3 actors visible with zero camera snap", () => {
  const gapWords = [
    // Active 0.10..0.74, INTER-WORD GAP 0.74..1.52, Active 1.52..2.10
    { word: "Stop", offsetTicks: 1000000, durationTicks: 6400000, startSec: 0.1, endSec: 0.74, durationSec: 0.64 },
    { word: "Sebelum", offsetTicks: 15200000, durationTicks: 5800000, startSec: 1.52, endSec: 2.1, durationSec: 0.58 },
  ];

  // Test 1 & 2: Pak Kumis active speech (F012 = 0.40s) vs inter-word gap (F033 = 1.10s) in explicit 3-char ensemble
  const pkProps = createGenericEpisodeProps({
    words: gapWords,
    visibleActors: ["kiko", "pak_kumis", "bara"],
    speakerTimeline: [{ speaker: "pak_kumis", startSec: 0.1, endSec: 2.5, verified: true }],
  });
  const pkActive = renderCompositionForTest({ props: pkProps, frame: 12 });
  const pkGap = renderCompositionForTest({ props: pkProps, frame: 33 });

  // Test 1: active speech
  assert.equal(pkActive.sceneProps?.kiko.visible, true);
  assert.equal(pkActive.sceneProps?.pakKumis.visible, true);
  assert.equal(pkActive.sceneProps?.bara.visible, true);
  assert.equal(pkActive.frameState?.speaker.activeSpeaker, "pak_kumis");
  assert.equal(pkActive.frameState?.actors.pak_kumis.isSpeaking, true);
  assert.notEqual(pkActive.frameState?.actors.pak_kumis.face.viseme, "REST");

  // Test 2: inter-word gap -> ALL 3 stay visible, REST mouth, ZERO camera snap!
  assert.equal(pkGap.sceneProps?.kiko.visible, true);
  assert.equal(pkGap.sceneProps?.pakKumis.visible, true);
  assert.equal(pkGap.sceneProps?.bara.visible, true);
  assert.equal(pkGap.frameState?.speaker.activeSpeaker, "none");
  assert.equal(pkGap.frameState?.speaker.resolutionReason, "no_active_word");
  for (const id of HYBRID25D_ACTOR_IDS) {
    assert.equal(pkGap.frameState?.actors[id].face.viseme, "REST");
    assert.equal(pkGap.frameState?.actors[id].isSpeaking, false);
  }
  // Camera X must NOT snap to solo Kiko (-0.88); stays smoothly in 3-char framing
  const camDeltaX = Math.abs(
    pkGap.sceneProps!.camera.position[0] - pkActive.sceneProps!.camera.position[0]
  );
  assert.ok(camDeltaX < 0.05, `Camera snapped during Pak Kumis inter-word gap (deltaX=${camDeltaX})`);

  // Test 3 & 4: Kiko active speech (F012 = 0.40s) vs inter-word gap (F033 = 1.10s) in explicit 3-char ensemble
  const kikoProps = createGenericEpisodeProps({
    words: gapWords,
    visibleActors: ["kiko", "pak_kumis", "bara"],
    speakerTimeline: [{ speaker: "kiko", startSec: 0.1, endSec: 2.5, verified: true }],
  });
  const kikoActive = renderCompositionForTest({ props: kikoProps, frame: 12 });
  const kikoGap = renderCompositionForTest({ props: kikoProps, frame: 33 });

  assert.equal(kikoActive.sceneProps?.kiko.visible, true);
  assert.equal(kikoActive.sceneProps?.pakKumis.visible, true);
  assert.equal(kikoActive.sceneProps?.bara.visible, true);
  assert.equal(kikoActive.frameState?.speaker.activeSpeaker, "kiko");
  assert.notEqual(kikoActive.frameState?.actors.kiko.face.viseme, "REST");

  assert.equal(kikoGap.sceneProps?.kiko.visible, true);
  assert.equal(kikoGap.sceneProps?.pakKumis.visible, true);
  assert.equal(kikoGap.sceneProps?.bara.visible, true);
  assert.equal(kikoGap.frameState?.speaker.activeSpeaker, "none");
  for (const id of HYBRID25D_ACTOR_IDS) {
    assert.equal(kikoGap.frameState?.actors[id].face.viseme, "REST");
  }
  const kikoCamDeltaX = Math.abs(
    kikoGap.sceneProps!.camera.position[0] - kikoActive.sceneProps!.camera.position[0]
  );
  assert.ok(kikoCamDeltaX < 0.05, `Camera snapped during Kiko inter-word gap (deltaX=${kikoCamDeltaX})`);
});

test("3.6G Stage 2B-Fix [Tests 5-8]: narrator presence, unverified fail-closed, explicit 1/2-char scenes, and 12-preset camera stability", () => {
  // Test 5: Narrator with explicit 3-char scene context -> all 3 present, all REST
  const narratorRes = renderCompositionForTest({
    props: createGenericEpisodeProps({
      visibleActors: ["kiko", "pak_kumis", "bara"],
      speakerTimeline: [{ speaker: "narrator", startSec: 0, endSec: 6 }],
    }),
    frame: 15,
  });
  assert.equal(narratorRes.sceneProps?.kiko.visible, true);
  assert.equal(narratorRes.sceneProps?.pakKumis.visible, true);
  assert.equal(narratorRes.sceneProps?.bara.visible, true);
  assert.equal(narratorRes.frameState?.speaker.activeSpeaker, "none");
  for (const id of HYBRID25D_ACTOR_IDS) {
    assert.equal(narratorRes.frameState?.actors[id].face.viseme, "REST");
  }

  // Test 6: Unknown / unverified speaker stays fail-closed
  const unverifiedRes = renderCompositionForTest({
    props: createGenericEpisodeProps({
      visibleActors: ["kiko", "pak_kumis"],
      speakerTimeline: [{ speaker: "kiko", startSec: 0, endSec: 6, verified: false }],
    }),
    frame: 15,
  });
  assert.equal(unverifiedRes.frameState?.speaker.activeSpeaker, "none");
  for (const id of HYBRID25D_ACTOR_IDS) {
    assert.equal(unverifiedRes.frameState?.actors[id].face.viseme, "REST");
  }

  // Test 7: Scene with explicit 1-char or 2-char cast never forces 3 characters
  const soloExplicit = renderCompositionForTest({
    props: createGenericEpisodeProps({ visibleActors: ["kiko"] }),
    frame: 15,
  });
  assert.equal(soloExplicit.sceneProps?.kiko.visible, true);
  assert.equal(soloExplicit.sceneProps?.pakKumis.visible, false);
  assert.equal(soloExplicit.sceneProps?.bara.visible, false);

  const duoExplicit = renderCompositionForTest({
    props: createGenericEpisodeProps({ visibleActors: ["kiko", "pak_kumis"] }),
    frame: 15,
  });
  assert.equal(duoExplicit.sceneProps?.kiko.visible, true);
  assert.equal(duoExplicit.sceneProps?.pakKumis.visible, true);
  assert.equal(duoExplicit.sceneProps?.bara.visible, false);

  // Test 8: All 12 camera presets keep actor presence unchanged between active word and gap
  const gapWords = [
    { word: "Stop", offsetTicks: 1000000, durationTicks: 6000000, startSec: 0.1, endSec: 0.7, durationSec: 0.6 },
    { word: "Portal", offsetTicks: 15000000, durationTicks: 6000000, startSec: 1.5, endSec: 2.1, durationSec: 0.6 },
  ];
  for (const preset of DISTRIKLOL_CAMERA_PRESETS) {
    const p = createGenericEpisodeProps({
      words: gapWords,
      speakerTimeline: [{ speaker: "pak_kumis", startSec: 0.1, endSec: 2.5, verified: true }],
      timeline: [
        {
          sceneIndex: 0, startSec: 0, endSec: 3, durationSec: 3, originalDurationSec: 3,
          timeRange: "00:00-00:03", location: "Pos Satpam", character: "Pak Kumis",
          expressionOrPose: "tegas", camera: preset, cameraPlan: { preset }, highlightText: "",
        },
      ],
    });
    const activeF = renderCompositionForTest({ props: p, frame: 12 });
    const gapF = renderCompositionForTest({ props: p, frame: 33 });
    assert.equal(activeF.frameState?.cameraPreset, preset);
    assert.equal(gapF.frameState?.cameraPreset, preset);
    assert.deepEqual(
      HYBRID25D_ACTOR_IDS.map((id) => activeF.frameState?.actors[id].visible),
      HYBRID25D_ACTOR_IDS.map((id) => gapF.frameState?.actors[id].visible),
      `Preset ${preset}: actor presence changed on inter-word gap`
    );
  }
});

test("3.6G Stage 2B-Fix.1 [Tests 1-14]: safe actor visibility fallback priority (explicit, verified speakerTimeline subset, safe solo default)", () => {
  const gapWords = [
    { word: "Stop", offsetTicks: 1000000, durationTicks: 6400000, startSec: 0.1, endSec: 0.74, durationSec: 0.64 },
    { word: "Portal", offsetTicks: 15200000, durationTicks: 5800000, startSec: 1.52, endSec: 2.1, durationSec: 0.58 },
  ];

  // 1. Explicit solo Kiko -> ONLY Kiko visible (even if speakerTimeline mentions others)
  const expSolo = renderCompositionForTest({
    props: createGenericEpisodeProps({
      visibleActors: ["kiko"],
      speakerTimeline: [
        { speaker: "kiko", startSec: 0, endSec: 3, verified: true },
        { speaker: "pak_kumis", startSec: 3, endSec: 6, verified: true },
      ],
    }),
    frame: 15,
  });
  assert.equal(expSolo.sceneProps?.kiko.visible, true);
  assert.equal(expSolo.sceneProps?.pakKumis.visible, false);
  assert.equal(expSolo.sceneProps?.bara.visible, false);

  // 2. Explicit duo Kiko + Pak Kumis -> ONLY Kiko & Pak Kumis visible
  const expDuo = renderCompositionForTest({
    props: createGenericEpisodeProps({
      visibleActors: ["kiko", "pak_kumis"],
      speakerTimeline: [{ speaker: "bara", startSec: 0, endSec: 3, verified: true }],
    }),
    frame: 15,
  });
  assert.equal(expDuo.sceneProps?.kiko.visible, true);
  assert.equal(expDuo.sceneProps?.pakKumis.visible, true);
  assert.equal(expDuo.sceneProps?.bara.visible, false);

  // 3. Explicit ensemble -> all 3 visible
  const expEnsemble = renderCompositionForTest({
    props: createGenericEpisodeProps({
      visibleActors: ["kiko", "pak_kumis", "bara"],
    }),
    frame: 15,
  });
  assert.equal(expEnsemble.sceneProps?.kiko.visible, true);
  assert.equal(expEnsemble.sceneProps?.pakKumis.visible, true);
  assert.equal(expEnsemble.sceneProps?.bara.visible, true);

  // 4. Explicit empty visibleActors: [] -> ALL false (must NOT silently fall back to ensemble or solo Kiko)
  const expEmpty = renderCompositionForTest({
    props: createGenericEpisodeProps({
      visibleActors: [],
      speakerTimeline: [{ speaker: "kiko", startSec: 0, endSec: 3, verified: true }],
    }),
    frame: 15,
  });
  assert.equal(expEmpty.sceneProps?.kiko.visible, false);
  assert.equal(expEmpty.sceneProps?.pakKumis.visible, false);
  assert.equal(expEmpty.sceneProps?.bara.visible, false);

  // 5. Verified speaker Kiko WITHOUT visibleActors -> ONLY Kiko visible
  const tlKiko = renderCompositionForTest({
    props: createGenericEpisodeProps({
      speakerTimeline: [{ speaker: "kiko", startSec: 0, endSec: 3, verified: true }],
    }),
    frame: 15,
  });
  assert.equal(tlKiko.sceneProps?.kiko.visible, true);
  assert.equal(tlKiko.sceneProps?.pakKumis.visible, false);
  assert.equal(tlKiko.sceneProps?.bara.visible, false);

  // 6. Verified speaker Pak Kumis WITHOUT visibleActors -> ONLY Pak Kumis visible
  const tlPakKumis = renderCompositionForTest({
    props: createGenericEpisodeProps({
      speakerTimeline: [{ speaker: "pak_kumis", startSec: 0, endSec: 3, verified: true }],
    }),
    frame: 15,
  });
  assert.equal(tlPakKumis.sceneProps?.kiko.visible, false);
  assert.equal(tlPakKumis.sceneProps?.pakKumis.visible, true);
  assert.equal(tlPakKumis.sceneProps?.bara.visible, false);

  // 7. Verified speakers Kiko + Pak Kumis WITHOUT visibleActors -> ONLY Kiko & Pak Kumis visible
  const tlKikoPk = renderCompositionForTest({
    props: createGenericEpisodeProps({
      speakerTimeline: [
        { speaker: "kiko", startSec: 0, endSec: 3, verified: true },
        { speaker: "pak_kumis", startSec: 3, endSec: 6, verified: true },
      ],
    }),
    frame: 15,
  });
  assert.equal(tlKikoPk.sceneProps?.kiko.visible, true);
  assert.equal(tlKikoPk.sceneProps?.pakKumis.visible, true);
  assert.equal(tlKikoPk.sceneProps?.bara.visible, false);

  // 8. Verified speakers Kiko + Bara WITHOUT visibleActors -> ONLY Kiko & Bara visible
  const tlKikoBara = renderCompositionForTest({
    props: createGenericEpisodeProps({
      speakerTimeline: [
        { speaker: "kiko", startSec: 0, endSec: 3, verified: true },
        { speaker: "bara", startSec: 3, endSec: 6, verified: true },
      ],
    }),
    frame: 15,
  });
  assert.equal(tlKikoBara.sceneProps?.kiko.visible, true);
  assert.equal(tlKikoBara.sceneProps?.pakKumis.visible, false);
  assert.equal(tlKikoBara.sceneProps?.bara.visible, true);

  // 9. Repeated speaker entries in speakerTimeline -> deduplicated cleanly, no extra actors
  const tlRepeated = renderCompositionForTest({
    props: createGenericEpisodeProps({
      speakerTimeline: [
        { speaker: "kiko", startSec: 0, endSec: 1.5, verified: true },
        { speaker: "Kiko", startSec: 1.5, endSec: 3, verified: true },
        { speaker: "narrator", startSec: 3, endSec: 4, verified: true },
        { speaker: "kiko", startSec: 4, endSec: 6, verified: true },
      ],
    }),
    frame: 15,
  });
  assert.equal(tlRepeated.sceneProps?.kiko.visible, true);
  assert.equal(tlRepeated.sceneProps?.pakKumis.visible, false);
  assert.equal(tlRepeated.sceneProps?.bara.visible, false);

  // 10. Narrator-only WITHOUT visibleActors -> fallback solo Kiko, all mouths REST
  const tlNarrator = renderCompositionForTest({
    props: createGenericEpisodeProps({
      speakerTimeline: [{ speaker: "narrator", startSec: 0, endSec: 6, verified: true }],
    }),
    frame: 15,
  });
  assert.equal(tlNarrator.sceneProps?.kiko.visible, true);
  assert.equal(tlNarrator.sceneProps?.pakKumis.visible, false);
  assert.equal(tlNarrator.sceneProps?.bara.visible, false);
  for (const id of HYBRID25D_ACTOR_IDS) {
    assert.equal(tlNarrator.frameState?.actors[id].face.viseme, "REST");
  }

  // 11. Empty or undefined speakerTimeline WITHOUT visibleActors -> fallback solo Kiko, all mouths REST
  for (const emptyTl of [undefined, []]) {
    const tlEmpty = renderCompositionForTest({
      props: createGenericEpisodeProps({ speakerTimeline: emptyTl }),
      frame: 15,
    });
    assert.equal(tlEmpty.sceneProps?.kiko.visible, true);
    assert.equal(tlEmpty.sceneProps?.pakKumis.visible, false);
    assert.equal(tlEmpty.sceneProps?.bara.visible, false);
    for (const id of HYBRID25D_ACTOR_IDS) {
      assert.equal(tlEmpty.frameState?.actors[id].face.viseme, "REST");
    }
  }

  // 12. Unknown or unverified (verified: false) speaker WITHOUT visibleActors -> fail-closed REST, fallback solo Kiko
  for (const untrustedTl of [
    [{ speaker: "unknown_npc", startSec: 0, endSec: 6, verified: true }],
    [{ speaker: "pak_kumis", startSec: 0, endSec: 6, verified: false }],
    [{ speaker: "kiko dan pak_kumis", startSec: 0, endSec: 6, verified: true }],
  ]) {
    const tlUntrusted = renderCompositionForTest({
      props: createGenericEpisodeProps({ speakerTimeline: untrustedTl }),
      frame: 15,
    });
    assert.equal(tlUntrusted.sceneProps?.kiko.visible, true);
    assert.equal(tlUntrusted.sceneProps?.pakKumis.visible, false);
    assert.equal(tlUntrusted.sceneProps?.bara.visible, false);
    assert.equal(tlUntrusted.frameState?.speaker.activeSpeaker, "none");
    for (const id of HYBRID25D_ACTOR_IDS) {
      assert.equal(tlUntrusted.frameState?.actors[id].face.viseme, "REST");
    }
  }

  // 13. Inter-word gap visibility consistency across solo, duo, and ensemble (before, during, after gap)
  const gapCases: Array<{
    label: string;
    props: ReturnType<typeof createGenericEpisodeProps>;
    expected: [boolean, boolean, boolean];
  }> = [
    {
      label: "solo_pak_kumis_from_timeline",
      props: createGenericEpisodeProps({
        words: gapWords,
        speakerTimeline: [{ speaker: "pak_kumis", startSec: 0.1, endSec: 2.5, verified: true }],
      }),
      expected: [false, true, false],
    },
    {
      label: "duo_kiko_pak_kumis_from_timeline",
      props: createGenericEpisodeProps({
        words: gapWords,
        speakerTimeline: [
          { speaker: "kiko", startSec: 0.1, endSec: 1.0, verified: true },
          { speaker: "pak_kumis", startSec: 1.0, endSec: 2.5, verified: true },
        ],
      }),
      expected: [true, true, false],
    },
    {
      label: "ensemble_explicit",
      props: createGenericEpisodeProps({
        words: gapWords,
        visibleActors: ["kiko", "pak_kumis", "bara"],
        speakerTimeline: [{ speaker: "pak_kumis", startSec: 0.1, endSec: 2.5, verified: true }],
      }),
      expected: [true, true, true],
    },
  ];
  for (const c of gapCases) {
    for (const frame of [12, 33, 54]) {
      const res = renderCompositionForTest({ props: c.props, frame });
      assert.deepEqual(
        HYBRID25D_ACTOR_IDS.map((id) => res.frameState?.actors[id].visible),
        c.expected,
        `${c.label} frame=${frame}: visibility drifted`
      );
    }
  }

  // 14. Camera stability across all 12 presets for duo scene without extra actors spawning
  for (const preset of DISTRIKLOL_CAMERA_PRESETS) {
    const p = createGenericEpisodeProps({
      words: gapWords,
      speakerTimeline: [
        { speaker: "kiko", startSec: 0.1, endSec: 1.0, verified: true },
        { speaker: "pak_kumis", startSec: 1.0, endSec: 2.5, verified: true },
      ],
      timeline: [
        {
          sceneIndex: 0, startSec: 0, endSec: 3, durationSec: 3, originalDurationSec: 3,
          timeRange: "00:00-00:03", location: "Pos Satpam", character: "Pak Kumis",
          expressionOrPose: "tegas", camera: preset, cameraPlan: { preset }, highlightText: "",
        },
      ],
    });
    const activeF = renderCompositionForTest({ props: p, frame: 12 });
    const gapF = renderCompositionForTest({ props: p, frame: 33 });
    assert.deepEqual(
      HYBRID25D_ACTOR_IDS.map((id) => activeF.frameState?.actors[id].visible),
      [true, true, false],
      `Preset ${preset}: duo visibility mismatch on active word`
    );
    assert.deepEqual(
      HYBRID25D_ACTOR_IDS.map((id) => gapF.frameState?.actors[id].visible),
      [true, true, false],
      `Preset ${preset}: duo visibility mismatch on inter-word gap`
    );
    for (const v of [...gapF.sceneProps!.camera.position, ...gapF.sceneProps!.camera.lookAt, gapF.sceneProps!.camera.fov]) {
      assert.ok(Number.isFinite(v), `Preset ${preset}: non-finite camera value on gap`);
    }
  }
});

test("3.6I-C [Tests 1-12]: RenderProps per-scene visibleActors, direct speakerTimeline, cast-gated visemes, and staged visibleActorAssets", () => {
  const multiSceneProps = createGenericEpisodeProps({
    video: { width: 1080, height: 1920, fps: 30, durationSec: 12, totalFrames: 360 },
    audio: {
      localPath: "ep_offline_mix.mp3",
      timestampsPath: "timestamps.json",
      durationSec: 12,
      voiceId: "id-ID-ArdiNeural",
      wordCount: 5,
    },
    words: [
      { word: "Halo", offsetTicks: 2000000, durationTicks: 8000000, startSec: 0.2, endSec: 1.0, durationSec: 0.8 },
      { word: "Portal", offsetTicks: 32000000, durationTicks: 8000000, startSec: 3.2, endSec: 4.0, durationSec: 0.8 },
      { word: "Trio", offsetTicks: 62000000, durationTicks: 8000000, startSec: 6.2, endSec: 7.0, durationSec: 0.8 },
      { word: "Kosong", offsetTicks: 92000000, durationTicks: 8000000, startSec: 9.2, endSec: 10.0, durationSec: 0.8 },
    ],
    timeline: [
      // Scene 0 (0..3s): Solo Kiko
      {
        sceneIndex: 0, startSec: 0, endSec: 3, durationSec: 3, originalDurationSec: 3,
        timeRange: "00:00-00:03", location: "Pos Satpam", character: "Kiko",
        expressionOrPose: "datar", camera: "medium_shot", highlightText: "HALO",
        visibleActors: ["kiko"],
      },
      // Scene 1 (3..6s): Duo Kiko + Pak Kumis
      {
        sceneIndex: 1, startSec: 3, endSec: 6, durationSec: 3, originalDurationSec: 3,
        timeRange: "00:03-00:06", location: "Pos Satpam", character: "Pak Kumis",
        expressionOrPose: "satpam", camera: "medium_shot", highlightText: "PORTAL",
        visibleActors: ["kiko", "pak_kumis"],
      },
      // Scene 2 (6..9s): Trio Kiko + Pak Kumis + Bara with staged visibleActorAssets accessory
      {
        sceneIndex: 2, startSec: 6, endSec: 9, durationSec: 3, originalDurationSec: 3,
        timeRange: "00:06-00:09", location: "Pos Satpam", character: "Kiko",
        expressionOrPose: "datar", camera: "wide_shot", highlightText: "TRIO",
        visibleActors: ["kiko", "pak_kumis", "bara"],
        assets: {
          characterId: "kiko",
          characterName: "Kiko",
          variantId: "datar",
          characterAsset: { assetId: "datar", publicPath: "assets/distriklol/characters/kiko/datar.svg", format: "svg", width: 512, height: 768, hasAlpha: true },
          accessoryId: null,
          accessoryAsset: null,
          usedCharacterFallback: false,
          usedVariantFallback: false,
          fallbackReasons: [],
          visibleActorAssets: [
            {
              actorId: "kiko", characterId: "kiko", characterName: "Kiko", variantId: "datar",
              characterAsset: { assetId: "datar", publicPath: "assets/distriklol/characters/kiko/datar.svg", format: "svg", width: 512, height: 768, hasAlpha: true },
              accessoryId: null, accessoryAsset: null, usedVariantFallback: false, fallbackReasons: [],
            },
            {
              actorId: "pak_kumis", characterId: "pak_kumis", characterName: "Pak Kumis", variantId: "base",
              characterAsset: { assetId: "base", publicPath: "assets/distriklol/characters/pak_kumis/base.svg", format: "svg", width: 512, height: 768, hasAlpha: true },
              accessoryId: "satpam",
              accessoryAsset: { assetId: "satpam", publicPath: "assets/distriklol/characters/pak_kumis/satpam.svg", format: "svg", width: 512, height: 768, hasAlpha: true },
              usedVariantFallback: false, fallbackReasons: [],
            },
            {
              actorId: "bara", characterId: "bara", characterName: "Bara", variantId: "santai",
              characterAsset: { assetId: "santai", publicPath: "assets/distriklol/characters/bara/santai.svg", format: "svg", width: 512, height: 768, hasAlpha: true },
              accessoryId: null, accessoryAsset: null, usedVariantFallback: false, fallbackReasons: [],
            },
          ],
        },
      },
      // Scene 3 (9..12s): Explicit empty visibleActors: []
      {
        sceneIndex: 3, startSec: 9, endSec: 12, durationSec: 3, originalDurationSec: 3,
        timeRange: "00:09-00:12", location: "Pos Satpam", character: "Kiko",
        expressionOrPose: "datar", camera: "wide_shot", highlightText: "KOSONG",
        visibleActors: [],
      },
    ],
    speakerTimeline: [
      { speaker: "kiko", startSec: 0.1, endSec: 2.5, verified: true },
      { speaker: "pak_kumis", startSec: 3.1, endSec: 5.5, verified: true },
      // Verified speaker Kiko during Scene 3 where visibleActors is [] -> MUST be blocked by cast!
      { speaker: "kiko", startSec: 9.1, endSec: 11.0, verified: true },
    ],
  });

  // 1. Scene 0 (solo Kiko) + verified Kiko in cast -> Kiko visible & speaking
  const s0 = renderCompositionForTest({ props: multiSceneProps, frame: 15 }); // 0.5s
  assert.deepEqual(
    [s0.sceneProps?.kiko.visible, s0.sceneProps?.pakKumis.visible, s0.sceneProps?.bara.visible],
    [true, false, false]
  );
  assert.equal(s0.frameState?.speaker.activeSpeaker, "kiko");
  assert.notEqual(s0.frameState?.actors.kiko.face.viseme, "REST");

  // 2. Scene 1 (duo Kiko + Pak Kumis) + verified Pak Kumis in cast -> both visible, Pak Kumis speaking
  const s1 = renderCompositionForTest({ props: multiSceneProps, frame: 105 }); // 3.5s
  assert.deepEqual(
    [s1.sceneProps?.kiko.visible, s1.sceneProps?.pakKumis.visible, s1.sceneProps?.bara.visible],
    [true, true, false]
  );
  assert.equal(s1.frameState?.speaker.activeSpeaker, "pak_kumis");
  assert.notEqual(s1.frameState?.actors.pak_kumis.face.viseme, "REST");
  assert.equal(s1.frameState?.actors.kiko.face.viseme, "REST");

  // 3. Scene 2 (trio + no active speaker segment at 6.5s) -> all 3 visible, Pak Kumis satpam accessory from visibleActorAssets, all REST
  const s2 = renderCompositionForTest({ props: multiSceneProps, frame: 195 }); // 6.5s
  assert.deepEqual(
    [s2.sceneProps?.kiko.visible, s2.sceneProps?.pakKumis.visible, s2.sceneProps?.bara.visible],
    [true, true, true]
  );
  assert.equal(s2.frameState?.actors.pak_kumis.accessoryVariant, "satpam");
  assert.equal(s2.frameState?.speaker.activeSpeaker, "none");
  for (const id of HYBRID25D_ACTOR_IDS) {
    assert.equal(s2.frameState?.actors[id].face.viseme, "REST");
  }

  // 4 & 7. Scene 3 (visibleActors: []) + verified Kiko NOT in cast -> zero actors visible & speaker blocked fail-closed
  const s3 = renderCompositionForTest({ props: multiSceneProps, frame: 285 }); // 9.5s
  assert.deepEqual(
    [s3.sceneProps?.kiko.visible, s3.sceneProps?.pakKumis.visible, s3.sceneProps?.bara.visible],
    [false, false, false]
  );
  assert.equal(s3.frameState?.speaker.activeSpeaker, "none");
  assert.equal(s3.frameState?.speaker.resolutionReason, "speaker_not_in_cast");
  for (const id of HYBRID25D_ACTOR_IDS) {
    assert.equal(s3.frameState?.actors[id].face.viseme, "REST");
  }

  // 6. Verified Pak Kumis NOT in solo Kiko cast (Scene 0) -> blocked by cast!
  const outOfCastProps = createGenericEpisodeProps({
    timeline: [
      {
        sceneIndex: 0, startSec: 0, endSec: 3, durationSec: 3, originalDurationSec: 3,
        timeRange: "00:00-00:03", location: "Pos Satpam", character: "Kiko",
        expressionOrPose: "datar", camera: "medium_shot", highlightText: "SOLO",
        visibleActors: ["kiko"],
      },
    ],
    speakerTimeline: [{ speaker: "pak_kumis", startSec: 0.1, endSec: 2.5, verified: true }],
  });
  const blockedRes = renderCompositionForTest({ props: outOfCastProps, frame: 15 });
  assert.equal(blockedRes.sceneProps?.kiko.visible, true);
  assert.equal(blockedRes.sceneProps?.pakKumis.visible, false);
  assert.equal(blockedRes.frameState?.speaker.activeSpeaker, "none");
  assert.equal(blockedRes.frameState?.speaker.resolutionReason, "speaker_not_in_cast");
  assert.equal(blockedRes.frameState?.actors.pak_kumis.face.viseme, "REST");

  // 8. Explicit options.visibleActors override takes priority over activeScene.visibleActors
  const overrideRes = renderCompositionForTest({
    props: { ...outOfCastProps, visibleActors: ["kiko", "pak_kumis"] },
    frame: 15,
  });
  assert.equal(overrideRes.sceneProps?.kiko.visible, true);
  assert.equal(overrideRes.sceneProps?.pakKumis.visible, true);
  assert.equal(overrideRes.frameState?.speaker.activeSpeaker, "pak_kumis");
  assert.notEqual(overrideRes.frameState?.actors.pak_kumis.face.viseme, "REST");

  // 9-12. Unverified, unknown, overlapping, and out-of-audio-duration segments -> all fail-closed REST
  for (const badTl of [
    [{ speaker: "kiko", startSec: 0.1, endSec: 2.5, verified: false }],
    [{ speaker: "unknown_npc", startSec: 0.1, endSec: 2.5, verified: true }],
    [
      { speaker: "kiko", startSec: 0.1, endSec: 2.0, verified: true },
      { speaker: "pak_kumis", startSec: 0.2, endSec: 2.5, verified: true },
    ],
    [{ speaker: "kiko", startSec: 0.1, endSec: 99.0, verified: true }],
  ]) {
    const res = renderCompositionForTest({
      props: createGenericEpisodeProps({
        timeline: [
          {
            sceneIndex: 0, startSec: 0, endSec: 3, durationSec: 3, originalDurationSec: 3,
            timeRange: "00:00-00:03", location: "Pos Satpam", character: "Kiko",
            expressionOrPose: "datar", camera: "medium_shot", highlightText: "BAD",
            visibleActors: ["kiko", "pak_kumis"],
          },
        ],
        speakerTimeline: badTl,
      }),
      frame: 15,
    });
    assert.equal(res.frameState?.speaker.activeSpeaker, "none");
    for (const id of HYBRID25D_ACTOR_IDS) {
      assert.equal(res.frameState?.actors[id].face.viseme, "REST");
    }
  }
});

test("Increment 3.6M-F-B: Root.tsx additively registers DistriklolHybrid25D alongside legacy compositions with unique IDs", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const rootPath = path.resolve(process.cwd(), "video/src/Root.tsx");
  const fallbackRootPath = path.resolve(process.cwd(), "src/Root.tsx");
  const resolvedRoot = fs.existsSync(rootPath) ? rootPath : fallbackRootPath;
  const source = fs.readFileSync(resolvedRoot, "utf8");

  const idMatches = [...source.matchAll(/<Composition[\s\S]*?id="([^"]+)"/g)].map(
    (m) => m[1]
  );
  assert.ok(idMatches.length >= 9, `Expected >= 9 compositions, got ${idMatches.length}`);
  assert.equal(
    new Set(idMatches).size,
    idMatches.length,
    `Duplicate composition IDs found in Root.tsx: ${idMatches.join(", ")}`
  );

  // Additive registration of DistriklolHybrid25D
  assert.ok(idMatches.includes("DistriklolHybrid25D"));
  assert.match(
    source,
    /<Composition[\s\S]*?id="DistriklolHybrid25D"[\s\S]*?component=\{Hybrid25DComposition\}/
  );

  // Legacy production compositions remain intact
  assert.ok(idMatches.includes("Distriklol"));
  assert.match(
    source,
    /<Composition[\s\S]*?id="Distriklol"[\s\S]*?component=\{DistriklolComposition\}/
  );
  assert.ok(idMatches.includes("LunaVaultComposition"));
  assert.match(
    source,
    /<Composition[\s\S]*?id="LunaVaultComposition"[\s\S]*?component=\{LunaVaultComposition\}/
  );
});

test("Increment 3.6M-G-C: BaraRigSvg supports all 8 visemes and Hybrid25DComposition forwards Bara viseme & expression without regressing Kiko/Pak Kumis", async () => {
  const { BaraRigSvg } = await import("../src/distriklol/prototype/BaraRigSvg");
  const { ALL_VISEME_IDS } = await import("../src/distriklol/prototype/types");
  const { buildHybrid25DFrameState } = await import(
    "../src/distriklol/hybrid25d/adapter"
  );

  // 1. All 8 system visemes render distinct mouth markup in BaraRigSvg
  const basePose = {
    torsoTiltDeg: 0,
    torsoTranslateY: 0,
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
    squashX: 1,
    stretchY: 1,
  };
  const renderedByViseme = new Map<string, string>();
  for (const viseme of ALL_VISEME_IDS) {
    const svg = renderToStaticMarkup(
      React.createElement(BaraRigSvg, {
        pose: basePose,
        face: {
          expression: "datar",
          viseme,
          blinkProgress: 0,
          gaze: { x: 0, y: 0 },
        },
      })
    );
    assert.ok(svg.includes(`data-bara-viseme="${viseme}"`), `Missing viseme ${viseme}`);
    assert.ok(svg.includes(`(${viseme})`), `Missing aria-label viseme ${viseme}`);
    renderedByViseme.set(viseme, svg);
  }
  // Speaking visemes must visually differ from REST
  for (const viseme of ALL_VISEME_IDS) {
    if (viseme !== "REST") {
      assert.notEqual(renderedByViseme.get(viseme), renderedByViseme.get("REST"));
    }
  }

  // 2. End-to-end through Hybrid25DCompositionView + adapter with verified speakerTimeline
  const trioProps = createGenericEpisodeProps({
    video: { width: 1080, height: 1920, fps: 30, durationSec: 8, totalFrames: 240 },
    audio: {
      localPath: "final_audio.mp3",
      timestampsPath: "timestamps.json",
      durationSec: 8,
      voiceId: "id-ID-ArdiNeural",
      wordCount: 4,
    },
    timeline: [
      {
        sceneIndex: 0,
        startSec: 0,
        endSec: 8,
        durationSec: 8,
        originalDurationSec: 8,
        timeRange: "00:00-00:08",
        location: "Warung Kopi Distrik",
        character: "Bara",
        expressionOrPose: "bingung",
        camera: "medium_shot",
        highlightText: "GALON HABIS",
        visibleActors: ["kiko", "pak_kumis", "bara"],
      },
    ],
    words: [
      { word: "Narasi", offsetTicks: 2000000, durationTicks: 8000000, startSec: 0.2, endSec: 1.0, durationSec: 0.8 },
      { word: "Halo", offsetTicks: 20000000, durationTicks: 8000000, startSec: 2.0, endSec: 2.8, durationSec: 0.8 },
      { word: "Betul", offsetTicks: 40000000, durationTicks: 8000000, startSec: 4.0, endSec: 4.8, durationSec: 0.8 },
      { word: "Galon", offsetTicks: 60000000, durationTicks: 8000000, startSec: 6.0, endSec: 6.8, durationSec: 0.8 },
    ],
    speakerTimeline: [
      { speaker: "kiko", startSec: 1.9, endSec: 2.9, verified: true },
      { speaker: "pak_kumis", startSec: 3.9, endSec: 4.9, verified: true },
      { speaker: "bara", startSec: 5.9, endSec: 6.9, verified: true },
    ],
  });

  // Narrator window (0.5s = frame 15): all 3 actors REST
  const narratorState = buildHybrid25DFrameState(trioProps, 15, 30);
  assert.equal(narratorState.actors.bara.face.viseme, "REST");
  assert.equal(narratorState.actors.kiko.face.viseme, "REST");
  assert.equal(narratorState.actors.pak_kumis.face.viseme, "REST");

  // Kiko speaking (2.4s = frame 72): Kiko active, Bara & Pak Kumis REST
  const kikoState = buildHybrid25DFrameState(trioProps, 72, 30);
  assert.notEqual(kikoState.actors.kiko.face.viseme, "REST");
  assert.equal(kikoState.actors.bara.face.viseme, "REST");
  assert.equal(kikoState.actors.pak_kumis.face.viseme, "REST");

  // Inter-word gap (3.4s = frame 102): all 3 actors REST
  const gapState = buildHybrid25DFrameState(trioProps, 102, 30);
  assert.equal(gapState.actors.bara.face.viseme, "REST");
  assert.equal(gapState.actors.kiko.face.viseme, "REST");
  assert.equal(gapState.actors.pak_kumis.face.viseme, "REST");

  // Pak Kumis speaking (4.4s = frame 132): Pak Kumis active, Bara & Kiko REST
  const pkState = buildHybrid25DFrameState(trioProps, 132, 30);
  assert.notEqual(pkState.actors.pak_kumis.face.viseme, "REST");
  assert.equal(pkState.actors.bara.face.viseme, "REST");
  assert.equal(pkState.actors.kiko.face.viseme, "REST");

  // Bara speaking (6.4s = frame 192): Bara active viseme + expression forwarded to BaraRigSvg
  const baraState = buildHybrid25DFrameState(trioProps, 192, 30);
  assert.equal(baraState.speaker.activeSpeaker, "bara");
  assert.notEqual(baraState.actors.bara.face.viseme, "REST");
  assert.equal(baraState.actors.kiko.face.viseme, "REST");
  assert.equal(baraState.actors.pak_kumis.face.viseme, "REST");

  // Verify real Hybrid25DCompositionView -> buildHybrid25DBaraRigElement renders active Bara viseme & expression
  const {
    buildHybrid25DBaraRigElement,
    mapActorExpressionToBaraExpression,
  } = await import("../src/distriklol/hybrid25d/Hybrid25DComposition");
  const baraSpeakingRender = renderCompositionForTest({ props: trioProps, frame: 192 });
  assert.ok(baraSpeakingRender.frameState);
  const baraActor = baraSpeakingRender.frameState.actors.bara;
  const baraSpeakingSvg = renderToStaticMarkup(buildHybrid25DBaraRigElement(baraActor));
  assert.ok(
    baraSpeakingSvg.includes(`data-bara-viseme="${baraState.actors.bara.face.viseme}"`),
    "Hybrid25DCompositionView must forward Bara's active viseme into BaraRigSvg"
  );
  assert.ok(
    !baraSpeakingSvg.includes(`data-bara-viseme="REST"`),
    "Bara must NOT render REST when actively speaking"
  );
  const expectedExpr = mapActorExpressionToBaraExpression(baraActor.face.expression);
  assert.ok(
    baraSpeakingSvg.includes(`Bara Rig - ${expectedExpr} (`),
    `Expected Bara expression forwarded as ${expectedExpr}`
  );
  // Verify expression forwarding across actor expression states (bingung -> angkat_alis, senyum -> sinis)
  const bingungSvg = renderToStaticMarkup(
    buildHybrid25DBaraRigElement({
      ...baraActor,
      face: { ...baraActor.face, expression: "bingung" },
    })
  );
  assert.ok(bingungSvg.includes("Bara Rig - angkat_alis ("));
  const senyumSvg = renderToStaticMarkup(
    buildHybrid25DBaraRigElement({
      ...baraActor,
      face: { ...baraActor.face, expression: "senyum" },
    })
  );
  assert.ok(senyumSvg.includes("Bara Rig - sinis ("));

  // Verify Hybrid25DCompositionView renders REST during narrator frame 15 and inter-word gap frame 102
  for (const silentFrame of [15, 72, 102, 132]) {
    const silentRender = renderCompositionForTest({ props: trioProps, frame: silentFrame });
    assert.ok(silentRender.frameState);
    const silentBaraSvg = renderToStaticMarkup(
      buildHybrid25DBaraRigElement(silentRender.frameState.actors.bara)
    );
    assert.ok(
      silentBaraSvg.includes(`data-bara-viseme="REST"`),
      `Expected Bara REST at frame ${silentFrame}`
    );
  }
});

test("Increment 3.6M-G-E: Speaker-aware subtitle chunking enforces speaker/turn boundaries while preserving timestamps and legacy compatibility", async () => {
  const { groupWordsIntoSpeakerAwareSubtitleLines } = await import(
    "../src/distriklol/hybrid25d/subtitleChunking"
  );
  const { groupWordsIntoSubtitleLines } = await import(
    "../src/shared/subtitles"
  );
  const { buildHybrid25DFrameState } = await import(
    "../src/distriklol/hybrid25d/adapter"
  );

  const mkWord = (word: string, startSec: number, endSec: number) => ({
    word,
    offsetTicks: Math.round(startSec * 10_000_000),
    durationTicks: Math.round((endSec - startSec) * 10_000_000),
    startSec,
    endSec,
    durationSec: Number((endSec - startSec).toFixed(6)),
  });

  const opts = { minWordsPerLine: 2, maxWordsPerLine: 4, maxPauseGapSec: 0.55 };

  // 1 & 4. Two different speakers NEVER share a chunk, even with a tiny 10ms gap
  const twoSpeakerWords = [
    mkWord("sepuasnya", 1.5, 1.99),
    mkWord("Betul", 2.0, 2.3), // only 10ms gap from previous speaker
    mkWord("Kiko", 2.31, 2.55),
    mkWord("Tapi", 2.56, 2.85),
  ];
  const twoSpeakerTimeline = [
    { speaker: "kiko", startSec: 1.0, endSec: 1.99, verified: true },
    { speaker: "pak_kumis", startSec: 2.0, endSec: 2.9, verified: true },
  ];
  const twoSpeakerLines = groupWordsIntoSpeakerAwareSubtitleLines(
    twoSpeakerWords,
    opts,
    twoSpeakerTimeline,
    3.0
  );
  assert.deepEqual(
    twoSpeakerLines.map((l) => l.text),
    ["sepuasnya", "Betul Kiko Tapi"]
  );
  // Contrast: legacy grouping without speakerTimeline merges both speakers into one 4-word line
  const legacyTwoSpeakerLines = groupWordsIntoSubtitleLines(twoSpeakerWords, opts);
  assert.deepEqual(
    legacyTwoSpeakerLines.map((l) => l.text),
    ["sepuasnya Betul Kiko Tapi"]
  );

  // 2. Two separate verified turns of the SAME speaker split cleanly at turn boundary
  const sameSpeakerTwoTurns = [
    mkWord("Halo", 0.5, 0.8),
    mkWord("Pak", 0.82, 1.1),
    mkWord("Tunggu", 1.15, 1.45),
    mkWord("dulu", 1.47, 1.8),
  ];
  const sameSpeakerLines = groupWordsIntoSpeakerAwareSubtitleLines(
    sameSpeakerTwoTurns,
    opts,
    [
      { speaker: "kiko", startSec: 0.5, endSec: 1.12, verified: true },
      { speaker: "kiko", startSec: 1.14, endSec: 1.85, verified: true },
    ],
    2.5
  );
  assert.deepEqual(
    sameSpeakerLines.map((l) => l.text),
    ["Halo Pak", "Tunggu dulu"]
  );

  // 3. Narrator / unattributed words separated from character dialogue (never merged)
  const narratorAndCharWords = [
    mkWord("Warga", 0.1, 0.4),
    mkWord("heboh", 0.42, 0.78),
    mkWord("Hah", 0.8, 1.1),
    mkWord("serius", 1.12, 1.45),
    mkWord("nih", 1.47, 1.75),
    mkWord("Begitu", 1.8, 2.1),
    mkWord("katanya", 2.12, 2.45),
  ];
  const narratorCharLines = groupWordsIntoSpeakerAwareSubtitleLines(
    narratorAndCharWords,
    opts,
    [{ speaker: "kiko", startSec: 0.79, endSec: 1.78, verified: true }],
    3.0
  );
  assert.deepEqual(
    narratorCharLines.map((l) => l.text),
    ["Warga heboh", "Hah serius nih", "Begitu katanya"]
  );

  // 5, 6, 8, 9. Original word timestamps, order, count preserved identically; no negative or > audioDurationSec
  const audioDur = 3.0;
  const flattened = narratorCharLines.flatMap((l) => l.words);
  assert.equal(flattened.length, narratorAndCharWords.length);
  for (let i = 0; i < narratorAndCharWords.length; i += 1) {
    assert.equal(flattened[i].sanitizedIndex, i);
    assert.deepEqual(flattened[i].word, narratorAndCharWords[i]);
    assert.ok(flattened[i].effectiveStartSec >= 0);
    assert.ok(flattened[i].effectiveEndSec >= flattened[i].effectiveStartSec);
    assert.ok(flattened[i].effectiveEndSec <= audioDur);
  }
  for (let idx = 0; idx < narratorCharLines.length; idx += 1) {
    assert.equal(narratorCharLines[idx].lineIndex, idx);
    assert.ok(narratorCharLines[idx].startSec >= 0);
    assert.ok(narratorCharLines[idx].endSec <= audioDur);
  }

  // 7. Unknown / unverified speaker fails closed without guessing and stays separated from verified character
  const failClosedWords = [
    mkWord("Suara", 0.1, 0.4),
    mkWord("asing", 0.42, 0.75),
    mkWord("Halo", 0.78, 1.1),
    mkWord("Kiko", 1.12, 1.45),
  ];
  const unknownSpeakerLines = groupWordsIntoSpeakerAwareSubtitleLines(
    failClosedWords,
    opts,
    [
      { speaker: "mystery_guest", startSec: 0.1, endSec: 0.76, verified: true },
      { speaker: "kiko", startSec: 0.77, endSec: 1.5, verified: true },
    ],
    2.0
  );
  assert.deepEqual(
    unknownSpeakerLines.map((l) => l.text),
    ["Suara asing", "Halo Kiko"]
  );
  const unverifiedSpeakerLines = groupWordsIntoSpeakerAwareSubtitleLines(
    failClosedWords,
    opts,
    [
      { speaker: "pak_kumis", startSec: 0.1, endSec: 0.76, verified: false },
      { speaker: "kiko", startSec: 0.77, endSec: 1.5, verified: true },
    ],
    2.0
  );
  assert.deepEqual(
    unverifiedSpeakerLines.map((l) => l.text),
    ["Suara asing", "Halo Kiko"]
  );

  // 11. Long single-speaker turn still wraps according to existing grouping limits (maxWordsPerLine=4)
  const longSingleSpeakerWords = [
    mkWord("Satu", 0.1, 0.3),
    mkWord("dua", 0.32, 0.5),
    mkWord("tiga", 0.52, 0.7),
    mkWord("empat", 0.72, 0.9),
    mkWord("lima", 0.92, 1.1),
    mkWord("enam", 1.12, 1.3),
    mkWord("tujuh", 1.32, 1.5),
  ];
  const longLines = groupWordsIntoSpeakerAwareSubtitleLines(
    longSingleSpeakerWords,
    opts,
    [{ speaker: "bara", startSec: 0.05, endSec: 1.6, verified: true }],
    2.0
  );
  assert.deepEqual(
    longLines.map((l) => l.text),
    ["Satu dua tiga empat", "lima enam tujuh"]
  );
  for (const l of longLines) {
    assert.ok(l.words.length <= opts.maxWordsPerLine);
  }

  // 10 & 12. Omitted or empty speakerTimeline preserves exact legacy grouping behavior
  assert.deepEqual(
    groupWordsIntoSpeakerAwareSubtitleLines(twoSpeakerWords, opts, undefined, 3.0),
    groupWordsIntoSubtitleLines(twoSpeakerWords, opts)
  );
  assert.deepEqual(
    groupWordsIntoSpeakerAwareSubtitleLines(twoSpeakerWords, opts, [], 3.0),
    groupWordsIntoSubtitleLines(twoSpeakerWords, opts)
  );

  // End-to-end through buildHybrid25DFrameState: adapter applies speaker-aware chunking
  const adapterProps = createGenericEpisodeProps({
    video: { width: 1080, height: 1920, fps: 30, durationSec: 3, totalFrames: 90 },
    audio: {
      localPath: "final_audio.mp3",
      timestampsPath: "timestamps.json",
      durationSec: 3,
      voiceId: "id-ID-ArdiNeural",
      wordCount: twoSpeakerWords.length,
    },
    words: twoSpeakerWords,
    speakerTimeline: twoSpeakerTimeline,
    timeline: [
      {
        sceneIndex: 0,
        startSec: 0,
        endSec: 3,
        durationSec: 3,
        originalDurationSec: 3,
        timeRange: "00:00-00:03",
        location: "Pos Satpam",
        character: "Kiko",
        expressionOrPose: "datar",
        camera: "medium_shot",
        highlightText: "",
        visibleActors: ["kiko", "pak_kumis"],
      },
    ],
  });
  // Frame 51 = 1.70s (Kiko saying "sepuasnya"): chunk MUST NOT contain Pak Kumis's "Betul"
  const kikoFrame = buildHybrid25DFrameState(adapterProps, 51, 30);
  assert.equal(kikoFrame.subtitle.line?.text, "sepuasnya");
  assert.equal(kikoFrame.subtitle.activeWord?.word, "sepuasnya");
  // Frame 66 = 2.20s (Pak Kumis saying "Betul"): chunk MUST start fresh with Pak Kumis
  const pkFrame = buildHybrid25DFrameState(adapterProps, 66, 30);
  assert.equal(pkFrame.subtitle.line?.text, "Betul Kiko Tapi");
  assert.equal(pkFrame.subtitle.activeWord?.word, "Betul");
});

test("Increment 3.6M-G-F: Listener interaction posture, Bara dynamic handsInPockets gesture, and zero mouth/subtitle regression", async () => {
  const { buildHybrid25DFrameState } = await import(
    "../src/distriklol/hybrid25d/adapter"
  );
  const { buildHybrid25DBaraRigElement } = await import(
    "../src/distriklol/hybrid25d/Hybrid25DComposition"
  );

  const props = createGenericEpisodeProps({
    video: { width: 1080, height: 1920, fps: 30, durationSec: 9, totalFrames: 270 },
    audio: {
      localPath: "final_audio.mp3",
      timestampsPath: "timestamps.json",
      durationSec: 9,
      voiceId: "id-ID-ArdiNeural",
      wordCount: 5,
    },
    timeline: [
      {
        sceneIndex: 0,
        startSec: 0,
        endSec: 9,
        durationSec: 9,
        originalDurationSec: 9,
        timeRange: "00:00-00:09",
        location: "Pos Satpam Distrik",
        character: "Kiko",
        expressionOrPose: "datar",
        camera: "medium_shot",
        highlightText: "",
        visibleActors: ["kiko", "pak_kumis", "bara"],
      },
    ],
    words: [
      { word: "Narasi", offsetTicks: 2000000, durationTicks: 6000000, startSec: 0.2, endSec: 0.8, durationSec: 0.6 },
      { word: "Halo", offsetTicks: 15000000, durationTicks: 8000000, startSec: 1.5, endSec: 2.3, durationSec: 0.8 },
      { word: "Lanjut", offsetTicks: 27000000, durationTicks: 7000000, startSec: 2.7, endSec: 3.4, durationSec: 0.7 },
      { word: "Betul", offsetTicks: 40000000, durationTicks: 8000000, startSec: 4.0, endSec: 4.8, durationSec: 0.8 },
      { word: "Galon", offsetTicks: 60000000, durationTicks: 10000000, startSec: 6.0, endSec: 7.0, durationSec: 1.0 },
    ],
    speakerTimeline: [
      { speaker: "kiko", startSec: 1.4, endSec: 3.5, verified: true },
      { speaker: "pak_kumis", startSec: 3.9, endSec: 5.0, verified: true },
      { speaker: "bara", startSec: 5.9, endSec: 7.2, verified: true },
    ],
  });

  // 1. Narrator window (0.5s = frame 15): all actors REST, neutral gaze, Bara handsInPockets=true
  const narratorSt = buildHybrid25DFrameState(props, 15, 30);
  for (const id of HYBRID25D_ACTOR_IDS) {
    assert.equal(narratorSt.actors[id].isSpeaking, false);
    assert.equal(narratorSt.actors[id].face.viseme, "REST");
    assert.equal(narratorSt.actors[id].face.gaze.x, 0);
  }
  const baraRestEl = buildHybrid25DBaraRigElement(narratorSt.actors.bara);
  assert.equal((baraRestEl.props as { handsInPockets?: boolean }).handsInPockets, true);
  const baraRestSvg = renderToStaticMarkup(baraRestEl);
  // Hands-in-pockets path from BaraRigSvg
  assert.ok(baraRestSvg.includes("M164 398 Q128 468 196 522"), "Bara REST must render hands-in-pockets");

  // 2. Kiko speaking (2.0s = frame 60): Pak Kumis & Bara look left toward Kiko with distinct subtle head tilts, strictly REST
  const kikoSpeakSt = buildHybrid25DFrameState(props, 60, 30);
  assert.equal(kikoSpeakSt.actors.kiko.isSpeaking, true);
  assert.notEqual(kikoSpeakSt.actors.kiko.face.viseme, "REST");
  assert.equal(kikoSpeakSt.actors.pak_kumis.isSpeaking, false);
  assert.equal(kikoSpeakSt.actors.pak_kumis.face.viseme, "REST");
  assert.equal(kikoSpeakSt.actors.bara.isSpeaking, false);
  assert.equal(kikoSpeakSt.actors.bara.face.viseme, "REST");
  assert.ok(kikoSpeakSt.actors.pak_kumis.face.gaze.x < -0.4, "Pak Kumis should look left toward Kiko");
  assert.ok(kikoSpeakSt.actors.bara.face.gaze.x < -0.3, "Bara should look left toward Kiko");
  assert.ok(kikoSpeakSt.actors.pak_kumis.pose.headTiltDeg < 0, "Pak Kumis head tilts subtly toward Kiko");
  assert.ok(kikoSpeakSt.actors.bara.pose.headTiltDeg < 0, "Bara head tilts subtly toward Kiko");
  assert.notEqual(
    kikoSpeakSt.actors.pak_kumis.pose.headTiltDeg,
    kikoSpeakSt.actors.bara.pose.headTiltDeg,
    "Listeners must have distinct posture profiles (not identical motion)"
  );

  // 3. Inter-word gap inside Kiko's turn (2.5s = frame 75): listeners keep gentle orientation, all mouths REST
  const kikoGapSt = buildHybrid25DFrameState(props, 75, 30);
  assert.equal(kikoGapSt.actors.kiko.isSpeaking, false);
  assert.equal(kikoGapSt.actors.kiko.face.viseme, "REST");
  assert.equal(kikoGapSt.actors.pak_kumis.face.viseme, "REST");
  assert.equal(kikoGapSt.actors.bara.face.viseme, "REST");
  assert.ok(kikoGapSt.actors.pak_kumis.face.gaze.x < -0.4, "Listener gaze stays smooth across micro-gap");

  // 4. Bara speaking (6.5s = frame 195): Bara switches to articulated sleeves (`handsInPockets=false`), active viseme,
  //    Kiko looks right & Pak Kumis looks left toward Bara (both strictly REST)
  const baraSpeakSt = buildHybrid25DFrameState(props, 195, 30);
  assert.equal(baraSpeakSt.actors.bara.isSpeaking, true);
  assert.notEqual(baraSpeakSt.actors.bara.face.viseme, "REST");
  assert.equal(baraSpeakSt.actors.kiko.isSpeaking, false);
  assert.equal(baraSpeakSt.actors.kiko.face.viseme, "REST");
  assert.equal(baraSpeakSt.actors.pak_kumis.isSpeaking, false);
  assert.equal(baraSpeakSt.actors.pak_kumis.face.viseme, "REST");
  assert.ok(baraSpeakSt.actors.kiko.face.gaze.x > 0.4, "Kiko looks right toward Bara");
  assert.ok(baraSpeakSt.actors.pak_kumis.face.gaze.x < -0.4, "Pak Kumis looks left toward Bara");

  const baraSpeakEl = buildHybrid25DBaraRigElement(baraSpeakSt.actors.bara);
  assert.equal((baraSpeakEl.props as { handsInPockets?: boolean }).handsInPockets, false);
  const baraSpeakSvg = renderToStaticMarkup(baraSpeakEl);
  // Articulated maroon sleeves & hands rendered when handsInPockets=false
  assert.ok(
    baraSpeakSvg.includes("M146 402 Q134 434 134 466 L166 468 L178 408 Z"),
    "Bara speaking must render articulated maroon sleeves"
  );
  assert.ok(
    !baraSpeakSvg.includes("M164 398 Q128 468 196 522"),
    "Bara speaking must not stay locked in hands-in-pockets"
  );
  assert.notEqual(baraSpeakSvg, baraRestSvg);

  // 5. Return to REST after Bara finishes (8.0s = frame 240): no lingering speaking gesture
  const afterBaraSt = buildHybrid25DFrameState(props, 240, 30);
  assert.equal(afterBaraSt.actors.bara.isSpeaking, false);
  assert.equal(afterBaraSt.actors.bara.face.viseme, "REST");
  const afterBaraEl = buildHybrid25DBaraRigElement(afterBaraSt.actors.bara);
  assert.equal((afterBaraEl.props as { handsInPockets?: boolean }).handsInPockets, true);
});

test("Increment 3.6M-G-G: Expressive character acting, conservative expression priority, distinct gestures, desynced idle, and SVG cache correctness", async () => {
  const { buildHybrid25DFrameState } = await import(
    "../src/distriklol/hybrid25d/adapter"
  );
  const {
    buildHybrid25DBaraRigElement,
    buildHybrid25DPakKumisRigElement,
    mapActorExpressionToPakKumisExpression,
  } = await import("../src/distriklol/hybrid25d/Hybrid25DComposition");
  const { evaluateConservativeDialogueCue } = await import(
    "../src/distriklol/hybrid25d/actingDirector"
  );
  const { buildHybrid25DActorVisualKey } = await import(
    "../src/distriklol/hybrid25d/svgTextureCache"
  );

  // 1. Ambiguous standalone words MUST NOT trigger non-neutral emotions
  for (const ambiguous of ["kok", "gratis", "tenang", "betul"]) {
    assert.equal(
      evaluateConservativeDialogueCue(ambiguous, "kiko"),
      null,
      `Ambiguous word "${ambiguous}" must fall back to null/neutral`
    );
    assert.equal(
      evaluateConservativeDialogueCue(ambiguous, "pak_kumis"),
      null,
      `Ambiguous word "${ambiguous}" for Pak Kumis must fall back to null/neutral`
    );
  }

  // 2. Priority 1 (explicit storyboard expressionOrPose) > Priority 2 (dialogue cues) > Priority 3 (datar)
  const expressiveProps = createGenericEpisodeProps({
    video: { width: 1080, height: 1920, fps: 30, durationSec: 12, totalFrames: 360 },
    audio: {
      localPath: "final_audio.mp3",
      timestampsPath: "timestamps.json",
      durationSec: 12,
      voiceId: "id-ID-ArdiNeural",
      wordCount: 9,
    },
    timeline: [
      {
        sceneIndex: 0,
        startSec: 0,
        endSec: 4,
        durationSec: 4,
        originalDurationSec: 4,
        timeRange: "00:00-00:04",
        location: "Pos Satpam Distrik",
        character: "Kiko",
        expressionOrPose: "kaget bertanya",
        camera: "medium_shot",
        highlightText: "",
        visibleActors: ["kiko", "pak_kumis", "bara"],
      },
      {
        sceneIndex: 1,
        startSec: 4,
        endSec: 8,
        durationSec: 4,
        originalDurationSec: 4,
        timeRange: "00:04-00:08",
        location: "Warung Kopi Distrik",
        character: "Pak Kumis",
        expressionOrPose: "tegas",
        camera: "medium_shot",
        highlightText: "",
        visibleActors: ["kiko", "pak_kumis", "bara"],
      },
      {
        sceneIndex: 2,
        startSec: 8,
        endSec: 12,
        durationSec: 4,
        originalDurationSec: 4,
        timeRange: "00:08-00:12",
        location: "Warung Kopi Distrik",
        character: "Bara",
        expressionOrPose: "datar",
        camera: "medium_shot",
        highlightText: "",
        visibleActors: ["kiko", "pak_kumis", "bara"],
      },
    ],
    words: [
      { word: "Narasi", offsetTicks: 2000000, durationTicks: 5000000, startSec: 0.2, endSec: 0.7, durationSec: 0.5 },
      { word: "Hah", offsetTicks: 10000000, durationTicks: 6000000, startSec: 1.0, endSec: 1.6, durationSec: 0.6 },
      { word: "serius", offsetTicks: 18000000, durationTicks: 14000000, startSec: 1.8, endSec: 3.2, durationSec: 1.4 },
      { word: "Betul", offsetTicks: 42000000, durationTicks: 6000000, startSec: 4.2, endSec: 4.8, durationSec: 0.6 },
      { word: "syaratnya", offsetTicks: 49000000, durationTicks: 10000000, startSec: 4.9, endSec: 5.9, durationSec: 1.0 },
      { word: "portal", offsetTicks: 60000000, durationTicks: 12000000, startSec: 6.0, endSec: 7.2, durationSec: 1.2 },
      { word: "Eh", offsetTicks: 82000000, durationTicks: 6000000, startSec: 8.2, endSec: 8.8, durationSec: 0.6 },
      { word: "tunggu", offsetTicks: 89000000, durationTicks: 8000000, startSec: 8.9, endSec: 9.7, durationSec: 0.8 },
      { word: "bukannya", offsetTicks: 98000000, durationTicks: 12000000, startSec: 9.8, endSec: 11.0, durationSec: 1.2 },
    ],
    speakerTimeline: [
      { speaker: "kiko", startSec: 1.0, endSec: 3.4, verified: true },
      { speaker: "pak_kumis", startSec: 4.2, endSec: 7.4, verified: true },
      { speaker: "bara", startSec: 8.2, endSec: 11.2, verified: true },
    ],
  });

  // 3. Narrator window (0.4s = frame 12): neutral datar, desynchronized idle breathing across all 3 actors
  const narrSt = buildHybrid25DFrameState(expressiveProps, 12, 30);
  for (const id of HYBRID25D_ACTOR_IDS) {
    assert.equal(narrSt.actors[id].face.expression, "datar");
    assert.equal(narrSt.actors[id].face.viseme, "REST");
    assert.equal(narrSt.actors[id].isSpeaking, false);
  }
  assert.notEqual(
    narrSt.actors.kiko.pose.torsoTranslateY,
    narrSt.actors.pak_kumis.pose.torsoTranslateY,
    "Idle breathing must be desynchronized across characters"
  );
  assert.notEqual(
    narrSt.actors.pak_kumis.pose.torsoTranslateY,
    narrSt.actors.bara.pose.torsoTranslateY,
    "Idle breathing must be desynchronized between Pak Kumis and Bara"
  );

  // 4. Kiko explicit shock onset (1.2s = frame 36): kaget + shock_recoil + shockLines; mid-turn (2.4s = frame 72): point_forward
  const kikoShockSt = buildHybrid25DFrameState(expressiveProps, 36, 30);
  assert.equal(kikoShockSt.actors.kiko.face.expression, "kaget");
  assert.equal(kikoShockSt.actors.kiko.face.showShockLines, true);
  assert.equal(kikoShockSt.actors.kiko.gesture, "shock_recoil");
  assert.notEqual(kikoShockSt.actors.kiko.face.viseme, "REST");
  // Selective listener reaction: Bara raises eyebrow (`bingung` -> `angkat_alis`), Pak Kumis stays calm `datar`, BOTH strictly REST
  assert.equal(kikoShockSt.actors.bara.face.expression, "bingung");
  assert.equal(kikoShockSt.actors.pak_kumis.face.expression, "datar");
  assert.equal(kikoShockSt.actors.bara.face.viseme, "REST");
  assert.equal(kikoShockSt.actors.pak_kumis.face.viseme, "REST");
  assert.equal(kikoShockSt.actors.bara.isSpeaking, false);
  assert.equal(kikoShockSt.actors.pak_kumis.isSpeaking, false);

  const kikoMidSt = buildHybrid25DFrameState(expressiveProps, 72, 30);
  assert.equal(kikoMidSt.actors.kiko.gesture, "point_forward");
  assert.equal(kikoMidSt.actors.kiko.face.showShockLines, false);

  // 5. Pak Kumis firm rule cue (4.5s = frame 135): hands_on_hips -> maps to `tegas` in actual SVG markup!
  const pkFirmSt = buildHybrid25DFrameState(expressiveProps, 135, 30);
  assert.equal(pkFirmSt.actors.pak_kumis.gesture, "hands_on_hips");
  assert.equal(
    mapActorExpressionToPakKumisExpression(
      pkFirmSt.actors.pak_kumis.face.expression,
      pkFirmSt.actors.pak_kumis.gesture
    ),
    "tegas"
  );
  const pkFirmSvg = renderToStaticMarkup(buildHybrid25DPakKumisRigElement(pkFirmSt.actors.pak_kumis));
  assert.ok(pkFirmSvg.includes("Pak Kumis Rig - tegas ("), "Pak Kumis SVG must visually render `tegas` expression");
  assert.notEqual(pkFirmSt.actors.pak_kumis.face.viseme, "REST");
  // Selective listener reaction: Kiko reacts `bingung`, Bara stays deadpan `datar`, both strictly REST
  assert.equal(pkFirmSt.actors.kiko.face.expression, "bingung");
  assert.equal(pkFirmSt.actors.bara.face.expression, "datar");
  assert.equal(pkFirmSt.actors.kiko.face.viseme, "REST");
  assert.equal(pkFirmSt.actors.bara.face.viseme, "REST");

  // 6. Bara questioning cue (8.5s = frame 255): dialogue cue `eh tunggu bukannya` -> `angkat_alis` in Bara SVG & `curiga` on Pak Kumis listener SVG!
  const baraAskSt = buildHybrid25DFrameState(expressiveProps, 255, 30);
  assert.equal(baraAskSt.actors.bara.face.expression, "bingung");
  assert.notEqual(baraAskSt.actors.bara.face.viseme, "REST");
  const baraAskSvg = renderToStaticMarkup(buildHybrid25DBaraRigElement(baraAskSt.actors.bara));
  assert.ok(baraAskSvg.includes("Bara Rig - angkat_alis ("), "Bara SVG must visually render `angkat_alis`");
  assert.equal(baraAskSt.actors.pak_kumis.face.expression, "bingung");
  assert.equal(baraAskSt.actors.pak_kumis.face.viseme, "REST");
  const pkCurigaSvg = renderToStaticMarkup(buildHybrid25DPakKumisRigElement(baraAskSt.actors.pak_kumis));
  assert.ok(pkCurigaSvg.includes("Pak Kumis Rig - curiga (REST)"), "Pak Kumis listener SVG must visually render `curiga` with REST mouth");

  // 7. SVG cache key distinguishes expression changes & determinism check
  const keyDatar = buildHybrid25DActorVisualKey({
    actorId: "pak_kumis",
    width: 512,
    height: 768,
    accessoryVariant: "satpam",
    face: narrSt.actors.pak_kumis.face,
    pose: narrSt.actors.pak_kumis.pose,
  });
  const keyCuriga = buildHybrid25DActorVisualKey({
    actorId: "pak_kumis",
    width: 512,
    height: 768,
    accessoryVariant: "satpam",
    face: baraAskSt.actors.pak_kumis.face,
    pose: baraAskSt.actors.pak_kumis.pose,
  });
  assert.notEqual(keyDatar, keyCuriga, "SVG texture cache key must differ when expression changes");

  // Determinism: identical call produces deep-equal frame state
  assert.deepEqual(
    buildHybrid25DFrameState(expressiveProps, 255, 30),
    baraAskSt
  );
});

test("Increment 3.6M-G-H3B: Subtitle micro-gap highlight hold, comedy beat separation ('Hah'), and reset across lines/speakers", async () => {
  const { buildHybrid25DFrameState } = await import(
    "../src/distriklol/hybrid25d/adapter"
  );
  const { resolveActiveSubtitleLineAtFrame, groupWordsIntoSubtitleLines } = await import(
    "../src/shared/subtitles"
  );

  const mkWord = (word: string, startSec: number, endSec: number) => ({
    word,
    offsetTicks: Math.round(startSec * 10_000_000),
    durationTicks: Math.round((endSec - startSec) * 10_000_000),
    startSec,
    endSec,
    durationSec: Number((endSec - startSec).toFixed(6)),
  });

  // Scenario:
  // - Kiko says "Hah" (1.00..1.40s), then 0.47s comedy pause, then "Pak" (1.87..2.10s) + 0.20s micro-gap + "Kumis" (2.30..2.65s)
  // - 0.35s speaker switch gap
  // - Pak Kumis says "Betul" (3.00..3.30s) + "Kiko" (3.35..3.70s)
  const words = [
    mkWord("Hah", 1.0, 1.4),
    mkWord("Pak", 1.87, 2.1),
    mkWord("Kumis", 2.3, 2.65),
    mkWord("Betul", 3.0, 3.3),
    mkWord("Kiko", 3.35, 3.7),
  ];
  const speakerTimeline = [
    { speaker: "kiko", startSec: 0.95, endSec: 2.7, verified: true },
    { speaker: "pak_kumis", startSec: 2.95, endSec: 3.75, verified: true },
  ];

  const props = createGenericEpisodeProps({
    video: { width: 1080, height: 1920, fps: 30, durationSec: 4.5, totalFrames: 135 },
    audio: {
      localPath: "final_audio.mp3",
      timestampsPath: "timestamps.json",
      durationSec: 4.5,
      voiceId: "id-ID-ArdiNeural",
      wordCount: words.length,
    },
    words,
    speakerTimeline,
    timeline: [
      {
        sceneIndex: 0,
        startSec: 0,
        endSec: 4.5,
        durationSec: 4.5,
        originalDurationSec: 4.5,
        timeRange: "00:00-00:04",
        location: "Pos Satpam Distrik",
        character: "Kiko",
        expressionOrPose: "kaget",
        camera: "medium_shot",
        highlightText: "",
        visibleActors: ["kiko", "pak_kumis"],
      },
    ],
  });

  // 6. Comedy beat "Hah" is separated from "Pak Kumis" (0.47s pause > 0.40s maxPauseGapSec)
  const hahFrame = buildHybrid25DFrameState(props, 36, 30); // 1.20s
  assert.equal(hahFrame.subtitle.line?.text, "Hah");
  assert.equal(hahFrame.subtitle.activeWordIndexInLine, 0);

  // 3 & 4. After "Hah" ends (1.60s = frame 48): line is null and highlight resets to -1
  const comedyGapFrame = buildHybrid25DFrameState(props, 48, 30);
  assert.equal(comedyGapFrame.subtitle.line, null);
  assert.equal(comedyGapFrame.subtitle.activeWordIndexInLine, -1);

  // 7. "Pak" and "Kumis" (0.20s micro-gap <= 0.40s) stay grouped in one line
  const pakFrame = buildHybrid25DFrameState(props, 60, 30); // 2.00s ("Pak")
  assert.equal(pakFrame.subtitle.line?.text, "Pak Kumis");
  assert.equal(pakFrame.subtitle.activeWordIndexInLine, 0);

  // 1. Intra-line micro-gap (2.20s = frame 66, between "Pak" end 2.10s and "Kumis" start 2.30s):
  //    highlight HOLDS on word 0 ("Pak") instead of flickering to -1!
  const microGapFrame = buildHybrid25DFrameState(props, 66, 30);
  assert.equal(microGapFrame.subtitle.line?.text, "Pak Kumis");
  assert.equal(microGapFrame.subtitle.activeWordIndexInLine, 0);
  assert.equal(microGapFrame.subtitle.lineResolution.activeWordIndexInLine, 0);
  // Strict: word-level speaking state & timestamps remain untouched
  assert.equal(microGapFrame.subtitle.isSpeaking, false);

  // 2. Next word active (2.45s = frame 74, "Kumis"): highlight advances cleanly to word 1
  const kumisFrame = buildHybrid25DFrameState(props, 74, 30);
  assert.equal(kumisFrame.subtitle.line?.text, "Pak Kumis");
  assert.equal(kumisFrame.subtitle.activeWordIndexInLine, 1);

  // 5. Speaker switch gap (2.85s = frame 85): highlight resets to -1 and NEVER leaks into Pak Kumis
  const spkGapFrame = buildHybrid25DFrameState(props, 85, 30);
  assert.equal(spkGapFrame.subtitle.line, null);
  assert.equal(spkGapFrame.subtitle.activeWordIndexInLine, -1);

  const pkFrame = buildHybrid25DFrameState(props, 94, 30); // 3.13s ("Betul")
  assert.equal(pkFrame.subtitle.line?.text, "Betul Kiko");
  assert.equal(pkFrame.subtitle.activeWordIndexInLine, 0);

  // 8. Legacy `shared/subtitles.ts` behavior is 100% untouched (still returns -1 during micro-gap)
  const sharedLines = groupWordsIntoSubtitleLines(words, { minWordsPerLine: 2, maxWordsPerLine: 4, maxPauseGapSec: 0.4 });
  const sharedMicroGap = resolveActiveSubtitleLineAtFrame(sharedLines, 66, 30);
  assert.equal(sharedMicroGap.activeWordIndexInLine, -1);
});

test("Increment 3.6M-G-H3C-B: Procedural environmental ambience spans merge contiguous scenes, enforce <= 0.08 fade bounds, and fail open", async () => {
  const {
    HYBRID25D_AMBIENCE_MAX_VOLUME,
    buildHybrid25DAmbienceSpans,
    computeHybrid25DAmbienceVolume,
    resolveHybrid25DAmbienceSource,
  } = await import("../src/distriklol/hybrid25d/Hybrid25DComposition");
  const { resolveHybrid25DEnvironment } = await import(
    "../src/distriklol/hybrid25d/environmentRegistry"
  );

  // 1. Only guard_post & shop_warung have ambience; other 3 environments return null
  assert.ok(resolveHybrid25DAmbienceSource("guard_post")?.endsWith("guard_post_ambience.mp3"));
  assert.ok(resolveHybrid25DAmbienceSource("shop_warung")?.endsWith("shop_warung_ambience.mp3"));
  assert.equal(resolveHybrid25DAmbienceSource("house_yard"), null);
  assert.equal(resolveHybrid25DAmbienceSource("living_room"), null);
  assert.equal(resolveHybrid25DAmbienceSource("sidewalk_street"), null);
  assert.ok(resolveHybrid25DEnvironment("guard_post").config.ambienceAssetPath);
  assert.ok(resolveHybrid25DEnvironment("shop_warung").config.ambienceAssetPath);
  assert.equal(resolveHybrid25DEnvironment("living_room").config.ambienceAssetPath, null);

  // 2. Contiguous same-environment scenes merge into ONE span (no loop restart), short scene (<1s) skipped,
  //    non-ambience environment skipped, and zero overlap across spans
  const timeline = [
    {
      sceneIndex: 0, startSec: 0, endSec: 3, durationSec: 3, originalDurationSec: 3,
      timeRange: "00:00-00:03", location: "Pos Satpam Distrik", character: "Kiko",
      expressionOrPose: "datar", camera: "medium_shot", highlightText: "",
    },
    {
      sceneIndex: 1, startSec: 3, endSec: 6, durationSec: 3, originalDurationSec: 3,
      timeRange: "00:03-00:06", location: "Gerbang Portal Satpam", character: "Pak Kumis",
      expressionOrPose: "tegas", camera: "medium_shot", highlightText: "",
    },
    {
      sceneIndex: 2, startSec: 6, endSec: 6.7, durationSec: 0.7, originalDurationSec: 0.7,
      timeRange: "00:06-00:07", location: "Warung Kopi Distrik", character: "Bara",
      expressionOrPose: "datar", camera: "medium_shot", highlightText: "",
    },
    {
      sceneIndex: 3, startSec: 6.7, endSec: 9.7, durationSec: 3, originalDurationSec: 3,
      timeRange: "00:07-00:10", location: "Ruang Tamu Rumah", character: "Kiko",
      expressionOrPose: "datar", camera: "medium_shot", highlightText: "",
    },
    {
      sceneIndex: 4, startSec: 9.7, endSec: 13.7, durationSec: 4, originalDurationSec: 4,
      timeRange: "00:10-00:14", location: "Warung Kopi Distrik", character: "Pak Kumis",
      expressionOrPose: "senyum", camera: "wide_shot", highlightText: "",
    },
  ];

  const spans = buildHybrid25DAmbienceSpans(timeline, 30, 411);
  assert.equal(spans.length, 2, "Expected 2 spans: merged guard_post [0..180) and shop_warung [291..411)");
  assert.equal(spans[0].environmentId, "guard_post");
  assert.equal(spans[0].startFrame, 0);
  assert.equal(spans[0].endFrame, 180);
  assert.equal(spans[0].durationInFrames, 180);
  assert.equal(spans[1].environmentId, "shop_warung");
  assert.equal(spans[1].startFrame, 291);
  assert.equal(spans[1].endFrame, 411);
  assert.ok(spans[0].endFrame <= spans[1].startFrame, "Ambience spans must never overlap");

  // 3. Fade-in & fade-out stay strictly in [0, 0.08] for both normal and short spans
  for (const dur of [30, 45, 180]) {
    for (let f = 0; f < dur; f += 1) {
      const vol = computeHybrid25DAmbienceVolume(f, dur, 30);
      assert.ok(Number.isFinite(vol) && vol >= 0 && vol <= HYBRID25D_AMBIENCE_MAX_VOLUME);
    }
    assert.equal(computeHybrid25DAmbienceVolume(0, dur, 30), 0);
    assert.equal(computeHybrid25DAmbienceVolume(dur - 1, dur, 30), 0);
    assert.equal(computeHybrid25DAmbienceVolume(Math.floor(dur / 2), dur, 30), HYBRID25D_AMBIENCE_MAX_VOLUME);
  }

  // 4. Fail-open when asset resolver returns null (missing asset) or timeline is empty/invalid
  assert.deepEqual(buildHybrid25DAmbienceSpans(timeline, 30, 411, () => null), []);
  assert.deepEqual(buildHybrid25DAmbienceSpans([], 30, 411), []);
  assert.deepEqual(buildHybrid25DAmbienceSpans(null, 30, 411), []);
});
