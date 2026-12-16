import assert from "node:assert/strict";
import test from "node:test";
import type { RenderWordTimestamp } from "../src/contracts";
import { PROTOTYPE_SUBTITLE_LAYOUT } from "../src/distriklol/prototype/KikoPrototypeComposition";
import {
  EP9002_INC1_DIRECTION_BEATS,
  evaluateDirectionBeatAndPose,
  evaluateGesturePose,
} from "../src/distriklol/prototype/poseLibrary";
import {
  ALL_VISEME_IDS,
  type KikoGestureId,
  type VisemeId,
} from "../src/distriklol/prototype/types";
import {
  EP9002_INC12_AUDIO_START_SEC,
  EP9002_INC12_WINDOW_DURATION_SEC,
  EP9002_INC1_SPEAKER_TIMELINE,
  MIN_VISEME_HOLD_FRAMES,
  evaluateActorVisemeAtFrame,
  evaluateAutoBlink,
  evaluateEyeGaze,
  offsetSpeakerTimelineToWindow,
  offsetWordTimestampsToWindow,
  resolveActiveSpeaker,
  selectReadableVisemesForDuration,
  wordToRawVisemeSequence,
} from "../src/distriklol/prototype/visemeMapper";
import { groupWordsIntoSubtitleLines } from "../src/shared/subtitles";

/**
 * Authentic EP #9002 (`distriklol`) source-time word timestamps covering `11.00–24.50s`
 * directly matching `stage3h5_review/timestamps.json` and `ep9002.json`.
 */
const EP9002_WINDOW_SOURCE_WORDS: readonly RenderWordTimestamp[] = [
  // Pre-window word (must be filtered out by offsetWordTimestampsToWindow)
  { word: "nilai", offsetTicks: 98745410, durationTicks: 4513750, startSec: 9.8745, endSec: 10.3259, durationSec: 0.4514 },
  // Pak Kumis: "Stop! Sebelum portal dibuka, sebutkan alasan lo hidup di dunia ini!"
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
  // Narator: "Kiko keringat dingin."
  { word: "Kiko", offsetTicks: 165652910, durationTicks: 3240410, startSec: 16.5653, endSec: 16.8893, durationSec: 0.324 },
  { word: "keringat", offsetTicks: 168893330, durationTicks: 3356660, startSec: 16.8893, endSec: 17.225, durationSec: 0.3357 },
  { word: "dingin", offsetTicks: 172250000, durationTicks: 5092500, startSec: 17.225, endSec: 17.7342, durationSec: 0.5092 },
  // Kiko (authentic dialogue): "Saya cuma mau beli galon, Pak!"
  { word: "Saya", offsetTicks: 185106660, durationTicks: 3356250, startSec: 18.5107, endSec: 18.8463, durationSec: 0.3356 },
  { word: "cuma", offsetTicks: 188462910, durationTicks: 2083330, startSec: 18.8463, endSec: 19.0546, durationSec: 0.2083 },
  { word: "mau", offsetTicks: 190546250, durationTicks: 1388750, startSec: 19.0546, endSec: 19.1935, durationSec: 0.1389 },
  { word: "beli", offsetTicks: 191935000, durationTicks: 1504580, startSec: 19.1935, endSec: 19.344, durationSec: 0.1505 },
  { word: "galon", offsetTicks: 193440000, durationTicks: 4861250, startSec: 19.344, endSec: 19.8301, durationSec: 0.4861 },
  { word: "Pak", offsetTicks: 200615830, durationTicks: 4166660, startSec: 20.0616, endSec: 20.4782, durationSec: 0.4167 },
  // Narator: "Pak Kumis geleng-geleng."
  { word: "Pak", offsetTicks: 213694580, durationTicks: 2662080, startSec: 21.3695, endSec: 21.6357, durationSec: 0.2662 },
  { word: "Kumis", offsetTicks: 216356660, durationTicks: 3009160, startSec: 21.6357, endSec: 21.9366, durationSec: 0.3009 },
  { word: "geleng-geleng", offsetTicks: 219365830, durationTicks: 6828750, startSec: 21.9366, endSec: 22.6195, durationSec: 0.6829 },
  // Pak Kumis: "Galon bisa diisi ulang..."
  { word: "Galon", offsetTicks: 233940000, durationTicks: 3125000, startSec: 23.394, endSec: 23.7065, durationSec: 0.3125 },
  { word: "bisa", offsetTicks: 237065000, durationTicks: 2083330, startSec: 23.7065, endSec: 23.9148, durationSec: 0.2083 },
  { word: "diisi", offsetTicks: 239148330, durationTicks: 2661660, startSec: 23.9148, endSec: 24.181, durationSec: 0.2662 },
  { word: "ulang", offsetTicks: 241810000, durationTicks: 4282500, startSec: 24.181, endSec: 24.6092, durationSec: 0.4283 },
  // Post-window word (must be filtered out)
  { word: "Mas", offsetTicks: 248060000, durationTicks: 4976660, startSec: 24.806, endSec: 25.3037, durationSec: 0.4977 },
];

