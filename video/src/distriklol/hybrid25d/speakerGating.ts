/**
 * Fail-Closed Automatic Speaker Gating & Nonverbal Listener Reaction Module
 * for Distriklol Hybrid 2.5D Engine (Increment 3.6B).
 *
 * Verified Production semantics (from `prompts.ts`, `asset_resolver.py`, `contracts.ts`):
 * - `timeline[].character` is a visual cast label from Rohan, NOT speaker diarization.
 * - `scene.assets.characterId` is a visual asset ID that falls back to `"kiko"`
 *   (`usedCharacterFallback: true`) for narrators/unknown characters — NEVER trustworthy
 *   as speaker identity.
 * - `props.words` (Edge-TTS `timestamps.json`) provides word boundaries only, with NO
 *   speaker diarization and NO phoneme timestamps.
 *
 * Fail-closed guarantee:
 * - Without an explicit verified `speakerTimeline`, `activeSpeaker` is ALWAYS `"none"`
 *   and all characters stay `"REST"` even when subtitles are active.
 * - Narrator, voiceover, unknown, ambiguous (multi-actor), unverified, or conflicting
 *   overlapping segments ALWAYS resolve to `"none"` (all actors `"REST"`).
 * - At most ONE actor can ever have `isSpeaking = true` on any frame.
 */

import type { RenderWordTimestamp } from "../../contracts";
import { easeOutCubic } from "../../shared/easing";
import { evaluateGesturePose } from "../prototype/poseLibrary";
import type {
  EyeGazeTarget,
  PrototypeSpeakerId,
  RigFaceState,
  RigPoseState,
  SpeakerSegment,
} from "../prototype/types";
import {
  VISEME_EPSILON_SEC,
  evaluateActorVisemeAtFrame,
  evaluateAutoBlink,
  evaluateEyeGaze,
} from "../prototype/visemeMapper";
import {
  HYBRID25D_ACTOR_IDS,
  type Hybrid25DActorId,
  type Hybrid25DActorRole,
  type Hybrid25DSpeakerResolutionReason,
  type Hybrid25DSpeakerSegment,
} from "./types";

export const SPEAKER_TRANSITION_BLEND_SEC = 0.26;

const MULTI_SPEAKER_DELIMITER_RE = /(?:\s+(?:dan|and|atau|or|vs|versus)\s+|[,&/+|;])/;

const NARRATOR_TOKENS = new Set<string>([
  "narrator",
  "narator",
  "voiceover",
  "voice over",
  "vo",
  "narasi",
  "none",
]);

const ACTOR_SEEDS: Readonly<Record<Hybrid25DActorId, number>> = {
  kiko: 17,
  pak_kumis: 41,
  bara: 67,
};

/** Horizontal stage ordering used strictly for nonverbal listener eye-gaze direction. */
const ACTOR_STAGE_ORDER: Readonly<Record<Hybrid25DActorId, number>> = {
  kiko: -1,
  bara: 0,
  pak_kumis: 1,
};

type ParsedSpeakerIdentity =
  | { kind: "actor"; actorId: Hybrid25DActorId }
  | { kind: "narrator" }
  | { kind: "ambiguous" }
  | { kind: "unknown" };

function normalizeSpeakerToken(raw: unknown): string {
  if (typeof raw !== "string") {
    return "";
  }
  return raw
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");
}

/**
 * Strictly classifies a speaker label. Never guesses from unknown/ambiguous strings.
 */
