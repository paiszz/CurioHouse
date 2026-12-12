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

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Exact allowlist of Worker Bearer-token API paths.
 *
 * Tightened in Milestone 3.5C Step 2 (closing L-01):
 * No free-form prefix wildcard is used. Any unregistered path, nested path,
 * or encoded traversal under `/api/worker/*` is NOT matched and falls through
 * to the default CEO-cookie boundary.
 */
const WORKER_EXACT_API_PATHS = new Set<string>([
  "/api/worker/ai-text/claim",
  "/api/worker/ai-text/heartbeat",
  "/api/worker/ai-text/complete",
  "/api/worker/ai-text/fail",
  "/api/worker/quarantine",
  "/api/worker/finalization-status",
  "/api/worker/presence",
]);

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
  | "CONFLICT_PROCESS_STOP_CONFIRMATION_REQUIRED"
  | "CONFLICT_DUPLICATE_IDEAS"
  | "CONFLICT_QUARANTINE_MISMATCH"
  | "CONFLICT_RUNNING_HEAVY_JOB_EXISTS"
  | "CONFLICT_INVALID_AI_TEXT_STATUS"
  | "CONFLICT_DUPLICATE_ACTIVE_JOB"
  | "CONFLICT_USE_HEAVY_CLAIM_RPC"
  | "CONFLICT_USE_HEAVY_HEARTBEAT_RPC"
  | "CONFLICT_USE_HEAVY_COMPLETE_RPC"
  | "CONFLICT_USE_HEAVY_FAIL_RPC"
  | "AI_TEXT_AGENT_STATE_MISMATCH"
  | "CONFLICT_ACTIVE_WORKER_JOB_EXISTS"
  | "CONFLICT_AGENT_BUSY"
  | "CONFLICT_CEO_APPROVAL_REQUIRED"
  | "CONFLICT_FALLBACK_DRAINING"
  | "CONFLICT_FALLBACK_IN_GRACE_PERIOD"
  | "CONFLICT_FALLBACK_IN_PROGRESS"
  | "CONFLICT_FALLBACK_LIMIT_REACHED"
  | "CONFLICT_FALLBACK_STATE_INCONSISTENT"
  | "CONFLICT_IDEMPOTENCY_KEY_EXHAUSTED"
  | "CONFLICT_JOB_NOT_ELIGIBLE_FOR_FALLBACK"
  | "CONFLICT_MISSING_CONFIG_SNAPSHOT"
  | "CONFLICT_STALE_FALLBACK_ATTEMPT"
  | "VALIDATION_FAILED"
  | "PAYLOAD_TOO_LARGE"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "RATE_LIMITED"
  | "NOT_IMPLEMENTED"
  | "SERVICE_UNAVAILABLE"
  | "INTERNAL_ERROR";

export interface WorkerRpcErrorLike {
  code?: string | null;
  message?: string | null;
}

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
 * Derives a non-reversible audit reference (`ceo:<24-hex>`) from a verified
 * CEO session cookie token using SHA-256.
 * Raw cookie / session token material is NEVER stored in database or logs.
 */
