import type { AiValidationResult } from "@/lib/ai/types";
import type {
  ChannelDna,
  DialogueSpeaker,
  DialogueTurn,
  EvelynInput,
  EvelynOutput,
  HookLabel,
  NolanIdeaItem,
  NolanInput,
  NolanOutput,
  RohanCameraEasing,
  RohanCameraPlan,
  RohanCameraPreset,
  RohanCameraShotType,
  RohanCameraSubBeat,
  RohanCameraTarget,
  RohanCameraTransition,
  RohanCharacterFraming,
  RohanInput,
  RohanOutput,
  RohanSceneItem,
  RohanVisibleActorId,
  SerializedPlatformCaption,
  TifaHookOption,
  TifaInput,
  TifaOutput,
} from "@/lib/ai/contracts/types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readNonEmptyString(
  value: unknown,
  maxLength = 4000
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return null;
  return trimmed;
}

function readNullableString(
  value: unknown,
  maxLength = 1000
): { ok: true; value: string | null } | { ok: false } {
  if (value === null || value === undefined) {
    return { ok: true, value: null };
  }
  if (typeof value !== "string") return { ok: false };
  const trimmed = value.trim();
  if (trimmed.length > maxLength) return { ok: false };
  return { ok: true, value: trimmed.length > 0 ? trimmed : null };
}

function readScore0To100(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  if (rounded < 0 || rounded > 100) return null;
  return rounded;
}

const TIME_RANGE_REGEX = /^(\d{2}):([0-5]\d)-(\d{2}):([0-5]\d)$/;
const TIME_RANGE_TOLERANCE_SEC = 0.5;
const DEFAULT_TIFA_MIN_DURATION_SEC = 45;
const DEFAULT_TIFA_MAX_DURATION_SEC = 60;
const ABSOLUTE_MIN_DURATION_SEC = 15;
const ABSOLUTE_MAX_DURATION_SEC = 180;

export interface ValidateNolanOptions {
  existingIdeaTitles?: readonly string[];
  hasProvidedSource?: boolean;
}

export interface ValidateTifaOptions {
  targetDurationSec?: {
    min: number;
    max: number;
  };
  channelSlug?: string;
}

export interface ValidateRohanOptions {
  allowedCharacters?: readonly string[];
  channelSlug?: string;
}

const ALLOWED_ROHAN_CAMERA_PRESETS = new Set<string>([
  "static",
  "wide_shot",
  "medium_shot",
  "close_up",
  "slow_zoom_in",
  "slow_zoom_out",
  "pan_left",
  "pan_right",
  "snap_zoom_in",
  "reaction_shake",
  "off_center_left",
  "off_center_right",
]);

const ALLOWED_ROHAN_CAMERA_SHOT_TYPES = new Set<string>([
  "wide",
  "medium",
  "close_up",
  "reaction",
]);

const ALLOWED_ROHAN_CAMERA_TARGETS = new Set<string>([
  "character_center",
  "character_face",
  "environment_wide",
  "left_third",
  "right_third",
]);

const ALLOWED_ROHAN_CAMERA_EASINGS = new Set<string>([
  "linear",
  "ease_out_cubic",
  "ease_in_out_sine",
  "snap_out",
]);

const ALLOWED_ROHAN_CHARACTER_FRAMINGS = new Set<string>([
  "center",
  "left",
  "right",
]);

const ALLOWED_ROHAN_CAMERA_TRANSITIONS = new Set<string>([
  "hard_cut",
  "punch_cut",
]);

const MAX_ROHAN_CAMERA_MOVEMENT_DURATION_SEC = 10;
const MAX_ROHAN_CAMERA_SUB_BEATS = 2;

function round4(value: number): number {
  const rounded = Math.round(value * 10_000) / 10_000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function readOptionalFiniteNumber(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }
  return value;
}

/**
 * Soft-sanitizes an optional Distriklol `cameraPlan` aligned with
 * `video/src/distriklol/camera/types.ts` and `worker/src/ekko/contracts.py`.
 *
 * Never rejects a valid 7-field storyboard scene: invalid fields/enums/numbers
 * are stripped per-field and empty/malformed roots yield `undefined`.
 */
