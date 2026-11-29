export {
  TIMELINE_EPSILON_SEC,
  frameToSeconds,
  isValidTimelineScene,
  resolveTimelineAtFrame,
  resolveTimelineAtSeconds,
  secondsToFrame,
  type ResolvedTimelineFrame,
} from "./timeline";

export {
  evaluateCameraMotion,
  parseCameraPreset,
  type CameraMotionPreset,
  type CameraMotionSpec,
  type CameraTransformState,
} from "./camera";

export {
  DEFAULT_MAX_PAUSE_GAP_SEC,
  DEFAULT_MAX_WORDS_PER_LINE,
  DEFAULT_MIN_WORDS_PER_LINE,
  SUBTITLE_EPSILON_SEC,
  groupWordsIntoSubtitleLines,
  resolveActiveSubtitleLineAtFrame,
  resolveActiveSubtitleLineAtSeconds,
  resolveActiveWordAtFrame,
  resolveActiveWordAtSeconds,
  sanitizeWordTimestamps,
  type ActiveSubtitleLineResolution,
  type ActiveWordResolution,
  type SanitizedWordEntry,
  type SubtitleGroupingOptions,
  type SubtitleLine,
  type SubtitleLineWord,
} from "./subtitles";