export function deriveCeoAuditSessionRef(sessionToken: string): string {
  assertServerOnly("deriveCeoAuditSessionRef");
  if (typeof sessionToken !== "string" || sessionToken.length === 0) {
    throw new Error("CEO session token is required to derive audit reference.");
  }
  const digest = createHash("sha256")
    .update(sessionToken, "utf8")
    .digest("hex");
  return `ceo:${digest.slice(0, 24)}`;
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
 * Worker Bearer-token API boundary (exact allowlist ONLY).
 *
 * Explicitly matched:
 * - `/api/worker/ai-text/claim`
 * - `/api/worker/ai-text/heartbeat`
 * - `/api/worker/ai-text/complete`
 * - `/api/worker/ai-text/fail`
 * - `/api/worker/quarantine`
 * - `/api/worker/finalization-status`
 * - `/api/worker/presence`
 *
 * Explicitly NOT matched (remains CEO-cookie gated):
 * - `/api/worker/jobs`
 * - `/api/worker/quarantine/clear`
 * - `/api/studio/*`
 * - `/api/ai/*`
 * - Any nested, unregistered, or traversal path under `/api/worker/*`
 */
export function isWorkerApiPath(pathname: string): boolean {
  if (typeof pathname !== "string" || pathname.length === 0) {
    return false;
  }
  if (
    pathname.includes("..") ||
    pathname.includes("\\") ||
    pathname.includes("%")
  ) {
    return false;
  }
  return WORKER_EXACT_API_PATHS.has(pathname);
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

// ---------------------------------------------------------------------------
// Shared Strict Input Validators & Migration 006 RPC Error Mapper
// ---------------------------------------------------------------------------

export function isPlainObject(
  value: unknown
): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function isUuidString(value: unknown): value is string {
  return typeof value === "string" && UUID_REGEX.test(value.trim());
}

const DIAGNOSTIC_TEXT_MAX_LENGTH = 500;

function hasNulByte(value: string): boolean {
  return value.includes("\0");
}

function normalizeDiagnosticNewlines(value: string): string {
  return value.replace(/\r\n|\r|\n/g, " ");
}

export function parseNonEmptyBoundedString(
  value: unknown,
  maxLength: number,
  options?: { allowMultiline?: boolean }
): string | null {
  if (typeof value !== "string") {
    return null;
  }
  if (hasNulByte(value)) {
    return null;
  }
  const allowMultiline =
    options?.allowMultiline ?? maxLength >= DIAGNOSTIC_TEXT_MAX_LENGTH;
  if (!allowMultiline && hasForbiddenControlChars(value)) {
    return null;
  }
  const normalized = allowMultiline ? normalizeDiagnosticNewlines(value) : value;
  const trimmed = normalized.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) {
    return null;
  }
  return trimmed;
}

export function parseOptionalBoundedString(
  value: unknown,
  maxLength: number,
  options?: { allowMultiline?: boolean }
): { ok: true; value: string | null } | { ok: false } {
  if (value === undefined || value === null) {
    return { ok: true, value: null };
  }
  if (typeof value !== "string" || hasNulByte(value)) {
    return { ok: false };
  }
  const allowMultiline =
    options?.allowMultiline ?? maxLength >= DIAGNOSTIC_TEXT_MAX_LENGTH;
  if (!allowMultiline && hasForbiddenControlChars(value)) {
    return { ok: false };
  }
  const normalized = allowMultiline ? normalizeDiagnosticNewlines(value) : value;
  const trimmed = normalized.trim();
  if (trimmed.length === 0) {
    return { ok: true, value: null };
  }
  if (trimmed.length > maxLength) {
    return { ok: false };
  }
  return { ok: true, value: trimmed };
}

export function parseBoundedInteger(
  value: unknown,
  min: number,
  max: number
): number | null {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    !Number.isSafeInteger(value)
  ) {
    return null;
  }
  if (value < min || value > max) {
    return null;
  }
  return value;
}

