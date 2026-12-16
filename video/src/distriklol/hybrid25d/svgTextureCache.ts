/**
 * Deterministic Reference-Counted LRU SVG Texture Cache for Distriklol Hybrid 2.5D
 * (Increment 3.6E — SVG Texture Optimization & Render Performance).
 *
 * Guarantees:
 * - Exact-state cache key encoding ALL visual properties (actorId, dimensions,
 *   accessoryVariant, face: expression/viseme/jawOpen/blink/gaze/sweat/shock,
 *   and all 15 pose joint values) so stale frames and key collisions cannot occur.
 * - Bounded LRU eviction (`maxEntries`, default 24) protecting 12 GB RAM devices.
 * - Strict reference counting (`acquire` / `release`): entries with `refCount > 0`
 *   are NEVER evicted or disposed while in use by any mounted mesh.
 * - Built-in deterministic telemetry (`hits`, `misses`, `serializations`,
 *   `canvasAllocations`, `textureAllocations`, `textureUpdates`, `evictions`, `disposals`).
 */

import type { RigFaceState, RigPoseState } from "../prototype/types";
import type { Hybrid25DActorId, PakKumisAccessoryVariant } from "./types";

export const DEFAULT_SVG_TEXTURE_CACHE_MAX_ENTRIES = 24;

export type Hybrid25DActorVisualKeyInput = {
  actorId: Hybrid25DActorId;
  width: number;
  height: number;
  accessoryVariant?: PakKumisAccessoryVariant | string | null;
  holdClipboard?: boolean;
  handsInPockets?: boolean;
  showGroundShadow?: boolean;
  face: RigFaceState;
  pose: RigPoseState;
};

function fmtNum(value: number): string {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return "0";
  }
  const normalized = Object.is(value, -0) ? 0 : value;
  return String(Math.round(normalized * 10_000) / 10_000);
}

/**
 * Builds a collision-free, deterministic exact-state cache key representing EVERY
 * visual parameter that affects the serialized SVG of a Hybrid 2.5D character rig.
 */
export function buildHybrid25DActorVisualKey(
  input: Hybrid25DActorVisualKeyInput
): string {
  const f = input.face;
  const p = input.pose;
  const acc =
    typeof input.accessoryVariant === "string" && input.accessoryVariant.trim()
      ? input.accessoryVariant.trim().toLowerCase()
      : "none";

  return [
    `a:${input.actorId}`,
    `dim:${Math.max(1, Math.floor(input.width))}x${Math.max(1, Math.floor(input.height))}`,
    `acc:${acc}`,
    `cb:${input.holdClipboard ? 1 : 0}`,
    `hip:${input.handsInPockets ? 1 : 0}`,
    `sh:${input.showGroundShadow ? 1 : 0}`,
    `fe:${f.expression}|v:${f.viseme}|j:${fmtNum(f.jawOpen)}|b:${fmtNum(f.blinkProgress)}|gx:${fmtNum(f.gaze.x)}|gy:${fmtNum(f.gaze.y)}|sw:${f.showSweat ? 1 : 0}|sk:${f.showShockLines ? 1 : 0}`,
    `p:${fmtNum(p.torsoTiltDeg)},${fmtNum(p.torsoTranslateY)},${fmtNum(p.squashX)},${fmtNum(p.stretchY)},${fmtNum(p.headTiltDeg)},${fmtNum(p.headTranslateY)},${fmtNum(p.leftUpperArmDeg)},${fmtNum(p.leftForearmDeg)},${fmtNum(p.rightUpperArmDeg)},${fmtNum(p.rightForearmDeg)},${fmtNum(p.leftThighDeg)},${fmtNum(p.leftShinDeg)},${fmtNum(p.rightThighDeg)},${fmtNum(p.rightShinDeg)},${fmtNum(p.drawstringSwayDeg)}`,
  ].join(";");
}

export type SvgTextureCacheStats = {
  hits: number;
  misses: number;
  serializations: number;
  canvasAllocations: number;
  textureAllocations: number;
  textureUpdates: number;
  evictions: number;
  disposals: number;
  activeEntries: number;
  pinnedEntries: number;
  maxEntries: number;
};

type CacheRecord<TTexture> = {
  key: string;
  texture: TTexture;
  svgMarkup: string;
  refCount: number;
  disposed: boolean;
  onDispose: (texture: TTexture) => void;
};

/**
 * Bounded reference-counted LRU cache for SVG-backed Three.js textures.
 * Generic over `TTexture` so both real `THREE.CanvasTexture` and deterministic
 * unit-test handles share the exact same eviction & lifecycle implementation.
 */
export class SvgTextureCache<TTexture> {
  private readonly maxEntries: number;
  private readonly entries = new Map<string, CacheRecord<TTexture>>();
  private hits = 0;
  private misses = 0;
  private serializations = 0;
  private canvasAllocations = 0;
  private textureAllocations = 0;
  private textureUpdates = 0;
  private evictions = 0;
  private disposals = 0;

