import "server-only";
import { createHash } from "node:crypto";

export interface AiRateLimitConfig {
  /** Maximum AI generation requests allowed per actor within `windowMs`. */
  maxRequests: number;
  /** Fixed window duration in milliseconds. */
  windowMs: number;
  /** Hard upper bound on active buckets stored in memory to prevent unbounded growth. */
  maxBuckets: number;
}

export interface AiRateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
  resetAt: number;
}

interface AiRateLimitBucket {
  count: number;
  resetAt: number;
  lastActiveAt: number;
}

export const DEFAULT_AI_RATE_LIMIT: AiRateLimitConfig = {
  maxRequests: 10,
  windowMs: 60_000, // 10 permintaan per menit per sesi CEO
  maxBuckets: 500,
};

/**
 * Derives a deterministic, non-reversible SHA-256 rate-limit key from a trusted
 * server-side CEO session identifier so raw session tokens are never stored
 * in memory maps or exposed in telemetry.
 */
export function deriveAiRateLimitKey(rawSessionId: string): string {
  const trimmed = typeof rawSessionId === "string" ? rawSessionId.trim() : "";
  if (!trimmed) return "";
  const digest = createHash("sha256").update(trimmed).digest("hex");
  return `ceo-ai:${digest.slice(0, 32)}`;
}

/**
 * Creates a server-side, in-memory rate limiter dedicated to AI generation calls
 * (completely separate from CEO login rate limiting in `web/src/lib/rate-limit.ts`).
 *
 * SECURITY CONTRACT:
 * - Callers MUST pass a trusted server-derived actor key (ideally produced via
 *   `deriveAiRateLimitKey(verifiedSessionToken)`), NEVER an untrusted value
 *   from request body or query params.
 * - Memory usage is strictly bounded by `maxBuckets` (prunes expired entries
 *   first, then deterministically evicts the least-recently-active bucket).
 *
 * LIMITATION (Serverless):
 * - This implementation uses per-process in-memory state (`Map`). On multi-instance
 *   serverless platforms (such as Vercel scale-out or cold starts), limits are
 *   enforced per warm runtime instance rather than globally/distributed.
 *   Upgrade to Redis/Upstash or PostgreSQL if distributed global enforcement is needed.
 */
export function createAiRateLimiter(
  config: Partial<AiRateLimitConfig> = {}
) {
  const maxRequests =
    typeof config.maxRequests === "number" &&
    Number.isInteger(config.maxRequests) &&
    config.maxRequests > 0
      ? config.maxRequests
      : DEFAULT_AI_RATE_LIMIT.maxRequests;

  const windowMs =
    typeof config.windowMs === "number" &&
    Number.isFinite(config.windowMs) &&
    config.windowMs > 0
      ? config.windowMs
      : DEFAULT_AI_RATE_LIMIT.windowMs;

  const maxBuckets =
    typeof config.maxBuckets === "number" &&
    Number.isInteger(config.maxBuckets) &&
    config.maxBuckets > 0
      ? config.maxBuckets
      : DEFAULT_AI_RATE_LIMIT.maxBuckets;

  const buckets = new Map<string, AiRateLimitBucket>();

  function pruneExpired(now: number) {
    for (const [key, bucket] of buckets.entries()) {
      if (bucket.resetAt <= now) {
        buckets.delete(key);
      }
    }
  }

  function evictLeastRecentlyActive() {
    let oldestKey: string | null = null;
    let oldestActivity = Number.POSITIVE_INFINITY;

    for (const [key, bucket] of buckets.entries()) {
      if (bucket.lastActiveAt < oldestActivity) {
        oldestActivity = bucket.lastActiveAt;
        oldestKey = key;
      }
    }

    if (oldestKey !== null) {
      buckets.delete(oldestKey);
    }
  }

  function ensureCapacityForNewKey(now: number) {
    if (buckets.size < maxBuckets) return;
    pruneExpired(now);
    while (buckets.size >= maxBuckets) {
      evictLeastRecentlyActive();
    }
  }

  function consume(
    trustedActorKey: string,
    now: number = Date.now()
  ): AiRateLimitDecision {
    const key = trustedActorKey.trim();
    if (!key) {
      return {
        allowed: false,
        limit: maxRequests,
        remaining: 0,
        retryAfterSeconds: Math.max(1, Math.ceil(windowMs / 1000)),
        resetAt: now + windowMs,
      };
    }

    const existing = buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      if (!existing) {
        ensureCapacityForNewKey(now);
      }
      const resetAt = now + windowMs;
      buckets.set(key, { count: 1, resetAt, lastActiveAt: now });
      return {
        allowed: true,
        limit: maxRequests,
        remaining: Math.max(0, maxRequests - 1),
        retryAfterSeconds: 0,
        resetAt,
      };
    }

    existing.lastActiveAt = now;

    if (existing.count >= maxRequests) {
      return {
        allowed: false,
        limit: maxRequests,
        remaining: 0,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((existing.resetAt - now) / 1000)
        ),
        resetAt: existing.resetAt,
      };
    }

    existing.count += 1;
    return {
      allowed: true,
      limit: maxRequests,
      remaining: Math.max(0, maxRequests - existing.count),
      retryAfterSeconds: 0,
      resetAt: existing.resetAt,
    };
  }

  function reset(trustedActorKey?: string): void {
    if (trustedActorKey === undefined) {
      buckets.clear();
      return;
    }
    buckets.delete(trustedActorKey.trim());
  }

  function size(): number {
    return buckets.size;
  }

  return { consume, reset, size, config: { maxRequests, windowMs, maxBuckets } };
}

const defaultAiRateLimiter = createAiRateLimiter();

export function consumeAiRateLimit(
  trustedActorKey: string,
  now?: number
): AiRateLimitDecision {
  return defaultAiRateLimiter.consume(trustedActorKey, now);
}