test("timestamp offset maps 11.00s->0.00s, 18.5107s->7.5107s, 20.4782s->9.4782s once without double offset", () => {
  const relWords = offsetWordTimestampsToWindow(
    EP9002_WINDOW_SOURCE_WORDS,
    EP9002_INC12_AUDIO_START_SEC,
    EP9002_INC12_WINDOW_DURATION_SEC
  );
  const relTimeline = offsetSpeakerTimelineToWindow(
    EP9002_INC1_SPEAKER_TIMELINE,
    EP9002_INC12_AUDIO_START_SEC,
    EP9002_INC12_WINDOW_DURATION_SEC
  );

  // Pre/post-window words excluded, while "ulang" (24.1810-24.6092s) is preserved intact!
  assert.equal(relWords[0].word, "Stop");
  assert.equal(relWords[0].startSec, 0.1032);
  const lastWord = relWords[relWords.length - 1];
  assert.equal(lastWord.word, "ulang");
  assert.equal(lastWord.startSec, 13.181);
  assert.equal(lastWord.endSec, 13.6092);
  assert.equal(lastWord.durationSec, 0.4282);
  assert.ok(lastWord.endSec < EP9002_INC12_WINDOW_DURATION_SEC);

  // Kiko authentic dialogue exact relative times
  const saya = relWords.find((w) => w.word === "Saya");
  const pakKiko = relWords.find((w) => w.word === "Pak" && w.startSec > 8.5 && w.startSec < 9.5);
  assert.ok(saya);
  assert.ok(pakKiko);
  assert.equal(saya.startSec, 7.5107);
  assert.equal(pakKiko.endSec, 9.4782);

  // Speaker timeline matches exact same relative time basis (no double offset)
  const kikoSeg = relTimeline.find((s) => s.actorId === "kiko");
  assert.ok(kikoSeg);
  assert.equal(kikoSeg.startSec, 7.5107);
  assert.equal(kikoSeg.endSec, 9.4782);

  // Zero-offset call leaves already-relative words intact
  const identityWords = offsetWordTimestampsToWindow(relWords, 0, 13.7);
  assert.equal(identityWords[0].startSec, relWords[0].startSec);
  assert.equal(identityWords[identityWords.length - 1].endSec, 13.6092);

  // Audio startFrom & duration alignment at 30 FPS: 11.00s === frame 330, 13.70s === 411 frames
  assert.equal(Math.round(EP9002_INC12_AUDIO_START_SEC * 30), 330);
  assert.equal(Math.round(EP9002_INC12_WINDOW_DURATION_SEC * 30), 411);
});

