/**
 * Deterministic 2.5D Cutout Puppet Motion Primitives for Distriklol.
 *
 * - 100% frame-driven (zero wall-clock time, zero Math.random(), zero browser APIs).
 * - Guarantees finite, clamped transform values even on invalid inputs.
 * - Composes idle breathing, comedic speech bobbing, anticipation entrance,
 *   and expression-driven motion for Kiko, Bara, and Pak Kumis.
 */

export type PuppetMotionInput = {
  frame: number;
  fps: number;
  sceneProgress: number;
  variantId?: string | null;
  isSpeaking?: boolean;
};

export type PuppetMotionState = {
  translateXPx: number;
  translateYPx: number;
  scaleX: number;
  scaleY: number;
  rotateDeg: number;
  shadowScaleX: number;
  shadowOpacity: number;
  cssTransform: string;
};

const MAX_TRANSLATE_X_PX = 40;
const MAX_TRANSLATE_Y_PX = 60;
const MIN_SCALE = 0.75;
const MAX_SCALE = 1.25;
const MAX_ROTATE_DEG = 15;

function safeFinite(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  const safe = safeFinite(value, min);
  if (safe < min) {
    return min;
  }
  if (safe > max) {
    return max;
  }
  return safe;
}

function round4(value: number): number {
  const rounded = Math.round(value * 10_000) / 10_000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function safeFrameTimeSec(frame: number, fps: number): number {
  const f = safeFinite(frame, 0);
  const r = safeFinite(fps, 30);
  if (r <= 0 || f <= 0) {
    return 0;
  }
  return f / r;
}

/**
 * Gentle volume-preserving idle breathing cycle (~0.45 Hz).
 */
export function computeIdleBreathing(timeSec: number): {
  scaleX: number;
  scaleY: number;
  translateYPx: number;
} {
  const t = Math.max(0, safeFinite(timeSec, 0));
  const wave = Math.sin(t * Math.PI * 0.9);
  const scaleY = 1 + wave * 0.014;
  const scaleX = 1 - wave * 0.009;
  const translateYPx = -wave * 2.5;
  return {
    scaleX: round4(scaleX),
    scaleY: round4(scaleY),
    translateYPx: round4(translateYPx),
  };
}

/**
 * Comedic cutout bounce synchronized with active speech (`props.words[]`).
 */
export function computeSpeechBobbing(
  timeSec: number,
  isSpeaking: boolean
): {
  translateYPx: number;
  scaleX: number;
  scaleY: number;
  rotateDeg: number;
} {
  if (!isSpeaking) {
    return { translateYPx: 0, scaleX: 1, scaleY: 1, rotateDeg: 0 };
  }
  const t = Math.max(0, safeFinite(timeSec, 0));
  const bounce = Math.abs(Math.sin(t * Math.PI * 4.5));
  const tilt = Math.sin(t * Math.PI * 2.25) * 1.8;
  return {
    translateYPx: round4(-bounce * 12),
    scaleX: round4(1 - bounce * 0.025),
    scaleY: round4(1 + bounce * 0.03),
    rotateDeg: round4(tilt),
  };
}

/**
 * Anticipation + snappy pop-in entrance over the first 16% of a scene.
 */
export function computeAnticipationEntrance(sceneProgress: number): {
  translateYPx: number;
  scaleX: number;
  scaleY: number;
} {
  const p = clamp(sceneProgress, 0, 1);
  if (p >= 0.16) {
    return { translateYPx: 0, scaleX: 1, scaleY: 1 };
  }
  if (p < 0.05) {
    // Brief anticipation squash before popping up
    const u = p / 0.05;
    return {
      translateYPx: round4(10 * (1 - u)),
      scaleX: round4(1.06 - 0.06 * u),
      scaleY: round4(0.92 + 0.08 * u),
    };
  }
  // Overshoot bounce and settle
  const u = (p - 0.05) / 0.11;
  const overshoot = Math.sin(u * Math.PI);
  return {
    translateYPx: round4(-overshoot * 14),
    scaleX: round4(1 - overshoot * 0.03),
    scaleY: round4(1 + overshoot * 0.045),
  };
}

/**
 * Expression-specific comedic motion derived deterministically from `variantId`.
 */
export function computeExpressionMotion(
  variantId: string | null | undefined,
  timeSec: number,
  sceneProgress: number
): {
  translateXPx: number;
  translateYPx: number;
  rotateDeg: number;
  scaleMultiplier: number;
} {
  const clean =
    typeof variantId === "string" ? variantId.trim().toLowerCase() : "";
  const t = Math.max(0, safeFinite(timeSec, 0));
  const p = clamp(sceneProgress, 0, 1);

  switch (clean) {
    case "marah_berapi": {
      const shake = Math.sin(t * Math.PI * 16) * 5.5;
      return {
        translateXPx: round4(shake),
        translateYPx: round4(-Math.abs(Math.sin(t * Math.PI * 8)) * 4),
        rotateDeg: round4(Math.sin(t * Math.PI * 10) * 2.2),
        scaleMultiplier: 1.03,
      };
    }
    case "kaget_melotot": {
      const jolt = p < 0.25 ? Math.sin((p / 0.25) * Math.PI) : 0;
      return {
        translateXPx: 0,
        translateYPx: round4(-jolt * 20),
        rotateDeg: round4(jolt * -3.5),
        scaleMultiplier: round4(1 + jolt * 0.06),
      };
    }
    case "mata_bintang": {
      const hop = Math.abs(Math.sin(t * Math.PI * 3.0));
      return {
        translateXPx: 0,
        translateYPx: round4(-hop * 14),
        rotateDeg: round4(Math.sin(t * Math.PI * 1.5) * 2.5),
        scaleMultiplier: round4(1 + hop * 0.03),
      };
    }
    case "keringat_dingin": {
      return {
        translateXPx: round4(Math.sin(t * Math.PI * 12) * 2.5),
        translateYPx: 0,
        rotateDeg: round4(-1.2 + Math.sin(t * Math.PI * 6) * 0.8),
        scaleMultiplier: 0.99,
      };
    }
    case "nangis_1_tetes":
    case "pasrah": {
      const slump = Math.min(1, p * 2.5);
      return {
        translateXPx: 0,
        translateYPx: round4(slump * 8),
        rotateDeg: round4(-2.8 * slump),
        scaleMultiplier: round4(1 - slump * 0.02),
      };
    }
    case "senyum_pede": {
      return {
        translateXPx: 0,
        translateYPx: round4(-Math.sin(t * Math.PI * 1.4) * 3),
        rotateDeg: round4(2.2 + Math.sin(t * Math.PI * 1.4) * 1.2),
        scaleMultiplier: 1.015,
      };
    }
    default:
      // Deadpan / neutral (Bara, Pak Kumis base, Kiko datar, unknown)
      return {
        translateXPx: 0,
        translateYPx: 0,
        rotateDeg: 0,
        scaleMultiplier: 1.0,
      };
  }
}

/**
 * Evaluates the combined deterministic puppet transform for a Distriklol character cutout.
 */
export function evaluatePuppetMotion(
  input: PuppetMotionInput
): PuppetMotionState {
  const timeSec = safeFrameTimeSec(input.frame, input.fps);
  const progress = clamp(input.sceneProgress, 0, 1);
  const speaking = Boolean(input.isSpeaking);

  const idle = computeIdleBreathing(timeSec);
  const speech = computeSpeechBobbing(timeSec, speaking);
  const entrance = computeAnticipationEntrance(progress);
  const expr = computeExpressionMotion(input.variantId, timeSec, progress);

  const translateXPx = round4(
    clamp(expr.translateXPx, -MAX_TRANSLATE_X_PX, MAX_TRANSLATE_X_PX)
  );
  const translateYPx = round4(
    clamp(
      idle.translateYPx +
        speech.translateYPx +
        entrance.translateYPx +
        expr.translateYPx,
      -MAX_TRANSLATE_Y_PX,
      MAX_TRANSLATE_Y_PX
    )
  );
  const scaleX = round4(
    clamp(
      idle.scaleX * speech.scaleX * entrance.scaleX * expr.scaleMultiplier,
      MIN_SCALE,
      MAX_SCALE
    )
  );
  const scaleY = round4(
    clamp(
      idle.scaleY * speech.scaleY * entrance.scaleY * expr.scaleMultiplier,
      MIN_SCALE,
      MAX_SCALE
    )
  );
  const rotateDeg = round4(
    clamp(speech.rotateDeg + expr.rotateDeg, -MAX_ROTATE_DEG, MAX_ROTATE_DEG)
  );

  // Ground shadow shrinks and softens slightly as character hops upward
  const liftFactor = clamp(-translateYPx / MAX_TRANSLATE_Y_PX, 0, 1);
  const shadowScaleX = round4(clamp(1 - liftFactor * 0.22, 0.72, 1.08));
  const shadowOpacity = round4(clamp(0.32 - liftFactor * 0.12, 0.14, 0.36));

  return {
    translateXPx,
    translateYPx,
    scaleX,
    scaleY,
    rotateDeg,
    shadowScaleX,
    shadowOpacity,
    cssTransform: `translate3d(${translateXPx}px, ${translateYPx}px, 0) rotate(${rotateDeg}deg) scale(${scaleX}, ${scaleY})`,
  };
}
