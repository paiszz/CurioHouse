/**
 * Unit tests for Milestone 2.3.4 Step 1 — Shared Remotion Primitives.
 *
 * Uses Node.js built-in `node:test` + `node:assert/strict` with native TypeScript
 * execution (zero new dependencies).
 *
 * Run from repository root:
 *   node --test video/tests/shared.test.ts
 */

import test from "node:test";
import assert from "node:assert/strict";

import type { RenderTimelineScene, RenderWordTimestamp } from "../src/contracts.ts";
import {
  frameToSeconds,
  isValidTimelineScene,
  resolveTimelineAtFrame,
  resolveTimelineAtSeconds,
  secondsToFrame,
} from "../src/shared/timeline.ts";
import {
  evaluateCameraMotion,
  parseCameraPreset,
} from "../src/shared/camera.ts";
import {
  groupWordsIntoSubtitleLines,
  resolveActiveSubtitleLineAtFrame,
  resolveActiveSubtitleLineAtSeconds,
  resolveActiveWordAtFrame,
  resolveActiveWordAtSeconds,
  sanitizeWordTimestamps,
} from "../src/shared/subtitles.ts";

function makeScene(
  sceneIndex: number,
  startSec: number,
  endSec: number,
  camera = "Slow Zoom-In"
): RenderTimelineScene {
  return {
    sceneIndex,
    startSec,
    endSec,
    durationSec: Number((endSec - startSec).toFixed(3)),
    originalDurationSec: Number((endSec - startSec).toFixed(3)),
    timeRange: `${startSec}-${endSec}`,
    location: `Lokasi ${sceneIndex + 1}`,
    character: "Sang Arsiparis",
    expressionOrPose: "menunjuk papan bukti",
    camera,
    highlightText: `Highlight ${sceneIndex + 1}`,
  };
}

function makeWord(
  word: string,
  startSec: number,
  endSec: number
): RenderWordTimestamp {
  return {
    word,
    offsetTicks: Math.round(startSec * 10_000_000),
    durationTicks: Math.round((endSec - startSec) * 10_000_000),
    startSec,
    endSec,
    durationSec: Number((endSec - startSec).toFixed(4)),
  };
}

// =============================================================================
// 1. Scene Timeline Resolver Tests
// =============================================================================

test("timeline: empty, null, and invalid timelines do not crash", () => {
  for (const input of [
    [],
    null,
    undefined,
    [{ sceneIndex: -1, startSec: 0, endSec: 2, durationSec: 2 } as unknown as RenderTimelineScene],
    [{ sceneIndex: 0, startSec: 3, endSec: 1, durationSec: 2 } as unknown as RenderTimelineScene],
  ]) {
    const res = resolveTimelineAtSeconds(input, 1.0);
    assert.equal(res.scene, null);
    assert.equal(res.sceneIndex, -1);
    assert.equal(res.sceneProgress, 0);
  }
  assert.equal(isValidTimelineScene(null), false);
  assert.equal(isValidTimelineScene(makeScene(0, 0, 2)), true);
});

test("timeline: single scene before, inside, and after boundaries", () => {
  const scenes = [makeScene(0, 0.5, 2.5)];

  const before = resolveTimelineAtSeconds(scenes, 0.1);
  assert.equal(before.scene?.sceneIndex, 0);
  assert.equal(before.isBeforeStart, true);
  assert.equal(before.isAfterEnd, false);
  assert.equal(before.sceneProgress, 0);

  const mid = resolveTimelineAtSeconds(scenes, 1.5);
  assert.equal(mid.scene?.sceneIndex, 0);
  assert.equal(mid.isBeforeStart, false);
  assert.equal(mid.isAfterEnd, false);
  assert.equal(mid.sceneProgress, 0.5);

  const atEnd = resolveTimelineAtSeconds(scenes, 2.5);
  assert.equal(atEnd.scene?.sceneIndex, 0);
  assert.equal(atEnd.isAfterEnd, true);
  assert.equal(atEnd.sceneProgress, 1);

  const after = resolveTimelineAtSeconds(scenes, 9.0);
  assert.equal(after.scene?.sceneIndex, 0);
  assert.equal(after.isAfterEnd, true);
  assert.equal(after.sceneProgress, 1);
});

