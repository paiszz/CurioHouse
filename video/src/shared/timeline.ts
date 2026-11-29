/**
 * Deterministic Scene Timeline Resolver for CurioHouse Remotion compositions.
 *
 * Consumes `props.timeline` (`RenderTimelineScene[]`) already normalized by
 * Python (`worker/src/ekko/contracts.py -> normalize_scene_timeline()`).
 * Never mutates or re-normalizes Python timeline data.
 */

import type { RenderTimelineScene } from "../contracts";

export const TIMELINE_EPSILON_SEC = 1e-6;

export type ResolvedTimelineFrame = {
  scene: RenderTimelineScene | null;
  sceneIndex: number;
  arrayIndex: number;
  currentSec: number;
  sceneElapsedSec: number;
  sceneDurationSec: number;
  sceneProgress: number;
  isBeforeStart: boolean;
  isAfterEnd: boolean;
};

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

/**
 * Safely converts a Remotion frame number to seconds.
 * Returns `0` for non-finite inputs, `fps <= 0`, or negative frames.
 */
export function frameToSeconds(frame: number, fps: number): number {
  if (
    typeof frame !== "number" ||
    typeof fps !== "number" ||
    !Number.isFinite(frame) ||
    !Number.isFinite(fps) ||
    fps <= 0 ||
    frame <= 0
  ) {
    return 0;
  }
  return round6(frame / fps);
}

/**
 * Safely converts seconds to a non-negative integer frame index.
 */
export function secondsToFrame(seconds: number, fps: number): number {
  if (
    typeof seconds !== "number" ||
    typeof fps !== "number" ||
    !Number.isFinite(seconds) ||
    !Number.isFinite(fps) ||
    fps <= 0 ||
    seconds <= 0
  ) {
    return 0;
  }
  return Math.max(0, Math.round(seconds * fps));
}

/**
 * Runtime guard verifying a single timeline scene has valid finite timing bounds.
 */
export function isValidTimelineScene(
  scene: unknown
): scene is RenderTimelineScene {
  if (!scene || typeof scene !== "object") {
    return false;
  }
  const s = scene as Record<string, unknown>;
  return (
    typeof s.sceneIndex === "number" &&
    Number.isInteger(s.sceneIndex) &&
    s.sceneIndex >= 0 &&
    typeof s.startSec === "number" &&
    Number.isFinite(s.startSec) &&
    s.startSec >= 0 &&
    typeof s.endSec === "number" &&
    Number.isFinite(s.endSec) &&
    s.endSec > s.startSec &&
    typeof s.durationSec === "number" &&
    Number.isFinite(s.durationSec) &&
    s.durationSec > 0
  );
}

/**
 * Deterministically resolves the active scene and normalized scene progress `[0, 1]`
 * at `timeSec` using half-open `[startSec, endSec)` scene boundaries.
 *
 * - Empty or invalid timelines return `scene: null` without throwing.
 * - `timeSec < first.startSec` clamps to the first valid scene (`isBeforeStart: true`, `sceneProgress: 0`).
 * - `timeSec >= last.endSec` clamps to the last valid scene (`isAfterEnd: true`, `sceneProgress: 1`).
 */