export function classifySpeakerLabel(raw: unknown): ParsedSpeakerIdentity {
  if (typeof raw !== "string") {
    return { kind: "unknown" };
  }
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) {
    return { kind: "unknown" };
  }

  // Reject multi-speaker / compound labels immediately as ambiguous
  if (MULTI_SPEAKER_DELIMITER_RE.test(trimmed)) {
    return { kind: "ambiguous" };
  }

  const normalized = normalizeSpeakerToken(trimmed);
  if (!normalized) {
    return { kind: "unknown" };
  }

  if (NARRATOR_TOKENS.has(normalized)) {
    return { kind: "narrator" };
  }
  if (normalized === "kiko") {
    return { kind: "actor", actorId: "kiko" };
  }
  if (normalized === "pak kumis") {
    return { kind: "actor", actorId: "pak_kumis" };
  }
  if (normalized === "bara") {
    return { kind: "actor", actorId: "bara" };
  }

  return { kind: "unknown" };
}

function isValidSpeakerSegment(
  seg: unknown
): seg is Hybrid25DSpeakerSegment {
  if (!seg || typeof seg !== "object") {
    return false;
  }
  const s = seg as Record<string, unknown>;
  return (
    typeof s.speaker === "string" &&
    typeof s.startSec === "number" &&
    Number.isFinite(s.startSec) &&
    s.startSec >= 0 &&
    typeof s.endSec === "number" &&
    Number.isFinite(s.endSec) &&
    s.endSec > s.startSec
  );
}

export type ResolvedSpeakerDecision = {
  activeSpeaker: PrototypeSpeakerId;
  reason: Hybrid25DSpeakerResolutionReason;
  segmentElapsedSec: number;
  verifiedSegments: readonly SpeakerSegment[];
};

/**
 * Resolves the verified active speaker at `currentSec` with strict fail-closed semantics:
 * - No verified timeline -> `"none"` (`no_verified_source`)
 * - Touching consecutive segments (`segA.endSec === segB.startSec`) use half-open `[start, end)`
 *   so clean speaker handoffs never trigger false overlap conflicts.
 * - Truly overlapping segments with conflicting/different speakers -> `"none"` (`conflicting_speakers`).
 * - Any narrator/voiceover/unverified/ambiguous/unknown active segment -> `"none"`.
 */
