/**
 * Deterministic Word-Level Subtitle Engine for CurioHouse Remotion compositions.
 *
 * Consumes `props.words` (`RenderWordTimestamp[]`) produced by Marika / Ekko.
 * - Preserves original word text and order without mutating input props.
 * - Handles empty, invalid, out-of-order, adjacent, and gapped timestamps safely.
 * - Groups words into balanced 3–5 word cinematic lines for LunaVault.
 */

import type { RenderWordTimestamp } from "../contracts";

export const SUBTITLE_EPSILON_SEC = 1e-6;
export const DEFAULT_MIN_WORDS_PER_LINE = 3;
export const DEFAULT_MAX_WORDS_PER_LINE = 5;
export const DEFAULT_MAX_PAUSE_GAP_SEC = 0.6;

const SENTENCE_BREAK_REGEX = /[.!?…,:;]$/;

export type SanitizedWordEntry = {
  word: RenderWordTimestamp;
  originalIndex: number;
  effectiveStartSec: number;
  effectiveEndSec: number;
};

export type ActiveWordResolution = {
  word: RenderWordTimestamp | null;
  wordIndex: number;
  isBeforeFirst: boolean;
  isAfterLast: boolean;
  isInGap: boolean;
};

export type SubtitleLineWord = {
  word: RenderWordTimestamp;
  sanitizedIndex: number;
  effectiveStartSec: number;
  effectiveEndSec: number;
};

export type SubtitleLine = {
  lineIndex: number;
  startSec: number;
  endSec: number;
  text: string;
  words: readonly SubtitleLineWord[];
};

export type ActiveSubtitleLineResolution = {
  line: SubtitleLine | null;
  activeWord: RenderWordTimestamp | null;
  activeWordIndexInLine: number;
  isBeforeFirst: boolean;
  isAfterLast: boolean;
  isInGap: boolean;
};

export type SubtitleGroupingOptions = {
  minWordsPerLine?: number;
  maxWordsPerLine?: number;
  maxPauseGapSec?: number;
};

function isValidWordTimestamp(item: unknown): item is RenderWordTimestamp {
  if (!item || typeof item !== "object") {
    return false;
  }
  const w = item as Record<string, unknown>;
  return (
    typeof w.word === "string" &&
    w.word.trim().length > 0 &&
    typeof w.startSec === "number" &&
    Number.isFinite(w.startSec) &&
    w.startSec >= 0 &&
    typeof w.endSec === "number" &&
    Number.isFinite(w.endSec) &&
    w.endSec >= w.startSec
  );
}

/**
 * Validates, stably orders, and deduplicates overlap windows of `props.words`
 * without mutating the original array or altering word text.
 */
export function sanitizeWordTimestamps(
  words: readonly RenderWordTimestamp[] | null | undefined
): SanitizedWordEntry[] {
  if (!Array.isArray(words) || words.length === 0) {
    return [];
  }

  const valid: Array<{ word: RenderWordTimestamp; originalIndex: number }> = [];
  for (let i = 0; i < words.length; i += 1) {
    const candidate = words[i];
    if (isValidWordTimestamp(candidate)) {
      valid.push({ word: candidate, originalIndex: i });
    }
  }

  if (valid.length === 0) {
    return [];
  }

  // Stable chronological order: preserves original order for equal startSec
  valid.sort((a, b) => {
    if (a.word.startSec !== b.word.startSec) {
      return a.word.startSec - b.word.startSec;
    }
    if (a.word.endSec !== b.word.endSec) {
      return a.word.endSec - b.word.endSec;
    }
    return a.originalIndex - b.originalIndex;
  });

  // Clamp effectiveEndSec against next word's startSec so no two words overlap
  const result: SanitizedWordEntry[] = [];
  for (let i = 0; i < valid.length; i += 1) {
    const cur = valid[i];
    const next = i + 1 < valid.length ? valid[i + 1] : null;
    const effectiveStartSec = cur.word.startSec;
    const effectiveEndSec =
      next !== null && cur.word.endSec > next.word.startSec
        ? Math.max(effectiveStartSec, next.word.startSec)
        : cur.word.endSec;
    result.push({
      word: cur.word,
      originalIndex: cur.originalIndex,
      effectiveStartSec,
      effectiveEndSec,
    });
  }

  return result;
}

/**
 * Resolves the exact spoken word at `timeSec`.
 * Returns `word: null` before the first word, after the last word, and during gaps.
 */
