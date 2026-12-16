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

export type Hybrid25DSpeakerState = {
  /** Safe baseline speaker ID (`"none"` in 3.6A; full automatic gating lands in 3.6B). */
  activeSpeaker: PrototypeSpeakerId;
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
  locationMatch: DistriklolLocationMatch;
  sceneIndex: number;
  totalScenes: number;
  timelineState: ResolvedTimelineFrame;
  speaker: Hybrid25DSpeakerState;
  actors: Record<Hybrid25DActorId, Hybrid25DActorSlotState>;
  camera: Hybrid3DCameraState;
  subtitle: Hybrid25DSubtitleState;
  usedFallback: boolean;
};