export function sanitizeRohanCameraPlan(raw: unknown): RohanCameraPlan | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }

  const sanitized: RohanCameraPlan = {};

  if (typeof raw.preset === "string" && ALLOWED_ROHAN_CAMERA_PRESETS.has(raw.preset)) {
    sanitized.preset = raw.preset as RohanCameraPreset;
  }
  if (
    typeof raw.shotType === "string" &&
    ALLOWED_ROHAN_CAMERA_SHOT_TYPES.has(raw.shotType)
  ) {
    sanitized.shotType = raw.shotType as RohanCameraShotType;
  }
  if (typeof raw.target === "string" && ALLOWED_ROHAN_CAMERA_TARGETS.has(raw.target)) {
    sanitized.target = raw.target as RohanCameraTarget;
  }
  if (typeof raw.easing === "string" && ALLOWED_ROHAN_CAMERA_EASINGS.has(raw.easing)) {
    sanitized.easing = raw.easing as RohanCameraEasing;
  }
  if (
    typeof raw.characterFraming === "string" &&
    ALLOWED_ROHAN_CHARACTER_FRAMINGS.has(raw.characterFraming)
  ) {
    sanitized.characterFraming = raw.characterFraming as RohanCharacterFraming;
  }
  if (
    typeof raw.transition === "string" &&
    ALLOWED_ROHAN_CAMERA_TRANSITIONS.has(raw.transition)
  ) {
    sanitized.transition = raw.transition as RohanCameraTransition;
  }

  const moveDur = readOptionalFiniteNumber(raw.movementDurationSec);
  if (
    moveDur !== null &&
    moveDur > 0 &&
    moveDur <= MAX_ROHAN_CAMERA_MOVEMENT_DURATION_SEC
  ) {
    sanitized.movementDurationSec = round4(moveDur);
  }

  const holdRatio = readOptionalFiniteNumber(raw.holdRatio);
  if (holdRatio !== null) {
    sanitized.holdRatio = round4(Math.min(1, Math.max(0, holdRatio)));
  }

  if (Array.isArray(raw.subBeats)) {
    const validBeats: RohanCameraSubBeat[] = [];
    for (const item of raw.subBeats) {
      if (validBeats.length >= MAX_ROHAN_CAMERA_SUB_BEATS) {
        break;
      }
      if (!isRecord(item)) {
        continue;
      }
      if (
        typeof item.preset !== "string" ||
        !ALLOWED_ROHAN_CAMERA_PRESETS.has(item.preset)
      ) {
        continue;
      }
      const atProgress = readOptionalFiniteNumber(item.atProgress);
      if (atProgress === null) {
        continue;
      }
      const beat: RohanCameraSubBeat = {
        atProgress: round4(Math.min(1, Math.max(0, atProgress))),
        preset: item.preset as RohanCameraPreset,
      };
      const dur = readOptionalFiniteNumber(item.durationSec);
      if (dur !== null && dur > 0 && dur <= MAX_ROHAN_CAMERA_MOVEMENT_DURATION_SEC) {
        beat.durationSec = round4(dur);
      }
      validBeats.push(beat);
    }
    if (validBeats.length > 0) {
      sanitized.subBeats = validBeats;
    }
  }

  return Object.keys(sanitized).length > 0 ? sanitized : undefined;
}

function normalizeIdeaTitle(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, " ");
}

function normalizeCharacterName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

function parseTimeRangeDurationSec(timeRange: string): number | null {
  const match = TIME_RANGE_REGEX.exec(timeRange);
  if (!match) return null;
  const startSec = Number(match[1]) * 60 + Number(match[2]);
  const endSec = Number(match[3]) * 60 + Number(match[4]);
  if (endSec <= startSec) return null;
  return endSec - startSec;
}

function validateTargetDurationBounds(bounds: {
  min: number;
  max: number;
}): { valid: true; min: number; max: number } | { valid: false; reason: string } {
  const { min, max } = bounds;
  if (
    typeof min !== "number" ||
    typeof max !== "number" ||
    !Number.isFinite(min) ||
    !Number.isFinite(max)
  ) {
    return { valid: false, reason: "targetDurationSec harus berupa angka valid." };
  }
  const roundedMin = Math.round(min);
  const roundedMax = Math.round(max);
  if (
    roundedMin < ABSOLUTE_MIN_DURATION_SEC ||
    roundedMax > ABSOLUTE_MAX_DURATION_SEC ||
    roundedMin > roundedMax
  ) {
    return {
      valid: false,
      reason: `targetDurationSec harus berada dalam rentang ${ABSOLUTE_MIN_DURATION_SEC}–${ABSOLUTE_MAX_DURATION_SEC} detik dengan min <= max.`,
    };
  }
  return { valid: true, min: roundedMin, max: roundedMax };
}

function readHashtagsArray(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 15) {
    return null;
  }
  const tags: string[] = [];
  for (const item of value) {
    const raw = readNonEmptyString(item, 60);
    if (!raw) return null;
    const normalized = raw.startsWith("#") ? raw : `#${raw}`;
    if (/\s/.test(normalized)) return null;
    tags.push(normalized);
  }
  return tags;
}

// ============================================================================
// Input Validators
// ============================================================================

export function validateChannelDna(
  dna: ChannelDna
): { valid: true } | { valid: false; reason: string } {
  if (!dna || typeof dna !== "object") {
    return { valid: false, reason: "Channel DNA wajib tersedia." };
  }
  if (!readNonEmptyString(dna.slug, 64)) {
    return { valid: false, reason: "Slug channel wajib diisi." };
  }
  if (!readNonEmptyString(dna.name, 120)) {
    return { valid: false, reason: "Nama channel wajib diisi." };
  }
  if (
    dna.styleType !== "hybrid_25d" &&
    dna.styleType !== "documentary_collage"
  ) {
    return { valid: false, reason: "styleType channel tidak valid." };
  }
  if (!readNonEmptyString(dna.tonePrompt, 4000)) {
    return { valid: false, reason: "tonePrompt channel wajib diisi." };
  }
  if (!readNonEmptyString(dna.voiceId, 120)) {
    return { valid: false, reason: "voiceId channel wajib diisi." };
  }
  return { valid: true };
}