test("timeline: consecutive scenes transition cleanly without overlap at exact boundaries", () => {
  const scenes = [
    makeScene(0, 0.0, 2.0),
    makeScene(1, 2.0, 4.5),
    makeScene(2, 4.5, 6.0),
  ];

  // Frame 0 -> t=0.0 -> Scene 0 start
  const f0 = resolveTimelineAtFrame(scenes, 0, 30);
  assert.equal(f0.sceneIndex, 0);
  assert.equal(f0.sceneProgress, 0);

  // Frame 59 -> t=1.966667 -> still Scene 0
  const f59 = resolveTimelineAtFrame(scenes, 59, 30);
  assert.equal(f59.sceneIndex, 0);
  assert.ok(f59.sceneProgress > 0.95 && f59.sceneProgress < 1);

  // Frame 60 -> exact t=2.0 -> Scene 1 start (zero overlap with Scene 0)
  const f60 = resolveTimelineAtFrame(scenes, 60, 30);
  assert.equal(f60.sceneIndex, 1);
  assert.equal(f60.sceneProgress, 0);

  // Frame 135 -> exact t=4.5 -> Scene 2 start
  const f135 = resolveTimelineAtFrame(scenes, 135, 30);
  assert.equal(f135.sceneIndex, 2);
  assert.equal(f135.sceneProgress, 0);

  // Frame 180 -> exact t=6.0 -> clamped to Scene 2 end
  const f180 = resolveTimelineAtFrame(scenes, 180, 30);
  assert.equal(f180.sceneIndex, 2);
  assert.equal(f180.isAfterEnd, true);
  assert.equal(f180.sceneProgress, 1);

  assert.equal(frameToSeconds(30, 30), 1);
  assert.equal(frameToSeconds(-5, 30), 0);
  assert.equal(frameToSeconds(10, 0), 0);
  assert.equal(secondsToFrame(2.5, 30), 75);
  assert.equal(secondsToFrame(Number.NaN, 30), 0);
});

// =============================================================================
// 2. Camera Motion Mapper Tests
// =============================================================================

test("camera: valid presets and unknown camera fallback", () => {
  assert.equal(parseCameraPreset("Close-Up").preset, "close_up");
  assert.equal(parseCameraPreset("Close-Up").isFallback, false);

  assert.equal(parseCameraPreset("Medium Shot").preset, "medium_shot");
  assert.equal(parseCameraPreset("Wide Shot").preset, "wide_shot");
  assert.equal(parseCameraPreset("Slow Zoom-In").preset, "slow_zoom_in");
  assert.equal(parseCameraPreset("slow push-in").preset, "slow_zoom_in");
  assert.equal(parseCameraPreset("Slow Zoom-Out").preset, "slow_zoom_out");
  assert.equal(parseCameraPreset("Pan Left").preset, "pan_left");
  assert.equal(parseCameraPreset("Pan Right").preset, "pan_right");
  assert.equal(parseCameraPreset("Static").preset, "static");
  assert.equal(parseCameraPreset("Static").isFallback, false);

  const unknown = parseCameraPreset("Drone 360 Barrel Roll");
  assert.equal(unknown.preset, "static");
  assert.equal(unknown.isFallback, true);

  const empty = parseCameraPreset("");
  assert.equal(empty.preset, "static");
  assert.equal(empty.isFallback, true);
});

test("camera: deterministic progress at start (0), middle (0.5), end (1), and clamped inputs", () => {
  const start = evaluateCameraMotion("Slow Zoom-In", 0);
  const mid = evaluateCameraMotion("Slow Zoom-In", 0.5);
  const end = evaluateCameraMotion("Slow Zoom-In", 1);

  assert.equal(start.scale, 1.0);
  assert.equal(mid.scale, 1.04);
  assert.equal(end.scale, 1.08);
  assert.equal(start.translateYPct, 0);
  assert.equal(mid.translateYPct, -0.5);
  assert.equal(end.translateYPct, -1.0);
  assert.equal(mid.cssTransform, "translate3d(0%, -0.5%, 0) scale(1.04)");

  // Out-of-bounds & NaN clamping
  assert.equal(evaluateCameraMotion("Slow Zoom-In", -0.5).progress, 0);
  assert.equal(evaluateCameraMotion("Slow Zoom-In", 2.5).progress, 1);
  assert.equal(evaluateCameraMotion("Slow Zoom-In", Number.NaN).progress, 0);
});

// =============================================================================
// 3. Word-Level Subtitle Engine Tests
// =============================================================================

test("subtitles: before first word, after last word, touching boundaries, and gaps", () => {
  const words = [
    makeWord("Berkas", 0.5, 0.9),
    makeWord("rahasia", 0.9, 1.4), // touching previous word at 0.9
    makeWord("dibuka", 2.0, 2.6), // 0.6s gap between 1.4 and 2.0
  ];

  // Before first word
  const before = resolveActiveWordAtSeconds(words, 0.2);
  assert.equal(before.word, null);
  assert.equal(before.isBeforeFirst, true);

  // Inside first word
  const w0 = resolveActiveWordAtSeconds(words, 0.7);
  assert.equal(w0.word?.word, "Berkas");
  assert.equal(w0.wordIndex, 0);

  // Exact touching boundary 0.9 -> hands off cleanly to second word
  const boundary = resolveActiveWordAtSeconds(words, 0.9);
  assert.equal(boundary.word?.word, "rahasia");
  assert.equal(boundary.wordIndex, 1);

  // In gap (1.7s) -> null, isInGap: true (never shows wrong word)
  const gap = resolveActiveWordAtSeconds(words, 1.7);
  assert.equal(gap.word, null);
  assert.equal(gap.isInGap, true);

  // Frame wrapper inside third word (frame 66 @ 30fps = 2.2s)
  const w2 = resolveActiveWordAtFrame(words, 66, 30);
  assert.equal(w2.word?.word, "dibuka");
  assert.equal(w2.wordIndex, 2);

  // After last word
  const after = resolveActiveWordAtSeconds(words, 3.5);
  assert.equal(after.word, null);
  assert.equal(after.isAfterLast, true);
});

