/**
 * Deterministic Camera Motion Mapper for CurioHouse Remotion compositions.
 *
 * Maps descriptive `timeline[i].camera` strings produced by Rohan
 * (see `web/src/lib/ai/contracts/prompts.ts` -> "Close-Up, Medium Shot, Slow Zoom-In",
 * plus wide shot, slow push-in, zoom-out, pan, and static) into lightweight GPU
 * transform parameters (`translate3d` + `scale`).
 *
 * Never mutates input props and falls back safely to `"static"` on unknown values.
 */

export type CameraMotionPreset =
  | "static"
  | "close_up"
  | "medium_shot"
  | "wide_shot"
  | "slow_zoom_in"
  | "slow_zoom_out"
  | "pan_left"
  | "pan_right";

export type CameraMotionSpec = {
  preset: CameraMotionPreset;
  normalizedLabel: string;
  isFallback: boolean;
  startScale: number;
  endScale: number;
  startTranslateXPct: number;
  endTranslateXPct: number;
  startTranslateYPct: number;
  endTranslateYPct: number;
};

export type CameraTransformState = {
  preset: CameraMotionPreset;
  isFallback: boolean;
  progress: number;
  scale: number;
  translateXPct: number;
  translateYPct: number;
  cssTransform: string;
};

const PRESET_DEFINITIONS: Record<
  CameraMotionPreset,
  Omit<CameraMotionSpec, "preset" | "normalizedLabel" | "isFallback">
> = {
  static: {
    startScale: 1.0,
    endScale: 1.0,
    startTranslateXPct: 0,
    endTranslateXPct: 0,
    startTranslateYPct: 0,
    endTranslateYPct: 0,
  },
  close_up: {
    startScale: 1.08,
    endScale: 1.12,
    startTranslateXPct: 0,
    endTranslateXPct: 0,
    startTranslateYPct: -1.5,
    endTranslateYPct: -2.0,
  },
  medium_shot: {
    startScale: 1.0,
    endScale: 1.03,
    startTranslateXPct: 0,
    endTranslateXPct: 0,
    startTranslateYPct: 0,
    endTranslateYPct: -0.5,
  },
  wide_shot: {
    startScale: 0.96,
    endScale: 1.0,
    startTranslateXPct: 0,
    endTranslateXPct: 0,
    startTranslateYPct: 0,
    endTranslateYPct: 0,
  },
  slow_zoom_in: {
    startScale: 1.0,
    endScale: 1.08,
    startTranslateXPct: 0,
    endTranslateXPct: 0,
    startTranslateYPct: 0,
    endTranslateYPct: -1.0,
  },
  slow_zoom_out: {
    startScale: 1.08,
    endScale: 1.0,
    startTranslateXPct: 0,
    endTranslateXPct: 0,
    startTranslateYPct: -1.0,
    endTranslateYPct: 0,
  },
  pan_left: {
    startScale: 1.05,
    endScale: 1.05,
    startTranslateXPct: 2.0,
    endTranslateXPct: -2.0,
    startTranslateYPct: 0,
    endTranslateYPct: 0,
  },
  pan_right: {
    startScale: 1.05,
    endScale: 1.05,
    startTranslateXPct: -2.0,
    endTranslateXPct: 2.0,
    startTranslateYPct: 0,
    endTranslateYPct: 0,
  },
};

function normalizeCameraLabel(raw: string | null | undefined): string {
  if (typeof raw !== "string") {
    return "";
  }
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function hasPhrase(padded: string, phrase: string): boolean {
  return padded.includes(` ${phrase} `);
}

function clamp01(value: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
}

function round4(value: number): number {
  const rounded = Math.round(value * 10_000) / 10_000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function lerp(start: number, end: number, t: number): number {
  return round4(start + (end - start) * t);
}

/**
 * Parses a descriptive Rohan `camera` string into a deterministic `CameraMotionSpec`.
 * Unknown or empty strings fall back safely to `"static"` with `isFallback: true`.
 */
export function parseCameraPreset(
  camera: string | null | undefined
): CameraMotionSpec {
  const normalized = normalizeCameraLabel(camera);
  if (!normalized) {
    return {
      preset: "static",
      normalizedLabel: "",
      isFallback: true,
      ...PRESET_DEFINITIONS.static,
    };
  }

  const padded = ` ${normalized} `;

  let preset: CameraMotionPreset | null = null;
  if (
    hasPhrase(padded, "zoom out") ||
    hasPhrase(padded, "pull out") ||
    hasPhrase(padded, "pull back")
  ) {
    preset = "slow_zoom_out";
  } else if (
    hasPhrase(padded, "zoom in") ||
    hasPhrase(padded, "push in")
  ) {
    preset = "slow_zoom_in";
  } else if (hasPhrase(padded, "pan left") || hasPhrase(padded, "pan kiri")) {
    preset = "pan_left";
  } else if (
    hasPhrase(padded, "pan right") ||
    hasPhrase(padded, "pan kanan") ||
    hasPhrase(padded, "slow pan") ||
    hasPhrase(padded, "pan")
  ) {
    preset = "pan_right";
  } else if (hasPhrase(padded, "close up") || hasPhrase(padded, "closeup")) {
    preset = "close_up";
  } else if (hasPhrase(padded, "wide shot") || hasPhrase(padded, "wide")) {
    preset = "wide_shot";
  } else if (hasPhrase(padded, "medium shot") || hasPhrase(padded, "medium")) {
    preset = "medium_shot";
  } else if (
    hasPhrase(padded, "static") ||
    hasPhrase(padded, "statis") ||
    hasPhrase(padded, "diam") ||
    hasPhrase(padded, "fixed")
  ) {
    preset = "static";
  }

  if (preset === null) {
    return {
      preset: "static",
      normalizedLabel: normalized,
      isFallback: true,
      ...PRESET_DEFINITIONS.static,
    };
  }

  return {
    preset,
    normalizedLabel: normalized,
    isFallback: false,
    ...PRESET_DEFINITIONS[preset],
  };
}

/**
 * Evaluates deterministic camera transform values at `sceneProgress` (`[0, 1]`).
 */
export function evaluateCameraMotion(
  camera: string | null | undefined,
  sceneProgress: number
): CameraTransformState {
  const spec = parseCameraPreset(camera);
  const p = clamp01(sceneProgress);

  const scale = lerp(spec.startScale, spec.endScale, p);
  const translateXPct = lerp(spec.startTranslateXPct, spec.endTranslateXPct, p);
  const translateYPct = lerp(spec.startTranslateYPct, spec.endTranslateYPct, p);

  return {
    preset: spec.preset,
    isFallback: spec.isFallback,
    progress: round4(p),
    scale,
    translateXPct,
    translateYPct,
    cssTransform: `translate3d(${translateXPct}%, ${translateYPct}%, 0) scale(${scale})`,
  };
}
