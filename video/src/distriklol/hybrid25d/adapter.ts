/**
 * Pure, deterministic Production `RenderProps` (`schemaVersion: 1`) -> `Hybrid25DFrameState`
 * foundation adapter (Increment 3.6A).
 *
 * Scope guarantees:
 * - Zero React hooks, DOM, Three.js runtime, `Date.now()`, or `Math.random()`.
 * - Never mutates input `RenderProps` and returns defensive clones for word references.
 * - Handles `null`/`undefined` props, empty timeline, invalid frame/fps, unknown locations,
 *   empty words, and unsafe audio paths without throwing or emitting `NaN`/`Infinity`.
 * - Placeholder safe speaker (`"none"`), idle/REST actors, and static fallback camera only;
 *   full automatic speaker gating (3.6B), 12-preset camera mapping (3.6C), and 5-environment
 *   registry (3.6D) plug into this contract in subsequent increments.
 */

import {
  DEFAULT_COMPOSITION_FPS,
  DEFAULT_COMPOSITION_FRAMES,
  DEFAULT_COMPOSITION_HEIGHT,
  DEFAULT_COMPOSITION_WIDTH,
  extractSafeAudioFileName,
  type ChannelSlug,
  type RenderProps,
  type RenderWordTimestamp,
} from "../../contracts";
import {
  resolveActiveSubtitleLineAtFrame,
  resolveActiveWordAtFrame,
  type ActiveSubtitleLineResolution,
  type ActiveWordResolution,
  type SubtitleLine,
} from "../../shared/subtitles";
import {
  frameToSeconds,
  resolveTimelineAtFrame,
} from "../../shared/timeline";
import { matchDistriklolLocation } from "../locationMatcher";
import {
  HYBRID3D_SHADOW_Y,
  HYBRID3D_SVG_HEIGHT,
  HYBRID3D_SVG_WIDTH,
  KIKO_SHOE_BOTTOM_SVG_Y,
  computeBillboardYawRad,
  computeGroundedPlaneCenterY,
  type Hybrid3DActorWorldTransform,
  type Vec3,
} from "../prototype/hybrid3d/hybrid3dMath";
import type { RigFaceState, RigPoseState } from "../prototype/types";
import { formatDistriklolEpisodeTag } from "../viewModel";
import {
  applyHybrid25DActingDirection,
  type ActingDirectorContext,
} from "./actingDirector";
import { mapProductionCameraToHybrid3D } from "./cameraMapping";
import {
  resolveHybrid25DEnvironment,
  type Hybrid25DEnvironmentActorAnchor,
} from "./environmentRegistry";
import { resolvePakKumisAccessoryVariant } from "./pakKumisVariants";
import {
  classifySpeakerLabel,
  evaluateHybrid25DSpeakerGating,
} from "./speakerGating";
import { groupWordsIntoSpeakerAwareSubtitleLines } from "./subtitleChunking";
import {
  HYBRID25D_ACTOR_IDS,
  type Hybrid25DActorId,
  type Hybrid25DActorSlotState,
  type Hybrid25DFrameOptions,
  type Hybrid25DFrameState,
  type Hybrid25DSpeakerSegment,
  type PakKumisAccessoryVariant,
} from "./types";

const SUBTITLE_GROUPING_OPTIONS = {
  minWordsPerLine: 2,
  maxWordsPerLine: 4,
  maxPauseGapSec: 0.4,
} as const;

/**
 * Pure deterministic highlight hold for intra-line micro-gaps (Increment 3.6M-G-H3B).
 * When a subtitle line is active and `currentSec` falls in a brief pause between two
 * words within that exact same line (`rawIndex === -1`), retains highlight on the most
 * recently spoken word inside `line` without ever leaking across lines or speakers.
 */
