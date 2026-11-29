/**
 * Pure, deterministic frame-to-view-model resolver for `LunaVaultComposition`.
 *
 * Consumes `RenderProps` (schemaVersion: 1) and the shared Remotion primitives
 * (`timeline.ts`, `camera.ts`, `subtitles.ts`) plus path validators from `contracts.ts`.
 * Never mutates input props and never passes unvalidated paths to `staticFile()`.
 */

import {
  DEFAULT_COMPOSITION_FPS,
  DEFAULT_COMPOSITION_FRAMES,
  extractSafeAudioFileName,
  validateSafeAssetPublicPath,
  type RenderProps,
} from "../contracts";
import {
  evaluateCameraMotion,
  type CameraTransformState,
} from "../shared/camera";
import {
  groupWordsIntoSubtitleLines,
  resolveActiveSubtitleLineAtFrame,
  type ActiveSubtitleLineResolution,
  type SubtitleLine,
} from "../shared/subtitles";
import {
  resolveTimelineAtFrame,
  type ResolvedTimelineFrame,
} from "../shared/timeline";

export type LunaVaultElementsState = {
  archiveBoardPath: string | null;
  newspaperClippingPath: string | null;
  sepiaMapPath: string | null;
  rahasiaStampPath: string | null;
  redactedBarPath: string | null;
};

export type CollagePlacement = {
  top: number;
  left?: number;
  right?: number;
  width: number;
  height: number;
  rotateDeg: number;
  opacity: number;
};

export type RedStringPoint = {
  x: number;
  y: number;
};

export type LunaVaultCollageVariant = {
  variantIndex: number;
  newspaper: CollagePlacement;
  sepiaMap: CollagePlacement;
  rahasia: CollagePlacement;
  redacted: CollagePlacement;
  stringPoints: readonly RedStringPoint[];
};

export type LunaVaultArchivistState = {
  publicPath: string | null;
  characterName: string;
  variantId: string;
  width: number;
  height: number;
  usedFallback: boolean;
};

export type LunaVaultFrameViewModel = {
  episodeCode: string;
  episodeNumber: number;
  audioFileName: string | null;
  totalFrames: number;
  fps: number;
  timelineState: ResolvedTimelineFrame;
  cameraTransform: CameraTransformState;
  elements: LunaVaultElementsState;
  collageVariant: LunaVaultCollageVariant;
  archivist: LunaVaultArchivistState;
  subtitleLines: readonly SubtitleLine[];
  subtitleState: ActiveSubtitleLineResolution;
  highlightText: string | null;
};

/**
 * Deterministic collage layout presets cycled by `sceneIndex` so documentary
 * evidence shifts naturally across scenes without random/wall-clock drift.
 */
const COLLAGE_VARIANTS: readonly LunaVaultCollageVariant[] = [
  {
    variantIndex: 0,
    newspaper: {
      top: 245,
      left: 52,
      width: 470,
      height: 315,
      rotateDeg: -4.2,
      opacity: 0.9,
    },
    sepiaMap: {
      top: 265,
      right: 48,
      width: 465,
      height: 310,
      rotateDeg: 3.4,
      opacity: 0.88,
    },
    rahasia: {
      top: 565,
      right: 68,
      width: 310,
      height: 116,
      rotateDeg: 11.5,
      opacity: 0.92,
    },
    redacted: {
      top: 590,
      left: 72,
      width: 280,
      height: 70,
      rotateDeg: -2.0,
      opacity: 0.94,
    },
    stringPoints: [
      { x: 255, y: 315 },
      { x: 540, y: 425 },
      { x: 820, y: 335 },
      { x: 840, y: 615 },
    ],
  },
  {
    variantIndex: 1,
    newspaper: {
      top: 278,
      right: 54,
      width: 455,
      height: 304,
      rotateDeg: 3.8,
      opacity: 0.88,
    },
    sepiaMap: {
      top: 238,
      left: 50,
      width: 485,
      height: 324,
      rotateDeg: -3.2,
      opacity: 0.92,
    },
    rahasia: {
      top: 575,
      left: 66,
      width: 300,
      height: 112,
      rotateDeg: -9.5,
      opacity: 0.9,
    },
    redacted: {
      top: 605,
      right: 70,
      width: 285,
      height: 72,
      rotateDeg: 1.8,
      opacity: 0.94,
    },
    stringPoints: [
      { x: 265, y: 310 },
      { x: 525, y: 390 },
      { x: 795, y: 345 },
      { x: 215, y: 620 },
    ],
  },
  {
    variantIndex: 2,
    newspaper: {
      top: 236,
      left: 64,
      width: 490,
      height: 326,
      rotateDeg: -2.4,
      opacity: 0.92,
    },
    sepiaMap: {
      top: 300,
      right: 56,
      width: 450,
      height: 300,
      rotateDeg: 4.5,
      opacity: 0.86,
    },
    rahasia: {
      top: 540,
      right: 78,
      width: 320,
      height: 120,
      rotateDeg: 8.0,
      opacity: 0.94,
    },
    redacted: {
      top: 565,
      left: 84,
      width: 270,
      height: 68,
      rotateDeg: -3.0,
      opacity: 0.92,
    },
    stringPoints: [
      { x: 310, y: 300 },
      { x: 565, y: 455 },
      { x: 805, y: 380 },
      { x: 850, y: 590 },
    ],
  },
];

