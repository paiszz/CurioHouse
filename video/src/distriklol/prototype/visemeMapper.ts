/**
 * Deterministic Indonesian Word-to-Viseme Mapper, Manual Speaker Timeline Gating,
 * Auto-Blink, and Eye Gaze Evaluator for `DistriklolRigPrototype` (Increment 1).
 *
 * Important documented limitation:
 * - Edge-TTS `timestamps.json` provides word-level boundaries (`startSec`, `endSec`)
 *   and does NOT contain phoneme-level forced alignment or speaker labels.
 * - Sub-word viseme allocation is a deterministic grapheme-based approximation
 *   with a strict 2-frame minimum hold (`MIN_VISEME_HOLD_FRAMES = 2`) to prevent
 *   mouth chattering while keeping distinct mouth shapes readable on screen.
 */

import type { RenderWordTimestamp } from "../../contracts";
import { resolveActiveWordAtFrame } from "../../shared/subtitles";
import type {
  EyeGazeTarget,
  KikoExpressionId,
  PrototypeSpeakerId,
  SpeakerSegment,
  VisemeEvaluationResult,
  VisemeId,
} from "./types";

export const MIN_VISEME_HOLD_FRAMES = 2;
export const VISEME_EPSILON_SEC = 1e-6;
export const EP9002_INC12_AUDIO_START_SEC = 11.0;
export const EP9002_INC12_WINDOW_DURATION_SEC = 13.7;

const VOWEL_WEIGHT = 2.2;
const CONSONANT_WEIGHT = 1.0;

const JAW_OPEN_BY_VISEME: Record<VisemeId, number> = {
  REST: 0.0,
  MBP: 0.06,
  FV: 0.18,
  LNT: 0.34,
  EE: 0.42,
  OO: 0.58,
  AA: 0.78,
  WIDE: 1.0,
};

const VOWEL_VISEMES = new Set<VisemeId>(["AA", "EE", "OO", "WIDE"]);

/**
 * Authentic manual speaker timeline in SOURCE EP #9002 audio time (`11.00–24.50s`),
 * verified against `ep9002.json` (`selected_script`) and `timestamps.json`.
 *
 * - `11.1032–15.7639s`: Pak Kumis — "Stop! Sebelum portal dibuka, sebutkan alasan lo hidup di dunia ini!"
 * - `16.5653–17.7342s`: Narator   — "Kiko keringat dingin."
 * - `18.5107–20.4782s`: Kiko      — "Saya cuma mau beli galon, Pak!" (ONLY segment where Kiko speaks)
 * - `21.3695–22.6195s`: Narator   — "Pak Kumis geleng-geleng."
 * - `23.3940–24.6100s`: Pak Kumis — "Galon bisa diisi ulang..."
 */
export const EP9002_INC1_SPEAKER_TIMELINE: readonly SpeakerSegment[] = [
  {
    actorId: "pak_kumis",
    startSec: 11.1032,
    endSec: 15.7639,
    note: "Pak Kumis: 'Stop! Sebelum portal dibuka, sebutkan alasan lo hidup di dunia ini!'",
  },
  {
    actorId: "narrator",
    startSec: 16.5653,
    endSec: 17.7342,
    note: "Narator: 'Kiko keringat dingin.'",
  },
  {
    actorId: "kiko",
    startSec: 18.5107,
    endSec: 20.4782,
    note: "Kiko (dialog asli): 'Saya cuma mau beli galon, Pak!'",
  },
  {
    actorId: "narrator",
    startSec: 21.3695,
    endSec: 22.6195,
    note: "Narator: 'Pak Kumis geleng-geleng.'",
  },
  {
    actorId: "pak_kumis",
    startSec: 23.394,
    endSec: 24.61,
    note: "Pak Kumis: 'Galon bisa diisi ulang...'",
  },
] as const;

function round4(value: number): number {
  const r = Math.round(value * 10_000) / 10_000;
  return Object.is(r, -0) ? 0 : r;
}

/**
 * Projects source-time `RenderWordTimestamp[]` into a single relative composition
 * window `[0, windowDurationSec]` using `relativeTime = sourceTime - audioStartSec`.
 * Applied ONCE at composition entry to prevent double offsets.
 */
