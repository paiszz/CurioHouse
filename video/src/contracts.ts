/**
 * TypeScript contract mirroring `worker/src/ekko/contracts.py -> build_render_props()`.
 *
 * Single source of truth: Python `render_props.json` (schemaVersion: 1).
 * Do NOT add fields not produced by Python or rename existing keys.
 */

import type { DistriklolCameraPlan } from "./distriklol/camera/types";

export type ChannelSlug = "distriklol" | "lunavault";

/**
 * Canonical Distriklol visual cast / speaker actor IDs synchronized across
 * `web/`, `worker/src/ekko/contracts.py`, and `video/src/contracts.ts`.
 */
export type DistriklolVisibleActorId = "kiko" | "pak_kumis" | "bara";

export const DISTRIKLOL_VISIBLE_ACTOR_IDS: readonly DistriklolVisibleActorId[] = [
  "kiko",
  "pak_kumis",
  "bara",
] as const;

export type RenderSpeakerSegment = {
  speaker: DistriklolVisibleActorId;
  startSec: number;
  endSec: number;
  verified: boolean;
};

export type RenderEpisodeMetadata = {
  id: string;
  channelSlug: ChannelSlug;
  episodeNumber: number;
  styleType: string;
};

export type RenderVideoMetadata = {
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  totalFrames: number;
};

export type RenderAudioMetadata = {
  localPath: string;
  timestampsPath: string;
  durationSec: number;
  voiceId: string;
  wordCount: number;
};

export type RenderStoryboardScene = {
  index: number;
  timeRange: string;
  durationSec: number;
  location: string;
  character: string;
  expressionOrPose: string;
  camera: string;
  highlightText: string;
  cameraPlan?: DistriklolCameraPlan;
  visibleActors?: DistriklolVisibleActorId[];
};

export type RenderAssetFormat = "svg" | "png";

export type RenderAssetFileRef = {
  assetId: string;
  publicPath: string;
  format: RenderAssetFormat;
  width: number;
  height: number;
  hasAlpha: boolean;
  kind?: string;
};

export type RenderActorAsset = {
  actorId: DistriklolVisibleActorId;
  characterId: string;
  characterName: string;
  variantId: string;
  characterAsset: RenderAssetFileRef;
  accessoryId: string | null;
  accessoryAsset: RenderAssetFileRef | null;
  usedVariantFallback: boolean;
  fallbackReasons: string[];
};

export type RenderSceneAssets = {
  characterId: string | null;
  characterName: string | null;
  variantId: string | null;
  characterAsset: RenderAssetFileRef | null;
  accessoryId: string | null;
  accessoryAsset: RenderAssetFileRef | null;
  usedCharacterFallback: boolean;
  usedVariantFallback: boolean;
  fallbackReasons: string[];
  visibleActorAssets?: RenderActorAsset[];
};

export type RenderAssetsManifest = {
  stagingSubdir: string;
  elements: Record<string, RenderAssetFileRef>;
};

export type RenderTimelineScene = {
  sceneIndex: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  originalDurationSec: number;
  timeRange: string;
  location: string;
  character: string;
  expressionOrPose: string;
  camera: string;
  highlightText: string;
  assets?: RenderSceneAssets;
  cameraPlan?: DistriklolCameraPlan;
  visibleActors?: DistriklolVisibleActorId[];
};

export type RenderWordTimestamp = {
  word: string;
  offsetTicks: number;
  durationTicks: number;
  startSec: number;
  endSec: number;
  durationSec: number;
};

export type RenderProps = {
  schemaVersion: 1;
  episode: RenderEpisodeMetadata;
  video: RenderVideoMetadata;
  audio: RenderAudioMetadata;
  storyboard: RenderStoryboardScene[];
  timeline: RenderTimelineScene[];
  words: RenderWordTimestamp[];
  assets?: RenderAssetsManifest;
  speakerTimeline?: RenderSpeakerSegment[];
};

export const DEFAULT_COMPOSITION_WIDTH = 1080;
export const DEFAULT_COMPOSITION_HEIGHT = 1920;
export const DEFAULT_COMPOSITION_FPS = 30;
export const DEFAULT_COMPOSITION_FRAMES = 90;

const SAFE_AUDIO_BASENAME_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(mp3|wav|m4a|aac)$/i;
const SAFE_ASSET_SEGMENT_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SAFE_ASSET_EXT_REGEX = /\.(svg|png)$/i;
const DRIVE_LETTER_REGEX = /^[A-Za-z]:/;
const DISTRIKLOL_ACTOR_ALIASES: Readonly<Record<string, DistriklolVisibleActorId>> = {
  kiko: "kiko",
  "pak kumis": "pak_kumis",
  pakkumis: "pak_kumis",
  bara: "bara",
};

/**
 * Deterministically normalizes a Distriklol actor ID using a strict allowlist.
 * Returns `null` for narrator, unknown, compound, empty, or non-string inputs.
 */
export function normalizeDistriklolActorId(
  raw: unknown
): DistriklolVisibleActorId | null {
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
  return DISTRIKLOL_ACTOR_ALIASES[normalized] ?? null;
}

