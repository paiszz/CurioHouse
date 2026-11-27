import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE_NAME, verifySessionToken } from "@/lib/auth";
import { getSupabaseEnvStatus } from "@/lib/supabase/server";
import { fetchStudioSnapshot } from "@/lib/supabase/studio-repository";
import { createStudioSseStream } from "@/lib/studio-sse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate",
};

const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

/**
 * GET /api/studio/stream
 *
 * Authenticated Server-Sent Events (SSE) endpoint streaming live CurioHouse
 * studio snapshots and change-detected updates from Supabase.
 *
 * Protected by defense-in-depth:
 *   1. Edge/Middleware CEO gate (`web/src/proxy.ts`)
 *   2. Explicit HMAC-SHA256 CEO cookie verification inside this Route Handler
 */
export async function GET(request: NextRequest) {
  const sessionToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const isAuthenticated = await verifySessionToken(sessionToken);

  if (!isAuthenticated) {
    return NextResponse.json(
      { ok: false, error: "Akses ditolak. Login CEO diperlukan." },
      { status: 401, headers: NO_STORE_HEADERS }
    );
  }

  const envStatus = getSupabaseEnvStatus();
  if (!envStatus.hasUrl || !envStatus.hasServerSecretKey) {
    return NextResponse.json(
      { ok: false, error: "Konfigurasi database studio belum tersedia." },
      { status: 503, headers: NO_STORE_HEADERS }
    );
  }

  let initialSnapshot;
  try {
    initialSnapshot = await fetchStudioSnapshot();
  } catch (error) {
    console.error(
      "[api/studio/stream] Initial snapshot failed:",
      error instanceof Error ? error.message : "UNKNOWN_ERROR"
    );
    return NextResponse.json(
      { ok: false, error: "Gagal membuka stream status studio." },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }

  const stream = createStudioSseStream({
    initialSnapshot,
    fetchSnapshot: fetchStudioSnapshot,
    signal: request.signal,
    onTransientError: (message) => {
      console.error("[api/studio/stream] Transient poll failure:", message);
    },
  });

  return new Response(stream, {
    status: 200,
    headers: SSE_HEADERS,
  });
}