export function offsetWordTimestampsToWindow(
  sourceWords: readonly RenderWordTimestamp[] | null | undefined,
  audioStartSec: number,
  windowDurationSec: number
): RenderWordTimestamp[] {
  if (!Array.isArray(sourceWords) || sourceWords.length === 0) {
    return [];
  }
  const safeStart = Number.isFinite(audioStartSec) && audioStartSec >= 0 ? audioStartSec : 0;
  const safeDuration =
    Number.isFinite(windowDurationSec) && windowDurationSec > 0
      ? windowDurationSec
      : EP9002_INC12_WINDOW_DURATION_SEC;

  const result: RenderWordTimestamp[] = [];
  for (let i = 0; i < sourceWords.length; i += 1) {
    const w = sourceWords[i];
    if (
      !w ||
      typeof w.word !== "string" ||
      !Number.isFinite(w.startSec) ||
      !Number.isFinite(w.endSec)
    ) {
      continue;
    }
    const relStart = round4(w.startSec - safeStart);
    const relEnd = round4(w.endSec - safeStart);
    if (relEnd <= 0 || relStart >= safeDuration) {
      continue;
    }
    const clampedStart = Math.max(0, relStart);
    const clampedEnd = Math.min(safeDuration, relEnd);
    if (clampedEnd <= clampedStart) {
      continue;
    }
    const clampedDur = round4(clampedEnd - clampedStart);
    result.push({
      word: w.word,
      offsetTicks: Math.round(clampedStart * 10_000_000),
      durationTicks: Math.round(clampedDur * 10_000_000),
      startSec: clampedStart,
      endSec: clampedEnd,
      durationSec: clampedDur,
    });
  }
  return result;
}

/**
 * Projects source-time `SpeakerSegment[]` into the exact same relative composition
 * window `[0, windowDurationSec]` (`relativeTime = sourceTime - audioStartSec`).
 */
export function offsetSpeakerTimelineToWindow(
  sourceTimeline: readonly SpeakerSegment[] | null | undefined,
  audioStartSec: number,
  windowDurationSec: number
): SpeakerSegment[] {
  if (!Array.isArray(sourceTimeline) || sourceTimeline.length === 0) {
    return [];
  }
  const safeStart = Number.isFinite(audioStartSec) && audioStartSec >= 0 ? audioStartSec : 0;
  const safeDuration =
    Number.isFinite(windowDurationSec) && windowDurationSec > 0
      ? windowDurationSec
      : EP9002_INC12_WINDOW_DURATION_SEC;

  const result: SpeakerSegment[] = [];
  for (let i = 0; i < sourceTimeline.length; i += 1) {
    const seg = sourceTimeline[i];
    if (!seg || !Number.isFinite(seg.startSec) || !Number.isFinite(seg.endSec)) {
      continue;
    }
    const relStart = round4(seg.startSec - safeStart);
    const relEnd = round4(seg.endSec - safeStart);
    if (relEnd <= 0 || relStart >= safeDuration) {
      continue;
    }
    const clampedStart = Math.max(0, relStart);
    const clampedEnd = Math.min(safeDuration, relEnd);
    if (clampedEnd <= clampedStart) {
      continue;
    }
    result.push({
      actorId: seg.actorId,
      startSec: clampedStart,
      endSec: clampedEnd,
      note: seg.note,
    });
  }
  return result;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.max(min, Math.min(max, value));
}

/**
 * Resolves the active manual speaker at `timeSec`.
 * Returns `"none"` when outside all configured segments.
 */
export function resolveActiveSpeaker(
  speakerTimeline: readonly SpeakerSegment[] | null | undefined,
  timeSec: number
): PrototypeSpeakerId {
  if (!Array.isArray(speakerTimeline) || speakerTimeline.length === 0) {
    return "none";
  }
  const safeTime = Number.isFinite(timeSec) ? timeSec : 0;
  for (let i = 0; i < speakerTimeline.length; i += 1) {
    const seg = speakerTimeline[i];
    if (
      seg &&
      Number.isFinite(seg.startSec) &&
      Number.isFinite(seg.endSec) &&
      safeTime >= seg.startSec - VISEME_EPSILON_SEC &&
      safeTime <= seg.endSec + VISEME_EPSILON_SEC
    ) {
      return seg.actorId;
    }
  }
  return "none";
}

function mapGraphemeToViseme(token: string): VisemeId | null {
  switch (token) {
    case "a":
      return "AA";
    case "i":
    case "e":
      return "EE";
    case "o":
    case "u":
      return "OO";
    case "m":
    case "b":
    case "p":
      return "MBP";
    case "f":
    case "v":
      return "FV";
    case "ng":
    case "ny":
    case "sy":
    case "kh":
    case "l":
    case "n":
    case "t":
    case "d":
    case "r":
    case "s":
    case "k":
    case "g":
    case "c":
    case "j":
    case "y":
    case "h":
    case "z":
    case "w":
      return "LNT";
    default:
      return null;
  }
}

