import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE_NAME, verifySessionToken } from "@/lib/auth";
import { getSupabaseEnvStatus } from "@/lib/supabase/server";
import {
  executeStudioAction,
  parseStudioActionPayload,
} from "@/lib/supabase/studio-actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate",
};

/**
 * POST /api/studio/actions
 *
 * Authenticated CEO action endpoint for CurioHouse database mutations.
 * Protected by defense-in-depth:
 *   1. Edge/Middleware CEO gate (`web/src/proxy.ts`)
 *   2. Explicit HMAC-SHA256 CEO cookie verification inside this Route Handler
 *   3. Strict payload allowlist & UUID validation (no mass assignment)
 */
export async function POST(request: NextRequest) {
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

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Format JSON permintaan tidak valid." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const parsed = parseStudioActionPayload(rawBody);
  if (!parsed.valid) {
    return NextResponse.json(
      { ok: false, error: parsed.error },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  try {
    const result = await executeStudioAction(parsed.payload);
    if (!result.ok) {
      return NextResponse.json(
        { ok: false, error: result.error },
        { status: result.status, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(result, {
      status: 200,
      headers: NO_STORE_HEADERS,
    });
  } catch (error) {
    console.error(
      "[api/studio/actions] Action failed:",
      error instanceof Error ? error.message : "UNKNOWN_ERROR"
    );
    return NextResponse.json(
      { ok: false, error: "Gagal memproses aksi studio." },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