export function validateNolanInput(
  input: NolanInput
): { valid: true } | { valid: false; reason: string } {
  const dnaCheck = validateChannelDna(input.channelDna);
  if (!dnaCheck.valid) return dnaCheck;
  if (!Array.isArray(input.existingIdeaHistory)) {
    return { valid: false, reason: "existingIdeaHistory harus berupa array." };
  }
  if (
    input.desiredCount !== undefined &&
    input.desiredCount !== 3 &&
    input.desiredCount !== 4 &&
    input.desiredCount !== 5
  ) {
    return { valid: false, reason: "desiredCount Nolan harus 3, 4, atau 5." };
  }
  return { valid: true };
}

export function validateTifaInput(
  input: TifaInput
): { valid: true } | { valid: false; reason: string } {
  const dnaCheck = validateChannelDna(input.channelDna);
  if (!dnaCheck.valid) return dnaCheck;
  if (!readNonEmptyString(input.selectedIdea?.title, 300)) {
    return { valid: false, reason: "Judul ide terpilih wajib diisi." };
  }
  if (!readNonEmptyString(input.selectedIdea?.summary, 2000)) {
    return { valid: false, reason: "Ringkasan ide terpilih wajib diisi." };
  }
  if (input.targetDurationSec !== undefined) {
    const durCheck = validateTargetDurationBounds(input.targetDurationSec);
    if (!durCheck.valid) return durCheck;
  }
  return { valid: true };
}

export function validateRohanInput(
  input: RohanInput
): { valid: true } | { valid: false; reason: string } {
  const dnaCheck = validateChannelDna(input.channelDna);
  if (!dnaCheck.valid) return dnaCheck;
  if (!readNonEmptyString(input.finalScript, 12000)) {
    return { valid: false, reason: "Naskah final untuk Rohan wajib diisi." };
  }
  if (
    !Array.isArray(input.availableAssets?.characters) ||
    input.availableAssets.characters.length === 0
  ) {
    return {
      valid: false,
      reason: "Daftar karakter yang tersedia untuk Rohan wajib diisi.",
    };
  }
  return { valid: true };
}

export function validateEvelynInput(
  input: EvelynInput
): { valid: true } | { valid: false; reason: string } {
  const dnaCheck = validateChannelDna(input.channelDna);
  if (!dnaCheck.valid) return dnaCheck;
  if (!readNonEmptyString(input.finalScript, 12000)) {
    return { valid: false, reason: "Naskah final untuk Evelyn wajib diisi." };
  }
  if (!readNonEmptyString(input.episodeInfo?.episodeCode, 64)) {
    return { valid: false, reason: "episodeCode wajib diisi." };
  }
  if (!readNonEmptyString(input.episodeInfo?.episodeTitle, 300)) {
    return { valid: false, reason: "episodeTitle wajib diisi." };
  }
  return { valid: true };
}

// ============================================================================
// Output Validators (Compatible with `AiOutputValidator<T>` in router.ts)
// ============================================================================

/**
 * Validates Nolan output (3–5 ideas + anti-duplicate metadata + cross-check
 * against `existingIdeaTitles` matching Migration 001 unique index semantics).
 *
 * When `options.hasProvidedSource === false`, rejects any non-null `sourceReference`
 * so the model cannot fabricate unprovided sources or URLs.
 */