/**
 * Converts a single Indonesian word into a deduplicated sequence of visemes.
 * Preserves key bilabial/labiodental onsets (`MBP`, `FV`), vowels (`AA`, `EE`, `OO`),
 * and alveolar/velar articulations (`LNT`).
 */
export function wordToRawVisemeSequence(
  rawWord: string,
  expression: KikoExpressionId = "datar"
): VisemeId[] {
  const cleaned = rawWord
    .toLowerCase()
    .replace(/[^a-z!?]/g, "");
  const isExclamatory = cleaned.includes("!") || expression === "kaget";
  const letters = cleaned.replace(/[!?]/g, "");

  if (!letters) {
    return [];
  }

  const raw: VisemeId[] = [];
  let i = 0;
  while (i < letters.length) {
    const pair = letters.slice(i, i + 2);
    if (pair === "ng" || pair === "ny" || pair === "sy" || pair === "kh") {
      raw.push("LNT");
      i += 2;
      continue;
    }
    const ch = letters[i];
    const mapped = mapGraphemeToViseme(ch);
    if (mapped) {
      if (isExclamatory && mapped === "AA") {
        raw.push("WIDE");
      } else {
        raw.push(mapped);
      }
    }
    i += 1;
  }

  // Collapse adjacent duplicates
  const collapsed: VisemeId[] = [];
  for (const v of raw) {
    if (collapsed.length === 0 || collapsed[collapsed.length - 1] !== v) {
      collapsed.push(v);
    }
  }
  return collapsed;
}

/**
 * Caps a word's viseme sequence according to the maximum number of readable
 * slots that satisfy `MIN_VISEME_HOLD_FRAMES` for the word's duration.
 *
 * - For very short words (`maxSlots <= 1`), selects the primary vowel viseme
 *   (or first viseme if no vowel is present) to prevent mouth chattering.
 * - For longer words, prioritizes distinct onset (`MBP`/`FV`) + vowels + anchor consonants.
 */
export function selectReadableVisemesForDuration(
  rawSequence: readonly VisemeId[],
  wordDurationSec: number,
  fps: number,
  minHoldFrames: number = MIN_VISEME_HOLD_FRAMES
): VisemeId[] {
  if (rawSequence.length === 0) {
    return [];
  }
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const safeHold = Math.max(1, Math.floor(minHoldFrames));
  const minHoldSec = safeHold / safeFps;
  const maxSlots = Math.max(1, Math.floor((wordDurationSec + VISEME_EPSILON_SEC) / minHoldSec));

  if (rawSequence.length <= maxSlots) {
    return [...rawSequence];
  }

  if (maxSlots === 1) {
    const firstVowel = rawSequence.find((v) => VOWEL_VISEMES.has(v));
    return [firstVowel ?? rawSequence[0]];
  }

  // Keep bilabial/labiodental onset if present, then prioritize vowels & spaced articulations
  const prioritizedIndices = new Set<number>();
  if (rawSequence[0] === "MBP" || rawSequence[0] === "FV") {
    prioritizedIndices.add(0);
  }
  for (let i = 0; i < rawSequence.length && prioritizedIndices.size < maxSlots; i += 1) {
    if (VOWEL_VISEMES.has(rawSequence[i])) {
      prioritizedIndices.add(i);
    }
  }
  // Fill remaining capacity evenly from non-vowel consonants (e.g. LNT, MBP)
  for (let i = 0; i < rawSequence.length && prioritizedIndices.size < maxSlots; i += 1) {
    prioritizedIndices.add(i);
  }

  const ordered = Array.from(prioritizedIndices)
    .sort((a, b) => a - b)
    .slice(0, maxSlots)
    .map((idx) => rawSequence[idx]);

  // Final adjacent dedupe
  const result: VisemeId[] = [];
  for (const v of ordered) {
    if (result.length === 0 || result[result.length - 1] !== v) {
      result.push(v);
    }
  }
  return result;
}

/**
 * Resolves the active viseme for a specific actor at `(frame, fps)`.
 * Enforces strict manual speaker timeline gating: non-speaking actors always get `"REST"`.
 */