export function resolveVerifiedSpeakerAtSeconds(
  speakerTimeline: readonly Hybrid25DSpeakerSegment[] | null | undefined,
  currentSec: number,
  audioDurationSec?: number
): ResolvedSpeakerDecision {
  if (!Array.isArray(speakerTimeline) || speakerTimeline.length === 0) {
    return {
      activeSpeaker: "none",
      reason: "no_verified_source",
      segmentElapsedSec: 0,
      verifiedSegments: [],
    };
  }

  const safeSec =
    typeof currentSec === "number" && Number.isFinite(currentSec) && currentSec >= 0
      ? currentSec
      : 0;

  const hasAudioBound =
    typeof audioDurationSec === "number" &&
    Number.isFinite(audioDurationSec) &&
    audioDurationSec > 0;

  const validSegments = speakerTimeline.filter(
    (seg) =>
      isValidSpeakerSegment(seg) &&
      (!hasAudioBound || seg.endSec <= audioDurationSec + VISEME_EPSILON_SEC)
  );
  if (validSegments.length === 0) {
    return {
      activeSpeaker: "none",
      reason: "no_verified_source",
      segmentElapsedSec: 0,
      verifiedSegments: [],
    };
  }

  // Collect all segments active at `safeSec` (respecting touching half-open handoffs)
  const matching: Hybrid25DSpeakerSegment[] = [];
  for (let i = 0; i < validSegments.length; i += 1) {
    const seg = validSegments[i];
    const hasTouchingSuccessor = validSegments.some(
      (other, otherIdx) =>
        otherIdx !== i &&
        Math.abs(other.startSec - seg.endSec) <= VISEME_EPSILON_SEC
    );

    const withinStart = safeSec >= seg.startSec - VISEME_EPSILON_SEC;
    const withinEnd = hasTouchingSuccessor
      ? safeSec < seg.endSec - VISEME_EPSILON_SEC
      : safeSec <= seg.endSec + VISEME_EPSILON_SEC;

    if (withinStart && withinEnd) {
      matching.push(seg);
    }
  }

  if (matching.length === 0) {
    return {
      activeSpeaker: "none",
      reason: "no_speaker_segment",
      segmentElapsedSec: 0,
      verifiedSegments: [],
    };
  }

  // Evaluate every matching segment to catch unverified, ambiguous, narrator, or conflicting identities
  const resolvedActors = new Set<Hybrid25DActorId>();
  let sawNarrator = false;
  let sawAmbiguous = false;
  let sawUnknown = false;
  let sawUnverified = false;

  for (const seg of matching) {
    if (seg.verified === false) {
      sawUnverified = true;
      continue;
    }
    const parsed = classifySpeakerLabel(seg.speaker);
    if (parsed.kind === "actor") {
      resolvedActors.add(parsed.actorId);
    } else if (parsed.kind === "narrator") {
      sawNarrator = true;
    } else if (parsed.kind === "ambiguous") {
      sawAmbiguous = true;
    } else {
      sawUnknown = true;
    }
  }

  // Conflicting overlapping segments (e.g. two actors, or actor + narrator/unknown) -> fail closed
  if (
    resolvedActors.size > 1 ||
    (resolvedActors.size === 1 && (sawNarrator || sawAmbiguous || sawUnknown || sawUnverified))
  ) {
    return {
      activeSpeaker: "none",
      reason: "conflicting_speakers",
      segmentElapsedSec: 0,
      verifiedSegments: [],
    };
  }

  if (sawUnverified) {
    return {
      activeSpeaker: "none",
      reason: "unverified_segment",
      segmentElapsedSec: 0,
      verifiedSegments: [],
    };
  }

  if (sawAmbiguous) {
    return {
      activeSpeaker: "none",
      reason: "ambiguous_speaker",
      segmentElapsedSec: 0,
      verifiedSegments: [],
    };
  }

  if (sawNarrator) {
    return {
      activeSpeaker: "none",
      reason: "narrator_or_voiceover",
      segmentElapsedSec: 0,
      verifiedSegments: [],
    };
  }

  if (sawUnknown || resolvedActors.size !== 1) {
    return {
      activeSpeaker: "none",
      reason: "unknown_speaker",
      segmentElapsedSec: 0,
      verifiedSegments: [],
    };
  }

  const chosenActor = Array.from(resolvedActors)[0];
  const primarySeg = matching[0];
  const segmentElapsedSec = Math.max(0, safeSec - primarySeg.startSec);

  return {
    activeSpeaker: chosenActor,
    reason: "verified_actor",
    segmentElapsedSec,
    verifiedSegments: [
      {
        actorId: chosenActor,
        startSec: primarySeg.startSec,
        endSec: primarySeg.endSec,
      },
    ],
  };
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function round3(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const r = Math.round(value * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
}

function blendPose(from: RigPoseState, to: RigPoseState, t: number): RigPoseState {
  const k = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 1));
  return {
    torsoTiltDeg: round3(lerp(from.torsoTiltDeg, to.torsoTiltDeg, k)),
    torsoTranslateY: round3(lerp(from.torsoTranslateY, to.torsoTranslateY, k)),
    squashX: round3(lerp(from.squashX, to.squashX, k)),
    stretchY: round3(lerp(from.stretchY, to.stretchY, k)),
    headTiltDeg: round3(lerp(from.headTiltDeg, to.headTiltDeg, k)),
    headTranslateY: round3(lerp(from.headTranslateY, to.headTranslateY, k)),
    leftUpperArmDeg: round3(lerp(from.leftUpperArmDeg, to.leftUpperArmDeg, k)),
    leftForearmDeg: round3(lerp(from.leftForearmDeg, to.leftForearmDeg, k)),
    rightUpperArmDeg: round3(lerp(from.rightUpperArmDeg, to.rightUpperArmDeg, k)),
    rightForearmDeg: round3(lerp(from.rightForearmDeg, to.rightForearmDeg, k)),
    leftThighDeg: round3(lerp(from.leftThighDeg, to.leftThighDeg, k)),
    leftShinDeg: round3(lerp(from.leftShinDeg, to.leftShinDeg, k)),
    rightThighDeg: round3(lerp(from.rightThighDeg, to.rightThighDeg, k)),
    rightShinDeg: round3(lerp(from.rightShinDeg, to.rightShinDeg, k)),
    drawstringSwayDeg: round3(lerp(from.drawstringSwayDeg, to.drawstringSwayDeg, k)),
  };
}