export function resolveTimelineAtSeconds(
  timeline: readonly RenderTimelineScene[] | null | undefined,
  timeSec: number
): ResolvedTimelineFrame {
  const safeTime =
    typeof timeSec === "number" && Number.isFinite(timeSec) ? timeSec : 0;

  if (!Array.isArray(timeline) || timeline.length === 0) {
    return {
      scene: null,
      sceneIndex: -1,
      arrayIndex: -1,
      currentSec: safeTime,
      sceneElapsedSec: 0,
      sceneDurationSec: 0,
      sceneProgress: 0,
      isBeforeStart: false,
      isAfterEnd: false,
    };
  }

  const validEntries: Array<{ scene: RenderTimelineScene; arrayIndex: number }> = [];
  for (let i = 0; i < timeline.length; i += 1) {
    const candidate = timeline[i];
    if (isValidTimelineScene(candidate)) {
      validEntries.push({ scene: candidate, arrayIndex: i });
    }
  }

  if (validEntries.length === 0) {
    return {
      scene: null,
      sceneIndex: -1,
      arrayIndex: -1,
      currentSec: safeTime,
      sceneElapsedSec: 0,
      sceneDurationSec: 0,
      sceneProgress: 0,
      isBeforeStart: false,
      isAfterEnd: false,
    };
  }

  const first = validEntries[0];
  if (safeTime < first.scene.startSec - TIMELINE_EPSILON_SEC) {
    const dur = round6(first.scene.endSec - first.scene.startSec);
    return {
      scene: first.scene,
      sceneIndex: first.scene.sceneIndex,
      arrayIndex: first.arrayIndex,
      currentSec: safeTime,
      sceneElapsedSec: 0,
      sceneDurationSec: dur,
      sceneProgress: 0,
      isBeforeStart: true,
      isAfterEnd: false,
    };
  }

  const last = validEntries[validEntries.length - 1];
  if (safeTime >= last.scene.endSec - TIMELINE_EPSILON_SEC) {
    const dur = round6(last.scene.endSec - last.scene.startSec);
    return {
      scene: last.scene,
      sceneIndex: last.scene.sceneIndex,
      arrayIndex: last.arrayIndex,
      currentSec: safeTime,
      sceneElapsedSec: dur,
      sceneDurationSec: dur,
      sceneProgress: 1,
      isBeforeStart: false,
      isAfterEnd: true,
    };
  }

  // Half-open [startSec, endSec) match with epsilon boundary protection
  for (let i = 0; i < validEntries.length; i += 1) {
    const entry = validEntries[i];
    const start = entry.scene.startSec;
    const end = entry.scene.endSec;
    if (
      safeTime >= start - TIMELINE_EPSILON_SEC &&
      safeTime < end - TIMELINE_EPSILON_SEC
    ) {
      const dur = round6(end - start);
      const elapsed = Math.max(0, Math.min(dur, round6(safeTime - start)));
      return {
        scene: entry.scene,
        sceneIndex: entry.scene.sceneIndex,
        arrayIndex: entry.arrayIndex,
        currentSec: safeTime,
        sceneElapsedSec: elapsed,
        sceneDurationSec: dur,
        sceneProgress: clamp01(dur > 0 ? elapsed / dur : 0),
        isBeforeStart: false,
        isAfterEnd: false,
      };
    }
  }

  // Defensive fallback for timelines containing an unexpected gap between scenes
  let fallbackEntry = first;
  for (let i = 0; i < validEntries.length; i += 1) {
    if (validEntries[i].scene.startSec <= safeTime + TIMELINE_EPSILON_SEC) {
      fallbackEntry = validEntries[i];
    } else {
      break;
    }
  }
  const fallbackDur = round6(
    fallbackEntry.scene.endSec - fallbackEntry.scene.startSec
  );
  const fallbackElapsed = Math.max(
    0,
    Math.min(fallbackDur, round6(safeTime - fallbackEntry.scene.startSec))
  );
  return {
    scene: fallbackEntry.scene,
    sceneIndex: fallbackEntry.scene.sceneIndex,
    arrayIndex: fallbackEntry.arrayIndex,
    currentSec: safeTime,
    sceneElapsedSec: fallbackElapsed,
    sceneDurationSec: fallbackDur,
    sceneProgress: clamp01(fallbackDur > 0 ? fallbackElapsed / fallbackDur : 1),
    isBeforeStart: false,
    isAfterEnd: false,
  };
}

/**
 * Convenience wrapper resolving active timeline scene directly from Remotion `(frame, fps)`.
 */
export function resolveTimelineAtFrame(
  timeline: readonly RenderTimelineScene[] | null | undefined,
  frame: number,
  fps: number
): ResolvedTimelineFrame {
  return resolveTimelineAtSeconds(timeline, frameToSeconds(frame, fps));
}
