import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { SESSION_COOKIE_NAME, verifySessionToken } from "@/lib/auth";
import {
  isWorkerApiPath,
  verifyWorkerRequest,
  workerUnauthorizedResponse,
} from "@/lib/worker-auth";

const PUBLIC_PATHS = new Set([
  "/login",
  "/api/auth/login",
  "/api/auth/logout",
  "/manifest.json",
  "/favicon.ico",
]);

function isPublicAsset(pathname: string): boolean {
  return (
    PUBLIC_PATHS.has(pathname) ||
    pathname.startsWith("/_next/") ||
    pathname.startsWith("/icons/")
  );
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Worker Proxy API boundary: authenticated strictly via Bearer WORKER_API_TOKEN
  // (never requires CEO cookie; never falls back to CEO cookie).
  if (isWorkerApiPath(pathname)) {
    if (!verifyWorkerRequest(request)) {
      return workerUnauthorizedResponse();
    }
    return NextResponse.next();
  }

  const sessionToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const isAuthenticated = await verifySessionToken(sessionToken);

  if (pathname === "/login") {
    if (isAuthenticated) {
      return NextResponse.redirect(new URL("/", request.url));
    }
    return NextResponse.next();
  }

  if (isPublicAsset(pathname)) {
    return NextResponse.next();
  }

  // Default secure boundary: all Studio pages & CEO API routes (including
  // `/api/worker/jobs`, `/api/studio/*`, `/api/ai/*`, and any future CEO routes)
  // require a valid CEO session cookie; Bearer tokens are NEVER accepted here.
  if (!isAuthenticated) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json(
        { error: "Akses ditolak. Login CEO diperlukan." },
        { status: 401 }
      );
    }
    const loginUrl = new URL("/login", request.url);
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|icons/|manifest.json).*)",
  ],
};
