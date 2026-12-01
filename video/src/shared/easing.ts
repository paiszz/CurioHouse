/**
 * Pure, deterministic math and easing utilities shared across CurioHouse compositions.
 *
 * Design guarantees:
 * - Zero browser APIs, zero wall-clock timers, zero Math.random(), zero external state.
 * - Safe against NaN, Infinity, -Infinity, and non-numeric runtime inputs.
 * - Visually neutral infrastructure (usable by Distriklol now and LunaVault later
 *   without coupling channel visual behaviors).
 */

export type EasingName =
  | "linear"
  | "ease_out_cubic"
  | "ease_in_out_sine"
  | "snap_out";

export const VALID_EASING_NAMES: readonly EasingName[] = [
  "linear",
  "ease_out_cubic",
  "ease_in_out_sine",
  "snap_out",
] as const;

export function safeFinite(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function clamp(value: unknown, min: number, max: number): number {
  const safeMin = safeFinite(min, 0);
  const safeMax = safeFinite(max, safeMin);
  const lo = Math.min(safeMin, safeMax);
  const hi = Math.max(safeMin, safeMax);
  const v = safeFinite(value, lo);
  if (v < lo) {
    return lo;
  }
  if (v > hi) {
    return hi;
  }
  return v;
}

export function clamp01(value: unknown): number {
  return clamp(value, 0, 1);
}

export function round4(value: number): number {
  const safe = safeFinite(value, 0);
  const rounded = Math.round(safe * 10_000) / 10_000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function lerp(start: unknown, end: unknown, t: unknown): number {
  const a = safeFinite(start, 0);
  const b = safeFinite(end, a);
  const u = clamp01(t);
  return round4(a + (b - a) * u);
}

export function linear(t: unknown): number {
  return round4(clamp01(t));
}

export function easeOutCubic(t: unknown): number {
  const u = clamp01(t);
  const inv = 1 - u;
  return round4(1 - inv * inv * inv);
}

export function easeInOutSine(t: unknown): number {
  const u = clamp01(t);
  return round4(-(Math.cos(Math.PI * u) - 1) / 2);
}

/**
 * Punchy, monotonic fast ease-out (`1 - (1 - t)^5`) suited for comedic snap zooms.
 * Reaches ~97% by `t = 0.5` without overshoot.
 */
export function snapOut(t: unknown): number {
  const u = clamp01(t);
  const inv = 1 - u;
  return round4(1 - inv * inv * inv * inv * inv);
}

export function applyEasing(
  easing: EasingName | string | null | undefined,
  t: unknown
): number {
  switch (easing) {
    case "ease_out_cubic":
      return easeOutCubic(t);
    case "ease_in_out_sine":
      return easeInOutSine(t);
    case "snap_out":
      return snapOut(t);
    case "linear":
    default:
      return linear(t);
  }
}