export function resolveActiveWordAtSeconds(
  words: readonly RenderWordTimestamp[] | null | undefined,
  timeSec: number
): ActiveWordResolution {
  const safeTime =
    typeof timeSec === "number" && Number.isFinite(timeSec) ? timeSec : 0;
  const sanitized = sanitizeWordTimestamps(words);

  if (sanitized.length === 0) {
    return {
      word: null,
      wordIndex: -1,
      isBeforeFirst: false,
      isAfterLast: false,
      isInGap: false,
    };
  }

  const first = sanitized[0];
  if (safeTime < first.effectiveStartSec - SUBTITLE_EPSILON_SEC) {
    return {
      word: null,
      wordIndex: -1,
      isBeforeFirst: true,
      isAfterLast: false,
      isInGap: false,
    };
  }

  const last = sanitized[sanitized.length - 1];
  if (safeTime > last.effectiveEndSec + SUBTITLE_EPSILON_SEC) {
    return {
      word: null,
      wordIndex: -1,
      isBeforeFirst: false,
      isAfterLast: true,
      isInGap: false,
    };
  }

  for (let i = 0; i < sanitized.length; i += 1) {
    const cur = sanitized[i];
    const next = i + 1 < sanitized.length ? sanitized[i + 1] : null;

    // On exact touching boundary (cur.end === next.start), hand off cleanly to next word
    const isTouchingNext =
      next !== null &&
      Math.abs(cur.effectiveEndSec - next.effectiveStartSec) <=
        SUBTITLE_EPSILON_SEC;

    const withinStart = safeTime >= cur.effectiveStartSec - SUBTITLE_EPSILON_SEC;
    const withinEnd = isTouchingNext
      ? safeTime < cur.effectiveEndSec - SUBTITLE_EPSILON_SEC
      : safeTime <= cur.effectiveEndSec + SUBTITLE_EPSILON_SEC;

    if (withinStart && withinEnd) {
      return {
        word: cur.word,
        wordIndex: i,
        isBeforeFirst: false,
        isAfterLast: false,
        isInGap: false,
      };
    }
  }

  return {
    word: null,
    wordIndex: -1,
    isBeforeFirst: false,
    isAfterLast: false,
    isInGap: true,
  };
}

/**
 * Convenience wrapper resolving active word directly from Remotion `(frame, fps)`.
 */
export function resolveActiveWordAtFrame(
  words: readonly RenderWordTimestamp[] | null | undefined,
  frame: number,
  fps: number
): ActiveWordResolution {
  const safeSec =
    typeof frame === "number" &&
    typeof fps === "number" &&
    Number.isFinite(frame) &&
    Number.isFinite(fps) &&
    fps > 0 &&
    frame > 0
      ? Math.round((frame / fps) * 1_000_000) / 1_000_000
      : 0;
  return resolveActiveWordAtSeconds(words, safeSec);
}

/**
 * Groups sanitized words into cinematic subtitle lines (default 3–5 words per line)
 * while preserving exact original word text, chronological order, and non-overlapping windows.
 */
export function groupWordsIntoSubtitleLines(
  words: readonly RenderWordTimestamp[] | null | undefined,
  options?: SubtitleGroupingOptions
): SubtitleLine[] {
  const sanitized = sanitizeWordTimestamps(words);
  if (sanitized.length === 0) {
    return [];
  }

  const rawMin = options?.minWordsPerLine ?? DEFAULT_MIN_WORDS_PER_LINE;
  const rawMax = options?.maxWordsPerLine ?? DEFAULT_MAX_WORDS_PER_LINE;
  const minWords = Math.max(1, Math.floor(Number.isFinite(rawMin) ? rawMin : DEFAULT_MIN_WORDS_PER_LINE));
  const maxWords = Math.max(
    minWords,
    Math.floor(Number.isFinite(rawMax) ? rawMax : DEFAULT_MAX_WORDS_PER_LINE)
  );
  const maxPauseGapSec =
    typeof options?.maxPauseGapSec === "number" &&
    Number.isFinite(options.maxPauseGapSec) &&
    options.maxPauseGapSec >= 0
      ? options.maxPauseGapSec
      : DEFAULT_MAX_PAUSE_GAP_SEC;

  const chunks: SubtitleLineWord[][] = [];
  let current: SubtitleLineWord[] = [];

  for (let i = 0; i < sanitized.length; i += 1) {
    const entry = sanitized[i];
    const next = i + 1 < sanitized.length ? sanitized[i + 1] : null;

    current.push({
      word: entry.word,
      sanitizedIndex: i,
      effectiveStartSec: entry.effectiveStartSec,
      effectiveEndSec: entry.effectiveEndSec,
    });

    const reachedMax = current.length >= maxWords;
    const reachedMin = current.length >= minWords;
    const hasPunctuationBreak = SENTENCE_BREAK_REGEX.test(entry.word.word.trim());
    const hasPauseBreak =
      next !== null &&
      next.effectiveStartSec - entry.effectiveEndSec > maxPauseGapSec;

    if (
      reachedMax ||
      (reachedMin && (hasPunctuationBreak || hasPauseBreak)) ||
      hasPauseBreak
    ) {
      chunks.push(current);
      current = [];
    }
  }

  if (current.length > 0) {
    chunks.push(current);
  }

  // Rebalance short trailing orphan line when previous line has room and no long pause separates them
  if (chunks.length >= 2) {
    const tail = chunks[chunks.length - 1];
    const prev = chunks[chunks.length - 2];
    const gapBetween =
      tail[0].effectiveStartSec - prev[prev.length - 1].effectiveEndSec;
    if (
      tail.length < minWords &&
      gapBetween <= maxPauseGapSec &&
      prev.length + tail.length >= minWords * 2
    ) {
      while (tail.length < minWords && prev.length > minWords) {
        const moved = prev.pop();
        if (moved) {
          tail.unshift(moved);
        }
      }
    }
  }

  return chunks.map((lineWords, idx) => ({
    lineIndex: idx,
    startSec: lineWords[0].effectiveStartSec,
    endSec: lineWords[lineWords.length - 1].effectiveEndSec,
    text: lineWords.map((item) => item.word.word).join(" "),
    words: lineWords,
  }));
}