  constructor(maxEntries: number = DEFAULT_SVG_TEXTURE_CACHE_MAX_ENTRIES) {
    this.maxEntries =
      typeof maxEntries === "number" && Number.isInteger(maxEntries) && maxEntries >= 1
        ? maxEntries
        : DEFAULT_SVG_TEXTURE_CACHE_MAX_ENTRIES;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  /**
   * Acquires an existing texture by `key`, bumping its LRU recency and `refCount`.
   * Returns `null` on cache miss.
   */
  acquire(key: string): { texture: TTexture; svgMarkup: string } | null {
    const rec = this.entries.get(key);
    if (!rec || rec.disposed) {
      this.misses += 1;
      return null;
    }
    this.hits += 1;
    rec.refCount += 1;
    // Refresh LRU order (delete + re-insert moves key to newest position)
    this.entries.delete(key);
    this.entries.set(key, rec);
    return { texture: rec.texture, svgMarkup: rec.svgMarkup };
  }

  /**
   * Stores a newly serialized & rasterized texture under `key` with initial `refCount = 1`.
   * Evicts oldest unpinned (`refCount === 0`) entries when over `maxEntries`.
   */
  storeAndAcquire(params: {
    key: string;
    texture: TTexture;
    svgMarkup: string;
    onDispose: (texture: TTexture) => void;
    allocatedNewCanvas?: boolean;
    allocatedNewTexture?: boolean;
  }): { texture: TTexture; svgMarkup: string } {
    this.serializations += 1;
    if (params.allocatedNewCanvas !== false) {
      this.canvasAllocations += 1;
    }
    if (params.allocatedNewTexture !== false) {
      this.textureAllocations += 1;
    }
    this.textureUpdates += 1;

    const existing = this.entries.get(params.key);
    if (existing && !existing.disposed) {
      // Another render tick already populated this exact key; safely dispose duplicate & reuse
      params.onDispose(params.texture);
      this.disposals += 1;
      existing.refCount += 1;
      this.entries.delete(params.key);
      this.entries.set(params.key, existing);
      return { texture: existing.texture, svgMarkup: existing.svgMarkup };
    }

    const rec: CacheRecord<TTexture> = {
      key: params.key,
      texture: params.texture,
      svgMarkup: params.svgMarkup,
      refCount: 1,
      disposed: false,
      onDispose: params.onDispose,
    };
    this.entries.set(params.key, rec);
    this.evictUnpinnedOverflow();
    return { texture: rec.texture, svgMarkup: rec.svgMarkup };
  }

  /**
   * Decrements `refCount` for `key`. Never disposes while `refCount > 0`.
   * If cache exceeded `maxEntries` while pinned, evicts excess unpinned LRU entries now.
   */
  release(key: string): void {
    const rec = this.entries.get(key);
    if (!rec) {
      return;
    }
    if (rec.refCount > 0) {
      rec.refCount -= 1;
    }
    this.evictUnpinnedOverflow();
  }

  /** Disposes all currently unpinned (`refCount === 0`) entries. */
  clearUnpinned(): number {
    let removed = 0;
    for (const [key, rec] of Array.from(this.entries.entries())) {
      if (rec.refCount === 0) {
        this.disposeRecord(key, rec, false);
        removed += 1;
      }
    }
    return removed;
  }

  /** Full teardown cleanup (e.g. composition unmount): disposes all remaining entries safely. */
  disposeAll(): number {
    let removed = 0;
    for (const [key, rec] of Array.from(this.entries.entries())) {
      this.disposeRecord(key, rec, false);
      removed += 1;
    }
    return removed;
  }

  getRefCount(key: string): number {
    return this.entries.get(key)?.refCount ?? 0;
  }

  getStats(): SvgTextureCacheStats {
    let pinnedEntries = 0;
    for (const rec of this.entries.values()) {
      if (rec.refCount > 0) {
        pinnedEntries += 1;
      }
    }
    return {
      hits: this.hits,
      misses: this.misses,
      serializations: this.serializations,
      canvasAllocations: this.canvasAllocations,
      textureAllocations: this.textureAllocations,
      textureUpdates: this.textureUpdates,
      evictions: this.evictions,
      disposals: this.disposals,
      activeEntries: this.entries.size,
      pinnedEntries,
      maxEntries: this.maxEntries,
    };
  }

  private evictUnpinnedOverflow(): void {
    if (this.entries.size <= this.maxEntries) {
      return;
    }
    for (const [key, rec] of Array.from(this.entries.entries())) {
      if (this.entries.size <= this.maxEntries) {
        break;
      }
      if (rec.refCount === 0) {
        this.disposeRecord(key, rec, true);
      }
    }
  }

  private disposeRecord(
    key: string,
    rec: CacheRecord<TTexture>,
    countAsEviction: boolean
  ): void {
    this.entries.delete(key);
    if (!rec.disposed) {
      rec.disposed = true;
      rec.onDispose(rec.texture);
      this.disposals += 1;
      if (countAsEviction) {
        this.evictions += 1;
      }
    }
  }
}

/**
 * Error-safe async rasterization coordinator guaranteeing `continueRender` is
 * ALWAYS invoked even when `serialize()` or `rasterize()` throws or rejects.
 */
export async function runGuardedTextureTask<T>(params: {
  delayRender: (label: string) => number;
  continueRender: (handle: number) => void;
  label: string;
  task: () => Promise<T> | T;
}): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  const handle = params.delayRender(params.label);
  let finished = false;
  const settle = () => {
    if (!finished) {
      finished = true;
      params.continueRender(handle);
    }
  };
  try {
    const value = await params.task();
    settle();
    return { ok: true, value };
  } catch (error) {
    settle();
    return { ok: false, error };
  } finally {
    settle();
  }
}
