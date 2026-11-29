/**
 * TypeScript contract mirroring `worker/src/ekko/contracts.py -> build_render_props()`.
 *
 * Single source of truth: Python `render_props.json` (schemaVersion: 1).
 * Do NOT add fields not produced by Python or rename existing keys.
 */

export type ChannelSlug = "distriklol" | "lunavault";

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
};

export const DEFAULT_COMPOSITION_WIDTH = 1080;
export const DEFAULT_COMPOSITION_HEIGHT = 1920;
export const DEFAULT_COMPOSITION_FPS = 30;
export const DEFAULT_COMPOSITION_FRAMES = 90;

const SAFE_AUDIO_BASENAME_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(mp3|wav|m4a|aac)$/i;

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
