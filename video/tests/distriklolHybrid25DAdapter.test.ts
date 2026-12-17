import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_COMPOSITION_FPS,
  DEFAULT_COMPOSITION_FRAMES,
  isValidVerifiedSpeakerSegment,
  normalizeDistriklolActorId,
  type RenderProps,
  type RenderSpeakerSegment,
} from "../src/contracts";
import { buildHybrid25DFrameState } from "../src/distriklol/hybrid25d/adapter";
import { HYBRID25D_ACTOR_IDS } from "../src/distriklol/hybrid25d/types";

/**
 * Representative Production `RenderProps` (schemaVersion: 1) fixture
 * modeled on Distriklol EP #9002 (read-only local test fixture).
 */
function createProductionRenderProps(
  overrides?: Partial<RenderProps>
): RenderProps {
  const base: RenderProps = {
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
      durationSec: 9.0,
      totalFrames: 270,
    },
    audio: {
      localPath: "C:\\work\\ep9002\\final_audio.mp3",
      timestampsPath: "C:\\work\\ep9002\\timestamps.json",
      durationSec: 9.0,
      voiceId: "id-ID-ArdiNeural",
      wordCount: 9,
    },
    storyboard: [
      {
        index: 0,
        timeRange: "00:00-00:03",
        durationSec: 3.0,
        location: "Pos Satpam Portal Komplek",
        character: "Pak Kumis",
        expressionOrPose: "tegas",
        camera: "wide_shot",
        highlightText: "STOP PORTAL!",
      },
      {
        index: 1,
        timeRange: "00:03-00:06",
        durationSec: 3.0,
        location: "Pos Satpam Portal Komplek",
        character: "Kiko",
        expressionOrPose: "keringat_dingin",
        camera: "medium_shot",
        highlightText: "CUMA BELI GALON",
      },
      {
        index: 2,
        timeRange: "00:06-00:09",
        durationSec: 3.0,
        location: "Warung Kopi Distrik",
        character: "Bara",
        expressionOrPose: "datar",
        camera: "close_up",
        highlightText: "DIISI ULANG",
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
        character: "Pak Kumis",
        expressionOrPose: "tegas",
        camera: "wide_shot",
        highlightText: "STOP PORTAL!",
      },
      {
        sceneIndex: 1,
        startSec: 3.0,
        endSec: 6.0,
        durationSec: 3.0,
        originalDurationSec: 3.0,
        timeRange: "00:03-00:06",
        location: "Pos Satpam Portal Komplek",
        character: "Kiko",
        expressionOrPose: "keringat_dingin",
        camera: "medium_shot",
        highlightText: "CUMA BELI GALON",
      },
      {
        sceneIndex: 2,
        startSec: 6.0,
        endSec: 9.0,
        durationSec: 3.0,
        originalDurationSec: 3.0,
        timeRange: "00:06-00:09",
        location: "Warung Kopi Distrik",
        character: "Bara",
        expressionOrPose: "datar",
        camera: "close_up",
        highlightText: "DIISI ULANG",
      },
    ],
    words: [
      { word: "Stop", offsetTicks: 2000000, durationTicks: 5000000, startSec: 0.2, endSec: 0.7, durationSec: 0.5 },
      { word: "sebelum", offsetTicks: 8000000, durationTicks: 4000000, startSec: 0.8, endSec: 1.2, durationSec: 0.4 },
      { word: "portal", offsetTicks: 12000000, durationTicks: 4000000, startSec: 1.2, endSec: 1.6, durationSec: 0.4 },
      { word: "dibuka", offsetTicks: 16000000, durationTicks: 5000000, startSec: 1.6, endSec: 2.1, durationSec: 0.5 },
      { word: "Saya", offsetTicks: 32000000, durationTicks: 4000000, startSec: 3.2, endSec: 3.6, durationSec: 0.4 },
      { word: "cuma", offsetTicks: 36000000, durationTicks: 3000000, startSec: 3.6, endSec: 3.9, durationSec: 0.3 },
      { word: "beli", offsetTicks: 39000000, durationTicks: 3000000, startSec: 3.9, endSec: 4.2, durationSec: 0.3 },
      { word: "galon", offsetTicks: 42000000, durationTicks: 5000000, startSec: 4.2, endSec: 4.7, durationSec: 0.5 },
      { word: "Pak", offsetTicks: 47000000, durationTicks: 4000000, startSec: 4.7, endSec: 5.1, durationSec: 0.4 },
    ],
  };

  return {
    ...base,
    ...overrides,
  };
}