test("authentic speaker gating: Kiko speaks ONLY during 7.51-9.48s and stays REST for Pak Kumis, Narator, and silence", () => {
  const relWords = offsetWordTimestampsToWindow(
    EP9002_WINDOW_SOURCE_WORDS,
    EP9002_INC12_AUDIO_START_SEC,
    EP9002_INC12_WINDOW_DURATION_SEC
  );
  const relTimeline = offsetSpeakerTimelineToWindow(
    EP9002_INC1_SPEAKER_TIMELINE,
    EP9002_INC12_AUDIO_START_SEC,
    EP9002_INC12_WINDOW_DURATION_SEC
  );

  // Verify speaker resolution across all segments
  assert.equal(resolveActiveSpeaker(relTimeline, 0.02), "none"); // pre-speech silence
  assert.equal(resolveActiveSpeaker(relTimeline, 0.35), "pak_kumis"); // "Stop"
  assert.equal(resolveActiveSpeaker(relTimeline, 6.0), "narrator"); // "Kiko keringat dingin"
  assert.equal(resolveActiveSpeaker(relTimeline, 8.2), "kiko"); // "Saya cuma mau beli galon, Pak!"
  assert.equal(resolveActiveSpeaker(relTimeline, 9.8), "none"); // post-dialogue silence
  assert.equal(resolveActiveSpeaker(relTimeline, 11.0), "narrator"); // "Pak Kumis geleng-geleng"
  assert.equal(resolveActiveSpeaker(relTimeline, 12.8), "pak_kumis"); // "Galon bisa diisi ulang"

  // Sweep EVERY single frame (0..410) and enforce strict gating
  let kikoSpeakingFrameCount = 0;
  for (let f = 0; f < 411; f += 1) {
    const t = f / 30;
    const res = evaluateActorVisemeAtFrame({
      actorId: "kiko",
      frame: f,
      fps: 30,
      words: relWords,
      speakerTimeline: relTimeline,
    });
    const withinKikoWindow = t >= 7.5107 - 1e-4 && t <= 9.4782 + 1e-4;
    if (!withinKikoWindow) {
      assert.equal(
        res.viseme,
        "REST",
        `Frame ${f} (${t.toFixed(3)}s, speaker=${res.activeSpeaker}) leaked viseme ${res.viseme}`
      );
      assert.equal(res.isSpeaking, false);
      assert.equal(res.jawOpen, 0);
    } else if (res.isSpeaking) {
      kikoSpeakingFrameCount += 1;
    }
  }
  assert.ok(kikoSpeakingFrameCount >= 40, `Expected Kiko active lip-sync frames >= 40, got ${kikoSpeakingFrameCount}`);

  // Immediately returns REST right after Kiko finishes ("Pak" ends 9.4782s = frame 284.3 -> frame 285 is REST)
  const postKiko = evaluateActorVisemeAtFrame({
    actorId: "kiko",
    frame: 285,
    fps: 30,
    words: relWords,
    speakerTimeline: relTimeline,
  });
  assert.equal(postKiko.viseme, "REST");
  assert.equal(postKiko.isSpeaking, false);

  // While Kiko is listener (Pak Kumis speaks at frame 12 = 0.40s), expression & shock gesture stay active!
  const listenerPakKumis = evaluateDirectionBeatAndPose({
    beats: EP9002_INC1_DIRECTION_BEATS,
    frame: 12,
    fps: 30,
    isSpeaking: false,
  });
  assert.equal(listenerPakKumis.beat.expression, "kaget");
  assert.equal(listenerPakKumis.beat.gesture, "shock_recoil");
  assert.equal(listenerPakKumis.beat.showShockLines, true);

  // While Narator speaks ("Kiko keringat dingin" at frame 180 = 6.00s), Kiko listener expression & gesture stay active!
  const listenerNarator = evaluateDirectionBeatAndPose({
    beats: EP9002_INC1_DIRECTION_BEATS,
    frame: 180,
    fps: 30,
    isSpeaking: false,
  });
  assert.equal(listenerNarator.beat.expression, "bingung");
  assert.equal(listenerNarator.beat.gesture, "hands_on_hips");
  assert.equal(listenerNarator.beat.showSweat, true);
});