function resolveEffectiveActiveWordIndexInLine(
  line: SubtitleLine | null,
  rawIndex: number,
  currentSec: number
): number {
  if (!line || line.words.length === 0) {
    return -1;
  }
  if (rawIndex >= 0) {
    return rawIndex;
  }
  let lastSpokenIdx = -1;
  for (let i = 0; i < line.words.length; i += 1) {
    if (line.words[i].effectiveStartSec <= currentSec + 1e-6) {
      lastSpokenIdx = i;
    } else {
      break;
    }
  }
  return lastSpokenIdx;
}

function round4(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const rounded = Math.round(value * 10_000) / 10_000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function resolveSafeFrame(frame: unknown): number {
  if (typeof frame !== "number" || !Number.isFinite(frame) || frame < 0) {
    return 0;
  }
  return Math.floor(frame);
}

function resolveSafeFps(
  fpsOverride: unknown,
  videoFps: unknown
): { fps: number; usedFallback: boolean } {
  if (typeof fpsOverride === "number" && Number.isFinite(fpsOverride) && fpsOverride > 0) {
    return { fps: fpsOverride, usedFallback: false };
  }
  if (typeof videoFps === "number" && Number.isFinite(videoFps) && videoFps > 0) {
    return {
      fps: videoFps,
      usedFallback: fpsOverride !== undefined,
    };
  }
  return {
    fps: DEFAULT_COMPOSITION_FPS,
    usedFallback: true,
  };
}

function resolvePositiveInt(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    return value;
  }
  return fallback;
}

function resolveSafeChannelSlug(raw: unknown): ChannelSlug {
  if (raw === "lunavault") {
    return "lunavault";
  }
  return "distriklol";
}

function buildBaselineActorTransform(
  anchor: Hybrid25DEnvironmentActorAnchor,
  cameraPosition: Vec3
): Hybrid3DActorWorldTransform {
  const planeHeight = round4(anchor.worldHeight);
  const planeWidth = round4(
    (anchor.worldHeight * HYBRID3D_SVG_WIDTH) / HYBRID3D_SVG_HEIGHT
  );
  const groundY = round4(anchor.groundY);
  const centerY = round4(
    computeGroundedPlaneCenterY({
      groundY,
      planeHeight,
      shoeBottomSvgY: KIKO_SHOE_BOTTOM_SVG_Y,
      svgHeight: HYBRID3D_SVG_HEIGHT,
    })
  );
  const yaw = round4(computeBillboardYawRad(cameraPosition, anchor.groundPos));

  return {
    groundAnchor: [round4(anchor.groundPos[0]), groundY, round4(anchor.groundPos[2])],
    planeCenter: [round4(anchor.groundPos[0]), centerY, round4(anchor.groundPos[2])],
    planeWidth,
    planeHeight,
    shoeSoleWorldY: groundY,
    billboardYawRad: yaw,
    shadowCenter: [
      round4(anchor.groundPos[0]),
      round4(groundY + HYBRID3D_SHADOW_Y),
      round4(anchor.groundPos[2]),
    ],
    shadowRadiusX: round4(anchor.shadowRadiusX),
    shadowRadiusZ: round4(anchor.shadowRadiusZ),
  };
}

function cloneWordTimestamp(
  word: RenderWordTimestamp | null
): RenderWordTimestamp | null {
  if (!word) {
    return null;
  }
  return {
    word: word.word,
    offsetTicks: word.offsetTicks,
    durationTicks: word.durationTicks,
    startSec: word.startSec,
    endSec: word.endSec,
    durationSec: word.durationSec,
  };
}

function cloneSubtitleLine(line: SubtitleLine | null): SubtitleLine | null {
  if (!line) {
    return null;
  }
  return {
    lineIndex: line.lineIndex,
    startSec: line.startSec,
    endSec: line.endSec,
    text: line.text,
    words: line.words.map((entry) => ({
      word: {
        word: entry.word.word,
        offsetTicks: entry.word.offsetTicks,
        durationTicks: entry.word.durationTicks,
        startSec: entry.word.startSec,
        endSec: entry.word.endSec,
        durationSec: entry.word.durationSec,
      },
      sanitizedIndex: entry.sanitizedIndex,
      effectiveStartSec: entry.effectiveStartSec,
      effectiveEndSec: entry.effectiveEndSec,
    })),
  };
}