function assertAllNumbersFinite(value: unknown, path = "root"): void {
  if (typeof value === "number") {
    assert.ok(
      Number.isFinite(value),
      `Non-finite number (${String(value)}) found at ${path}`
    );
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertAllNumbersFinite(value[i], `${path}[${i}]`);
    }
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, val] of Object.entries(value)) {
      assertAllNumbersFinite(val, `${path}.${key}`);
    }
  }
}

test("3.6A [1]: valid Production RenderProps resolves episode, timing, environment, actors, audio, and subtitles", () => {
  const props = createProductionRenderProps();
  // Frame 30 -> 1.0s (inside scene 0 "Pos Satpam Portal Komplek", active word "sebelum")
  const state = buildHybrid25DFrameState(props, 30, 30);

  assert.equal(state.episode.id, "1d8388e2-d86d-4a77-9f7e-f9c4cae6e778");
  assert.equal(state.episode.channelSlug, "distriklol");
  assert.equal(state.episode.episodeNumber, 9002);
  assert.equal(state.episode.episodeTag, "DISTRIKLOL // EP #9002");
  assert.equal(state.timing.frame, 30);
  assert.equal(state.timing.fps, 30);
  assert.equal(state.timing.totalFrames, 270);
  assert.equal(state.timing.currentSec, 1);
  assert.equal(state.environmentId, "guard_post");
  assert.equal(state.locationMatch.isFallback, false);
  assert.equal(state.sceneIndex, 0);
  assert.equal(state.totalScenes, 3);
  assert.equal(state.speaker.activeSpeaker, "none");
  assert.equal(state.speaker.rawSceneCharacter, "Pak Kumis");
  assert.equal(state.speaker.hasActiveWord, true);
  assert.equal(state.audio.audioFileName, "final_audio.mp3");
  assert.equal(state.audio.audioStartFrame, 0);
  assert.equal(state.audio.hasSafeAudio, true);
  assert.equal(state.subtitle.activeWordText, "sebelum");
  assert.equal(state.subtitle.isSpeaking, true);
  assert.equal(state.subtitle.highlightText, "STOP PORTAL!");
  assert.ok(state.subtitle.line !== null);
  assert.equal(state.usedFallback, false);

  for (const id of HYBRID25D_ACTOR_IDS) {
    assert.equal(state.actors[id].actorId, id);
    assert.equal(state.actors[id].isSpeaking, false);
    assert.equal(state.actors[id].face.viseme, "REST");
  }
  assertAllNumbersFinite(state);
});

test("3.6A [2-3]: props = null and props = undefined return safe sidewalk_street fallback", () => {
  for (const badProps of [null, undefined] as const) {
    const state = buildHybrid25DFrameState(badProps, 15, 30);
    assert.equal(state.environmentId, "sidewalk_street");
    assert.equal(state.locationMatch.isFallback, true);
    assert.equal(state.speaker.activeSpeaker, "none");
    assert.equal(state.sceneIndex, -1);
    assert.equal(state.totalScenes, 0);
    assert.equal(state.audio.audioFileName, null);
    assert.equal(state.audio.hasSafeAudio, false);
    assert.equal(state.timing.totalFrames, DEFAULT_COMPOSITION_FRAMES);
    assert.equal(state.usedFallback, true);

    for (const id of HYBRID25D_ACTOR_IDS) {
      assert.equal(state.actors[id].role, "idle");
      assert.equal(state.actors[id].face.viseme, "REST");
      assert.equal(state.actors[id].isSpeaking, false);
    }
    assertAllNumbersFinite(state);
  }
});