function computeListenerGazeTarget(
  actorId: Hybrid25DActorId,
  speakerId: Hybrid25DActorId
): EyeGazeTarget {
  const delta = ACTOR_STAGE_ORDER[speakerId] - ACTOR_STAGE_ORDER[actorId];
  if (delta > 0) {
    return { x: 0.65, y: 0 };
  }
  if (delta < 0) {
    return { x: -0.65, y: 0 };
  }
  return { x: 0, y: 0 };
}

export type EvaluatedActorGating = {
  role: Hybrid25DActorRole;
  isSpeaking: boolean;
  gesture: string;
  pose: RigPoseState;
  face: RigFaceState;
};

export type SpeakerGatingEvaluationResult = {
  activeSpeaker: PrototypeSpeakerId;
  /**
   * Verified segment owner at `currentSec` even during brief inter-word pauses
   * (`no_active_word`). Used ONLY for camera focus continuity — NEVER activates
   * mouth/visemes or overrides fail-closed `activeSpeaker`.
   */
  designatedSegmentSpeaker: Hybrid25DActorId | null;
  reason: Hybrid25DSpeakerResolutionReason;
  actors: Record<Hybrid25DActorId, EvaluatedActorGating>;
};

/**
 * Evaluates deterministic speaker gating, viseme assignment (reusing `visemeMapper.ts`),
 * smooth pose transitions (reusing `poseLibrary.ts`), and nonverbal listener gaze
 * for all 3 actors (`kiko`, `pak_kumis`, `bara`).
 */