/**
 * Strict contract guard for verified speaker segments in `RenderProps.speakerTimeline`.
 * Returns `true` ONLY when `verified === true`, `speaker` is a canonical actor ID,
 * and `0 <= startSec < endSec` (and `endSec <= audioDurationSec` when provided).
 */
export function isValidVerifiedSpeakerSegment(
  seg: unknown,
  audioDurationSec?: number
): seg is RenderSpeakerSegment & { verified: true } {
  if (!seg || typeof seg !== "object" || Array.isArray(seg)) {
    return false;
  }
  const record = seg as Record<string, unknown>;
  if (record.verified !== true) {
    return false;
  }
  const canonical = normalizeDistriklolActorId(record.speaker);
  if (canonical === null || record.speaker !== canonical) {
    return false;
  }
  if (
    typeof record.startSec !== "number" ||
    !Number.isFinite(record.startSec) ||
    record.startSec < 0
  ) {
    return false;
  }
  if (
    typeof record.endSec !== "number" ||
    !Number.isFinite(record.endSec) ||
    record.endSec <= record.startSec
  ) {
    return false;
  }
  if (
    audioDurationSec !== undefined &&
    (!Number.isFinite(audioDurationSec) || record.endSec > audioDurationSec)
  ) {
    return false;
  }
  return true;
}

/**
 * Safely extracts an audio filename from `audio.localPath` for use with Remotion `staticFile()`.
 *
 * - Rejects `file://`, `http://`, `https://`, `data:`, query/fragment, and path traversal (`..`).
 * - Returns `null` when empty or unsafe so callers never pass unvalidated paths to `<Audio>`.
 */
export function extractSafeAudioFileName(localPath: string | undefined | null): string | null {
  if (typeof localPath !== "string") {
    return null;
  }
  const trimmed = localPath.trim();
  if (!trimmed) {
    return null;
  }

  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith("file://") ||
    lower.startsWith("http://") ||
    lower.startsWith("https://") ||
    lower.startsWith("data:") ||
    trimmed.includes("..") ||
    trimmed.includes("?") ||
    trimmed.includes("#")
  ) {
    return null;
  }

  // Split across both Windows (`\`) and POSIX (`/`) separators
  const segments = trimmed.split(/[\\/]+/).filter((seg) => seg.length > 0);
  if (segments.length === 0) {
    return null;
  }

  const basename = segments[segments.length - 1];
  if (!SAFE_AUDIO_BASENAME_REGEX.test(basename)) {
    return null;
  }

  return basename;
}

/**
 * Validates a relative POSIX asset public path (e.g. `assets/distriklol/characters/kiko/datar.svg`)
 * for safe use with Remotion `staticFile()`.
 *
 * - Rejects absolute paths, drive letters, URL schemes, `..`, backslashes, query/fragment,
 *   percent-encoding, control characters, and unsupported file extensions.
 * - Returns `null` when empty or unsafe.
 */
export function validateSafeAssetPublicPath(
  publicPath: string | undefined | null
): string | null {
  if (typeof publicPath !== "string") {
    return null;
  }
  const trimmed = publicPath.trim();
  if (!trimmed || trimmed.length > 512) {
    return null;
  }

  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith("http://") ||
    lower.startsWith("https://") ||
    lower.startsWith("file://") ||
    lower.startsWith("storage://") ||
    lower.startsWith("data:")
  ) {
    return null;
  }

  if (
    trimmed.startsWith("/") ||
    trimmed.endsWith("/") ||
    DRIVE_LETTER_REGEX.test(trimmed) ||
    trimmed.includes("\\") ||
    trimmed.includes("..") ||
    trimmed.includes("?") ||
    trimmed.includes("#") ||
    trimmed.includes("%")
  ) {
    return null;
  }

  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code < 32 || code === 127) {
      return null;
    }
  }

  const segments = trimmed.split("/");
  if (segments.length < 2) {
    return null;
  }

  for (const seg of segments) {
    if (!seg || seg === "." || seg === ".." || !SAFE_ASSET_SEGMENT_REGEX.test(seg)) {
      return null;
    }
  }

  const filename = segments[segments.length - 1];
  if (!SAFE_ASSET_EXT_REGEX.test(filename)) {
    return null;
  }

  return trimmed;
}

/**
 * Minimal structural default props required by Remotion CLI discovery (`remotion compositions`)
 * when invoked without `--props`. Actual renders always pass `--props=<render_props.json>`.
 */
export const DEFAULT_SMOKE_RENDER_PROPS: RenderProps = {
  schemaVersion: 1,
  episode: {
    id: "",
    channelSlug: "distriklol",
    episodeNumber: 0,
    styleType: "",
  },
  video: {
    width: DEFAULT_COMPOSITION_WIDTH,
    height: DEFAULT_COMPOSITION_HEIGHT,
    fps: DEFAULT_COMPOSITION_FPS,
    durationSec: DEFAULT_COMPOSITION_FRAMES / DEFAULT_COMPOSITION_FPS,
    totalFrames: DEFAULT_COMPOSITION_FRAMES,
  },
  audio: {
    localPath: "",
    timestampsPath: "",
    durationSec: DEFAULT_COMPOSITION_FRAMES / DEFAULT_COMPOSITION_FPS,
    voiceId: "",
    wordCount: 0,
  },
  storyboard: [],
  timeline: [],
  words: [],
};