test("viseme mapper triggers >= 6 distinct visemes on authentic Kiko dialogue and prevents short-word chattering", () => {
  assert.equal(ALL_VISEME_IDS.length, 8);

  // All 8 visemes reachable via grapheme mapping
  assert.ok(wordToRawVisemeSequence("favorit").includes("FV"));
  assert.ok(wordToRawVisemeSequence("apa!").includes("WIDE"));
  assert.ok(wordToRawVisemeSequence("beli").includes("MBP"));
  assert.ok(wordToRawVisemeSequence("galon").includes("AA"));
  assert.ok(wordToRawVisemeSequence("ini").includes("EE"));
  assert.ok(wordToRawVisemeSequence("cuma").includes("OO"));
  assert.ok(wordToRawVisemeSequence("Saya").includes("LNT"));

  // Short word ("di", 81ms @ 30 FPS) collapses cleanly to 1 vowel viseme
  const shortSeq = selectReadableVisemesForDuration(
    wordToRawVisemeSequence("di"),
    0.081,
    30,
    MIN_VISEME_HOLD_FRAMES
  );
  assert.deepEqual(shortSeq, ["EE"]);

  const relWords = offsetWordTimestampsToWindow(
    EP9002_WINDOW_SOURCE_WORDS,
    EP9002_INC12_AUDIO_START_SEC,
    EP9002_INC12_WINDOW_DURATION_SEC
  );
  const relTimeline = offsetSpeakerTimelineToWindow(
    EP9002_INC1_SPEAKER_TIMELINE,
    EP9002_INC12_AUDIO_START_SEC,
    EP9002_INC12_WINDOW_DURATION_SEC
  );

  // Sweep all 411 frames for Kiko: authentic line "Saya cuma mau beli galon, Pak!" hits >= 6 visemes
  const observed = new Set<VisemeId>();
  for (let f = 0; f < 411; f += 1) {
    const res = evaluateActorVisemeAtFrame({
      actorId: "kiko",
      frame: f,
      fps: 30,
      words: relWords,
      speakerTimeline: relTimeline,
    });
    observed.add(res.viseme);
  }
  assert.ok(observed.has("REST"));
  assert.ok(observed.has("LNT"));
  assert.ok(observed.has("AA"));
  assert.ok(observed.has("OO"));
  assert.ok(observed.has("MBP"));
  assert.ok(observed.has("EE"));
  assert.ok(observed.size >= 6, `Expected >= 6 visemes, got ${observed.size}`);
});

test("subtitle alignment is strictly symmetric at X = 540px with safe margins for 1-word, short, and long lines", () => {
  assert.equal(PROTOTYPE_SUBTITLE_LAYOUT.canvasWidthPx, 1080);
  assert.equal(PROTOTYPE_SUBTITLE_LAYOUT.outerLeftPx, 0);
  assert.equal(PROTOTYPE_SUBTITLE_LAYOUT.outerRightPx, 0);
  assert.equal(PROTOTYPE_SUBTITLE_LAYOUT.centerXPx, 540);
  assert.equal(PROTOTYPE_SUBTITLE_LAYOUT.symmetricPaddingXPx, 170);

  // Compute exact geometric center of inner content box
  const innerLeft = PROTOTYPE_SUBTITLE_LAYOUT.outerLeftPx + PROTOTYPE_SUBTITLE_LAYOUT.symmetricPaddingXPx;
  const innerRight = PROTOTYPE_SUBTITLE_LAYOUT.canvasWidthPx - PROTOTYPE_SUBTITLE_LAYOUT.outerRightPx - PROTOTYPE_SUBTITLE_LAYOUT.symmetricPaddingXPx;
  const computedCenter = (innerLeft + innerRight) / 2;
  assert.equal(computedCenter, 540);
  assert.equal(innerRight - innerLeft, PROTOTYPE_SUBTITLE_LAYOUT.innerMaxWidthPx);
  assert.equal(PROTOTYPE_SUBTITLE_LAYOUT.bottomPx, 450);

  // Verify 1-word ("Stop"), short ("Kiko keringat dingin"), and max-length 4-word lines all group cleanly
  const relWords = offsetWordTimestampsToWindow(
    EP9002_WINDOW_SOURCE_WORDS,
    EP9002_INC12_AUDIO_START_SEC,
    EP9002_INC12_WINDOW_DURATION_SEC
  );
  const lines = groupWordsIntoSubtitleLines(relWords, {
    minWordsPerLine: 2,
    maxWordsPerLine: 4,
    maxPauseGapSec: 0.55,
  });
  assert.equal(lines[0].text, "Stop"); // 1-word due to 0.783s pause after "Stop"
  assert.ok(lines.some((l) => l.text === "Kiko keringat dingin")); // 3-word short line
  assert.ok(lines.some((l) => l.words.length === 4)); // max-length 4-word line
  for (const line of lines) {
    assert.ok(line.words.length >= 1 && line.words.length <= 4);
  }
});

