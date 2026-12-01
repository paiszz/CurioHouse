/**
 * Pure, deterministic frame-to-view-model resolver for Distriklol production composition.
 *
 * Consumes `RenderProps` (schemaVersion: 1) and shared Remotion primitives
 * (`timeline.ts`, `camera.ts`, `subtitles.ts`) plus `locationMatcher.ts` & `puppetMotion.ts`.
 * Never mutates input props and validates every asset/audio path strictly.
 */

import {
  DEFAULT_COMPOSITION_FPS,
  DEFAULT_COMPOSITION_FRAMES,
  extractSafeAudioFileName,
  validateSafeAssetPublicPath,
  type RenderProps,
} from "../contracts";
import {
  evaluateDistriklolCamera,
} from "./camera/evaluator";
import type { DistriklolCameraState } from "./camera/types";
import {
  resolveActiveWordAtFrame,
  type ActiveWordResolution,
} from "../shared/subtitles";
import {
  resolveTimelineAtFrame,
  type ResolvedTimelineFrame,
} from "../shared/timeline";
import {
  matchDistriklolLocation,
  type DistriklolLocationMatch,
} from "./locationMatcher";
import {
  evaluatePuppetMotion,
  type PuppetMotionState,
} from "./puppetMotion";

export type DistriklolCharacterState = {
  characterId: string;
  characterName: string;
  variantId: string;
  characterPublicPath: string | null;
  accessoryId: string | null;
  accessoryPublicPath: string | null;
  width: number;
  height: number;
  usedFallback: boolean;
};

export type DistriklolSubtitleState = {
  activeWordText: string | null;
  activeWordIndex: number;
  isSpeaking: boolean;
  highlightText: string | null;
};

export type DistriklolFrameViewModel = {
  episodeTag: string;
  episodeNumber: number;
  audioFileName: string | null;
  totalFrames: number;
  fps: number;
  timelineState: ResolvedTimelineFrame;
  cameraState: DistriklolCameraState;
  locationMatch: DistriklolLocationMatch;
  character: DistriklolCharacterState;
  puppetMotion: PuppetMotionState;
  subtitle: DistriklolSubtitleState;
  wordResolution: ActiveWordResolution;
};

/**
 * Formats the compact comedy badge tag from `props.episode.episodeNumber`.
 */
export function formatDistriklolEpisodeTag(episodeNumber: unknown): string {
  const cleanNum =
    typeof episodeNumber === "number" &&
    Number.isInteger(episodeNumber) &&
    episodeNumber > 0
      ? episodeNumber
      : 0;
  return `DISTRIKLOL // EP #${String(cleanNum).padStart(2, "0")}`;
}

/**
 * Computes the complete deterministic frame view model for Distriklol.
 */
export function buildDistriklolFrameViewModel(
  props: RenderProps | null | undefined,
  frame: number,
  fpsOverride?: number
): DistriklolFrameViewModel {
  const safeProps =
    props && typeof props === "object" ? props : ({} as Partial<RenderProps>);

  const fps =
    typeof fpsOverride === "number" &&
    Number.isFinite(fpsOverride) &&
    fpsOverride > 0
      ? fpsOverride
      : typeof safeProps.video?.fps === "number" &&
          Number.isFinite(safeProps.video.fps) &&
          safeProps.video.fps > 0
        ? safeProps.video.fps
        : DEFAULT_COMPOSITION_FPS;

  const totalFrames =
    typeof safeProps.video?.totalFrames === "number" &&
    Number.isInteger(safeProps.video.totalFrames) &&
    safeProps.video.totalFrames > 0
      ? safeProps.video.totalFrames
      : DEFAULT_COMPOSITION_FRAMES;

  const episodeNumber =
    typeof safeProps.episode?.episodeNumber === "number" &&
    Number.isInteger(safeProps.episode.episodeNumber) &&
    safeProps.episode.episodeNumber > 0
      ? safeProps.episode.episodeNumber
      : 0;

  const timelineState = resolveTimelineAtFrame(safeProps.timeline, frame, fps);
  const activeScene = timelineState.scene;

  const cameraState = evaluateDistriklolCamera({
    frame,
    fps,
    sceneDurationSec: activeScene?.durationSec ?? 0,
    sceneStartSec: activeScene?.startSec ?? 0,
    sceneProgress: timelineState.sceneProgress,
    legacyCamera: activeScene?.camera,
    cameraPlan: activeScene?.cameraPlan ?? null,
  });

  const locationMatch = matchDistriklolLocation(activeScene?.location);

  const sceneAssets = activeScene?.assets;
  const charRef = sceneAssets?.characterAsset;
  const accRef = sceneAssets?.accessoryAsset;

  const character: DistriklolCharacterState = {
    characterId: sceneAssets?.characterId ?? "kiko",
    characterName: sceneAssets?.characterName ?? "Kiko",
    variantId: sceneAssets?.variantId ?? "datar",
    characterPublicPath: validateSafeAssetPublicPath(charRef?.publicPath),
    accessoryId: sceneAssets?.accessoryId ?? null,
    accessoryPublicPath: validateSafeAssetPublicPath(accRef?.publicPath),
    width:
      typeof charRef?.width === "number" &&
      Number.isFinite(charRef.width) &&
      charRef.width > 0
        ? charRef.width
        : 512,
    height:
      typeof charRef?.height === "number" &&
      Number.isFinite(charRef.height) &&
      charRef.height > 0
        ? charRef.height
        : 768,
    usedFallback: Boolean(
      sceneAssets?.usedCharacterFallback || sceneAssets?.usedVariantFallback
    ),
  };

  const wordResolution = resolveActiveWordAtFrame(safeProps.words, frame, fps);
  const isSpeaking = wordResolution.word !== null;

  const puppetMotion = evaluatePuppetMotion({
    frame,
    fps,
    sceneProgress: timelineState.sceneProgress,
    variantId: character.variantId,
    isSpeaking,
  });

  const rawHighlight =
    typeof activeScene?.highlightText === "string"
      ? activeScene.highlightText.trim()
      : "";

  return {
    episodeTag: formatDistriklolEpisodeTag(episodeNumber),
    episodeNumber,
    audioFileName: extractSafeAudioFileName(safeProps.audio?.localPath),
    totalFrames,
    fps,
    timelineState,
    cameraState,
    locationMatch,
    character,
    puppetMotion,
    subtitle: {
      activeWordText: wordResolution.word?.word ?? null,
      activeWordIndex: wordResolution.wordIndex,
      isSpeaking,
      highlightText: rawHighlight || null,
    },
    wordResolution,
  };
}
