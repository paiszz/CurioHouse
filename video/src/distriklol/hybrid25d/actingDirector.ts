/**
 * Deterministic Expressive Acting & Gesture Director for Distriklol Hybrid 2.5D
 * (Increment 3.6M-G-G — Expressive Character Animation & Gesture Variation).
 *
 * Pure TypeScript (zero React hooks, DOM, randomness, or frame-order accumulation).
 *
 * Strict guarantees:
 * - Never alters `isSpeaking`, `role`, or `face.viseme` (speaker gating & 8-viseme
 *   mouth animation remain 100% controlled by `speakerGating.ts` / `visemeMapper.ts`).
 * - Expression resolution priority:
 *     1. Explicit valid `activeScene.expressionOrPose` (for matching target actor).
 *     2. Conservative rule-based dialogue cues (only when non-contradictory and unambiguous).
 *     3. Neutral `"datar"` fallback when context is missing, ambiguous, narrator, or unknown.
 * - Character-differentiated gestures reusing `evaluateGesturePose()` (`poseLibrary.ts`)
 *   with smooth C0 transitions and non-continuous gesture pacing.
 * - Timestamp-deterministic idle breathing phase offsets per character.
 */

import type { RenderWordTimestamp } from "../../contracts";
import { evaluateGesturePose } from "../prototype/poseLibrary";
import type {
  KikoExpressionId,
  KikoGestureId,
  RigFaceState,
  RigPoseState,
} from "../prototype/types";
import { classifySpeakerLabel } from "./speakerGating";
import type {
  Hybrid25DActorId,
  Hybrid25DActorRole,
  Hybrid25DSpeakerSegment,
} from "./types";

/** Timestamp-deterministic breathing phase offsets (seconds) so actors never breathe in unison. */
export const ACTOR_IDLE_PHASE_OFFSET_SEC: Readonly<Record<Hybrid25DActorId, number>> = {
  kiko: 0.0,
  pak_kumis: 1.7,
  bara: 3.3,
};

export const ACTING_POSE_BLEND_SEC = 0.28;

export type EvaluatedActorGatingSlice = {
  role: Hybrid25DActorRole;
  isSpeaking: boolean;
  gesture: string;
  pose: RigPoseState;
  face: RigFaceState;
};

export type ActingDirectorContext = {
  currentSec: number;
  words: readonly RenderWordTimestamp[];
  speakerTimeline: readonly Hybrid25DSpeakerSegment[];
  designatedSpeaker: Hybrid25DActorId | null;
  sceneCharacter: string | null;
  sceneExpressionOrPose: string | null;
};

