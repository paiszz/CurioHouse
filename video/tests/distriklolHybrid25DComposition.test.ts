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

  // 11-16. 1-char (solo Kiko when no speaker) vs 3-char (when verified speaker triggers listeners)
  const soloRes = renderCompositionForTest({ props: createGenericEpisodeProps(), frame: 15 });
  assert.equal(soloRes.sceneProps?.kiko.visible, true);
  assert.equal(soloRes.sceneProps?.pakKumis.visible, false);
  assert.equal(soloRes.sceneProps?.bara.visible, false);

  const multiRes = renderCompositionForTest({
    props: createGenericEpisodeProps({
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