export function validateNolanOutput(
  parsed: unknown,
  existingIdeaTitlesOrOptions?: readonly string[] | ValidateNolanOptions
): AiValidationResult<NolanOutput> {
  const existingIdeaTitles: readonly string[] = Array.isArray(
    existingIdeaTitlesOrOptions
  )
    ? existingIdeaTitlesOrOptions
    : ((existingIdeaTitlesOrOptions as ValidateNolanOptions | undefined)
        ?.existingIdeaTitles ?? []);

  const hasProvidedSource: boolean | undefined = Array.isArray(
    existingIdeaTitlesOrOptions
  )
    ? undefined
    : (existingIdeaTitlesOrOptions as ValidateNolanOptions | undefined)
        ?.hasProvidedSource;

  if (!isRecord(parsed) || !Array.isArray(parsed.ideas)) {
    return { valid: false, reason: "Output Nolan harus berisi array `ideas`." };
  }

  if (parsed.ideas.length < 3 || parsed.ideas.length > 5) {
    return {
      valid: false,
      reason: "Output Nolan harus memuat antara 3 hingga 5 ide.",
    };
  }

  const existingNormalized = new Map<string, string>();
  for (const title of existingIdeaTitles) {
    const clean = title.trim();
    if (clean) {
      existingNormalized.set(normalizeIdeaTitle(clean), clean);
    }
  }

  const seenBatchTitles = new Set<string>();
  const ideas: NolanIdeaItem[] = [];

  for (const rawItem of parsed.ideas) {
    if (!isRecord(rawItem)) {
      return { valid: false, reason: "Setiap ide Nolan harus berupa objek." };
    }

    const title = readNonEmptyString(rawItem.title, 200);
    const summary = readNonEmptyString(rawItem.summary, 1000);
    const relevanceReason = readNonEmptyString(rawItem.relevanceReason, 600);
    const sourceRef = readNullableString(rawItem.sourceReference, 500);

    if (!title || !summary || !relevanceReason || !sourceRef.ok) {
      return {
        valid: false,
        reason: "Field ide Nolan (title, summary, relevanceReason, sourceReference) tidak valid.",
      };
    }

    if (hasProvidedSource === false && sourceRef.value !== null) {
      return {
        valid: false,
        reason:
          "Field `sourceReference` harus null karena tidak ada sumber referensi yang diberikan.",
      };
    }

    const normalized = normalizeIdeaTitle(title);
    if (seenBatchTitles.has(normalized)) {
      return {
        valid: false,
        reason: "Ditemukan judul ide duplikat di dalam batch output Nolan.",
      };
    }
    seenBatchTitles.add(normalized);

    if (!isRecord(rawItem.duplicateCheck)) {
      return {
        valid: false,
        reason: "Setiap ide Nolan wajib menyertakan objek `duplicateCheck`.",
      };
    }

    const dc = rawItem.duplicateCheck;
    if (typeof dc.isPotentialDuplicate !== "boolean") {
      return {
        valid: false,
        reason: "`duplicateCheck.isPotentialDuplicate` harus boolean.",
      };
    }

    const matchedFromModel = readNullableString(dc.matchedExistingTitle, 200);
    const dupReasonFromModel = readNullableString(dc.duplicateReason, 400);
    if (!matchedFromModel.ok || !dupReasonFromModel.ok) {
      return {
        valid: false,
        reason: "Field `duplicateCheck` tidak valid.",
      };
    }

    const exactDbMatch = existingNormalized.get(normalized) ?? null;
    const isPotentialDuplicate =
      dc.isPotentialDuplicate || exactDbMatch !== null;
    const matchedExistingTitle = exactDbMatch ?? matchedFromModel.value;
    const duplicateReason =
      exactDbMatch !== null
        ? dupReasonFromModel.value ??
          "Judul sama persis dengan riwayat ide pada ideas_ledger."
        : dupReasonFromModel.value;

    ideas.push({
      title,
      summary,
      sourceReference: sourceRef.value,
      relevanceReason,
      duplicateCheck: {
        normalizedTitle: normalized,
        isPotentialDuplicate,
        matchedExistingTitle,
        duplicateReason,
      },
    });
  }

  return { valid: true, value: { ideas } };
}

const TIFA_DIALOGUE_SPEAKER_ALLOWLIST: Readonly<Record<string, DialogueSpeaker>> = {
  kiko: "kiko",
  "pak kumis": "pak_kumis",
  pakkumis: "pak_kumis",
  bara: "bara",
  narrator: "narrator",
  narator: "narrator",
};

const MAX_TIFA_DIALOGUE_TURNS = 80;

/**
 * Deterministically normalizes a Tifa Distriklol dialogue speaker label.
 * Accepts ONLY canonical actors (`kiko`, `pak_kumis`, `bara`) and `narrator`.
 * Returns `null` for unknown, empty, compound, or non-string inputs (never falls back to Kiko).
 */
export function normalizeDialogueSpeaker(raw: unknown): DialogueSpeaker | null {
  if (typeof raw !== "string") {
    return null;
  }
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");
  if (!normalized) {
    return null;
  }
  return TIFA_DIALOGUE_SPEAKER_ALLOWLIST[normalized] ?? null;
}

const LEADING_TIMECODE_REGEX =
  /^[ \t]*\[[ \t]*\d{1,2}:\d{2}(?::\d{2})?(?:[ \t]*[-–—][ \t]*\d{1,2}:\d{2}(?::\d{2})?)?[ \t]*\][ \t]*/;
const LEADING_EDITORIAL_CUE_REGEX =
  /^[ \t]*(?:hard[ \t-]?cut|jump[ \t-]?cut|smash[ \t-]?cut|punch[ \t-]?cut)[ \t]*[!:.–—-]*[ \t]*/i;
const LEADING_SPEAKER_PREFIX_REGEX = /^([A-Za-z][A-Za-z0-9 _-]{0,30})\s*:\s*/;

interface ScriptToken {
  word: string;
  explicitSpeaker: DialogueSpeaker | null;
}

function tokenizeNormalizedWords(text: string): string[] {
  const cleaned = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned ? cleaned.split(" ") : [];
}

/**
 * Parses `fullScript` line-by-line into ordered spoken word tokens:
 * - Strips explicit leading bracket timecodes (`[00:00-00:03]`) and explicit leading cut cues (`Hard-cut!`).
 * - Detects explicit canonical speaker prefixes (`Kiko:`, `Pak Kumis:`, `Bara:`, `Narator:`/`Narrator:`)
 *   and attaches `explicitSpeaker` metadata to every token on that line without deleting dialogue words.
 */
