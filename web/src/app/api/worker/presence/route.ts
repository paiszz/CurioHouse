import { NextRequest } from "next/server";
import {
  isPlainObject,
  parseNonEmptyBoundedString,
  verifyWorkerRequest,
  workerJsonErrorResponse,
  workerUnauthorizedResponse,
} from "@/lib/worker-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_PRESENCE_STATUSES = new Set(["online", "offline", "busy"]);

/**
 * POST /api/worker/presence
 *
 * Worker Bearer-token authenticated endpoint for worker presence reporting.
 *
 * ARCHITECTURAL BLOCKER (Milestone 3.5C Step 2 — Fail-Closed, No Fake Persistence):
 * Migrations 001–006 do NOT define a `worker_presence` table or presence RPC.
 * Per Step 2 rules, this route validates Worker Bearer authentication and input
 * contract strictly, and honestly returns HTTP 501 (`NOT_IMPLEMENTED`) instead
 * of faking persistence or creating unapproved database tables/RPCs.
 */
export async function POST(request: NextRequest) {
  if (!verifyWorkerRequest(request)) {
    return workerUnauthorizedResponse();
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "Format JSON permintaan tidak valid."
    );
  }

  if (!isPlainObject(rawBody)) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "Body permintaan harus berupa objek JSON."
    );
  }

  const workerId = parseNonEmptyBoundedString(rawBody.worker_id, 120);
  if (!workerId) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "worker_id wajib diisi (1-120 karakter)."
    );
  }

  const statusRaw =
    rawBody.status === undefined || rawBody.status === null
      ? "online"
      : typeof rawBody.status === "string"
        ? rawBody.status.trim().toLowerCase()
        : "";
  if (!ALLOWED_PRESENCE_STATUSES.has(statusRaw)) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "status presence tidak valid (gunakan online, offline, atau busy)."
    );
  }

  if (
    rawBody.quarantined !== undefined &&
    typeof rawBody.quarantined !== "boolean"
  ) {
    return workerJsonErrorResponse(
      400,
      "BAD_REQUEST",
      "quarantined harus berupa boolean."
    );
  }

  return workerJsonErrorResponse(
    501,
    "NOT_IMPLEMENTED",
    "Persistence presence worker belum tersedia di skema database (belum ada tabel atau RPC presence pada Migration 001-006)."
  );
}