const KNOWN_P0409_CONFLICT_CODES = new Set<WorkerApiErrorCode>([
  "CONFLICT_STALE_FENCING_TOKEN",
  "CONFLICT_LEASE_LOST",
  "CONFLICT_RESOURCE_QUARANTINED",
  "CONFLICT_ALREADY_CLEARED_QUARANTINE_ID",
  "CONFLICT_ALREADY_FINALIZED",
  "CONFLICT_PROCESS_STOP_CONFIRMATION_REQUIRED",
  "CONFLICT_DUPLICATE_IDEAS",
  "CONFLICT_QUARANTINE_MISMATCH",
  "CONFLICT_RUNNING_HEAVY_JOB_EXISTS",
  "CONFLICT_INVALID_AI_TEXT_STATUS",
  "CONFLICT_DUPLICATE_ACTIVE_JOB",
  "CONFLICT_USE_HEAVY_CLAIM_RPC",
  "CONFLICT_USE_HEAVY_HEARTBEAT_RPC",
  "CONFLICT_USE_HEAVY_COMPLETE_RPC",
  "CONFLICT_USE_HEAVY_FAIL_RPC",
  // Migration 008 manual fallback governance conflicts
  "AI_TEXT_AGENT_STATE_MISMATCH",
  "CONFLICT_ACTIVE_WORKER_JOB_EXISTS",
  "CONFLICT_AGENT_BUSY",
  "CONFLICT_CEO_APPROVAL_REQUIRED",
  "CONFLICT_FALLBACK_DRAINING",
  "CONFLICT_FALLBACK_IN_GRACE_PERIOD",
  "CONFLICT_FALLBACK_IN_PROGRESS",
  "CONFLICT_FALLBACK_LIMIT_REACHED",
  "CONFLICT_FALLBACK_STATE_INCONSISTENT",
  "CONFLICT_IDEMPOTENCY_KEY_EXHAUSTED",
  "CONFLICT_JOB_NOT_ELIGIBLE_FOR_FALLBACK",
  "CONFLICT_MISSING_CONFIG_SNAPSHOT",
  "CONFLICT_STALE_FALLBACK_ATTEMPT",
]);

const MIGRATION_008_CONFLICT_MESSAGES: Readonly<
  Partial<Record<WorkerApiErrorCode, string>>
> = Object.freeze({
  AI_TEXT_AGENT_STATE_MISMATCH:
    "Status karyawan AI berubah dan tidak lagi cocok dengan pekerjaan ini. Muat ulang status studio.",
  CONFLICT_ACTIVE_WORKER_JOB_EXISTS:
    "Masih ada pekerjaan AI Text lain yang sedang antre atau berjalan untuk episode ini.",
  CONFLICT_AGENT_BUSY:
    "Karyawan AI sedang mengerjakan tugas lain. Tunggu hingga selesai sebelum menjalankan fallback.",
  CONFLICT_CEO_APPROVAL_REQUIRED:
    "Persetujuan eksplisit CEO diperlukan sebelum menjalankan manual fallback.",
  CONFLICT_FALLBACK_DRAINING:
    "Percobaan fallback sebelumnya masih dalam masa pendinginan (draining). Tunggu hingga selesai.",
  CONFLICT_FALLBACK_IN_GRACE_PERIOD:
    "Percobaan fallback sebelumnya masih dalam masa tunggu pemulihan (grace period).",
  CONFLICT_FALLBACK_IN_PROGRESS:
    "Percobaan manual fallback untuk pekerjaan ini masih sedang berjalan.",
  CONFLICT_FALLBACK_LIMIT_REACHED:
    "Batas maksimal 2 percobaan manual fallback untuk pekerjaan ini telah tercapai.",
  CONFLICT_FALLBACK_STATE_INCONSISTENT:
    "Status riwayat fallback tidak konsisten. Muat ulang data studio dan periksa status pekerjaan.",
  CONFLICT_IDEMPOTENCY_KEY_EXHAUSTED:
    "Kunci idempotency percobaan fallback ini sudah pernah digunakan. Buat permintaan baru jika masih diizinkan.",
  CONFLICT_JOB_NOT_ELIGIBLE_FOR_FALLBACK:
    "Pekerjaan ini tidak memenuhi syarat manual fallback (hanya berlaku untuk job ai_text berstatus gagal dan tidak terkunci).",
  CONFLICT_MISSING_CONFIG_SNAPSHOT:
    "Snapshot konfigurasi pekerjaan hilang atau tidak valid sehingga manual fallback tidak dapat dijalankan.",
  CONFLICT_STALE_FALLBACK_ATTEMPT:
    "Percobaan manual fallback sudah kedaluwarsa atau digantikan oleh status pekerjaan terbaru.",
});

/**
 * Safely parses a JSON request body with mandatory `Content-Type: application/json`
 * enforcement and strict UTF-8 byte size cap.
 */
export async function parseBoundedJsonBody(
  request: {
    headers: Headers;
    text?: () => Promise<string>;
    json: () => Promise<unknown>;
  },
  maxBytes: number
): Promise<
  | { ok: true; body: unknown }
  | { ok: false; response: NextResponse }