function parseScriptTokens(fullScript: string): ScriptToken[] {
  const lines = fullScript.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const tokens: ScriptToken[] = [];

  for (const rawLine of lines) {
    let line = rawLine.trim();
    if (!line) {
      continue;
    }

    // Strip leading timecode(s) and explicit editorial cut cue(s) at start of line only
    let changed = true;
    while (changed) {
      changed = false;
      const withoutTime = line.replace(LEADING_TIMECODE_REGEX, "");
      if (withoutTime !== line) {
        line = withoutTime.trimStart();
        changed = true;
      }
      const withoutCue = line.replace(LEADING_EDITORIAL_CUE_REGEX, "");
      if (withoutCue !== line) {
        line = withoutCue.trimStart();
        changed = true;
      }
    }

    if (!line) {
      continue;
    }

    let explicitSpeaker: DialogueSpeaker | null = null;
    const prefixMatch = LEADING_SPEAKER_PREFIX_REGEX.exec(line);
    if (prefixMatch) {
      const parsedSpeaker = normalizeDialogueSpeaker(prefixMatch[1]);
      if (parsedSpeaker !== null) {
        explicitSpeaker = parsedSpeaker;
        line = line.slice(prefixMatch[0].length).trimStart();
      }
    }

    const lineWords = tokenizeNormalizedWords(line);
    for (const word of lineWords) {
      tokens.push({ word, explicitSpeaker });
    }
  }

  return tokens;
}

/**
 * Strictly validates one-to-one sequential alignment between `dialogueTurns` and `fullScript`:
 * - Rejects empty/cue-only scripts.
 * - Each script token can be consumed at most once (blocks duplicate turns).
 * - Each turn must match sequentially from the current cursor (blocks reordering & fabricated turns):
 *   short turns (<=3 words) require 100% match; longer turns require >=90% match.
 * - Gaps between/before/after turns cannot skip entire dialogue lines (<=1 token local skip tolerance,
 *   and >=95% global script coverage + >=95% global turn token match).
 * - Explicit speaker prefixes in `fullScript` (`Pak Kumis:`, `Kiko:`, `Bara:`, `Narator:`)
 *   MUST match `turn.speaker` on every consumed token.
 */
function areDialogueTurnsConsistentWithFullScript(
  turns: readonly DialogueTurn[],
  fullScript: string
): boolean {
  const scriptTokens = parseScriptTokens(fullScript);
  if (scriptTokens.length === 0) {
    return false;
  }

  let cursor = 0;
  let totalTurnTokens = 0;
  let totalMatchedTokens = 0;

  for (const turn of turns) {
    const turnTokens = tokenizeNormalizedWords(turn.text);
    if (turnTokens.length === 0) {
      return false;
    }
    totalTurnTokens += turnTokens.length;

    const prevCursor = cursor;
    let turnMatched = 0;
    let firstMatchIdx = -1;

    for (const token of turnTokens) {
      // Allow bounded local lookahead (<= 2 tokens) so minor word/punctuation splits stay tolerant
      // without ever jumping across an omitted dialogue turn.
      const maxSearchIdx = Math.min(scriptTokens.length - 1, cursor + 2);
      let foundIdx = -1;
      for (let i = cursor; i <= maxSearchIdx; i += 1) {
        if (scriptTokens[i].word === token) {
          foundIdx = i;
          break;
        }
      }

      if (foundIdx !== -1) {
        const matchedScriptToken = scriptTokens[foundIdx];
        if (
          matchedScriptToken.explicitSpeaker !== null &&
          matchedScriptToken.explicitSpeaker !== turn.speaker
        ) {
          return false;
        }
        if (firstMatchIdx === -1) {
          firstMatchIdx = foundIdx;
        }
        turnMatched += 1;
        cursor = foundIdx + 1;
      }
    }

    // Per-turn match completeness (blocks fabricated turns & duplicate turns)
    const minTurnMatchRatio = turnTokens.length <= 3 ? 1.0 : 0.9;
    if (turnMatched / turnTokens.length < minTurnMatchRatio) {
      return false;
    }

    // Reject skipped script dialogue before this turn (allow at most 1 stray token)
    if (firstMatchIdx === -1 || firstMatchIdx - prevCursor > 1) {
      return false;
    }

    totalMatchedTokens += turnMatched;
  }

  // Reject unconsumed trailing script dialogue (allow at most 1 stray token)
  const trailingUnconsumed = scriptTokens.length - cursor;
  if (trailingUnconsumed > 1) {
    return false;
  }

  const orderedMatchRatio = totalMatchedTokens / totalTurnTokens;
  const scriptCoverageRatio = totalMatchedTokens / scriptTokens.length;
  return orderedMatchRatio >= 0.95 && scriptCoverageRatio >= 0.95;
}

/**
 * Validates Tifa output: exactly 3 hooks (A, B, C) with scores 0–100,
 * single winner matching `selectedHookLabel`, target duration (default 45–60s
 * per PRD, or explicit `options.targetDurationSec`), and full script.
 */