function parseExplicitActorCast(
  rawList: readonly unknown[]
): Record<Hybrid25DActorId, boolean> {
  const allowed = new Set<Hybrid25DActorId>();
  for (const id of rawList) {
    if (id === "kiko" || id === "pak_kumis" || id === "bara") {
      allowed.add(id);
    } else {
      // Fail-closed: never silently drop invalid actor IDs or fall back to Kiko
      return { kiko: false, pak_kumis: false, bara: false };
    }
  }
  return {
    kiko: allowed.has("kiko"),
    pak_kumis: allowed.has("pak_kumis"),
    bara: allowed.has("bara"),
  };
}

/**
 * Resolves scene-level actor visibility decoupled from per-frame word/speaker activity:
 * 1. Explicit `options.visibleActors` (array, including `[]`) -> strictly honors the override
 *    without adding other actors or silently falling back to ensemble/solo Kiko.
 * 2. Active scene `activeScene.visibleActors` from Production `RenderProps.timeline[i]`
 *    (array, including `[]`) -> strictly honors the per-scene cast.
 * 3. Verified `effectiveSpeakerTimeline` (when neither explicit override nor scene cast is
 *    provided) -> shows ONLY the unique verified canonical actors (`kiko | pak_kumis | bara`)
 *    within valid audio bounds (ignoring `narrator`, `unknown`, `ambiguous`, `verified: false`).
 * 4. Safe legacy default -> solo `kiko` visible (in `REST` if no active verified speaker).
 */
function resolveSceneActorVisibility(params: {
  options?: Hybrid25DFrameOptions;
  activeSceneVisibleActors?: readonly unknown[] | null;
  effectiveSpeakerTimeline?: Hybrid25DFrameOptions["speakerTimeline"];
  audioDurationSec?: number;
}): Record<Hybrid25DActorId, boolean> {
  if (Array.isArray(params.options?.visibleActors)) {
    return parseExplicitActorCast(params.options.visibleActors);
  }

  if (Array.isArray(params.activeSceneVisibleActors)) {
    return parseExplicitActorCast(params.activeSceneVisibleActors);
  }

  if (Array.isArray(params.effectiveSpeakerTimeline)) {
    const hasAudioBound =
      typeof params.audioDurationSec === "number" &&
      Number.isFinite(params.audioDurationSec) &&
      params.audioDurationSec > 0;
    const verifiedActors = new Set<Hybrid25DActorId>();
    for (const seg of params.effectiveSpeakerTimeline) {
      if (!seg || typeof seg !== "object" || seg.verified === false) {
        continue;
      }
      if (
        typeof seg.startSec !== "number" ||
        !Number.isFinite(seg.startSec) ||
        seg.startSec < 0 ||
        typeof seg.endSec !== "number" ||
        !Number.isFinite(seg.endSec) ||
        seg.endSec <= seg.startSec ||
        (hasAudioBound && seg.endSec > (params.audioDurationSec as number) + 0.001)
      ) {
        continue;
      }
      const classified = classifySpeakerLabel(seg.speaker);
      if (classified.kind === "actor") {
        verifiedActors.add(classified.actorId);
      }
    }
    if (verifiedActors.size > 0) {
      return {
        kiko: verifiedActors.has("kiko"),
        pak_kumis: verifiedActors.has("pak_kumis"),
        bara: verifiedActors.has("bara"),
      };
    }
  }

  return { kiko: true, pak_kumis: false, bara: false };
}

const LISTENER_INTERACTION_BLEND_SEC = 0.3;

const LISTENER_POSTURE_PROFILES: Readonly<
  Record<
    Hybrid25DActorId,
    { headTiltMaxDeg: number; torsoTiltMaxDeg: number; gazeXMag: number }
  >
> = {
  kiko: { headTiltMaxDeg: 3.4, torsoTiltMaxDeg: 1.4, gazeXMag: 0.72 },
  pak_kumis: { headTiltMaxDeg: 2.2, torsoTiltMaxDeg: 0.9, gazeXMag: 0.65 },
  bara: { headTiltMaxDeg: 1.8, torsoTiltMaxDeg: 0.6, gazeXMag: 0.58 },
};