test("auto-blink produces >= 3 blinks across 411 frames and suppresses during kaget", () => {
  let blinkPeakCount = 0;
  for (let f = 0; f < 411; f += 1) {
    const b = evaluateAutoBlink({
      frame: f,
      fps: 30,
      expression: "datar",
      actorSeed: 17,
    });
    if (b === 1.0) {
      blinkPeakCount += 1;
    }
  }
  assert.ok(blinkPeakCount >= 3, `Expected >= 3 blinks, got ${blinkPeakCount}`);

  for (let f = 0; f < 120; f += 1) {
    assert.equal(
      evaluateAutoBlink({ frame: f, fps: 30, expression: "kaget" }),
      0
    );
  }
});

test("eye gaze clamps within [-1, 1] and shifts cleanly toward target", () => {
  const center = evaluateEyeGaze({ target: { x: 0, y: 0 }, frame: 10, fps: 30 });
  const right = evaluateEyeGaze({ target: { x: 0.85, y: -0.1 }, frame: 250, fps: 30 });
  const clamped = evaluateEyeGaze({ target: { x: 5, y: -5 }, frame: 10, fps: 30 });

  assert.ok(right.x > center.x + 0.5);
  assert.ok(clamped.x <= 1 && clamped.x >= -1);
  assert.ok(clamped.y <= 1 && clamped.y >= -1);
});

test("pose library evaluates all 5 gestures with finite bounded joint angles and deterministic beat transitions", () => {
  const gestures: KikoGestureId[] = [
    "idle_breathe",
    "talk_explain",
    "point_forward",
    "hands_on_hips",
    "shock_recoil",
  ];

  for (const gesture of gestures) {
    const pose = evaluateGesturePose({
      gesture,
      timeSec: 2.0,
      beatLocalSec: 0.4,
      isSpeaking: gesture === "talk_explain",
    });
    for (const [key, val] of Object.entries(pose)) {
      assert.ok(Number.isFinite(val), `${gesture}.${key} must be finite`);
    }
  }

  const idle = evaluateGesturePose({ gesture: "idle_breathe", timeSec: 0.5, beatLocalSec: 0.5, isSpeaking: false });
  const point = evaluateGesturePose({ gesture: "point_forward", timeSec: 9.0, beatLocalSec: 0.35, isSpeaking: true });
  assert.ok(Math.abs(point.rightUpperArmDeg - idle.rightUpperArmDeg) > 40);

  // Kiko authentic dialogue beat (frame 240 = 8.00s) is deterministic
  const f240A = evaluateDirectionBeatAndPose({
    beats: EP9002_INC1_DIRECTION_BEATS,
    frame: 240,
    fps: 30,
    isSpeaking: true,
  });
  const f240B = evaluateDirectionBeatAndPose({
    beats: EP9002_INC1_DIRECTION_BEATS,
    frame: 240,
    fps: 30,
    isSpeaking: true,
  });
  assert.deepEqual(f240A, f240B);
  assert.equal(f240A.beat.gesture, "talk_explain");
});