export function validateTifaOutput(
  parsed: unknown,
  options?: ValidateTifaOptions
): AiValidationResult<TifaOutput> {
  const durationBounds = options?.targetDurationSec
    ? validateTargetDurationBounds(options.targetDurationSec)
    : {
        valid: true as const,
        min: DEFAULT_TIFA_MIN_DURATION_SEC,
        max: DEFAULT_TIFA_MAX_DURATION_SEC,
      };
  if (!durationBounds.valid) {
    return { valid: false, reason: durationBounds.reason };
  }

  if (!isRecord(parsed) || !Array.isArray(parsed.hooks)) {
    return { valid: false, reason: "Output Tifa harus berisi array `hooks`." };
  }

  if (parsed.hooks.length !== 3) {
    return { valid: false, reason: "Tifa wajib menghasilkan tepat 3 hook (A, B, C)." };
  }

  const hooksByLabel = new Map<HookLabel, TifaHookOption>();
  for (const rawHook of parsed.hooks) {
    if (!isRecord(rawHook)) {
      return { valid: false, reason: "Setiap item hook Tifa harus berupa objek." };
    }
    const label = rawHook.label;
    if (label !== "A" && label !== "B" && label !== "C") {
      return { valid: false, reason: "Label hook Tifa harus 'A', 'B', atau 'C'." };
    }
    if (hooksByLabel.has(label)) {
      return { valid: false, reason: "Label hook A/B/C tidak boleh duplikat." };
    }

    const text = readNonEmptyString(rawHook.text, 500);
    const score = readScore0To100(rawHook.score);
    const rationale = readNonEmptyString(rawHook.rationale, 500);
    if (!text || score === null || !rationale || typeof rawHook.isWinner !== "boolean") {
      return { valid: false, reason: "Field hook Tifa tidak lengkap atau tidak valid." };
    }

    hooksByLabel.set(label, {
      label,
      text,
      score,
      rationale,
      isWinner: rawHook.isWinner,
    });
  }

  const hookA = hooksByLabel.get("A");
  const hookB = hooksByLabel.get("B");
  const hookC = hooksByLabel.get("C");
  if (!hookA || !hookB || !hookC) {
    return { valid: false, reason: "Tifa harus menyertakan ketiga label A, B, dan C." };
  }

  const orderedHooks: [TifaHookOption, TifaHookOption, TifaHookOption] = [
    hookA,
    hookB,
    hookC,
  ];
  const winners = orderedHooks.filter((h) => h.isWinner);
  if (winners.length !== 1) {
    return { valid: false, reason: "Harus ada tepat 1 hook pemenang (`isWinner: true`)." };
  }

  const selectedHookLabel = parsed.selectedHookLabel;
  if (
    selectedHookLabel !== "A" &&
    selectedHookLabel !== "B" &&
    selectedHookLabel !== "C"
  ) {
    return { valid: false, reason: "`selectedHookLabel` harus 'A', 'B', atau 'C'." };
  }
  if (winners[0].label !== selectedHookLabel) {
    return {
      valid: false,
      reason: "`selectedHookLabel` harus cocok dengan hook yang memiliki `isWinner: true`.",
    };
  }

  const hypeScore = readScore0To100(parsed.hypeScore);
  const estDuration =
    typeof parsed.estimatedDurationSec === "number" &&
    Number.isFinite(parsed.estimatedDurationSec)
      ? Math.round(parsed.estimatedDurationSec)
      : null;
  const fullScript = readNonEmptyString(parsed.fullScript, 12000);

  if (hypeScore === null) {
    return { valid: false, reason: "`hypeScore` harus angka 0–100." };
  }
  if (
    estDuration === null ||
    estDuration < durationBounds.min ||
    estDuration > durationBounds.max
  ) {
    return {
      valid: false,
      reason: `\`estimatedDurationSec\` harus berada pada rentang ${durationBounds.min}–${durationBounds.max} detik.`,
    };
  }
  if (!fullScript) {
    return { valid: false, reason: "`fullScript` wajib diisi." };
  }

  const normalizedChannelSlug =
    typeof options?.channelSlug === "string"
      ? options.channelSlug.trim().toLowerCase()
      : null;
  const allowDialogueTurns =
    normalizedChannelSlug === null || normalizedChannelSlug === "distriklol";

  let dialogueTurns: DialogueTurn[] | undefined;
  if (allowDialogueTurns && parsed.dialogueTurns !== undefined) {
    if (
      !Array.isArray(parsed.dialogueTurns) ||
      parsed.dialogueTurns.length === 0 ||
      parsed.dialogueTurns.length > MAX_TIFA_DIALOGUE_TURNS
    ) {
      return {
        valid: false,
        reason: `\`dialogueTurns\` harus berupa array non-kosong (maks ${MAX_TIFA_DIALOGUE_TURNS} item).`,
      };
    }

    const validatedTurns: DialogueTurn[] = [];
    for (let idx = 0; idx < parsed.dialogueTurns.length; idx += 1) {
      const rawTurn = parsed.dialogueTurns[idx];
      if (!isRecord(rawTurn)) {
        return {
          valid: false,
          reason: `\`dialogueTurns[${idx}]\` harus berupa objek { speaker, text }.`,
        };
      }
      const speaker = normalizeDialogueSpeaker(rawTurn.speaker);
      if (!speaker) {
        return {
          valid: false,
          reason: `Speaker '${String(rawTurn.speaker)}' pada \`dialogueTurns[${idx}]\` tidak dikenal atau kosong.`,
        };
      }
      const text = readNonEmptyString(rawTurn.text, 1000);
      if (!text) {
        return {
          valid: false,
          reason: `\`dialogueTurns[${idx}].text\` wajib berupa string non-kosong.`,
        };
      }
      validatedTurns.push({ speaker, text });
    }

    if (!areDialogueTurnsConsistentWithFullScript(validatedTurns, fullScript)) {
      return {
        valid: false,
        reason:
          "`dialogueTurns` tidak konsisten dengan isi atau urutan `fullScript`.",
      };
    }

    dialogueTurns = validatedTurns;
  }

  return {
    valid: true,
    value: {
      hooks: orderedHooks,
      selectedHookLabel,
      hookScore: winners[0].score,
      hypeScore,
      estimatedDurationSec: estDuration,
      fullScript,
      ...(dialogueTurns !== undefined ? { dialogueTurns } : {}),
    },
  };
}