export function evaluateActorVisemeAtFrame(params: {
  actorId: PrototypeSpeakerId;
  frame: number;
  fps: number;
  words: readonly RenderWordTimestamp[] | null | undefined;
  speakerTimeline: readonly SpeakerSegment[] | null | undefined;
  expression?: KikoExpressionId;
  minHoldFrames?: number;
}): VisemeEvaluationResult {
  const safeFps = Number.isFinite(params.fps) && params.fps > 0 ? params.fps : 30;
  const safeFrame = Number.isFinite(params.frame) && params.frame > 0 ? params.frame : 0;
  const timeSec = Math.round((safeFrame / safeFps) * 1_000_000) / 1_000_000;

  const activeSpeaker = resolveActiveSpeaker(params.speakerTimeline, timeSec);
  const wordRes = resolveActiveWordAtFrame(params.words, safeFrame, safeFps);

  // Strict speaker gating: only the designated speaker moves their mouth
  if (activeSpeaker !== params.actorId || wordRes.word === null) {
    return {
      viseme: "REST",
      isSpeaking: false,
      jawOpen: 0,
      activeSpeaker,
      activeWord: wordRes.word?.word ?? null,
    };
  }

  const word = wordRes.word;
  const wordDur = Math.max(0.001, word.endSec - word.startSec);
  const rawSeq = wordToRawVisemeSequence(word.word, params.expression ?? "datar");
  const readableSeq = selectReadableVisemesForDuration(
    rawSeq,
    wordDur,
    safeFps,
    params.minHoldFrames ?? MIN_VISEME_HOLD_FRAMES
  );

  if (readableSeq.length === 0) {
    return {
      viseme: "REST",
      isSpeaking: false,
      jawOpen: 0,
      activeSpeaker,
      activeWord: word.word,
    };
  }

  if (readableSeq.length === 1) {
    const v = readableSeq[0];
    return {
      viseme: v,
      isSpeaking: true,
      jawOpen: JAW_OPEN_BY_VISEME[v],
      activeSpeaker,
      activeWord: word.word,
    };
  }

  // Weighted slot allocation: vowels hold longer than transitional consonants
  const weights = readableSeq.map((v) =>
    VOWEL_VISEMES.has(v) ? VOWEL_WEIGHT : CONSONANT_WEIGHT
  );
  const totalWeight = weights.reduce((acc, w) => acc + w, 0);
  const localProgress = clamp((timeSec - word.startSec) / wordDur, 0, 0.999999);

  let cumulative = 0;
  let chosen: VisemeId = readableSeq[readableSeq.length - 1];
  for (let i = 0; i < readableSeq.length; i += 1) {
    cumulative += weights[i] / totalWeight;
    if (localProgress < cumulative) {
      chosen = readableSeq[i];
      break;
    }
  }

  return {
    viseme: chosen,
    isSpeaking: true,
    jawOpen: JAW_OPEN_BY_VISEME[chosen],
    activeSpeaker,
    activeWord: word.word,
  };
}

/**
 * Deterministic natural auto-blink evaluator.
 * Produces a 4-frame blink (`0 -> 0.6 -> 1.0 -> 0.5 -> 0`) roughly every ~3.0s
 * (`90 frames` @ 30 FPS), suppressed during peak wide-eyed `"kaget"` shock.
 */
export function evaluateAutoBlink(params: {
  frame: number;
  fps: number;
  expression: KikoExpressionId;
  actorSeed?: number;
}): number {
  if (params.expression === "kaget") {
    return 0;
  }
  const safeFps = Number.isFinite(params.fps) && params.fps > 0 ? params.fps : 30;
  const safeFrame = Math.max(0, Math.floor(Number.isFinite(params.frame) ? params.frame : 0));
  const cycleFrames = Math.max(60, Math.round(safeFps * 3.0));
  const seedOffset = Math.abs(Math.floor(params.actorSeed ?? 17)) % 24;
  const blinkStartInCycle = 32 + seedOffset;
  const pos = safeFrame % cycleFrames;
  const delta = pos - blinkStartInCycle;

  if (delta === 0) return 0.55;
  if (delta === 1) return 1.0;
  if (delta === 2) return 0.95;
  if (delta === 3) return 0.4;
  return 0;
}

/**
 * Smoothly clamps eye gaze coordinates and adds a tiny organic micro-drift.
 */
export function evaluateEyeGaze(params: {
  target: EyeGazeTarget;
  frame: number;
  fps: number;
}): EyeGazeTarget {
  const safeFps = Number.isFinite(params.fps) && params.fps > 0 ? params.fps : 30;
  const t = (Number.isFinite(params.frame) ? params.frame : 0) / safeFps;
  const microX = Math.sin(t * 1.3) * 0.04;
  const microY = Math.cos(t * 0.9) * 0.03;
  return {
    x: clamp(params.target.x + microX, -1, 1),
    y: clamp(params.target.y + microY, -1, 1),
  };
}
