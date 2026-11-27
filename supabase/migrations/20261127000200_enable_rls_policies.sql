-- CurioHouse — Phase 1D.1 Migration 002: Row Level Security (Default-Deny)
--
-- SECURITY MODEL (CEO PIN Gate + Supabase RLS):
-- CurioHouse authenticates the CEO via a custom server-side HMAC-SHA256 HttpOnly
-- cookie (`curiohouse_session` verified in `web/src/proxy.ts` and `web/src/lib/auth.ts`),
-- NOT via Supabase GoTrue (`auth.users`).
--
-- Consequently, any browser request using `NEXT_PUBLIC_SUPABASE_ANON_KEY` runs as
-- PostgreSQL role `anon` (`auth.uid() IS NULL`).
--
-- Policy posture in Phase 1D.1:
-- 1. Enable RLS on all 5 core tables.
-- 2. Default-deny ALL read and write operations for `anon` and `authenticated`
--    (zero permissive public policies).
-- 3. Explicitly revoke write privileges from `anon` as defense-in-depth.
-- 4. Grant explicit server-side access to `service_role` (used exclusively inside
--    CEO-protected Next.js Route Handlers and trusted local/VPS worker scripts).
--
-- Future Phase 1D.2 decision (documented in docs/SUPABASE_SETUP.md):
-- To stream live updates to the browser without weakening RLS, either:
--   (A) Stream via CEO-authenticated Next.js API / Server-Sent Events (SSE) using
--       `service_role` on the server, OR
--   (B) Introduce Supabase Auth / minted short-lived Supabase JWTs bound to the
--       CEO session and add narrowly-scoped `authenticated` SELECT policies.

alter table public.channels enable row level security;
alter table public.ideas_ledger enable row level security;
alter table public.episodes enable row level security;
alter table public.agent_states enable row level security;
alter table public.worker_jobs enable row level security;

-- Defense-in-depth: revoke ALL table privileges from PUBLIC, anon, and authenticated
-- (RLS policies are NOT a substitute for explicit PostgreSQL GRANT/REVOKE.)
revoke all on table
  public.channels,
  public.ideas_ledger,
  public.episodes,
  public.agent_states,
  public.worker_jobs
from public, anon, authenticated;

-- Explicitly grant only required DML privileges to trusted server-only service_role
grant select, insert, update, delete on table
  public.channels,
  public.ideas_ledger,
  public.episodes,
  public.agent_states,
  public.worker_jobs
to service_role;

-- Harden trigger function execution privileges
revoke all on function public.set_updated_at() from public, anon, authenticated;
grant execute on function public.set_updated_at() to service_role;

-- Explicit server-only service_role policies (trusted backend & worker only)
drop policy if exists "service_role_full_access_channels" on public.channels;
create policy "service_role_full_access_channels"
  on public.channels
  for all
  to service_role
  using (true)
  with check (true);

drop policy if exists "service_role_full_access_ideas_ledger" on public.ideas_ledger;
create policy "service_role_full_access_ideas_ledger"
  on public.ideas_ledger
  for all
  to service_role
  using (true)
  with check (true);

drop policy if exists "service_role_full_access_episodes" on public.episodes;
create policy "service_role_full_access_episodes"
  on public.episodes
  for all
  to service_role
  using (true)
  with check (true);

drop policy if exists "service_role_full_access_agent_states" on public.agent_states;
create policy "service_role_full_access_agent_states"
  on public.agent_states
  for all
  to service_role
  using (true)
  with check (true);

drop policy if exists "service_role_full_access_worker_jobs" on public.worker_jobs;
create policy "service_role_full_access_worker_jobs"
  on public.worker_jobs
  for all
  to service_role
  using (true)
  with check (true);