const DISTRIKLOL_VISIBLE_ACTOR_ALIAS_MAP: Readonly<Record<string, RohanVisibleActorId>> = {
  kiko: "kiko",
  "pak kumis": "pak_kumis",
  pakkumis: "pak_kumis",
  bara: "bara",
};

const DISTRIKLOL_ACTOR_MANIFEST_KEY: Readonly<Record<RohanVisibleActorId, string>> = {
  kiko: "kiko",
  pak_kumis: "pak kumis",
  bara: "bara",
};

/**
 * Deterministically normalizes a Distriklol visual cast actor label using a strict allowlist.
 * Returns `null` for unknown, narrator, compound, or non-string values (never guesses).
 */
export function normalizeDistriklolVisibleActorId(
  raw: unknown
): RohanVisibleActorId | null {
  if (typeof raw !== "string") {
    return null;
  }
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");
  if (!normalized) {
    return null;
  }
  return DISTRIKLOL_VISIBLE_ACTOR_ALIAS_MAP[normalized] ?? null;
}

/**
 * Validates Rohan storyboard output: structured scenes with 1–3s hard-cut cadence,
 * strict `MM:SS-MM:SS` `timeRange` consistent with `durationSec` (±0.5s rounding
 * tolerance to accommodate fractional half-second durations against integer `MM:SS`),
 * optional `allowedCharacters` enforcement, and all required visual attributes.
 */
export function validateRohanOutput(
  parsed: unknown,
  options?: ValidateRohanOptions
): AiValidationResult<RohanOutput> {
  if (!isRecord(parsed) || !Array.isArray(parsed.scenes)) {
    return { valid: false, reason: "Output Rohan harus berisi array `scenes`." };
  }

  if (parsed.scenes.length < 3 || parsed.scenes.length > 60) {
    return {
      valid: false,
      reason: "Storyboard Rohan harus memiliki antara 3 hingga 60 scene.",
    };
  }

  let allowedCharacterSet: Set<string> | null = null;
  if (options?.allowedCharacters !== undefined) {
    allowedCharacterSet = new Set<string>();
    for (const name of options.allowedCharacters) {
      if (typeof name === "string") {
        const norm = normalizeCharacterName(name);
        if (norm) allowedCharacterSet.add(norm);
      }
    }
    if (allowedCharacterSet.size === 0) {
      return {
        valid: false,
        reason:
          "Daftar `allowedCharacters` kosong sehingga tidak ada karakter yang dapat divalidasi.",
      };
    }
  }

  const normalizedChannelSlug =
    typeof options?.channelSlug === "string"
      ? options.channelSlug.trim().toLowerCase()
      : null;
  const allowCameraPlan =
    normalizedChannelSlug === null || normalizedChannelSlug === "distriklol";

  const scenes: RohanSceneItem[] = [];
  for (const rawScene of parsed.scenes) {
    if (!isRecord(rawScene)) {
      return { valid: false, reason: "Setiap scene Rohan harus berupa objek." };
    }

    const timeRange = readNonEmptyString(rawScene.timeRange, 32);
    const durationSec =
      typeof rawScene.durationSec === "number" &&
      Number.isFinite(rawScene.durationSec)
        ? Number(rawScene.durationSec.toFixed(1))
        : null;
    const location = readNonEmptyString(rawScene.location, 200);
    const character = readNonEmptyString(rawScene.character, 120);
    const expressionOrPose = readNonEmptyString(rawScene.expressionOrPose, 200);
    const camera = readNonEmptyString(rawScene.camera, 120);
    const highlightText = readNonEmptyString(rawScene.highlightText, 120);

    if (
      !timeRange ||
      durationSec === null ||
      durationSec < 1 ||
      durationSec > 3 ||
      !location ||
      !character ||
      !expressionOrPose ||
      !camera ||
      !highlightText
    ) {
      return {
        valid: false,
        reason:
          "Field scene Rohan tidak valid (durasi wajib 1–3 detik dan seluruh atribut visual terisi).",
      };
    }

    const rangeDurationSec = parseTimeRangeDurationSec(timeRange);
    if (rangeDurationSec === null) {
      return {
        valid: false,
        reason:
          "Format `timeRange` Rohan wajib `MM:SS-MM:SS` dengan waktu akhir lebih besar dari waktu awal.",
      };
    }

    if (Math.abs(rangeDurationSec - durationSec) > TIME_RANGE_TOLERANCE_SEC) {
      return {
        valid: false,
        reason:
          "Selisih `timeRange` Rohan tidak konsisten dengan `durationSec`.",
      };
    }

    if (
      allowedCharacterSet !== null &&
      !allowedCharacterSet.has(normalizeCharacterName(character))
    ) {
      return {
        valid: false,
        reason: `Karakter '${character}' tidak terdaftar pada daftar aset yang tersedia.`,
      };
    }

    const cameraPlan = allowCameraPlan
      ? sanitizeRohanCameraPlan(rawScene.cameraPlan)
      : undefined;

    let visibleActors: RohanVisibleActorId[] | undefined;
    if (allowCameraPlan && rawScene.visibleActors !== undefined) {
      if (!Array.isArray(rawScene.visibleActors)) {
        return {
          valid: false,
          reason: "`visibleActors` Rohan harus berupa array ID karakter kanonik.",
        };
      }
      const deduped: RohanVisibleActorId[] = [];
      const seen = new Set<RohanVisibleActorId>();
      for (const rawActor of rawScene.visibleActors) {
        const canonical = normalizeDistriklolVisibleActorId(rawActor);
        if (!canonical) {
          return {
            valid: false,
            reason: `Karakter '${String(rawActor)}' pada \`visibleActors\` tidak dikenal atau tidak didukung.`,
          };
        }
        if (
          allowedCharacterSet !== null &&
          !allowedCharacterSet.has(DISTRIKLOL_ACTOR_MANIFEST_KEY[canonical])
        ) {
          return {
            valid: false,
            reason: `Karakter '${canonical}' pada \`visibleActors\` tidak terdaftar pada manifest channel.`,
          };
        }
        if (!seen.has(canonical)) {
          seen.add(canonical);
          deduped.push(canonical);
        }
      }
      visibleActors = deduped;
    }

    scenes.push({
      timeRange,
      durationSec,
      location,
      character,
      expressionOrPose,
      camera,
      highlightText,
      ...(cameraPlan !== undefined ? { cameraPlan } : {}),
      ...(visibleActors !== undefined ? { visibleActors } : {}),
    });
  }

  return { valid: true, value: { scenes } };
}

