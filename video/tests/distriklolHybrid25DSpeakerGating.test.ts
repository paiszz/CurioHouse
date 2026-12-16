import assert from "node:assert/strict";
import test from "node:test";
import type { RenderProps } from "../src/contracts";
import { buildHybrid25DFrameState } from "../src/distriklol/hybrid25d/adapter";
import {
  HYBRID25D_ACTOR_IDS,
  type Hybrid25DSpeakerSegment,
} from "../src/distriklol/hybrid25d/types";

function createRenderPropsFixture(overrides?: Partial<RenderProps>): RenderProps {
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
        character: "Kiko",
        expressionOrPose: "keringat_dingin",
        camera: "wide_shot",
        highlightText: "STOP!",
      },
      {
        index: 1,
        timeRange: "00:03-00:06",
        durationSec: 3.0,
        location: "Pos Satpam Portal Komplek",
        character: "Pak Kumis",
        expressionOrPose: "tegas",
        camera: "medium_shot",
        highlightText: "BELI GALON",
      },
      {
        index: 2,
        timeRange: "00:06-00:09",
        durationSec: 3.0,
        location: "Pos Satpam Portal Komplek",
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
        character: "Kiko",
        expressionOrPose: "keringat_dingin",
        camera: "wide_shot",
        highlightText: "STOP!",
        assets: {
          characterId: "kiko",
          characterName: "Kiko",
          variantId: "datar",
          characterAsset: {
            assetId: "kiko_datar",
            publicPath: "assets/distriklol/characters/kiko/datar.svg",
            format: "svg",
            width: 512,
            height: 768,
            hasAlpha: true,
          },
          accessoryId: null,
          accessoryAsset: null,
          usedCharacterFallback: true,
          usedVariantFallback: false,
          fallbackReasons: ["unknown_character:Narator"],
        },
      },
      {
        sceneIndex: 1,
        startSec: 3.0,
        endSec: 6.0,
        durationSec: 3.0,
        originalDurationSec: 3.0,
        timeRange: "00:03-00:06",
        location: "Pos Satpam Portal Komplek",
        character: "Pak Kumis",
        expressionOrPose: "tegas",
        camera: "medium_shot",
        highlightText: "BELI GALON",
      },
      {
        sceneIndex: 2,
        startSec: 6.0,
        endSec: 9.0,
        durationSec: 3.0,
        originalDurationSec: 3.0,
        timeRange: "00:06-00:09",
        location: "Pos Satpam Portal Komplek",
        character: "Bara",
        expressionOrPose: "datar",
        camera: "close_up",
        highlightText: "DIISI ULANG",
      },
    ],
    words: [
      // 0.20..0.80, gap 0.80..1.40, 1.40..2.00
      { word: "Stop", offsetTicks: 2000000, durationTicks: 6000000, startSec: 0.2, endSec: 0.8, durationSec: 0.6 },
      { word: "portal", offsetTicks: 14000000, durationTicks: 6000000, startSec: 1.4, endSec: 2.0, durationSec: 0.6 },
      // 3.10..3.70, 3.80..4.50
      { word: "Saya", offsetTicks: 31000000, durationTicks: 6000000, startSec: 3.1, endSec: 3.7, durationSec: 0.6 },
      { word: "galon", offsetTicks: 38000000, durationTicks: 7000000, startSec: 3.8, endSec: 4.5, durationSec: 0.7 },
      // 6.20..6.90, 7.00..7.80
      { word: "Bisa", offsetTicks: 62000000, durationTicks: 7000000, startSec: 6.2, endSec: 6.9, durationSec: 0.7 },
      { word: "ulang", offsetTicks: 70000000, durationTicks: 8000000, startSec: 7.0, endSec: 7.8, durationSec: 0.8 },
    ],
  };

  return { ...base, ...overrides };
}