export type ResolvedActorExpression = {
  expression: KikoExpressionId;
  showSweat: boolean;
  showShockLines: boolean;
  isFirmRuleCue: boolean;
  isExplicitShockCue: boolean;
};

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) {
    return min;
  }
  return Math.max(min, Math.min(max, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * clamp(t, 0, 1);
}

function easeInOutSine(t: number): number {
  const k = clamp(t, 0, 1);
  return 0.5 - 0.5 * Math.cos(Math.PI * k);
}

function round3(v: number): number {
  if (!Number.isFinite(v)) {
    return 0;
  }
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
}

function blendPose(from: RigPoseState, to: RigPoseState, t: number): RigPoseState {
  const k = clamp(t, 0, 1);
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

/**
 * Priority 1: Parses explicit storyboard `activeScene.expressionOrPose` into a
 * supported canonical expression, or `null` if neutral/unspecified/ambiguous.
 */
export function parseStoryboardExpressionCue(
  rawExpressionOrPose: string | null | undefined
): {
  expression: KikoExpressionId;
  isExplicitShock: boolean;
  isFirmCue: boolean;
} | null {
  if (typeof rawExpressionOrPose !== "string") {
    return null;
  }
  const norm = rawExpressionOrPose.trim().toLowerCase();
  if (!norm) {
    return null;
  }
  if (/\b(kaget|melotot|terkejut|shock|panik)\b/.test(norm)) {
    return { expression: "kaget", isExplicitShock: true, isFirmCue: false };
  }
  if (/\b(bingung|heran|curiga|geleng|ragu|bertanya)\b/.test(norm)) {
    return { expression: "bingung", isExplicitShock: false, isFirmCue: false };
  }
  if (/\b(senyum|pede|smug|sinis|bangga|santai_senyum)\b/.test(norm)) {
    return { expression: "senyum", isExplicitShock: false, isFirmCue: false };
  }
  if (/\b(tegas|serius|wibawa|marah_tegas)\b/.test(norm)) {
    return { expression: "datar", isExplicitShock: false, isFirmCue: true };
  }
  if (/\b(datar|netral|neutral|deadpan|malas)\b/.test(norm)) {
    return { expression: "datar", isExplicitShock: false, isFirmCue: false };
  }
  return null;
}

function findActiveSpeakerSegment(
  speakerTimeline: readonly Hybrid25DSpeakerSegment[],
  actorId: Hybrid25DActorId,
  currentSec: number
): Hybrid25DSpeakerSegment | null {
  for (const seg of speakerTimeline) {
    if (!seg || seg.verified === false) {
      continue;
    }
    const parsed = classifySpeakerLabel(seg.speaker);
    if (
      parsed.kind === "actor" &&
      parsed.actorId === actorId &&
      currentSec >= seg.startSec - 1e-4 &&
      currentSec <= seg.endSec + 1e-4
    ) {
      return seg;
    }
  }
  return null;
}

function extractTurnText(
  words: readonly RenderWordTimestamp[],
  seg: Hybrid25DSpeakerSegment | null
): string {
  if (!seg || !Array.isArray(words) || words.length === 0) {
    return "";
  }
  const tokens: string[] = [];
  for (const w of words) {
    if (!w || typeof w.word !== "string") {
      continue;
    }
    const mid = (w.startSec + w.endSec) / 2;
    if (mid >= seg.startSec - 1e-4 && mid <= seg.endSec + 1e-4) {
      tokens.push(w.word.trim());
    }
  }
  return tokens.join(" ");
}

/**
 * Priority 2: Conservative, multi-word / explicit-interjection dialogue cue analysis.
 * Ambiguous standalone words (`kok`, `gratis`, `tenang`, `betul`) NEVER trigger an
 * emotion by themselves without corroborating context.
 */
export function evaluateConservativeDialogueCue(
  turnText: string,
  actorId: Hybrid25DActorId
): {
  expression: KikoExpressionId;
  isExplicitShock: boolean;
  isFirmCue: boolean;
} | null {
  const norm = turnText.trim().toLowerCase();
  if (!norm) {
    return null;
  }

  // Explicit shock interjections (unambiguous)
  if (/\b(hah|waduh|astaga|buset|gawat)\b/.test(norm) || /\?!/.test(norm)) {
    return { expression: "kaget", isExplicitShock: true, isFirmCue: false };
  }

  // Explicit questioning / skeptical phrases
  if (
    /\b(eh\s+tunggu|tunggu\s+sebentar|bukannya|kenapa|gimana|masa\s+sih)\b/.test(norm) ||
    /\?/.test(norm)
  ) {
    return { expression: "bingung", isExplicitShock: false, isFirmCue: false };
  }

  // Firm/rule-explaining context for Pak Kumis (requires rule/condition words, not bare "betul")
  if (
    actorId === "pak_kumis" &&
    /\b(syaratnya|harus|aturan|portal|wajib|dilarang)\b/.test(norm)
  ) {
    return { expression: "datar", isExplicitShock: false, isFirmCue: true };
  }

  // Reassuring / upbeat treat phrase (requires explicit treat/celebration context, not bare "tenang"/"gratis")
  if (/\b(traktir|langsung\s+saya\s+traktir|siap\s+bos|mantap\s+banget)\b/.test(norm)) {
    return { expression: "senyum", isExplicitShock: false, isFirmCue: false };
  }

  return null;
}

/**
 * Resolves deterministic expression for an actor using strict priority:
 *   1. Explicit valid `activeScene.expressionOrPose` (when targeting this actor).
 *   2. Conservative dialogue cue (only if non-contradictory with storyboard).
 *   3. Selective character-appropriate listener reaction (when another actor speaks with clear cue).
 *   4. Neutral `"datar"` fallback.
 */
export function resolveActorExpressionForFrame(
  actorId: Hybrid25DActorId,
  ctx: ActingDirectorContext
): ResolvedActorExpression {
  const neutral: ResolvedActorExpression = {
    expression: "datar",
    showSweat: false,
    showShockLines: false,
    isFirmRuleCue: false,
    isExplicitShockCue: false,
  };

  // Narrator / no designated speaker -> stay neutral unless explicit storyboard cue matches scene character
  const sceneTargetParsed = classifySpeakerLabel(ctx.sceneCharacter);
  const storyboardTargetsActor =
    sceneTargetParsed.kind === "actor" && sceneTargetParsed.actorId === actorId;
  const storyboardCue = storyboardTargetsActor
    ? parseStoryboardExpressionCue(ctx.sceneExpressionOrPose)
    : null;

  if (ctx.designatedSpeaker === null) {
    return neutral;
  }

  // Case A: This actor is the designated speaker of the active verified segment
  if (ctx.designatedSpeaker === actorId) {
    const activeSeg = findActiveSpeakerSegment(
      ctx.speakerTimeline,
      actorId,
      ctx.currentSec
    );
    const turnText = extractTurnText(ctx.words, activeSeg);
    const dialogueCue = evaluateConservativeDialogueCue(turnText, actorId);
    const segElapsed = activeSeg ? Math.max(0, ctx.currentSec - activeSeg.startSec) : 0;

    // Priority 1: Explicit non-neutral storyboard cue wins (no contradiction allowed)
    let chosen: {
      expression: KikoExpressionId;
      isExplicitShock: boolean;
      isFirmCue: boolean;
    } | null = null;

    if (storyboardCue && (storyboardCue.expression !== "datar" || storyboardCue.isFirmCue)) {
      chosen = storyboardCue;
    } else if (dialogueCue) {
      // Priority 2: Use conservative dialogue cue when storyboard is neutral/unspecified
      chosen = dialogueCue;
    } else if (storyboardCue) {
      chosen = storyboardCue;
    }

    if (!chosen) {
      return neutral;
    }

    const showShockLines =
      actorId === "kiko" && chosen.isExplicitShock && segElapsed <= 0.45;
    const showSweat =
      actorId === "kiko" && (chosen.expression === "kaget" || chosen.expression === "bingung");

    return {
      expression: chosen.expression,
      showSweat,
      showShockLines,
      isFirmRuleCue: chosen.isFirmCue,
      isExplicitShockCue: chosen.isExplicitShock,
    };
  }

  // Case B: Selective, character-distinct listener reaction (never uniform across all listeners)
  const speakerSeg = findActiveSpeakerSegment(
    ctx.speakerTimeline,
    ctx.designatedSpeaker,
    ctx.currentSec
  );
  const speakerTurnText = extractTurnText(ctx.words, speakerSeg);
  const speakerDialogueCue = evaluateConservativeDialogueCue(
    speakerTurnText,
    ctx.designatedSpeaker
  );
  const speakerStoryboardTargets =
    sceneTargetParsed.kind === "actor" &&
    sceneTargetParsed.actorId === ctx.designatedSpeaker;
  const speakerStoryboardCue = speakerStoryboardTargets
    ? parseStoryboardExpressionCue(ctx.sceneExpressionOrPose)
    : null;

  const speakerExpr =
    speakerStoryboardCue && speakerStoryboardCue.expression !== "datar"
      ? speakerStoryboardCue.expression
      : speakerDialogueCue?.expression ?? "datar";
  const speakerIsFirm =
    speakerStoryboardCue?.isFirmCue || speakerDialogueCue?.isFirmCue || false;

  // Distinct per-character reactions (so listeners never react identically in unison)
  if (ctx.designatedSpeaker === "kiko" && (speakerExpr === "kaget" || speakerExpr === "bingung")) {
    // Bara raises a deadpan eyebrow; Pak Kumis remains composed/neutral
    if (actorId === "bara") {
      return { ...neutral, expression: "bingung" }; // maps to Bara `angkat_alis`
    }
    return neutral;
  }

  if (ctx.designatedSpeaker === "pak_kumis" && speakerIsFirm) {
    // Kiko reacts mildly perplexed; Bara stays deadpan neutral
    if (actorId === "kiko") {
      return { ...neutral, expression: "bingung", showSweat: true };
    }
    return neutral;
  }

  if (ctx.designatedSpeaker === "bara" && speakerExpr === "bingung") {
    // Pak Kumis looks mildly suspicious (`curiga`); Kiko stays attentive neutral
    if (actorId === "pak_kumis") {
      return { ...neutral, expression: "bingung" }; // maps to Pak Kumis `curiga`
    }
    return neutral;
  }

  return neutral;
}

/**
 * Evaluates character-differentiated speaking gesture & desynchronized idle pose
 * with smooth C0 pose blending (zero snapping) and non-continuous gesture pacing.
 */
export function evaluateActorActingPose(params: {
  actorId: Hybrid25DActorId;
  isSpeaking: boolean;
  currentSec: number;
  activeSegment: Hybrid25DSpeakerSegment | null;
  resolvedExpression: ResolvedActorExpression;
}): { gesture: KikoGestureId; pose: RigPoseState } {
  const { actorId, isSpeaking, currentSec, activeSegment, resolvedExpression } = params;
  const phaseTimeSec = currentSec + ACTOR_IDLE_PHASE_OFFSET_SEC[actorId];

  const idlePose = evaluateGesturePose({
    gesture: "idle_breathe",
    timeSec: phaseTimeSec,
    beatLocalSec: phaseTimeSec,
    isSpeaking: false,
  });

  if (!isSpeaking) {
    return { gesture: "idle_breathe", pose: idlePose };
  }

  const segStart = activeSegment ? activeSegment.startSec : currentSec;
  const segEnd = activeSegment ? activeSegment.endSec : currentSec + 2.0;
  const segDuration = Math.max(0.1, segEnd - segStart);
  const segElapsed = Math.max(0, currentSec - segStart);

  // Build deterministic ordered gesture phases within this speaking turn
  // so intra-turn transitions blend smoothly over ACTING_POSE_BLEND_SEC (zero snapping).
  type GesturePhase = {
    startElapsed: number;
    gesture: KikoGestureId;
    amplitude: number;
  };

  const phases: GesturePhase[] = [];

  if (actorId === "kiko") {
    // Kiko: expressive & spontaneous
    if (resolvedExpression.isExplicitShockCue) {
      phases.push({ startElapsed: 0, gesture: "shock_recoil", amplitude: 1.0 });
      phases.push({ startElapsed: 0.55, gesture: "talk_explain", amplitude: 0.92 });
    } else {
      phases.push({ startElapsed: 0, gesture: "talk_explain", amplitude: 0.92 });
    }
    if (segDuration >= 1.4) {
      phases.push({
        startElapsed: segDuration * 0.38,
        gesture: resolvedExpression.expression === "senyum" ? "hands_on_hips" : "point_forward",
        amplitude: 0.9,
      });
      phases.push({
        startElapsed: segDuration * 0.72,
        gesture: "talk_explain",
        amplitude: 0.65,
      });
    }
  } else if (actorId === "pak_kumis") {
    // Pak Kumis: measured, authoritative, dignified
    if (resolvedExpression.isFirmRuleCue) {
      phases.push({ startElapsed: 0, gesture: "hands_on_hips", amplitude: 0.85 });
      if (segDuration >= 1.5) {
        phases.push({ startElapsed: segDuration * 0.52, gesture: "point_forward", amplitude: 0.72 });
        phases.push({ startElapsed: segDuration * 0.82, gesture: "talk_explain", amplitude: 0.5 });
      }
    } else {
      phases.push({ startElapsed: 0, gesture: "talk_explain", amplitude: 0.72 });
      if (segDuration >= 1.5) {
        phases.push({ startElapsed: segDuration * 0.42, gesture: "point_forward", amplitude: 0.7 });
        phases.push({ startElapsed: segDuration * 0.78, gesture: "talk_explain", amplitude: 0.5 });
      }
    }
  } else {
    // Bara: deadpan, relaxed, minimalist articulated gestures
    phases.push({ startElapsed: 0, gesture: "talk_explain", amplitude: 0.55 });
    if (segDuration >= 1.5) {
      phases.push({ startElapsed: segDuration * 0.35, gesture: "point_forward", amplitude: 0.45 });
      phases.push({ startElapsed: segDuration * 0.68, gesture: "talk_explain", amplitude: 0.38 });
    }
  }

  phases.sort((a, b) => a.startElapsed - b.startElapsed);

  const evalPhasePose = (phase: GesturePhase): RigPoseState => {
    const raw = evaluateGesturePose({
      gesture: phase.gesture,
      timeSec: phaseTimeSec,
      beatLocalSec: Math.max(0, segElapsed - phase.startElapsed),
      isSpeaking: true,
    });
    return blendPose(idlePose, raw, phase.amplitude);
  };

  let activeIdx = 0;
  for (let i = 0; i < phases.length; i += 1) {
    if (segElapsed >= phases[i].startElapsed) {
      activeIdx = i;
    }
  }

  const currentPhase = phases[activeIdx];
  const currentPose = evalPhasePose(currentPhase);

  if (activeIdx === 0) {
    // Smooth onset ramp from idlePose over ACTING_POSE_BLEND_SEC -> zero snapping
    const onsetBlend = easeInOutSine(segElapsed / ACTING_POSE_BLEND_SEC);
    return {
      gesture: currentPhase.gesture,
      pose: blendPose(idlePose, currentPose, onsetBlend),
    };
  }

  // Smooth C0 cross-fade from previous gesture phase to current gesture phase
  const prevPhase = phases[activeIdx - 1];
  const phaseElapsed = Math.max(0, segElapsed - currentPhase.startElapsed);
  const crossFade = easeInOutSine(phaseElapsed / ACTING_POSE_BLEND_SEC);
  const pose =
    crossFade < 1
      ? blendPose(evalPhasePose(prevPhase), currentPose, crossFade)
      : currentPose;

  return { gesture: currentPhase.gesture, pose };
}

/**
 * Applies expressive acting (context-driven expression + character-specific gesture +
 * desynchronized idle breathing) on top of `speakerGating.ts` output without ever
 * modifying `isSpeaking`, `role`, or `viseme`.
 */
export function applyHybrid25DActingDirection(params: {
  actorId: Hybrid25DActorId;
  visible: boolean;
  gating: EvaluatedActorGatingSlice;
  context: ActingDirectorContext;
}): EvaluatedActorGatingSlice {
  const { actorId, visible, gating, context } = params;
  if (!visible) {
    return gating;
  }

  const resolvedExpr = resolveActorExpressionForFrame(actorId, context);
  const activeSegment =
    context.designatedSpeaker === actorId
      ? findActiveSpeakerSegment(context.speakerTimeline, actorId, context.currentSec)
      : null;

  const { gesture, pose } = evaluateActorActingPose({
    actorId,
    isSpeaking: gating.isSpeaking,
    currentSec: context.currentSec,
    activeSegment,
    resolvedExpression: resolvedExpr,
  });

  return {
    role: gating.role,
    isSpeaking: gating.isSpeaking,
    gesture,
    pose,
    face: {
      ...gating.face,
      expression: resolvedExpr.expression,
      showSweat: resolvedExpr.showSweat,
      showShockLines: resolvedExpr.showShockLines,
      // Strict invariant: viseme & jawOpen are NEVER altered here
      viseme: gating.face.viseme,
      jawOpen: gating.face.jawOpen,
    },
  };
}