/**
 * Formats the archival header code from `props.episode.episodeNumber`.
 * Never hardcodes an episode number.
 */
export function formatLunaVaultEpisodeCode(episodeNumber: unknown): string {
  const cleanNum =
    typeof episodeNumber === "number" &&
    Number.isInteger(episodeNumber) &&
    episodeNumber > 0
      ? episodeNumber
      : 0;
  return `LUNAVAULT // BERKAS #${String(cleanNum).padStart(3, "0")}`;
}

/**
 * Selects a deterministic collage placement variant for the active scene.
 */
export function selectCollageVariant(sceneIndex: number): LunaVaultCollageVariant {
  if (!Number.isInteger(sceneIndex) || sceneIndex < 0) {
    return COLLAGE_VARIANTS[0];
  }
  return COLLAGE_VARIANTS[sceneIndex % COLLAGE_VARIANTS.length];
}

/**
 * Validates all known LunaVault channel-level element paths via `validateSafeAssetPublicPath()`.
 */
export function resolveLunaVaultElements(
  props: RenderProps
): LunaVaultElementsState {
  const elements = props.assets?.elements ?? {};
  return {
    archiveBoardPath: validateSafeAssetPublicPath(
      elements.archive_board?.publicPath
    ),
    newspaperClippingPath: validateSafeAssetPublicPath(
      elements.newspaper_clipping?.publicPath
    ),
    sepiaMapPath: validateSafeAssetPublicPath(elements.sepia_map?.publicPath),
    rahasiaStampPath: validateSafeAssetPublicPath(elements.rahasia?.publicPath),
    redactedBarPath: validateSafeAssetPublicPath(elements.redacted?.publicPath),
  };
}

/**
 * Computes the complete deterministic view model for `LunaVaultComposition` at `(frame, fps)`.
 */
export function buildLunaVaultFrameViewModel(
  props: RenderProps,
  frame: number,
  fpsOverride?: number,
  precomputedLines?: readonly SubtitleLine[]
): LunaVaultFrameViewModel {
  const fps =
    typeof fpsOverride === "number" && Number.isFinite(fpsOverride) && fpsOverride > 0
      ? fpsOverride
      : typeof props.video?.fps === "number" && props.video.fps > 0
        ? props.video.fps
        : DEFAULT_COMPOSITION_FPS;

  const totalFrames =
    typeof props.video?.totalFrames === "number" &&
    Number.isInteger(props.video.totalFrames) &&
    props.video.totalFrames > 0
      ? props.video.totalFrames
      : DEFAULT_COMPOSITION_FRAMES;

  const episodeNumber =
    typeof props.episode?.episodeNumber === "number" &&
    Number.isInteger(props.episode.episodeNumber) &&
    props.episode.episodeNumber > 0
      ? props.episode.episodeNumber
      : 0;

  const timelineState = resolveTimelineAtFrame(props.timeline, frame, fps);
  const activeScene = timelineState.scene;

  const cameraTransform = evaluateCameraMotion(
    activeScene?.camera,
    timelineState.sceneProgress
  );

  const sceneAssets = activeScene?.assets;
  const charRef = sceneAssets?.characterAsset;
  const validatedCharPath = validateSafeAssetPublicPath(charRef?.publicPath);

  const archivist: LunaVaultArchivistState = {
    publicPath: validatedCharPath,
    characterName: sceneAssets?.characterName ?? "Sang Arsiparis",
    variantId: sceneAssets?.variantId ?? "unknown",
    width:
      typeof charRef?.width === "number" && charRef.width > 0
        ? charRef.width
        : 768,
    height:
      typeof charRef?.height === "number" && charRef.height > 0
        ? charRef.height
        : 1024,
    usedFallback: Boolean(
      sceneAssets?.usedCharacterFallback || sceneAssets?.usedVariantFallback
    ),
  };

  const subtitleLines =
    precomputedLines ?? groupWordsIntoSubtitleLines(props.words);
  const subtitleState = resolveActiveSubtitleLineAtFrame(
    subtitleLines,
    frame,
    fps
  );

  const rawHighlight =
    typeof activeScene?.highlightText === "string"
      ? activeScene.highlightText.trim()
      : "";

  return {
    episodeCode: formatLunaVaultEpisodeCode(episodeNumber),
    episodeNumber,
    audioFileName: extractSafeAudioFileName(props.audio?.localPath),
    totalFrames,
    fps,
    timelineState,
    cameraTransform,
    elements: resolveLunaVaultElements(props),
    collageVariant: selectCollageVariant(timelineState.sceneIndex),
    archivist,
    subtitleLines,
    subtitleState,
    highlightText: rawHighlight || null,
  };
}
