/**
 * Speaker-Aware Subtitle Chunking for Distriklol Hybrid 2.5D Engine (Increment 3.6M-G-E).
 *
 * Ensures subtitle lines NEVER mix words from two different speakers, two separate
 * verified turns, or narrator + character dialogue into a single subtitle chunk,
 * while preserving original word timestamps, word order, and single-speaker grouping
 * ergonomics (`groupWordsIntoSubtitleLines`).
 *
 * Compatibility & Fail-Closed Guarantees:
 * - Does NOT modify `shared/subtitles.ts`, LunaVault, or legacy Distriklol.
 * - When `speakerTimeline` is omitted, empty, or contains no valid segments,
 *   delegates directly to `groupWordsIntoSubtitleLines(words, options)`.
 * - Narrator / unattributed words are treated as a separate identity and NEVER
 *   merged with character dialogue.
 * - Unknown, ambiguous, unverified, or conflicting speaker segments NEVER guess
 *   a character identity and NEVER merge with verified character turns.
 */

import type { RenderWordTimestamp } from "../../contracts";
import {
  SUBTITLE_EPSILON_SEC,
  groupWordsIntoSubtitleLines,
  sanitizeWordTimestamps,
  type SanitizedWordEntry,
  type SubtitleGroupingOptions,
  type SubtitleLine,
  type SubtitleLineWord,
} from "../../shared/subtitles";
import { classifySpeakerLabel } from "./speakerGating";
import type { Hybrid25DActorId, Hybrid25DSpeakerSegment } from "./types";

function isValidSpeakerSegment(
  seg: unknown
): seg is Hybrid25DSpeakerSegment {
  if (!seg || typeof seg !== "object") {
    return false;
  }
  const s = seg as Record<string, unknown>;
  return (
    typeof s.speaker === "string" &&
    typeof s.startSec === "number" &&
    Number.isFinite(s.startSec) &&
    s.startSec >= 0 &&
    typeof s.endSec === "number" &&
    Number.isFinite(s.endSec) &&
    s.endSec > s.startSec
  );
}

/**
 * Classifies a single sanitized word into a deterministic speaker-turn bucket key.
 *
 * - Words inside a single verified character segment get `seg:<idx>:actor:<actorId>`,
 *   so different speakers AND separate turns of the same speaker never share a bucket.
 * - Words inside an explicit verified narrator segment get `seg:<idx>:narrator`.
 * - Words outside all segments get `narrator_or_unattributed`.
 * - Unverified, unknown, ambiguous, or conflicting overlapping segments fail closed
 *   into dedicated non-character buckets without guessing speaker identity.
 */
function resolveWordTurnBucket(
  entry: SanitizedWordEntry,
  validSegments: readonly Hybrid25DSpeakerSegment[]
): string {
  const midSec = (entry.effectiveStartSec + entry.effectiveEndSec) / 2;

  const matching: Array<{ segIdx: number; seg: Hybrid25DSpeakerSegment }> = [];
  for (let i = 0; i < validSegments.length; i += 1) {
    const seg = validSegments[i];
    const hasTouchingSuccessor = validSegments.some(
      (other, otherIdx) =>
        otherIdx !== i &&
        Math.abs(other.startSec - seg.endSec) <= SUBTITLE_EPSILON_SEC
    );

    const withinStart = midSec >= seg.startSec - SUBTITLE_EPSILON_SEC;
    const withinEnd = hasTouchingSuccessor
      ? midSec < seg.endSec - SUBTITLE_EPSILON_SEC
      : midSec <= seg.endSec + SUBTITLE_EPSILON_SEC;

    if (withinStart && withinEnd) {
      matching.push({ segIdx: i, seg });
    }
  }

  if (matching.length === 0) {
    return "narrator_or_unattributed";
  }

  const resolvedActors = new Set<Hybrid25DActorId>();
  let sawNarrator = false;
  let sawAmbiguous = false;
  let sawUnknown = false;
  let sawUnverified = false;

  for (const item of matching) {
    if (item.seg.verified === false) {
      sawUnverified = true;
      continue;
    }
    const parsed = classifySpeakerLabel(item.seg.speaker);
    if (parsed.kind === "actor") {
      resolvedActors.add(parsed.actorId);
    } else if (parsed.kind === "narrator") {
      sawNarrator = true;
    } else if (parsed.kind === "ambiguous") {
      sawAmbiguous = true;
    } else {
      sawUnknown = true;
    }
  }

  // Conflicting overlapping segments -> fail closed (never guess speaker)
  if (
    resolvedActors.size > 1 ||
    (resolvedActors.size === 1 &&
      (sawNarrator || sawAmbiguous || sawUnknown || sawUnverified))
  ) {
    return "conflict";
  }

  if (sawUnverified) {
    return "unverified";
  }

  if (sawAmbiguous) {
    return "ambiguous";
  }

  if (sawNarrator) {
    return `seg:${matching[0].segIdx}:narrator`;
  }

  if (sawUnknown || resolvedActors.size !== 1) {
    return "unknown";
  }

  const actorId = Array.from(resolvedActors)[0];
  return `seg:${matching[0].segIdx}:actor:${actorId}`;
}