/**
 * Validates Evelyn 4-platform output (YouTube Shorts SEO title + caption,
 * TikTok caption, Instagram Reels caption, Facebook Reels caption).
 */
export function validateEvelynOutput(
  parsed: unknown
): AiValidationResult<EvelynOutput> {
  if (!isRecord(parsed)) {
    return { valid: false, reason: "Output Evelyn harus berupa objek." };
  }

  const yt = parsed.youtubeShorts;
  const tt = parsed.tiktok;
  const ig = parsed.instagramReels;
  const fb = parsed.facebookReels;

  if (!isRecord(yt) || !isRecord(tt) || !isRecord(ig) || !isRecord(fb)) {
    return {
      valid: false,
      reason:
        "Output Evelyn wajib memuat objek `youtubeShorts`, `tiktok`, `instagramReels`, dan `facebookReels`.",
    };
  }

  const ytTitle = readNonEmptyString(yt.seoTitle, 100);
  const ytCaption = readNonEmptyString(yt.caption, 2000);
  const ytTags = readHashtagsArray(yt.hashtags);

  const ttCaption = readNonEmptyString(tt.caption, 2000);
  const ttTags = readHashtagsArray(tt.hashtags);

  const igCaption = readNonEmptyString(ig.caption, 2200);
  const igTags = readHashtagsArray(ig.hashtags);

  const fbCaption = readNonEmptyString(fb.caption, 2000);
  const fbTags = readHashtagsArray(fb.hashtags);

  if (
    !ytTitle ||
    !ytCaption ||
    !ytTags ||
    !ttCaption ||
    !ttTags ||
    !igCaption ||
    !igTags ||
    !fbCaption ||
    !fbTags
  ) {
    return {
      valid: false,
      reason:
        "Seluruh 4 platform Evelyn wajib memiliki caption, hashtags valid, dan `seoTitle` untuk YouTube Shorts.",
    };
  }

  return {
    valid: true,
    value: {
      youtubeShorts: {
        seoTitle: ytTitle,
        caption: ytCaption,
        hashtags: ytTags,
      },
      tiktok: {
        caption: ttCaption,
        hashtags: ttTags,
      },
      instagramReels: {
        caption: igCaption,
        hashtags: igTags,
      },
      facebookReels: {
        caption: fbCaption,
        hashtags: fbTags,
      },
    },
  };
}

/**
 * Converts validated `EvelynOutput` into the exact array shape stored in
 * `public.episodes.captions_json` and read by `web/src/lib/studio-adapter.ts`.
 */
export function toSerializedPlatformCaptions(
  output: EvelynOutput
): SerializedPlatformCaption[] {
  return [
    {
      platform: "YouTube Shorts",
      title: output.youtubeShorts.seoTitle,
      caption: output.youtubeShorts.caption,
      hashtags: output.youtubeShorts.hashtags.join(" "),
    },
    {
      platform: "TikTok",
      caption: output.tiktok.caption,
      hashtags: output.tiktok.hashtags.join(" "),
    },
    {
      platform: "Instagram Reels",
      caption: output.instagramReels.caption,
      hashtags: output.instagramReels.hashtags.join(" "),
    },
    {
      platform: "Facebook Reels",
      caption: output.facebookReels.caption,
      hashtags: output.facebookReels.hashtags.join(" "),
    },
  ];
}
