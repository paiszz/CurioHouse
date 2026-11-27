import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE_NAME, verifySessionToken } from "@/lib/auth";
import { getSupabaseEnvStatus } from "@/lib/supabase/server";
import { fetchStudioSnapshot } from "@/lib/supabase/studio-repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate",
};

/**
 * GET /api/studio/state
 *
 * Read-only snapshot endpoint returning live CurioHouse studio state from Supabase.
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

  try {
    const snapshot = await fetchStudioSnapshot();
    return NextResponse.json(snapshot, {
      status: 200,
      headers: NO_STORE_HEADERS,
    });
  } catch (error) {
    console.error(
      "[api/studio/state] Failed to fetch studio snapshot:",
      error instanceof Error ? error.message : "UNKNOWN_ERROR"
    );
    return NextResponse.json(
      { ok: false, error: "Gagal memuat status studio." },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
