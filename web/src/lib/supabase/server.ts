import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";

function assertServerOnly(callerName: string): void {
  if (typeof window !== "undefined") {
    throw new Error(
      `${callerName} may only be invoked on the server (Route Handlers / Server Components).`
    );
  }
}

function getRequiredPublicEnv(): { url: string; anonKey: string } {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();

  if (!url || !anonKey) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY environment variable."
    );
  }

  return { url, anonKey };
}

function resolveServerSecretKey(): {
  key: string | null;
  source: "SUPABASE_SECRET_KEY" | "SUPABASE_SERVICE_ROLE_KEY" | "none";
} {
  const secretKey = process.env.SUPABASE_SECRET_KEY?.trim();
  if (secretKey) {
    return { key: secretKey, source: "SUPABASE_SECRET_KEY" };
  }

  const legacyServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (legacyServiceRoleKey) {
    return { key: legacyServiceRoleKey, source: "SUPABASE_SERVICE_ROLE_KEY" };
  }

  return { key: null, source: "none" };
}

/**
 * Standard server-side Supabase client bound to the public anon key.
 * Subject to Row Level Security (RLS).
 */
export function createSupabaseServerClient(): SupabaseClient<Database> {
  assertServerOnly("createSupabaseServerClient");
  const { url, anonKey } = getRequiredPublicEnv();

  return createClient<Database>(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

/**
 * Privileged server-only Supabase admin client using `SUPABASE_SECRET_KEY`
 * (primary) or `SUPABASE_SERVICE_ROLE_KEY` (backward-compatible fallback).
 *
 * SECURITY CONTRACT:
 * - Bypasses Row Level Security (RLS) via `service_role`.
 * - MUST ONLY be called from server-side Route Handlers or Server Actions AFTER
 *   verifying the CEO PIN session cookie (`web/src/proxy.ts` + `verifySessionToken()`).
 * - Protected at build time by `import "server-only"`.
 */
export function createSupabaseAdminClient(): SupabaseClient<Database> {
  assertServerOnly("createSupabaseAdminClient");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const { key: serverSecretKey } = resolveServerSecretKey();

  if (!url || !serverSecretKey) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or server-side Supabase secret key."
    );
  }

  return createClient<Database>(url, serverSecretKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

/**
 * Non-sensitive boolean presence check for Supabase environment variables.
 * Never returns or logs credential values.
 */
export function getSupabaseEnvStatus(): {
  hasUrl: boolean;
  hasAnonKey: boolean;
  hasServerSecretKey: boolean;
  secretKeySource: "SUPABASE_SECRET_KEY" | "SUPABASE_SERVICE_ROLE_KEY" | "none";
} {
  assertServerOnly("getSupabaseEnvStatus");
  const { key, source } = resolveServerSecretKey();
  return {
    hasUrl: Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL?.trim()),
    hasAnonKey: Boolean(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim()),
    hasServerSecretKey: Boolean(key),
    secretKeySource: source,
  };
}
