import type { ChannelStyleType, Json } from "@/lib/supabase/types";

/**
 * Dynamic Channel DNA sourced from `public.channels` in Supabase.
 * Prompt templates MUST read channel characteristics from this contract
 * rather than hardcoding channel-specific lore or characters.
 */
export interface ChannelDna {
  slug: string;
  name: string;
  styleType: ChannelStyleType;
  tonePrompt: string;
  voiceId: string;
  characterManifest: Json;
}

export interface PromptPair {
  systemPrompt: string;
  userPrompt: string;
}

// ============================================================================
// 1. Nolan — Research & Ideas (Anti-Duplicate Memory)
// ============================================================================

export interface ExistingIdeaReference {
  title: string;
  summary?: string;
}

export interface NolanInput {
  channelDna: ChannelDna;
  topicOrReference?: {
    topic?: string;
    sourceUrl?: string;
    referenceNotes?: string;
  };
  existingIdeaHistory: readonly ExistingIdeaReference[];
  desiredCount?: 3 | 4 | 5;
}

export interface NolanDuplicateIndicator {
  normalizedTitle: string;
  isPotentialDuplicate: boolean;
  matchedExistingTitle: string | null;
  duplicateReason: string | null;
}

export interface NolanIdeaItem {
  title: string;
  summary: string;
  sourceReference: string | null;
  relevanceReason: string;
  duplicateCheck: NolanDuplicateIndicator;
}

export interface NolanOutput {
  ideas: NolanIdeaItem[];
}

// ============================================================================
// 2. Tifa — Scriptwriter (3 Hooks A/B/C + Scoring + 45–60s Script)
// ============================================================================

export type HookLabel = "A" | "B" | "C";

export interface TifaInput {
  channelDna: ChannelDna;
  selectedIdea: {
    title: string;
    summary: string;
    sourceReference?: string | null;
  };
  targetDurationSec?: {
    min: number;
    max: number;
  };
}

export interface TifaHookOption {
  label: HookLabel;
  text: string;
  score: number;
  rationale: string;
  isWinner: boolean;
}

export type DialogueSpeaker = RohanVisibleActorId | "narrator";

export interface DialogueTurn {
  speaker: DialogueSpeaker;
  text: string;
}

export interface TifaOutput {
  hooks: [TifaHookOption, TifaHookOption, TifaHookOption];
  selectedHookLabel: HookLabel;
  hookScore: number;
  hypeScore: number;
  estimatedDurationSec: number;
  fullScript: string;
  dialogueTurns?: DialogueTurn[];
}

// ============================================================================
// 3. Rohan — Visual Director (Structured Storyboard, 1–3s Hard Cuts)
// ============================================================================

export interface RohanInput {
  channelDna: ChannelDna;
  finalScript: string;
  availableAssets: {
    characters: readonly string[];
    propsOrLocations?: readonly string[];
  };
}

export type RohanCameraPreset =
  | "static"
  | "wide_shot"
  | "medium_shot"
  | "close_up"
  | "slow_zoom_in"
  | "slow_zoom_out"
  | "pan_left"
  | "pan_right"
  | "snap_zoom_in"
  | "reaction_shake"
  | "off_center_left"
  | "off_center_right";

export type RohanCameraShotType = "wide" | "medium" | "close_up" | "reaction";

export type RohanCameraTarget =
  | "character_center"
  | "character_face"
  | "environment_wide"
  | "left_third"
  | "right_third";

export type RohanCameraEasing =
  | "linear"
  | "ease_out_cubic"
  | "ease_in_out_sine"
  | "snap_out";

export type RohanCharacterFraming = "center" | "left" | "right";

export type RohanCameraTransition = "hard_cut" | "punch_cut";

export interface RohanCameraSubBeat {
  atProgress: number;
  preset: RohanCameraPreset;
  durationSec?: number;
}

/**
 * Optional Distriklol camera plan mirroring the canonical contract in
 * `video/src/distriklol/camera/types.ts`, `worker/src/ekko/contracts.py`,
 * and `docs/BLUEPRINT.md` (§10.4).
 */
export interface RohanCameraPlan {
  shotType?: RohanCameraShotType;
  preset?: RohanCameraPreset;
  target?: RohanCameraTarget;
  movementDurationSec?: number;
  easing?: RohanCameraEasing;
  holdRatio?: number;
  characterFraming?: RohanCharacterFraming;
  transition?: RohanCameraTransition;
  subBeats?: RohanCameraSubBeat[];
}

export type RohanVisibleActorId = "kiko" | "pak_kumis" | "bara";

export interface RohanSceneItem {
  timeRange: string;
  durationSec: number;
  location: string;
  character: string;
  expressionOrPose: string;
  camera: string;
  highlightText: string;
  cameraPlan?: RohanCameraPlan;
  visibleActors?: RohanVisibleActorId[];
}

export interface RohanOutput {
  scenes: RohanSceneItem[];
}

// ============================================================================
// 4. Evelyn — Social Media Manager (4-Platform Metadata Package)
// ============================================================================

export interface EvelynInput {
  channelDna: ChannelDna;
  finalScript: string;
  episodeInfo: {
    episodeCode: string;
    episodeTitle: string;
    durationSec?: number;
  };
}

export interface EvelynYouTubeShortsPackage {
  seoTitle: string;
  caption: string;
  hashtags: string[];
}

export interface EvelynSocialCaptionPackage {
  caption: string;
  hashtags: string[];
}

export interface EvelynOutput {
  youtubeShorts: EvelynYouTubeShortsPackage;
  tiktok: EvelynSocialCaptionPackage;
  instagramReels: EvelynSocialCaptionPackage;
  facebookReels: EvelynSocialCaptionPackage;
}

/**
 * Row shape directly compatible with `episodes.captions_json` & `studio-adapter.ts`.
 */
export interface SerializedPlatformCaption {
  platform:
    | "YouTube Shorts"
    | "TikTok"
    | "Instagram Reels"
    | "Facebook Reels";
  title?: string;
  caption: string;
  hashtags: string;
}