export function evaluateHybrid25DSpeakerGating(params: {
  frame: number;
  fps: number;
  currentSec: number;
  words: readonly RenderWordTimestamp[];
  speakerTimeline: readonly Hybrid25DSpeakerSegment[] | null | undefined;
  audioDurationSec?: number;
  visibleActors?: Readonly<Record<Hybrid25DActorId, boolean>>;
}): SpeakerGatingEvaluationResult {
  const decision = resolveVerifiedSpeakerAtSeconds(
    params.speakerTimeline,
    params.currentSec,
    params.audioDurationSec
  );

  const rawVerifiedSpeakerActor: Hybrid25DActorId | null =
    decision.activeSpeaker === "kiko" ||
    decision.activeSpeaker === "pak_kumis" ||
    decision.activeSpeaker === "bara"
      ? decision.activeSpeaker
      : null;

  // Fail-closed cast gate: a verified speaker NOT present in the active scene's
  // visibleActors cast MUST NOT activate visemes or become activeSpeaker.
  const speakerBlockedByCast =
    rawVerifiedSpeakerActor !== null &&
    params.visibleActors !== undefined &&
    !params.visibleActors[rawVerifiedSpeakerActor];

  const verifiedSpeakerActor: Hybrid25DActorId | null = speakerBlockedByCast
    ? null
    : rawVerifiedSpeakerActor;

  let anyActorActivelySpeaking = false;
  const result = {} as Record<Hybrid25DActorId, EvaluatedActorGating>;

  for (const actorId of HYBRID25D_ACTOR_IDS) {
    const isDesignatedSpeaker = verifiedSpeakerActor === actorId;
    const visemeEval = isDesignatedSpeaker
      ? evaluateActorVisemeAtFrame({
          actorId,
          frame: params.frame,
          fps: params.fps,
          words: params.words,
          speakerTimeline: decision.verifiedSegments,
          expression: "datar",
        })
      : {
          viseme: "REST" as const,
          isSpeaking: false,
          jawOpen: 0,
          activeSpeaker: decision.activeSpeaker,
          activeWord: null,
        };

    // Strict guarantee: non-designated actors NEVER speak and NEVER get an active viseme
    const isSpeaking = isDesignatedSpeaker && visemeEval.isSpeaking;
    const viseme = isSpeaking ? visemeEval.viseme : "REST";
    const jawOpen = isSpeaking ? visemeEval.jawOpen : 0;
    if (isSpeaking) {
      anyActorActivelySpeaking = true;
    }

    const role: Hybrid25DActorRole = isSpeaking
      ? "speaker"
      : verifiedSpeakerActor !== null && !isDesignatedSpeaker
        ? "listener"
        : "idle";

    const idlePose = evaluateGesturePose({
      gesture: "idle_breathe",
      timeSec: params.currentSec,
      beatLocalSec: params.currentSec,
      isSpeaking: false,
    });

    let pose: RigPoseState = idlePose;
    let gesture = "idle_breathe";

    if (isSpeaking) {
      const talkPose = evaluateGesturePose({
        gesture: "talk_explain",
        timeSec: params.currentSec,
        beatLocalSec: decision.segmentElapsedSec,
        isSpeaking: true,
      });
      const blendT =
        decision.segmentElapsedSec < SPEAKER_TRANSITION_BLEND_SEC
          ? easeOutCubic(decision.segmentElapsedSec / SPEAKER_TRANSITION_BLEND_SEC)
          : 1;
      pose = blendPose(idlePose, talkPose, blendT);
      gesture = "talk_explain";
    }

    const gazeTarget: EyeGazeTarget =
      role === "listener" && verifiedSpeakerActor !== null
        ? computeListenerGazeTarget(actorId, verifiedSpeakerActor)
        : { x: 0, y: 0 };

    const gaze =
      role === "listener"
        ? evaluateEyeGaze({
            target: gazeTarget,
            frame: params.frame,
            fps: params.fps,
          })
        : { x: 0, y: 0 };

    const blinkProgress = evaluateAutoBlink({
      frame: params.frame,
      fps: params.fps,
      expression: "datar",
      actorSeed: ACTOR_SEEDS[actorId],
    });

    const face: RigFaceState = {
      expression: "datar",
      viseme,
      jawOpen,
      blinkProgress,
      gaze,
      showSweat: false,
      showShockLines: false,
    };

    result[actorId] = {
      role,
      isSpeaking,
      gesture,
      pose,
      face,
    };
  }

  // If a verified speaker segment exists at currentSec, but no active word timestamp
  // covers this frame (gap between words), report activeSpeaker = "none" / "no_active_word"
  // so speaker state and actor isSpeaking stay 100% consistent.
  const effectiveReason: Hybrid25DSpeakerResolutionReason = speakerBlockedByCast
    ? "speaker_not_in_cast"
    : verifiedSpeakerActor !== null && !anyActorActivelySpeaking
      ? "no_active_word"
      : decision.reason;

  const effectiveActiveSpeaker: PrototypeSpeakerId =
    verifiedSpeakerActor !== null && anyActorActivelySpeaking
      ? verifiedSpeakerActor
      : "none";

  // During word gaps inside a speaker segment, revert listener roles to idle cleanly
  if (effectiveActiveSpeaker === "none") {
    for (const actorId of HYBRID25D_ACTOR_IDS) {
      if (result[actorId].role === "listener") {
        result[actorId].role = "idle";
        result[actorId].face.gaze = { x: 0, y: 0 };
      }
    }
  }

  return {
    activeSpeaker: effectiveActiveSpeaker,
    designatedSegmentSpeaker: verifiedSpeakerActor,
    reason: effectiveReason,
    actors: result,
  };
}
