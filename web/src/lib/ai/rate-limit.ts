import "server-only";

export interface AiRateLimitConfig {
  /** Maximum AI generation requests allowed per actor within `windowMs`. */
  maxRequests: number;
  /** Sliding/fixed window duration in milliseconds. */
  windowMs: number;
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
}

export const DEFAULT_AI_RATE_LIMIT: AiRateLimitConfig = {
  maxRequests: 10,
  windowMs: 60_000, // 10 permintaan per menit per sesi CEO
};

/**
 * Creates a server-side, in-memory rate limiter dedicated to AI generation calls
 * (completely separate from CEO login rate limiting in `web/src/lib/rate-limit.ts`).
 *
 * SECURITY CONTRACT:
 * - Callers MUST pass a trusted server-derived actor key (e.g. a scoped identifier
 *   derived from the verified `curiohouse_session` cookie), NEVER an untrusted
 *   value from request body or query params.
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

  const buckets = new Map<string, AiRateLimitBucket>();

  function pruneExpired(now: number) {
    if (buckets.size < 200) return;
    for (const [key, bucket] of buckets.entries()) {
      if (bucket.resetAt <= now) {
        buckets.delete(key);
      }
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

    pruneExpired(now);

    const existing = buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      const resetAt = now + windowMs;
      buckets.set(key, { count: 1, resetAt });
      return {
        allowed: true,
        limit: maxRequests,
        remaining: Math.max(0, maxRequests - 1),
        retryAfterSeconds: 0,
        resetAt,
      };
    }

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

  return { consume, reset, config: { maxRequests, windowMs } };
}

const defaultAiRateLimiter = createAiRateLimiter();

export function consumeAiRateLimit(
  trustedActorKey: string,
  now?: number
): AiRateLimitDecision {
  return defaultAiRateLimiter.consume(trustedActorKey, now);
}