test("subtitles: groups words into 3-5 word cinematic lines preserving order, text, and highlight sync", () => {
  const words = [
    makeWord("Berkas", 0.0, 0.3),
    makeWord("nomor", 0.32, 0.6),
    makeWord("42", 0.65, 1.1),
    makeWord("akhirnya", 1.15, 1.6),
    makeWord("dibuka", 1.65, 2.0),
    makeWord("malam", 2.05, 2.4),
    makeWord("ini", 2.45, 2.9),
  ];

  const lines = groupWordsIntoSubtitleLines(words);
  // 7 words -> balanced 4 + 3 (every line within 3-5 words, zero duplicates)
  assert.equal(lines.length, 2);
  assert.equal(lines[0].words.length, 4);
  assert.equal(lines[1].words.length, 3);
  assert.equal(lines[0].text, "Berkas nomor 42 akhirnya");
  assert.equal(lines[1].text, "dibuka malam ini");

  // Reconstructed words match original 1:1 with zero duplicates/truncations
  const flattened = lines.flatMap((l) => l.words.map((w) => w.word.word));
  assert.deepEqual(
    flattened,
    words.map((w) => w.word)
  );

  // Active line & word highlight sync at t=0.8s ("42", index 2 in line 0)
  const active0 = resolveActiveSubtitleLineAtSeconds(lines, 0.8);
  assert.equal(active0.line?.lineIndex, 0);
  assert.equal(active0.activeWord?.word, "42");
  assert.equal(active0.activeWordIndexInLine, 2);

  // Micro-gap inside line 0 (t=0.31s between 0.30 and 0.32): line stays visible, no false word highlight
  const microGap = resolveActiveSubtitleLineAtSeconds(lines, 0.31);
  assert.equal(microGap.line?.lineIndex, 0);
  assert.equal(microGap.activeWord, null);
  assert.equal(microGap.activeWordIndexInLine, -1);

  // Frame wrapper in line 1 (frame 75 @ 30fps = 2.5s -> "ini", index 2 in line 1)
  const active1 = resolveActiveSubtitleLineAtFrame(lines, 75, 30);
  assert.equal(active1.line?.lineIndex, 1);
  assert.equal(active1.activeWord?.word, "ini");
  assert.equal(active1.activeWordIndexInLine, 2);
});

test("subtitles: handles invalid timestamps and out-of-order words safely without mutating input", () => {
  const mixed: RenderWordTimestamp[] = [
    makeWord("kedua", 1.0, 1.5),
    makeWord("pertama", 0.2, 0.8),
    {
      word: "invalid-neg",
      offsetTicks: 0,
      durationTicks: 0,
      startSec: -1,
      endSec: 0.5,
      durationSec: 1.5,
    },
    {
      word: "invalid-reversed",
      offsetTicks: 0,
      durationTicks: 0,
      startSec: 2.0,
      endSec: 1.0,
      durationSec: -1.0,
    },
    {
      word: "   ",
      offsetTicks: 0,
      durationTicks: 0,
      startSec: 2.0,
      endSec: 2.5,
      durationSec: 0.5,
    },
    makeWord("ketiga", 1.6, 2.2),
  ];

  const snapshotBefore = mixed.map((w) => w.word);
  const sanitized = sanitizeWordTimestamps(mixed);

  // Input array was NOT mutated
  assert.deepEqual(
    mixed.map((w) => w.word),
    snapshotBefore
  );

  // Only valid entries kept, sorted chronologically
  assert.deepEqual(
    sanitized.map((s) => s.word.word),
    ["pertama", "kedua", "ketiga"]
  );

  const lines = groupWordsIntoSubtitleLines(mixed);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].text, "pertama kedua ketiga");

  // Empty / null safety
  assert.deepEqual(groupWordsIntoSubtitleLines([]), []);
  assert.deepEqual(groupWordsIntoSubtitleLines(null), []);
  assert.equal(resolveActiveSubtitleLineAtSeconds([], 1.0).line, null);
});
