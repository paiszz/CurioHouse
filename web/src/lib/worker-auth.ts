import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";

/**
 * Shared security headers for all Worker Proxy API responses.
 * Prevents intermediate proxies or clients from caching auth/job payloads.
 */
export const NO_STORE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "Cache-Control": "no-store, no-cache, must-revalidate",
});

const MIN_WORKER_API_TOKEN_LENGTH = 16;

const WORKER_EXACT_API_PATHS = new Set<string>([
  "/api/worker/quarantine",
  "/api/worker/finalization-status",
  "/api/worker/presence",
]);

const WORKER_AI_TEXT_PREFIX = "/api/worker/ai-text/";

export type WorkerApiErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "BAD_REQUEST"
  | "NOT_FOUND"
  | "CONFLICT"
  | "CONFLICT_STALE_FENCING_TOKEN"
  | "CONFLICT_LEASE_LOST"
  | "CONFLICT_RESOURCE_QUARANTINED"
  | "CONFLICT_ALREADY_CLEARED_QUARANTINE_ID"
  | "CONFLICT_ALREADY_FINALIZED"
  | "CONFLICT_USE_HEAVY_CLAIM"
  | "CONFLICT_USE_HEAVY_HEARTBEAT"
  | "CONFLICT_USE_HEAVY_COMPLETE"
  | "CONFLICT_USE_HEAVY_FAIL"
  | "VALIDATION_FAILED"
  | "SERVICE_UNAVAILABLE"
  | "INTERNAL_ERROR";

function assertServerOnly(callerName: string): void {
  if (typeof window !== "undefined") {
    throw new Error(`${callerName} may only be invoked on the server.`);
  }
}

function hasForbiddenControlChars(value: string): boolean {
  return /[\r\n\0]/.test(value);
}

function readConfiguredWorkerApiToken(): string | null {
  assertServerOnly("readConfiguredWorkerApiToken");
  const raw = process.env.WORKER_API_TOKEN;
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (
    trimmed.length < MIN_WORKER_API_TOKEN_LENGTH ||
    hasForbiddenControlChars(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

function sha256Buffer(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/**
 * Non-sensitive boolean check for server configuration diagnostics.
 * Never returns or logs the token value.
 */
export function isWorkerApiTokenConfigured(): boolean {
  return readConfiguredWorkerApiToken() !== null;
}

/**
 * Strictly determines whether a request pathname belongs to the
 * Worker Bearer-token API boundary (as opposed to CEO cookie routes).
 *
 * Explicitly matched:
 * - `/api/worker/ai-text/*` (single-level or nested subpaths under ai-text)
 * - `/api/worker/quarantine` (exact — never matches `/api/worker/quarantine/clear`)
 * - `/api/worker/finalization-status` (exact)
 * - `/api/worker/presence` (exact)
 *
 * Explicitly NOT matched (remains CEO-cookie gated):
 * - `/api/worker/jobs`
 * - `/api/worker/quarantine/clear`
 * - `/api/studio/*`
 * - `/api/ai/*`
 */
export function isWorkerApiPath(pathname: string): boolean {
  if (typeof pathname !== "string" || pathname.length === 0) {
    return false;
  }
  if (pathname.includes("..") || pathname.includes("\\")) {
    return false;
  }
  if (WORKER_EXACT_API_PATHS.has(pathname)) {
    return true;
  }
  if (
    pathname.startsWith(WORKER_AI_TEXT_PREFIX) &&
    pathname.length > WORKER_AI_TEXT_PREFIX.length
  ) {
    return true;
  }
  return false;
}

/**
 * Extracts a strict Bearer token from an `Authorization` header.
 * Rejects missing, non-Bearer, multi-part, empty, or control-character headers.
 */
export function extractBearerToken(
  authorizationHeader: string | null | undefined
): string | null {
  if (typeof authorizationHeader !== "string") {
    return null;
  }
  if (hasForbiddenControlChars(authorizationHeader)) {
    return null;
  }
  const trimmed = authorizationHeader.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const parts = trimmed.split(" ");
  if (parts.length !== 2) {
    return null;
  }
  const [scheme, token] = parts;
  if (scheme.toLowerCase() !== "bearer") {
    return null;
  }
  if (!token || /\s/.test(token)) {
    return null;
  }
  return token;
}

/**
 * Constant-time verification of a Worker Bearer token against `process.env.WORKER_API_TOKEN`.
 *
 * Security properties:
 * - Fail-closed when `WORKER_API_TOKEN` is unset, blank, or shorter than 16 chars.
 * - Compares fixed-length SHA-256 digests with `crypto.timingSafeEqual` so neither
 *   token contents nor token length leak via timing side-channels.
 * - Never logs, throws, or echoes any token material.
 */
export function verifyWorkerBearerToken(
  authorizationHeader: string | null | undefined
): boolean {
  assertServerOnly("verifyWorkerBearerToken");
  const expectedToken = readConfiguredWorkerApiToken();
  if (!expectedToken) {
    return false;
  }

  const candidateToken = extractBearerToken(authorizationHeader);
  if (!candidateToken) {
    return false;
  }

  const expectedDigest = sha256Buffer(expectedToken);
  const candidateDigest = sha256Buffer(candidateToken);
  return timingSafeEqual(expectedDigest, candidateDigest);
}

/**
 * Convenience wrapper for verifying `NextRequest` / `Request` headers on Worker API routes.
 */
export function verifyWorkerRequest(request: Pick<Request, "headers">): boolean {
  return verifyWorkerBearerToken(request.headers.get("authorization"));
}

/**
 * Generic 401 response for failed Worker authentication.
 * Intentionally does NOT distinguish between missing header, invalid token,
 * or unconfigured server env var to prevent oracle leakage.
 */
export function workerUnauthorizedResponse(): NextResponse {
  return NextResponse.json(
    {
      ok: false,
      code: "UNAUTHORIZED" satisfies WorkerApiErrorCode,
      error: "Akses worker ditolak.",
    },
    {
      status: 401,
      headers: {
        ...NO_STORE_HEADERS,
        "WWW-Authenticate": 'Bearer realm="curiohouse-worker"',
      },
    }
  );
}

/**
 * Generic 403 response for unauthorized Worker operations.
 */
export function workerForbiddenResponse(): NextResponse {
  return NextResponse.json(
    {
      ok: false,
      code: "FORBIDDEN" satisfies WorkerApiErrorCode,
      error: "Akses worker ditolak.",
    },
    {
      status: 403,
      headers: NO_STORE_HEADERS,
    }
  );
}

/**
 * Standardized JSON error response matching `WorkerApiClient._map_http_error()` contract.
 * Never echoes secrets or raw database internals.
 */
export function workerJsonErrorResponse(
  status: number,
  code: WorkerApiErrorCode,
  error: string,
  extraHeaders?: Record<string, string>
): NextResponse {
  return NextResponse.json(
    {
      ok: false,
      code,
      error,
    },
    {
      status,
      headers: extraHeaders
        ? { ...NO_STORE_HEADERS, ...extraHeaders }
        : NO_STORE_HEADERS,
    }
  );
}

/**
 * Standardized JSON success response with `Cache-Control: no-store`.
 */
export function workerJsonSuccessResponse<T extends Record<string, unknown>>(
  payload: T,
  status: number = 200
): NextResponse {
  return NextResponse.json(payload, {
    status,
    headers: NO_STORE_HEADERS,
  });
}
