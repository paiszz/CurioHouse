import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { RenderProps } from "../src/contracts";
import { buildHybrid25DFrameState } from "../src/distriklol/hybrid25d/adapter";
import {
  PAK_KUMIS_SUPPORTED_VARIANTS,
  PakKumisHybridRigSvg,
} from "../src/distriklol/hybrid25d/pakKumisVariants";
import {
  SvgTextureCache,
  buildHybrid25DActorVisualKey,
  runGuardedTextureTask,
  type Hybrid25DActorVisualKeyInput,
} from "../src/distriklol/hybrid25d/svgTextureCache";
import { BaraRigSvg } from "../src/distriklol/prototype/BaraRigSvg";
import { KikoRigSvg } from "../src/distriklol/prototype/KikoRigSvg";
import {
  ALL_VISEME_IDS,
  type RigFaceState,
  type RigPoseState,
} from "../src/distriklol/prototype/types";

type MockTexture = {
  id: number;
  disposed: boolean;
};

const BASE_POSE: RigPoseState = {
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

const BASE_FACE: RigFaceState = {
  expression: "datar",
  viseme: "REST",
  jawOpen: 0,
  blinkProgress: 0,
  gaze: { x: 0, y: 0 },
  showSweat: false,
  showShockLines: false,
};

function makeVisualInput(
  overrides?: Partial<Hybrid25DActorVisualKeyInput>
): Hybrid25DActorVisualKeyInput {
  return {
    actorId: "kiko",
    width: 512,
    height: 768,
    accessoryVariant: "none",
    holdClipboard: false,
    handsInPockets: false,
    showGroundShadow: false,
    face: { ...BASE_FACE, gaze: { ...BASE_FACE.gaze } },
    pose: { ...BASE_POSE },
    ...overrides,
  };
}

test("3.6E [1-10]: exact-state cache keys, zero collision across visual changes, hit reuse, and LRU eviction", () => {
  const baseKey = buildHybrid25DActorVisualKey(makeVisualInput());
  const identicalKey = buildHybrid25DActorVisualKey(makeVisualInput());
  assert.equal(baseKey, identicalKey); // 8. Deterministic

  // 2-7. Every visual change produces a distinct key
  const visemeKey = buildHybrid25DActorVisualKey(
    makeVisualInput({ face: { ...BASE_FACE, viseme: "AA", jawOpen: 0.78 } })
  );
  const exprKey = buildHybrid25DActorVisualKey(
    makeVisualInput({ face: { ...BASE_FACE, expression: "kaget" } })
  );
  const blinkKey = buildHybrid25DActorVisualKey(
    makeVisualInput({ face: { ...BASE_FACE, blinkProgress: 1.0 } })
  );
  const gazeKey = buildHybrid25DActorVisualKey(
    makeVisualInput({ face: { ...BASE_FACE, gaze: { x: 0.65, y: 0 } } })
  );
  const gestureKey = buildHybrid25DActorVisualKey(
    makeVisualInput({ pose: { ...BASE_POSE, leftUpperArmDeg: 28, rightForearmDeg: 64 } })
  );
  const accSatpamKey = buildHybrid25DActorVisualKey(
    makeVisualInput({ actorId: "pak_kumis", accessoryVariant: "satpam" })
  );
  const accPakRtKey = buildHybrid25DActorVisualKey(
    makeVisualInput({ actorId: "pak_kumis", accessoryVariant: "pak_rt" })
  );

  // 9. Zero collisions across all distinct visual states
  const distinctKeys = new Set([
    baseKey,
    visemeKey,
    exprKey,
    blinkKey,
    gazeKey,
    gestureKey,
    accSatpamKey,
    accPakRtKey,
  ]);
  assert.equal(distinctKeys.size, 8);

  // 1 & 10. Cache hit reuse & bounded LRU eviction
  const cache = new SvgTextureCache<MockTexture>(2);
  let nextId = 1;
  const createTex = (): MockTexture => ({ id: nextId++, disposed: false });

  assert.equal(cache.acquire(baseKey), null);
  const t1 = createTex();
  cache.storeAndAcquire({
    key: baseKey,
    texture: t1,
    svgMarkup: "<svg>1</svg>",
    onDispose: (t) => {
      t.disposed = true;
    },
  });
  cache.release(baseKey);

  // Identical state reuses exact same texture (HIT)
  const hit = cache.acquire(baseKey);
  assert.ok(hit !== null && hit.texture.id === t1.id);
  cache.release(baseKey);

  // Add 2 more unpinned entries -> oldest (baseKey or visemeKey) is evicted & disposed
  const t2 = createTex();
  cache.storeAndAcquire({
    key: visemeKey,
    texture: t2,
    svgMarkup: "<svg>2</svg>",
    onDispose: (t) => {
      t.disposed = true;
    },
  });
  cache.release(visemeKey);

  const t3 = createTex();
  cache.storeAndAcquire({
    key: exprKey,
    texture: t3,
    svgMarkup: "<svg>3</svg>",
    onDispose: (t) => {
      t.disposed = true;
    },
  });
  cache.release(exprKey);

  assert.equal(t1.disposed, true, "Oldest unpinned LRU entry must be evicted and disposed");
  assert.equal(cache.getStats().evictions, 1);
  assert.equal(cache.getStats().activeEntries, 2);
});

test("3.6E [11-16]: resource lifecycle protects pinned textures, disposes on release/unmount, prevents leaks, and never hangs on error", async () => {
  const cache = new SvgTextureCache<MockTexture>(2);
  let nextId = 1;
  const created: MockTexture[] = [];
  const createTex = (): MockTexture => {
    const t = { id: nextId++, disposed: false };
    created.push(t);
    return t;
  };

  // 11. Pinned texture (refCount > 0) MUST NOT be disposed even when over maxEntries
  const k1 = "k1";
  const k2 = "k2";
  const k3 = "k3";
  const t1 = createTex();
  cache.storeAndAcquire({ key: k1, texture: t1, svgMarkup: "1", onDispose: (t) => { t.disposed = true; } });
  const t2 = createTex();
  cache.storeAndAcquire({ key: k2, texture: t2, svgMarkup: "2", onDispose: (t) => { t.disposed = true; } });
  const t3 = createTex();
  cache.storeAndAcquire({ key: k3, texture: t3, svgMarkup: "3", onDispose: (t) => { t.disposed = true; } });

  assert.equal(t1.disposed, false, "Pinned texture must NEVER be disposed while in use");
  assert.equal(t2.disposed, false);
  assert.equal(t3.disposed, false);

  // 12. Once released, overflow entry is safely evicted and disposed
  cache.release(k1);
  assert.equal(t1.disposed, true, "Released overflow entry must be safely disposed");
  assert.equal(cache.getStats().activeEntries, 2);

  // 13. Full composition unmount cleanup disposes all remaining resources
  cache.disposeAll();
  assert.equal(t2.disposed, true);
  assert.equal(t3.disposed, true);
  assert.equal(cache.getStats().activeEntries, 0);

  // 14 & 16. Repeated mount/unmount cycles leak ZERO entries & respect maxEntries cap
  const cycleCache = new SvgTextureCache<MockTexture>(4);
  for (let cycle = 0; cycle < 10; cycle += 1) {
    const key = `cycle_${cycle}`;
    const tex = createTex();
    cycleCache.storeAndAcquire({ key, texture: tex, svgMarkup: key, onDispose: (t) => { t.disposed = true; } });
    cycleCache.release(key);
    assert.ok(cycleCache.getStats().activeEntries <= 4, "Cache must never grow unboundedly");
  }
  cycleCache.disposeAll();
  const s = cycleCache.getStats();
  assert.equal(s.activeEntries, 0);
  assert.equal(s.disposals, s.textureAllocations, "Every allocated texture must be disposed");

  // 15. Error during texture generation ALWAYS invokes continueRender (never hangs render)
  let delayCalls = 0;
  let continueCalls = 0;
  const errRes = await runGuardedTextureTask({
    delayRender: () => {
      delayCalls += 1;
      return 77;
    },
    continueRender: (handle) => {
      assert.equal(handle, 77);
      continueCalls += 1;
    },
    label: "error-test",
    task: () => {
      throw new Error("Simulated SVG rasterization failure");
    },
  });
  assert.equal(errRes.ok, false);
  assert.equal(delayCalls, 1);
  assert.equal(continueCalls, 1);
});

test("3.6E [17-24]: visual compatibility for Kiko 8 visemes, Pak Kumis 8 visemes x 4 variants, Bara, blink/gaze/gesture, and 3.6B-3.6D pipeline", () => {
  // 17. Kiko all 8 visemes produce distinct cache keys & valid SVG markup
  const kikoMarkups = new Set<string>();
  for (const viseme of ALL_VISEME_IDS) {
    const markup = renderToStaticMarkup(
      React.createElement(KikoRigSvg, {
        pose: BASE_POSE,
        face: { ...BASE_FACE, viseme, jawOpen: viseme === "REST" ? 0 : 0.7 },
        showGroundShadow: false,
      })
    );
    assert.ok(markup.startsWith("<svg"));
    kikoMarkups.add(markup);
  }
  assert.equal(kikoMarkups.size, 8, "Kiko must preserve all 8 distinct viseme SVG shapes");

  // 18-19. Pak Kumis 8 visemes x 4 accessory variants all produce distinct valid SVGs
  const pkKeys = new Set<string>();
  for (const variant of PAK_KUMIS_SUPPORTED_VARIANTS) {
    for (const viseme of ALL_VISEME_IDS) {
      const key = buildHybrid25DActorVisualKey(
        makeVisualInput({
          actorId: "pak_kumis",
          accessoryVariant: variant,
          face: { ...BASE_FACE, viseme },
        })
      );
      pkKeys.add(key);
    }
    const svg = renderToStaticMarkup(
      React.createElement(PakKumisHybridRigSvg, {
        accessoryVariant: variant,
        pose: BASE_POSE,
        face: { expression: "tegas", viseme: "AA", jawOpen: 0.78, blinkProgress: 0, gaze: { x: 0, y: 0 } },
      })
    );
    assert.ok(svg.includes(`data-pak-kumis-variant="${variant}"`));
  }
  assert.equal(pkKeys.size, 32, "Pak Kumis 4 variants x 8 visemes must produce 32 distinct cache keys");

  // Bara compatibility
  const baraSvg = renderToStaticMarkup(
    React.createElement(BaraRigSvg, {
      pose: BASE_POSE,
      face: { expression: "datar", blinkProgress: 0, gaze: { x: 0.4, y: 0 } },
      handsInPockets: true,
      showGroundShadow: false,
    })
  );
  assert.ok(baraSvg.startsWith("<svg"));

  // 20-21. Blink, gaze, and gesture changes produce distinct SVG output
  const kikoBlink0 = renderToStaticMarkup(
    React.createElement(KikoRigSvg, { pose: BASE_POSE, face: { ...BASE_FACE, blinkProgress: 0 } })
  );
  const kikoBlink1 = renderToStaticMarkup(
    React.createElement(KikoRigSvg, { pose: BASE_POSE, face: { ...BASE_FACE, blinkProgress: 1 } })
  );
  const kikoGazeRight = renderToStaticMarkup(
    React.createElement(KikoRigSvg, { pose: BASE_POSE, face: { ...BASE_FACE, gaze: { x: 0.8, y: 0 } } })
  );
  const kikoGesture = renderToStaticMarkup(
    React.createElement(KikoRigSvg, { pose: { ...BASE_POSE, leftUpperArmDeg: 35 }, face: BASE_FACE })
  );
  assert.notEqual(kikoBlink0, kikoBlink1);
  assert.notEqual(kikoBlink0, kikoGazeRight);
  assert.notEqual(kikoBlink0, kikoGesture);

  // 22-24. Speaker gating (3.6B), environment registry (3.6D), and camera mapping (3.6C) stay intact
  const props: RenderProps = {
    schemaVersion: 1,
    episode: {
      id: "1d8388e2-d86d-4a77-9f7e-f9c4cae6e778",
      channelSlug: "distriklol",
      episodeNumber: 9002,
      styleType: "hybrid_25d",
    },
    video: { width: 1080, height: 1920, fps: 30, durationSec: 3, totalFrames: 90 },
    audio: {
      localPath: "C:\\work\\ep9002\\final_audio.mp3",
      timestampsPath: "C:\\work\\ep9002\\timestamps.json",
      durationSec: 3,
      voiceId: "id-ID-ArdiNeural",
      wordCount: 1,
    },
    storyboard: [
      {
        index: 0, timeRange: "00:00-00:03", durationSec: 3, location: "Pos Satpam",
        character: "Kiko", expressionOrPose: "datar", camera: "wide_shot", highlightText: "TEST",
      },
    ],
    timeline: [
      {
        sceneIndex: 0, startSec: 0, endSec: 3, durationSec: 3, originalDurationSec: 3,
        timeRange: "00:00-00:03", location: "Pos Satpam", character: "Kiko",
        expressionOrPose: "datar", camera: "wide_shot", highlightText: "TEST",
      },
    ],
    words: [
      { word: "Galon", offsetTicks: 3000000, durationTicks: 8000000, startSec: 0.3, endSec: 1.1, durationSec: 0.8 },
    ],
  };

  const state = buildHybrid25DFrameState(props, 15, 30, {
    speakerTimeline: [{ speaker: "kiko", startSec: 0, endSec: 3 }],
  });
  assert.equal(state.speaker.activeSpeaker, "kiko");
  assert.equal(state.environmentId, "guard_post");
  assert.equal(state.cameraPreset, "wide_shot");
});