function assertAllActorsRest(state: ReturnType<typeof buildHybrid25DFrameState>): void {
  assert.equal(state.speaker.activeSpeaker, "none");
  for (const id of HYBRID25D_ACTOR_IDS) {
    assert.equal(state.actors[id].isSpeaking, false, `${id} must not speak`);
    assert.equal(state.actors[id].face.viseme, "REST", `${id} must be REST`);
    assert.equal(state.actors[id].face.jawOpen, 0, `${id} jawOpen must be 0`);
  }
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

test("3.6B [1-3]: verified Kiko, Pak Kumis, and Bara each activate lip-sync exclusively when designated", () => {
  const props = createRenderPropsFixture();
  const timeline: Hybrid25DSpeakerSegment[] = [
    { speaker: "pak_kumis", startSec: 0.0, endSec: 3.0 },
    { speaker: "kiko", startSec: 3.0, endSec: 6.0 },
    { speaker: "bara", startSec: 6.0, endSec: 9.0 },
  ];

  // 2. Pak Kumis speaking at frame 15 (0.50s, word "Stop")
  const pkState = buildHybrid25DFrameState(props, 15, 30, { speakerTimeline: timeline });
  assert.equal(pkState.speaker.activeSpeaker, "pak_kumis");
  assert.equal(pkState.speaker.resolutionReason, "verified_actor");
  assert.equal(pkState.actors.pak_kumis.isSpeaking, true);
  assert.notEqual(pkState.actors.pak_kumis.face.viseme, "REST");
  assert.equal(pkState.actors.kiko.isSpeaking, false);
  assert.equal(pkState.actors.kiko.face.viseme, "REST");
  assert.equal(pkState.actors.bara.isSpeaking, false);
  assert.equal(pkState.actors.bara.face.viseme, "REST");

  // 1. Kiko speaking at frame 102 (3.40s, word "Saya")
  const kikoState = buildHybrid25DFrameState(props, 102, 30, { speakerTimeline: timeline });
  assert.equal(kikoState.speaker.activeSpeaker, "kiko");
  assert.equal(kikoState.actors.kiko.isSpeaking, true);
  assert.notEqual(kikoState.actors.kiko.face.viseme, "REST");
  assert.equal(kikoState.actors.pak_kumis.isSpeaking, false);
  assert.equal(kikoState.actors.pak_kumis.face.viseme, "REST");
  assert.equal(kikoState.actors.bara.isSpeaking, false);
  assert.equal(kikoState.actors.bara.face.viseme, "REST");

  // 3. Bara speaking at frame 195 (6.50s, word "Bisa")
  const baraState = buildHybrid25DFrameState(props, 195, 30, { speakerTimeline: timeline });
  assert.equal(baraState.speaker.activeSpeaker, "bara");
  assert.equal(baraState.actors.bara.isSpeaking, true);
  assert.notEqual(baraState.actors.bara.face.viseme, "REST");
  assert.equal(baraState.actors.kiko.isSpeaking, false);
  assert.equal(baraState.actors.kiko.face.viseme, "REST");
  assert.equal(baraState.actors.pak_kumis.isSpeaking, false);
  assert.equal(baraState.actors.pak_kumis.face.viseme, "REST");
});

test("3.6B [4-8]: narrator, voiceover, unknown, ambiguous, unverified, and conflicting speakers fail closed to REST", () => {
  const props = createRenderPropsFixture();

  // 4. Narrator
  const narratorState = buildHybrid25DFrameState(props, 15, 30, {
    speakerTimeline: [{ speaker: "Narrator", startSec: 0, endSec: 3 }],
  });
  assertAllActorsRest(narratorState);
  assert.equal(narratorState.speaker.resolutionReason, "narrator_or_voiceover");

  // 5. Voiceover
  const voState = buildHybrid25DFrameState(props, 15, 30, {
    speakerTimeline: [{ speaker: "voiceover", startSec: 0, endSec: 3 }],
  });
  assertAllActorsRest(voState);
  assert.equal(voState.speaker.resolutionReason, "narrator_or_voiceover");

  // 6. Unknown speaker
  const unknownState = buildHybrid25DFrameState(props, 15, 30, {
    speakerTimeline: [{ speaker: "Warga Misterius", startSec: 0, endSec: 3 }],
  });
  assertAllActorsRest(unknownState);
  assert.equal(unknownState.speaker.resolutionReason, "unknown_speaker");

  // 7. Ambiguous multi-actor label
  const ambiguousState = buildHybrid25DFrameState(props, 15, 30, {
    speakerTimeline: [{ speaker: "Kiko dan Pak Kumis", startSec: 0, endSec: 3 }],
  });
  assertAllActorsRest(ambiguousState);
  assert.equal(ambiguousState.speaker.resolutionReason, "ambiguous_speaker");

  // Unverified explicit flag
  const unverifiedState = buildHybrid25DFrameState(props, 15, 30, {
    speakerTimeline: [{ speaker: "kiko", startSec: 0, endSec: 3, verified: false }],
  });
  assertAllActorsRest(unverifiedState);
  assert.equal(unverifiedState.speaker.resolutionReason, "unverified_segment");

  // 8. Conflicting overlapping speaker segments
  const conflictState = buildHybrid25DFrameState(props, 15, 30, {
    speakerTimeline: [
      { speaker: "kiko", startSec: 0, endSec: 2 },
      { speaker: "pak_kumis", startSec: 0.3, endSec: 2.5 },
    ],
  });
  assertAllActorsRest(conflictState);
  assert.equal(conflictState.speaker.resolutionReason, "conflicting_speakers");
});

test("3.6B [9-12]: no active word, exact word start boundary, exact word end boundary, and inter-word gap", () => {
  const props = createRenderPropsFixture();
  const timeline: Hybrid25DSpeakerSegment[] = [
    { speaker: "kiko", startSec: 0.0, endSec: 3.0 },
  ];

  // 9. No active word (words: [])
  const noWordsState = buildHybrid25DFrameState(
    createRenderPropsFixture({ words: [] }),
    15,
    30,
    { speakerTimeline: timeline }
  );
  assertAllActorsRest(noWordsState);
  assert.equal(noWordsState.speaker.resolutionReason, "no_active_word");

  // 10. Exact word start boundary: "Stop" starts at 0.20s -> frame 6 @ 30fps
  const atStart = buildHybrid25DFrameState(props, 6, 30, { speakerTimeline: timeline });
  assert.equal(atStart.speaker.activeSpeaker, "kiko");
  assert.equal(atStart.actors.kiko.isSpeaking, true);
  assert.notEqual(atStart.actors.kiko.face.viseme, "REST");

  // 11. Exact word end boundary: "Stop" ends at 0.80s -> frame 24 @ 30fps
  const atEnd = buildHybrid25DFrameState(props, 24, 30, { speakerTimeline: timeline });
  assert.equal(atEnd.speaker.activeSpeaker, "kiko");
  assert.equal(atEnd.actors.kiko.isSpeaking, true);
  assert.notEqual(atEnd.actors.kiko.face.viseme, "REST");

  // 12. Gap between words: 0.80..1.40s -> frame 33 (1.10s)
  const inGap = buildHybrid25DFrameState(props, 33, 30, { speakerTimeline: timeline });
  assertAllActorsRest(inGap);
  assert.equal(inGap.speaker.resolutionReason, "no_active_word");
});

test("3.6B [13-15]: speaker handoff, mutual exclusion across all 270 frames, and nonverbal listener gaze with REST mouth", () => {
  const props = createRenderPropsFixture();
  const timeline: Hybrid25DSpeakerSegment[] = [
    { speaker: "pak_kumis", startSec: 0.0, endSec: 3.0 },
    { speaker: "kiko", startSec: 3.0, endSec: 6.0 },
    { speaker: "bara", startSec: 6.0, endSec: 9.0 },
  ];

  let sawPkSpeaking = false;
  let sawKikoSpeaking = false;
  let sawBaraSpeaking = false;

  for (let f = 0; f < 270; f += 1) {
    const s = buildHybrid25DFrameState(props, f, 30, { speakerTimeline: timeline });
    const speakingActors = HYBRID25D_ACTOR_IDS.filter((id) => s.actors[id].isSpeaking);

    // 14. Never two actors speaking on the same frame
    assert.ok(speakingActors.length <= 1, `Frame ${f}: multiple speakers active (${speakingActors.join(",")})`);

    if (speakingActors.length === 1) {
      const speakerId = speakingActors[0];
      if (speakerId === "pak_kumis") sawPkSpeaking = true;
      if (speakerId === "kiko") sawKikoSpeaking = true;
      if (speakerId === "bara") sawBaraSpeaking = true;

      // 15. Listeners NEVER get an active viseme, while looking toward the speaker
      for (const otherId of HYBRID25D_ACTOR_IDS) {
        if (otherId !== speakerId) {
          assert.equal(s.actors[otherId].role, "listener");
          assert.equal(s.actors[otherId].isSpeaking, false);
          assert.equal(s.actors[otherId].face.viseme, "REST");
          assert.equal(s.actors[otherId].face.jawOpen, 0);
          assert.notEqual(s.actors[otherId].face.gaze.x, 0);
        }
      }
    }
  }

  assert.equal(sawPkSpeaking, true);
  assert.equal(sawKikoSpeaking, true);
  assert.equal(sawBaraSpeaking, true);
});

test("3.6B [16-19]: negative frame, invalid FPS, determinism, zero input mutation, and finite numbers", () => {
  const props = createRenderPropsFixture();
  const timeline: Hybrid25DSpeakerSegment[] = [
    { speaker: "kiko", startSec: 3.0, endSec: 6.0 },
  ];
  const propsSnap = JSON.stringify(props);
  const timelineSnap = JSON.stringify(timeline);

  // 16. Negative frame & invalid FPS remain safe
  const negFrameState = buildHybrid25DFrameState(props, -10, 30, { speakerTimeline: timeline });
  const badFpsState = buildHybrid25DFrameState(props, 102, Number.NaN, { speakerTimeline: timeline });
  assertAllNumbersFinite(negFrameState, "negFrame");
  assertAllNumbersFinite(badFpsState, "badFps");
  assert.equal(negFrameState.timing.frame, 0);

  // 17. Determinism
  const a = buildHybrid25DFrameState(props, 102, 30, { speakerTimeline: timeline });
  const b = buildHybrid25DFrameState(props, 102, 30, { speakerTimeline: timeline });
  assert.deepEqual(a, b);
  assertAllNumbersFinite(a, "frame102");

  // 18. Zero mutation of inputs
  assert.equal(JSON.stringify(props), propsSnap);
  assert.equal(JSON.stringify(timeline), timelineSnap);
});

test("3.6B [20]: active subtitles + Production visual character fields WITHOUT verified speaker MUST fail closed to REST", () => {
  const props = createRenderPropsFixture();
  // Frame 15 (0.50s): subtitle "Stop" is active, timeline[0].character === "Kiko",
  // and timeline[0].assets.characterId === "kiko" (with usedCharacterFallback: true).
  // Because Production RenderProps lacks speaker diarization and no verified speakerTimeline
  // was provided, ALL actors MUST fail closed to REST!
  const state = buildHybrid25DFrameState(props, 15, 30);

  assert.equal(state.subtitle.isSpeaking, true);
  assert.equal(state.subtitle.activeWordText, "Stop");
  assert.equal(state.speaker.rawSceneCharacter, "Kiko");
  assert.equal(state.speaker.resolutionReason, "no_verified_source");
  assertAllActorsRest(state);
});