test("3.6A [4]: empty timeline falls back safely without throwing", () => {
  const props = createProductionRenderProps({ timeline: [] });
  const state = buildHybrid25DFrameState(props, 45, 30);

  assert.equal(state.environmentId, "sidewalk_street");
  assert.equal(state.sceneIndex, -1);
  assert.equal(state.totalScenes, 0);
  assert.equal(state.speaker.activeSpeaker, "none");
  assert.equal(state.usedFallback, true);
  assertAllNumbersFinite(state);
});

test("3.6A [5-6]: negative frame and NaN frame normalize cleanly to frame 0", () => {
  const props = createProductionRenderProps();
  const negState = buildHybrid25DFrameState(props, -25, 30);
  const nanState = buildHybrid25DFrameState(props, Number.NaN, 30);

  assert.equal(negState.timing.frame, 0);
  assert.equal(negState.timing.currentSec, 0);
  assert.equal(nanState.timing.frame, 0);
  assert.equal(nanState.timing.currentSec, 0);
  assert.deepEqual(negState, nanState);
  assertAllNumbersFinite(negState);
});

test("3.6A [7-9]: zero, negative, and Infinity FPS fall back safely to finite positive DEFAULT_COMPOSITION_FPS", () => {
  const propsWithoutVideoFps = createProductionRenderProps({
    video: {
      width: 1080,
      height: 1920,
      fps: 0,
      durationSec: 9.0,
      totalFrames: 270,
    },
  });

  for (const badFps of [0, -30, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN]) {
    const state = buildHybrid25DFrameState(propsWithoutVideoFps, 30, badFps);
    assert.equal(state.timing.fps, DEFAULT_COMPOSITION_FPS);
    assert.ok(Number.isFinite(state.timing.fps) && state.timing.fps > 0);
    assert.equal(state.timing.currentSec, 1);
    assert.equal(state.usedFallback, true);
    assertAllNumbersFinite(state);
  }
});

test("3.6A [10]: unknown location falls back to sidewalk_street via locationMatcher", () => {
  const props = createProductionRenderProps({
    timeline: [
      {
        sceneIndex: 0,
        startSec: 0,
        endSec: 3,
        durationSec: 3,
        originalDurationSec: 3,
        timeRange: "00:00-00:03",
        location: "Stasiun Luar Angkasa Tanpa Keyword",
        character: "Kiko",
        expressionOrPose: "bingung",
        camera: "static",
        highlightText: "",
      },
    ],
  });

  const state = buildHybrid25DFrameState(props, 15, 30);
  assert.equal(state.environmentId, "sidewalk_street");
  assert.equal(state.locationMatch.isFallback, true);
  assert.equal(state.usedFallback, true);
  assertAllNumbersFinite(state);
});

test("3.6A [11]: empty or unsafe audio paths produce null without leaking paths", () => {
  const unsafePaths = [
    "",
    "   ",
    "file:///C:/secrets/final_audio.mp3",
    "https://evil.example/final_audio.mp3",
    "../../etc/passwd.mp3",
    "audio.mp3?token=secret",
    "C:\\work\\script.exe",
  ];

  for (const localPath of unsafePaths) {
    const props = createProductionRenderProps({
      audio: {
        localPath,
        timestampsPath: "timestamps.json",
        durationSec: 9.0,
        voiceId: "id-ID-ArdiNeural",
        wordCount: 0,
      },
    });
    const state = buildHybrid25DFrameState(props, 10, 30);
    assert.equal(state.audio.audioFileName, null, `Expected null for unsafe path: ${localPath}`);
    assert.equal(state.audio.hasSafeAudio, false);
  }
});

