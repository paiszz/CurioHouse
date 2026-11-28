import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE_NAME, verifySessionToken } from "@/lib/auth";
import { consumeAiRateLimit, deriveAiRateLimitKey } from "@/lib/ai/rate-limit";
import { getSupabaseEnvStatus } from "@/lib/supabase/server";
import {
  enqueueWorkerJob,
  parseEnqueueWorkerJobPayload,
} from "@/lib/supabase/worker-jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate",
};

/**
 * POST /api/worker/jobs
 *
 * CEO-authenticated, rate-limited endpoint to enqueue asynchronous media/CLI
 * jobs (`audio`, `render`, `yt_dlp`) atomically into `public.worker_jobs`.
 */
export async function POST(request: NextRequest) {
  const sessionToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const isAuthenticated = await verifySessionToken(sessionToken);

  if (!isAuthenticated || !sessionToken) {
    return NextResponse.json(
      { ok: false, error: "Akses ditolak. Login CEO diperlukan." },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  const rateLimitKey = deriveAiRateLimitKey(sessionToken);
  const limitDecision = consumeAiRateLimit(rateLimitKey);
  if (!limitDecision.allowed) {
    return NextResponse.json(
      {
        ok: false,
        error: `Terlalu banyak permintaan. Coba lagi dalam ${limitDecision.retryAfterSeconds} detik.`,
      },
      {
        status: 429,
        headers: {
          ...NO_STORE_HEADERS,
          "Retry-After": String(limitDecision.retryAfterSeconds),
        },
      }
    );
  }

  const envStatus = getSupabaseEnvStatus();
  if (!envStatus.hasUrl || !envStatus.hasServerSecretKey) {
    return NextResponse.json(
      { ok: false, error: "Konfigurasi database studio belum tersedia." },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Format JSON permintaan tidak valid." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const parsed = parseEnqueueWorkerJobPayload(rawBody);
  if (!parsed.valid) {
    return NextResponse.json(
      { ok: false, error: parsed.error },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  try {
    const result = await enqueueWorkerJob(parsed.payload);
    if (!result.ok) {
      return NextResponse.json(
        { ok: false, error: result.error },
        { status: result.status, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(result, {
      status: 201,
      headers: NO_STORE_HEADERS,
    });
  } catch (error) {
    console.error(
      "[api/worker/jobs] Unexpected error:",
      error instanceof Error ? error.name : "UNKNOWN_ERROR"
    );
    return NextResponse.json(
      { ok: false, error: "Gagal memproses antrean pekerjaan worker." },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