> {
  const contentType = request.headers.get("content-type");
  const normalizedType =
    contentType !== null
      ? (contentType.split(";")[0]?.trim().toLowerCase() ?? "")
      : "";
  if (normalizedType !== "application/json") {
    return {
      ok: false,
      response: workerJsonErrorResponse(
        415,
        "UNSUPPORTED_MEDIA_TYPE",
        "Content-Type permintaan wajib application/json."
      ),
    };
  }

  const contentLengthRaw = request.headers.get("content-length");
  if (contentLengthRaw !== null) {
    const contentLength = Number(contentLengthRaw);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      return {
        ok: false,
        response: workerJsonErrorResponse(
          413,
          "PAYLOAD_TOO_LARGE",
          "Ukuran payload permintaan melebihi batas maksimum."
        ),
      };
    }
  }

  if (typeof request.text === "function") {
    let rawText: string;
    try {
      rawText = await request.text();
    } catch {
      return {
        ok: false,
        response: workerJsonErrorResponse(
          400,
          "BAD_REQUEST",
          "Format JSON permintaan tidak valid."
        ),
      };
    }

    if (Buffer.byteLength(rawText, "utf8") > maxBytes) {
      return {
        ok: false,
        response: workerJsonErrorResponse(
          413,
          "PAYLOAD_TOO_LARGE",
          "Ukuran payload permintaan melebihi batas maksimum."
        ),
      };
    }

    try {
      const parsed: unknown = JSON.parse(rawText);
      return { ok: true, body: parsed };
    } catch {
      return {
        ok: false,
        response: workerJsonErrorResponse(
          400,
          "BAD_REQUEST",
          "Format JSON permintaan tidak valid."
        ),
      };
    }
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return {
      ok: false,
      response: workerJsonErrorResponse(
        400,
        "BAD_REQUEST",
        "Format JSON permintaan tidak valid."
      ),
    };
  }

  try {
    const serialized = JSON.stringify(body);
    if (serialized && Buffer.byteLength(serialized, "utf8") > maxBytes) {
      return {
        ok: false,
        response: workerJsonErrorResponse(
          413,
          "PAYLOAD_TOO_LARGE",
          "Ukuran payload permintaan melebihi batas maksimum."
        ),
      };
    }
  } catch {
    return {
      ok: false,
      response: workerJsonErrorResponse(
        400,
        "BAD_REQUEST",
        "Format JSON permintaan tidak valid."
      ),
    };
  }

  return { ok: true, body };
}

/**
 * Maps PostgreSQL SQLSTATE + allowlisted Migration 006 reason tokens into
 * HTTP responses strictly matching `WorkerApiClient._map_http_error()`.
 * Never leaks raw database details or secrets.
 */
export function mapWorkerGovernanceRpcError(
  error: WorkerRpcErrorLike | null | undefined
): NextResponse {
  const sqlState = (error?.code ?? "").trim().toUpperCase();
  const reason = (error?.message ?? "").trim().toUpperCase();

  if (sqlState === "22023") {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "Parameter permintaan worker tidak valid."
    );
  }

  if (sqlState === "P0002") {
    return workerJsonErrorResponse(
      404,
      "NOT_FOUND",
      "Data pekerjaan atau episode tidak ditemukan."
    );
  }

  if (sqlState === "P0409") {
    const matchedCode = KNOWN_P0409_CONFLICT_CODES.has(
      reason as WorkerApiErrorCode
    )
      ? (reason as WorkerApiErrorCode)
      : "CONFLICT";
    const safeMessage =
      MIGRATION_008_CONFLICT_MESSAGES[matchedCode] ??
      "Konflik status lease, fencing token, atau resource worker.";
    return workerJsonErrorResponse(409, matchedCode, safeMessage);
  }

  return workerJsonErrorResponse(
    500,
    "INTERNAL_ERROR",
    "Terjadi kesalahan internal saat memproses permintaan worker."
  );
}