function round3(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const r = Math.round(value * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
}

function easeInOutSine01(t: number): number {
  const k = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0));
  return 0.5 - 0.5 * Math.cos(Math.PI * k);
}

/**
 * Applies subtle, non-intrusive listener orientation (gaze, head tilt, micro torso lean)
 * toward `designatedSpeaker` without ever mutating `isSpeaking`, `role`, or `viseme`
 * (mouth stays strictly `"REST"`).
 */
function applyListenerInteractionPosture(params: {
  actorId: Hybrid25DActorId;
  visible: boolean;
  designatedSpeaker: Hybrid25DActorId | null;
  envActors: Readonly<Record<Hybrid25DActorId, Hybrid25DEnvironmentActorAnchor>>;
  currentSec: number;
  speakerTimeline: readonly Hybrid25DSpeakerSegment[];
  gating: {
    role: Hybrid25DActorSlotState["role"];
    isSpeaking: boolean;
    gesture: string;
    pose: RigPoseState;
    face: RigFaceState;
  };
}): {
  role: Hybrid25DActorSlotState["role"];
  isSpeaking: boolean;
  gesture: string;
  pose: RigPoseState;
  face: RigFaceState;
} {
  const { actorId, visible, designatedSpeaker, envActors, currentSec, speakerTimeline, gating } =
    params;

  // Never alter active speakers, hidden actors, or narrator/idle windows without a verified speaker
  if (
    !visible ||
    gating.isSpeaking ||
    designatedSpeaker === null ||
    designatedSpeaker === actorId
  ) {
    return gating;
  }

  const deltaX =
    envActors[designatedSpeaker].groundPos[0] - envActors[actorId].groundPos[0];
  const dir = deltaX > 0.01 ? 1 : deltaX < -0.01 ? -1 : 0;
  if (dir === 0) {
    return gating;
  }

  // Smoothly ramp in listener orientation at the start of the active speaker segment
  let blendWeight = 1;
  for (const seg of speakerTimeline) {
    if (
      seg &&
      seg.verified !== false &&
      classifySpeakerLabel(seg.speaker).kind === "actor" &&
      currentSec >= seg.startSec - 1e-4 &&
      currentSec <= seg.endSec + 1e-4
    ) {
      const elapsed = Math.max(0, currentSec - seg.startSec);
      blendWeight = easeInOutSine01(elapsed / LISTENER_INTERACTION_BLEND_SEC);
      break;
    }
  }

  const profile = LISTENER_POSTURE_PROFILES[actorId];
  return {
    ...gating,
    pose: {
      ...gating.pose,
      headTiltDeg: round3(
        gating.pose.headTiltDeg + dir * profile.headTiltMaxDeg * blendWeight
      ),
      torsoTiltDeg: round3(
        gating.pose.torsoTiltDeg + dir * profile.torsoTiltMaxDeg * blendWeight
      ),
    },
    face: {
      ...gating.face,
      // Strict invariant: viseme stays untouched ("REST")
      gaze: {
        x: round3(dir * profile.gazeXMag * blendWeight),
        y: round3(gating.face.gaze.y),
      },
    },
  };
}

function buildBaselineActorSlot(
  actorId: Hybrid25DActorId,
  visible: boolean,
  anchor: Hybrid25DEnvironmentActorAnchor,
  cameraPosition: Vec3,
  accessoryVariant: PakKumisAccessoryVariant,
  gating: {
    role: Hybrid25DActorSlotState["role"];
    isSpeaking: boolean;
    gesture: string;
    pose: RigPoseState;
    face: RigFaceState;
  }
): Hybrid25DActorSlotState {
  return {
    actorId,
    visible,
    isSpeaking: gating.isSpeaking,
    role: gating.role,
    accessoryVariant,
    expression: gating.face.expression,
    gesture: gating.gesture,
    pose: gating.pose,
    face: gating.face,
    transform: buildBaselineActorTransform(anchor, cameraPosition),
  };
}