/**
 * Resolves the active subtitle line and highlighted word index at `timeSec`.
 * - Returns `line: null` before the first line, after the last line, or during inter-line pauses.
 * - Within an active line, highlights the exact spoken word (`activeWordIndexInLine`),
 *   or `-1` during a micro-gap between two words inside the same line.
 */
export function resolveActiveSubtitleLineAtSeconds(
  lines: readonly SubtitleLine[] | null | undefined,
  timeSec: number
): ActiveSubtitleLineResolution {
  const safeTime =
    typeof timeSec === "number" && Number.isFinite(timeSec) ? timeSec : 0;

  if (!Array.isArray(lines) || lines.length === 0) {
    return {
      line: null,
      activeWord: null,
      activeWordIndexInLine: -1,
      isBeforeFirst: false,
      isAfterLast: false,
      isInGap: false,
    };
  }

  const first = lines[0];
  if (safeTime < first.startSec - SUBTITLE_EPSILON_SEC) {
    return {
      line: null,
      activeWord: null,
      activeWordIndexInLine: -1,
      isBeforeFirst: true,
      isAfterLast: false,
      isInGap: false,
    };
  }

  const last = lines[lines.length - 1];
  if (safeTime > last.endSec + SUBTITLE_EPSILON_SEC) {
    return {
      line: null,
      activeWord: null,
      activeWordIndexInLine: -1,
      isBeforeFirst: false,
      isAfterLast: true,
      isInGap: false,
    };
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const nextLine = i + 1 < lines.length ? lines[i + 1] : null;
    const isTouchingNextLine =
      nextLine !== null &&
      Math.abs(line.endSec - nextLine.startSec) <= SUBTITLE_EPSILON_SEC;

    const withinStart = safeTime >= line.startSec - SUBTITLE_EPSILON_SEC;
    const withinEnd = isTouchingNextLine
      ? safeTime < line.endSec - SUBTITLE_EPSILON_SEC
      : safeTime <= line.endSec + SUBTITLE_EPSILON_SEC;

    if (withinStart && withinEnd) {
      let activeWord: RenderWordTimestamp | null = null;
      let activeWordIndexInLine = -1;

      for (let wIdx = 0; wIdx < line.words.length; wIdx += 1) {
        const lw = line.words[wIdx];
        const nextW = wIdx + 1 < line.words.length ? line.words[wIdx + 1] : null;
        const touchingNextW =
          nextW !== null &&
          Math.abs(lw.effectiveEndSec - nextW.effectiveStartSec) <=
            SUBTITLE_EPSILON_SEC;

        const wStart = safeTime >= lw.effectiveStartSec - SUBTITLE_EPSILON_SEC;
        const wEnd = touchingNextW
          ? safeTime < lw.effectiveEndSec - SUBTITLE_EPSILON_SEC
          : safeTime <= lw.effectiveEndSec + SUBTITLE_EPSILON_SEC;

        if (wStart && wEnd) {
          activeWord = lw.word;
          activeWordIndexInLine = wIdx;
          break;
        }
      }

      return {
        line,
        activeWord,
        activeWordIndexInLine,
        isBeforeFirst: false,
        isAfterLast: false,
        isInGap: false,
      };
    }
  }

  return {
    line: null,
    activeWord: null,
    activeWordIndexInLine: -1,
    isBeforeFirst: false,
    isAfterLast: false,
    isInGap: true,
  };
}

/**
 * Convenience wrapper resolving active subtitle line directly from Remotion `(frame, fps)`.
 */
export function resolveActiveSubtitleLineAtFrame(
  lines: readonly SubtitleLine[] | null | undefined,
  frame: number,
  fps: number
): ActiveSubtitleLineResolution {
  const safeSec =
    typeof frame === "number" &&
    typeof fps === "number" &&
    Number.isFinite(frame) &&
    Number.isFinite(fps) &&
    fps > 0 &&
    frame > 0
      ? Math.round((frame / fps) * 1_000_000) / 1_000_000
      : 0;
  return resolveActiveSubtitleLineAtSeconds(lines, safeSec);
}