/**
 * Groups sanitized words into subtitle lines while strictly enforcing speaker
 * and turn boundaries from `speakerTimeline`.
 *
 * - Preserves exact original `RenderWordTimestamp` objects, timestamps, and order.
 * - Delegates intra-turn grouping to `groupWordsIntoSubtitleLines()` so existing
 *   min/max words per line, punctuation breaks, pause gaps, and orphan rebalancing
 *   remain intact within each speaker turn.
 * - Falls back identically to `groupWordsIntoSubtitleLines()` when `speakerTimeline`
 *   is absent or has no valid segments.
 */
export function groupWordsIntoSpeakerAwareSubtitleLines(
  words: readonly RenderWordTimestamp[] | null | undefined,
  options?: SubtitleGroupingOptions,
  speakerTimeline?: readonly Hybrid25DSpeakerSegment[] | null | undefined,
  audioDurationSec?: number
): SubtitleLine[] {
  if (!Array.isArray(speakerTimeline) || speakerTimeline.length === 0) {
    return groupWordsIntoSubtitleLines(words, options);
  }

  const hasAudioBound =
    typeof audioDurationSec === "number" &&
    Number.isFinite(audioDurationSec) &&
    audioDurationSec > 0;

  const validSegments = speakerTimeline.filter(
    (seg) =>
      isValidSpeakerSegment(seg) &&
      (!hasAudioBound || seg.endSec <= audioDurationSec + SUBTITLE_EPSILON_SEC)
  );

  if (validSegments.length === 0) {
    return groupWordsIntoSubtitleLines(words, options);
  }

  const sanitized = sanitizeWordTimestamps(words);
  if (sanitized.length === 0) {
    return [];
  }

  // Partition globally-sanitized words into contiguous runs sharing the same turn bucket
  const runs: Array<{
    bucket: string;
    items: Array<{ entry: SanitizedWordEntry; globalSanitizedIndex: number }>;
  }> = [];

  for (let i = 0; i < sanitized.length; i += 1) {
    const entry = sanitized[i];
    const bucket = resolveWordTurnBucket(entry, validSegments);
    const lastRun = runs.length > 0 ? runs[runs.length - 1] : null;
    if (lastRun !== null && lastRun.bucket === bucket) {
      lastRun.items.push({ entry, globalSanitizedIndex: i });
    } else {
      runs.push({
        bucket,
        items: [{ entry, globalSanitizedIndex: i }],
      });
    }
  }

  const stitchedLines: SubtitleLine[] = [];
  let nextLineIndex = 0;

  for (const run of runs) {
    const runWords = run.items.map((item) => item.entry.word);
    const runLines = groupWordsIntoSubtitleLines(runWords, options);
    let runCursor = 0;

    for (const subLine of runLines) {
      const remappedWords: SubtitleLineWord[] = [];
      for (let w = 0; w < subLine.words.length; w += 1) {
        const mappedItem = run.items[runCursor];
        runCursor += 1;
        if (!mappedItem) {
          continue;
        }
        remappedWords.push({
          word: mappedItem.entry.word,
          sanitizedIndex: mappedItem.globalSanitizedIndex,
          effectiveStartSec: mappedItem.entry.effectiveStartSec,
          effectiveEndSec: mappedItem.entry.effectiveEndSec,
        });
      }

      if (remappedWords.length === 0) {
        continue;
      }

      stitchedLines.push({
        lineIndex: nextLineIndex,
        startSec: remappedWords[0].effectiveStartSec,
        endSec: remappedWords[remappedWords.length - 1].effectiveEndSec,
        text: remappedWords.map((item) => item.word.word).join(" "),
        words: remappedWords,
      });
      nextLineIndex += 1;
    }
  }

  return stitchedLines;
}