/**
 * Pure foundation adapter converting Production `RenderProps` (`schemaVersion: 1`)
 * into a deterministic `Hybrid25DFrameState`, with fail-closed speaker gating (3.6B).
 */
export function buildHybrid25DFrameState(
  props: RenderProps | null | undefined,
  frame: number,
  fpsOverride?: number,
  options?: Hybrid25DFrameOptions
): Hybrid25DFrameState {
  const hasValidPropsObject = Boolean(
    props && typeof props === "object" && !Array.isArray(props)
  );
  const safeProps = hasValidPropsObject
    ? (props as Partial<RenderProps>)
    : ({} as Partial<RenderProps>);

  const safeFrame = resolveSafeFrame(frame);
  const { fps, usedFallback: fpsFallback } = resolveSafeFps(
    fpsOverride,
    safeProps.video?.fps
  );
  const width = resolvePositiveInt(
    safeProps.video?.width,
    DEFAULT_COMPOSITION_WIDTH
  );
  const height = resolvePositiveInt(
    safeProps.video?.height,
    DEFAULT_COMPOSITION_HEIGHT
  );
  const totalFrames = resolvePositiveInt(
    safeProps.video?.totalFrames,
    DEFAULT_COMPOSITION_FRAMES
  );
  const currentSec = frameToSeconds(safeFrame, fps);
  const rawDurationSec = safeProps.video?.durationSec;
  const durationSec =
    typeof rawDurationSec === "number" &&
    Number.isFinite(rawDurationSec) &&
    rawDurationSec > 0
      ? round4(rawDurationSec)
      : round4(totalFrames / fps);

  const episodeNumber =
    typeof safeProps.episode?.episodeNumber === "number" &&
    Number.isInteger(safeProps.episode.episodeNumber) &&
    safeProps.episode.episodeNumber > 0
      ? safeProps.episode.episodeNumber
      : 0;
  const episodeId =
    typeof safeProps.episode?.id === "string" ? safeProps.episode.id.trim() : "";
  const channelSlug = resolveSafeChannelSlug(safeProps.episode?.channelSlug);
  const styleType =
    typeof safeProps.episode?.styleType === "string"
      ? safeProps.episode.styleType.trim()
      : "";

  const timelineArray = Array.isArray(safeProps.timeline)
    ? safeProps.timeline
    : [];
  const timelineState = resolveTimelineAtFrame(timelineArray, safeFrame, fps);
  const activeScene = timelineState.scene;
  const hasActiveScene = activeScene !== null;

  const locationMatch = matchDistriklolLocation(activeScene?.location);
  const envResolution = resolveHybrid25DEnvironment(locationMatch.environmentId);
  const envConfig = envResolution.config;

  const stagedPakKumisAccessory =
    activeScene?.assets?.visibleActorAssets?.find(
      (entry) => entry.actorId === "pak_kumis"
    )?.accessoryId ?? null;

  const rawVerifiedAccessory =
    options?.pakKumisAccessoryVariant !== undefined
      ? options.pakKumisAccessoryVariant
      : typeof stagedPakKumisAccessory === "string" &&
          stagedPakKumisAccessory.trim().length > 0
        ? stagedPakKumisAccessory
        : activeScene?.assets?.characterId === "pak_kumis" &&
            typeof activeScene.assets.accessoryId === "string" &&
            activeScene.assets.accessoryId.trim().length > 0
          ? activeScene.assets.accessoryId
          : null;
  const pakKumisVariantRes = resolvePakKumisAccessoryVariant(rawVerifiedAccessory);

  const effectiveSpeakerTimeline =
    options?.speakerTimeline !== undefined
      ? options.speakerTimeline
      : safeProps.speakerTimeline;

  const wordsArray = Array.isArray(safeProps.words) ? safeProps.words : [];
  const subtitleLines = groupWordsIntoSpeakerAwareSubtitleLines(
    wordsArray,
    SUBTITLE_GROUPING_OPTIONS,
    effectiveSpeakerTimeline,
    durationSec
  );
  const rawLineResolution = resolveActiveSubtitleLineAtFrame(
    subtitleLines,
    safeFrame,
    fps
  );
  const rawWordResolution = resolveActiveWordAtFrame(
    wordsArray,
    safeFrame,
    fps
  );

  const clonedLine = cloneSubtitleLine(rawLineResolution.line);
  const effectiveActiveWordIndexInLine = resolveEffectiveActiveWordIndexInLine(
    clonedLine,
    rawLineResolution.activeWordIndexInLine,
    currentSec
  );
  const clonedLineActiveWord = cloneWordTimestamp(rawLineResolution.activeWord);
  const clonedWord = cloneWordTimestamp(rawWordResolution.word);

  const lineResolution: ActiveSubtitleLineResolution = {
    line: clonedLine,
    activeWord: clonedLineActiveWord,
    activeWordIndexInLine: effectiveActiveWordIndexInLine,
    isBeforeFirst: rawLineResolution.isBeforeFirst,
    isAfterLast: rawLineResolution.isAfterLast,
    isInGap: rawLineResolution.isInGap,
  };
  const wordResolution: ActiveWordResolution = {
    word: clonedWord,
    wordIndex: rawWordResolution.wordIndex,
    isBeforeFirst: rawWordResolution.isBeforeFirst,
    isAfterLast: rawWordResolution.isAfterLast,
    isInGap: rawWordResolution.isInGap,
  };

  const audioFileName = extractSafeAudioFileName(safeProps.audio?.localPath);

  const actorVisibility = resolveSceneActorVisibility({
    options,
    activeSceneVisibleActors: activeScene?.visibleActors,
    effectiveSpeakerTimeline,
    audioDurationSec: durationSec,
  });

  const speakerEval = evaluateHybrid25DSpeakerGating({
    frame: safeFrame,
    fps,
    currentSec,
    words: wordsArray,
    speakerTimeline: effectiveSpeakerTimeline,
    audioDurationSec: durationSec,
    visibleActors: actorVisibility,
  });

  const actorCameraAnchors = HYBRID25D_ACTOR_IDS.map((actorId) => ({
    actorId,
    visible: actorVisibility[actorId],
    groundPos: envConfig.actors[actorId].groundPos,
  }));

  const cameraResult = mapProductionCameraToHybrid3D({
    frame: safeFrame,
    fps,
    sceneDurationSec: activeScene?.durationSec ?? 0,
    sceneStartSec: activeScene?.startSec ?? 0,
    sceneProgress: timelineState.sceneProgress,
    legacyCamera: activeScene?.camera,
    cameraPlan: activeScene?.cameraPlan ?? null,
    environmentId: envConfig.id,
    actors: actorCameraAnchors,
    // Keep camera focus steady across inter-word pauses inside a verified speaker segment
    activeSpeaker:
      speakerEval.designatedSegmentSpeaker ?? speakerEval.activeSpeaker,
    currentSec,
    speakerTimeline: effectiveSpeakerTimeline,
    audioDurationSec: durationSec,
  });

  const camera = cameraResult.camera;
  const safeTimelineList = Array.isArray(effectiveSpeakerTimeline)
    ? effectiveSpeakerTimeline
    : [];

  const rawSceneCharacter =
    typeof activeScene?.character === "string" &&
    activeScene.character.trim().length > 0
      ? activeScene.character.trim()
      : null;

  const rawSceneExpressionOrPose =
    typeof activeScene?.expressionOrPose === "string" &&
    activeScene.expressionOrPose.trim().length > 0
      ? activeScene.expressionOrPose.trim()
      : null;

  const actingContext: ActingDirectorContext = {
    currentSec,
    words: wordsArray,
    speakerTimeline: safeTimelineList,
    designatedSpeaker: speakerEval.designatedSegmentSpeaker,
    sceneCharacter: rawSceneCharacter,
    sceneExpressionOrPose: rawSceneExpressionOrPose,
  };

  const actors: Record<Hybrid25DActorId, Hybrid25DActorSlotState> = {
    kiko: buildBaselineActorSlot(
      "kiko",
      actorVisibility.kiko,
      envConfig.actors.kiko,
      camera.position,
      "none",
      applyListenerInteractionPosture({
        actorId: "kiko",
        visible: actorVisibility.kiko,
        designatedSpeaker: speakerEval.designatedSegmentSpeaker,
        envActors: envConfig.actors,
        currentSec,
        speakerTimeline: safeTimelineList,
        gating: applyHybrid25DActingDirection({
          actorId: "kiko",
          visible: actorVisibility.kiko,
          gating: speakerEval.actors.kiko,
          context: actingContext,
        }),
      })
    ),
    pak_kumis: buildBaselineActorSlot(
      "pak_kumis",
      actorVisibility.pak_kumis,
      envConfig.actors.pak_kumis,
      camera.position,
      pakKumisVariantRes.variant,
      applyListenerInteractionPosture({
        actorId: "pak_kumis",
        visible: actorVisibility.pak_kumis,
        designatedSpeaker: speakerEval.designatedSegmentSpeaker,
        envActors: envConfig.actors,
        currentSec,
        speakerTimeline: safeTimelineList,
        gating: applyHybrid25DActingDirection({
          actorId: "pak_kumis",
          visible: actorVisibility.pak_kumis,
          gating: speakerEval.actors.pak_kumis,
          context: actingContext,
        }),
      })
    ),
    bara: buildBaselineActorSlot(
      "bara",
      actorVisibility.bara,
      envConfig.actors.bara,
      camera.position,
      "none",
      applyListenerInteractionPosture({
        actorId: "bara",
        visible: actorVisibility.bara,
        designatedSpeaker: speakerEval.designatedSegmentSpeaker,
        envActors: envConfig.actors,
        currentSec,
        speakerTimeline: safeTimelineList,
        gating: applyHybrid25DActingDirection({
          actorId: "bara",
          visible: actorVisibility.bara,
          gating: speakerEval.actors.bara,
          context: actingContext,
        }),
      })
    ),
  };

  const rawHighlight =
    typeof activeScene?.highlightText === "string" &&
    activeScene.highlightText.trim().length > 0
      ? activeScene.highlightText.trim()
      : null;

  const usedFallback =
    !hasValidPropsObject ||
    !hasActiveScene ||
    locationMatch.isFallback ||
    envResolution.usedEnvironmentFallback ||
    pakKumisVariantRes.usedVariantFallback ||
    fpsFallback ||
    cameraResult.usedCameraFallback;

  return {
    episode: {
      id: episodeId,
      channelSlug,
      episodeNumber,
      episodeTag: formatDistriklolEpisodeTag(episodeNumber),
      styleType,
    },
    timing: {
      frame: safeFrame,
      fps,
      totalFrames,
      width,
      height,
      currentSec,
      durationSec,
    },
    audio: {
      audioFileName,
      audioStartFrame: 0,
      hasSafeAudio: audioFileName !== null,
    },
    environmentId: envConfig.id,
    environment: envConfig,
    locationMatch,
    sceneIndex: timelineState.sceneIndex,
    totalScenes: timelineArray.length,
    timelineState,
    speaker: {
      activeSpeaker: speakerEval.activeSpeaker,
      resolutionReason: speakerEval.reason,
      rawSceneCharacter,
      hasActiveWord: clonedWord !== null,
    },
    actors,
    camera,
    cameraPreset: cameraResult.activePreset,
    productionCameraState: cameraResult.productionCameraState,
    subtitle: {
      line: clonedLine,
      activeWord: clonedWord,
      activeWordText: clonedWord?.word ?? null,
      activeWordIndex: rawWordResolution.wordIndex,
      activeWordIndexInLine: effectiveActiveWordIndexInLine,
      isSpeaking: clonedWord !== null,
      highlightText: rawHighlight,
      lineResolution,
      wordResolution,
    },
    usedFallback,
  };
}