test("3.6A [12]: empty words array yields null subtitles and isSpeaking = false", () => {
  const props = createProductionRenderProps({ words: [] });
  const state = buildHybrid25DFrameState(props, 30, 30);

  assert.equal(state.subtitle.line, null);
  assert.equal(state.subtitle.activeWord, null);
  assert.equal(state.subtitle.activeWordText, null);
  assert.equal(state.subtitle.activeWordIndex, -1);
  assert.equal(state.subtitle.isSpeaking, false);
  assert.equal(state.speaker.hasActiveWord, false);
  assertAllNumbersFinite(state);
});

test("3.6A [13-15]: timeline boundaries before first scene, exact scene start, and exact scene end", () => {
  const shiftedProps = createProductionRenderProps({
    timeline: [
      {
        sceneIndex: 0,
        startSec: 1.0,
        endSec: 4.0,
        durationSec: 3.0,
        originalDurationSec: 3.0,
        timeRange: "00:01-00:04",
        location: "Pos Satpam",
        character: "Pak Kumis",
        expressionOrPose: "tegas",
        camera: "wide_shot",
        highlightText: "MULAI",
      },
      {
        sceneIndex: 1,
        startSec: 4.0,
        endSec: 7.0,
        durationSec: 3.0,
        originalDurationSec: 3.0,
        timeRange: "00:04-00:07",
        location: "Warung Kopi",
        character: "Kiko",
        expressionOrPose: "datar",
        camera: "medium_shot",
        highlightText: "LANJUT",
      },
    ],
  });

  // 13. Before first scene (frame 0 = 0.0s < 1.0s)
  const beforeFirst = buildHybrid25DFrameState(shiftedProps, 0, 30);
  assert.equal(beforeFirst.timelineState.isBeforeStart, true);
  assert.equal(beforeFirst.sceneIndex, 0);
  assert.equal(beforeFirst.timelineState.sceneProgress, 0);
  assert.equal(beforeFirst.environmentId, "guard_post");

  // 14. Exact start boundary of scene 1 (frame 120 = 4.0s)
  const exactStart = buildHybrid25DFrameState(shiftedProps, 120, 30);
  assert.equal(exactStart.sceneIndex, 1);
  assert.equal(exactStart.timelineState.sceneProgress, 0);
  assert.equal(exactStart.environmentId, "shop_warung");

  // 15. Exact end boundary of last scene (frame 210 = 7.0s)
  const exactEnd = buildHybrid25DFrameState(shiftedProps, 210, 30);
  assert.equal(exactEnd.timelineState.isAfterEnd, true);
  assert.equal(exactEnd.sceneIndex, 1);
  assert.equal(exactEnd.timelineState.sceneProgress, 1);
  assertAllNumbersFinite(beforeFirst);
  assertAllNumbersFinite(exactStart);
  assertAllNumbersFinite(exactEnd);
});

test("3.6A [16-18]: determinism (deepEqual), zero input mutation, and finite numbers everywhere", () => {
  const props = createProductionRenderProps();
  const originalSnapshot = JSON.stringify(props);

  const first = buildHybrid25DFrameState(props, 105, 30);
  const second = buildHybrid25DFrameState(props, 105, 30);

  // 16. Deep equality for identical inputs
  assert.deepEqual(first, second);

  // 17. Mutating returned subtitle word must NOT mutate caller's RenderProps
  if (first.subtitle.activeWord) {
    first.subtitle.activeWord.word = "MUTATED";
  }
  if (first.subtitle.line && first.subtitle.line.words[0]) {
    first.subtitle.line.words[0].word.word = "MUTATED_LINE";
  }
  assert.equal(JSON.stringify(props), originalSnapshot);

  // 18. Finite numeric check across every frame boundary
  for (const f of [0, 30, 89, 90, 125, 180, 269, 270]) {
    assertAllNumbersFinite(buildHybrid25DFrameState(props, f, 30), `frame_${f}`);
  }
});

