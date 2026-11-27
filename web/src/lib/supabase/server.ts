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
 * Privileged server-only Supabase admin client using `SUPABASE_SERVICE_ROLE_KEY`.
 *
 * SECURITY CONTRACT:
 * - Bypasses Row Level Security (RLS).
 * - MUST ONLY be called from server-side Route Handlers or Server Actions AFTER
 *   verifying the CEO PIN session cookie (`web/src/proxy.ts` + `verifySessionToken()`).
 * - NEVER import this module into Client Components.
 */
export function createSupabaseAdminClient(): SupabaseClient<Database> {
  assertServerOnly("createSupabaseAdminClient");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!url || !serviceRoleKey) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY environment variable."
    );
  }

  return createClient<Database>(url, serviceRoleKey, {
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
  hasServiceRoleKey: boolean;
} {
  assertServerOnly("getSupabaseEnvStatus");
  return {
    hasUrl: Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL?.trim()),
    hasAnonKey: Boolean(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim()),
    hasServiceRoleKey: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()),
  };
}
