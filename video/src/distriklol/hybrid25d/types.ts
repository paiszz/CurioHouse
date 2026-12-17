/**
 * Frame state contracts for the Distriklol Hybrid 2.5D Production Adapter
 * (Increment 3.6A — RenderProps Adapter & Frame State Contracts).
 *
 * Pure TypeScript definitions that reuse existing Production (`contracts.ts`,
 * `locationMatcher.ts`, `shared/timeline.ts`, `shared/subtitles.ts`) and
 * 3D/Rig (`prototype/types.ts`, `prototype/hybrid3d/hybrid3dMath.ts`) types
 * without modifying `RenderProps` (`schemaVersion: 1`).
 */

import type { ChannelSlug, RenderWordTimestamp } from "../../contracts";
import type {
  ActiveSubtitleLineResolution,
  ActiveWordResolution,
  SubtitleLine,
} from "../../shared/subtitles";
import type { ResolvedTimelineFrame } from "../../shared/timeline";
import type {
  DistriklolCameraPreset,
  DistriklolCameraState,
} from "../camera/types";
import type {
  DistriklolEnvironmentId,
  DistriklolLocationMatch,
} from "../locationMatcher";
import type {
  Hybrid3DActorWorldTransform,
  Hybrid3DCameraState,
} from "../prototype/hybrid3d/hybrid3dMath";
import type {
  PrototypeSpeakerId,
  RigFaceState,
  RigPoseState,
} from "../prototype/types";
import type { Hybrid25DEnvironmentConfig } from "./environmentRegistry";

export type Hybrid25DActorId = "kiko" | "pak_kumis" | "bara";

export const HYBRID25D_ACTOR_IDS: readonly Hybrid25DActorId[] = [
  "kiko",
  "pak_kumis",
  "bara",
] as const;

export type Hybrid25DActorRole = "speaker" | "listener" | "idle";

export type PakKumisAccessoryVariant =
  | "satpam"
  | "pak_rt"
  | "pedagang"
  | "bos"
  | "none";

export type Hybrid25DEpisodeIdentity = {
  id: string;
  channelSlug: ChannelSlug;
  episodeNumber: number;
  episodeTag: string;
  styleType: string;
};

export type Hybrid25DTimingState = {
  frame: number;
  fps: number;
  totalFrames: number;
  width: number;
  height: number;
  currentSec: number;
  durationSec: number;
};

export type Hybrid25DAudioState = {
  audioFileName: string | null;
  /** Production episodes always start at frame 0 (no prototype slice offset). */
  audioStartFrame: 0;
  hasSafeAudio: boolean;
};

export type Hybrid25DSpeakerResolutionReason =
  | "verified_actor"
  | "no_verified_source"
  | "no_speaker_segment"
  | "narrator_or_voiceover"
  | "unknown_speaker"
  | "ambiguous_speaker"
  | "conflicting_speakers"
  | "unverified_segment"
  | "no_active_word"
  | "speaker_not_in_cast";

/**
 * Verified speaker attribution segment in composition time (`seconds`).
 *
 * NOTE: Production `RenderProps` (`schemaVersion: 1`) does NOT contain speaker
 * diarization (`timeline[].character` is visual cast; `scene.assets.characterId`
 * is visual asset ID with default fallback to `kiko`; `words[]` has word
 * boundaries only). Speaker gating only activates lip-sync when an explicit,
 * verified speaker source is supplied here; otherwise it fails closed to `"none"`.
 */
export type Hybrid25DSpeakerSegment = {
  speaker: string;
  startSec: number;
  endSec: number;
  /** Defaults to `true` when omitted; explicitly setting `false` fails closed. */
  verified?: boolean;
};

export type Hybrid25DFrameOptions = {
  speakerTimeline?: readonly Hybrid25DSpeakerSegment[] | null;
  /** Optional verified Pak Kumis accessory override (`satpam | pak_rt | pedagang | bos`). */
  pakKumisAccessoryVariant?: string | null;
  /**
   * Optional explicit scene actor presence list (`kiko`, `pak_kumis`, `bara`).
   * Decouples actor visibility from per-frame speaker/word activity so actors
   * never vanish during inter-word pauses.
   */
  visibleActors?: readonly Hybrid25DActorId[] | null;
};

export type Hybrid25DSpeakerState = {
  /** Verified active speaker (`"kiko" | "pak_kumis" | "bara"`), or `"none"` (fail-closed). */
  activeSpeaker: PrototypeSpeakerId;
  /** Traceable reason why `activeSpeaker` was resolved or failed closed. */
  resolutionReason: Hybrid25DSpeakerResolutionReason;
  rawSceneCharacter: string | null;
  hasActiveWord: boolean;
};

export type Hybrid25DActorSlotState = {
  actorId: Hybrid25DActorId;
  visible: boolean;
  isSpeaking: boolean;
  role: Hybrid25DActorRole;
  accessoryVariant: PakKumisAccessoryVariant;
  expression: string;
  gesture: string;
  pose: RigPoseState;
  face: RigFaceState;
  transform: Hybrid3DActorWorldTransform;
};

export type Hybrid25DSubtitleState = {
  line: SubtitleLine | null;
  activeWord: RenderWordTimestamp | null;
  activeWordText: string | null;
  activeWordIndex: number;
  activeWordIndexInLine: number;
  isSpeaking: boolean;
  highlightText: string | null;
  lineResolution: ActiveSubtitleLineResolution;
  wordResolution: ActiveWordResolution;
};

export type Hybrid25DFrameState = {
  episode: Hybrid25DEpisodeIdentity;
  timing: Hybrid25DTimingState;
  audio: Hybrid25DAudioState;
  environmentId: DistriklolEnvironmentId;
  environment: Hybrid25DEnvironmentConfig;
  locationMatch: DistriklolLocationMatch;
  sceneIndex: number;
  totalScenes: number;
  timelineState: ResolvedTimelineFrame;
  speaker: Hybrid25DSpeakerState;
  actors: Record<Hybrid25DActorId, Hybrid25DActorSlotState>;
  camera: Hybrid3DCameraState;
  cameraPreset: DistriklolCameraPreset;
  productionCameraState: DistriklolCameraState;
  subtitle: Hybrid25DSubtitleState;
  usedFallback: boolean;
};