test("3.6I-A: RenderProps cross-layer contract (visibleActors, speakerTimeline, explicit verified, empty array, legacy compat)", () => {
  // 1. Legacy RenderProps without visibleActors or speakerTimeline remains fully valid & readable
  const legacyProps = createProductionRenderProps();
  assert.equal(legacyProps.schemaVersion, 1);
  assert.equal(legacyProps.speakerTimeline, undefined);
  assert.equal(legacyProps.timeline[0].visibleActors, undefined);
  const legacyState = buildHybrid25DFrameState(legacyProps, 15, 30);
  assert.equal(legacyState.speaker.activeSpeaker, "none");

  // 2. RenderProps with per-scene visibleActors (including explicit []) and top-level speakerTimeline
  const verifiedSeg: RenderSpeakerSegment = {
    speaker: "pak_kumis",
    startSec: 0.1,
    endSec: 2.8,
    verified: true,
  };
  const unverifiedSeg: RenderSpeakerSegment = {
    speaker: "kiko",
    startSec: 3.0,
    endSec: 5.5,
    verified: false,
  };
  const extendedProps: RenderProps = {
    ...legacyProps,
    timeline: [
      { ...legacyProps.timeline[0], visibleActors: ["kiko", "pak_kumis", "bara"] },
      { ...legacyProps.timeline[1], visibleActors: [] },
      legacyProps.timeline[2],
    ],
    speakerTimeline: [verifiedSeg, unverifiedSeg],
  };
  assert.deepEqual(extendedProps.timeline[0].visibleActors, ["kiko", "pak_kumis", "bara"]);
  assert.deepEqual(extendedProps.timeline[1].visibleActors, []);
  assert.equal(extendedProps.timeline[2].visibleActors, undefined);
  assert.equal(extendedProps.speakerTimeline?.length, 2);

  // 3. Contract guards: only verified === true with canonical speaker & valid finite bounds passes
  assert.equal(isValidVerifiedSpeakerSegment(verifiedSeg, 9.0), true);
  assert.equal(isValidVerifiedSpeakerSegment(unverifiedSeg, 9.0), false);
  assert.equal(
    isValidVerifiedSpeakerSegment({ speaker: "kiko", startSec: 0.1, endSec: 2.0 }, 9.0),
    false
  );
  assert.equal(
    isValidVerifiedSpeakerSegment({ speaker: "narrator", startSec: 0.1, endSec: 2.0, verified: true }, 9.0),
    false
  );
  assert.equal(
    isValidVerifiedSpeakerSegment({ speaker: "unknown_npc", startSec: 0.1, endSec: 2.0, verified: true }, 9.0),
    false
  );
  assert.equal(
    isValidVerifiedSpeakerSegment({ speaker: "kiko", startSec: Number.NaN, endSec: 2.0, verified: true }, 9.0),
    false
  );
  assert.equal(
    isValidVerifiedSpeakerSegment({ speaker: "kiko", startSec: 0.1, endSec: 9.5, verified: true }, 9.0),
    false
  );
  assert.equal(normalizeDistriklolActorId("Pak Kumis"), "pak_kumis");
  assert.equal(normalizeDistriklolActorId("narrator"), null);

  // 4. Unverified or unknown speaker segments NEVER activate visemes in adapter
  const unverifiedState = buildHybrid25DFrameState(extendedProps, 105, 30, {
    speakerTimeline: extendedProps.speakerTimeline,
  });
  assert.equal(unverifiedState.speaker.activeSpeaker, "none");
  assert.equal(unverifiedState.actors.kiko.face.viseme, "REST");
  assert.equal(unverifiedState.actors.pak_kumis.face.viseme, "REST");
  assert.equal(unverifiedState.actors.bara.face.viseme, "REST");
});
