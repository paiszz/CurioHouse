-- CurioHouse — Milestone 3.5D Stage 1 Migration 008:
-- Server-Controlled Manual 3-Tier Fallback Governance
--
-- IMPORTANT:
-- - Strictly additive and forward-only: does NOT modify Migrations 001–007.
-- - Zero destructive DDL (no DROP TABLE, DROP COLUMN, DROP FUNCTION, TRUNCATE, DELETE, CASCADE).
-- - Adds:
--     1. `public.worker_fallback_fencing_seq` (monotonic fencing token per manual fallback attempt).
--     2. `public.worker_fallback_policy` (single-row server-controlled policy `manual_3tier`;
--        RLS enabled; `service_role` SELECT ONLY — runtime cannot mutate policy).
--     3. `public.worker_fallback_attempts` (RLS enabled; `service_role` SELECT/INSERT/UPDATE only —
--        NO DELETE grant; preserves full historical audit trail).
--     4. Six atomic RPCs (`SECURITY INVOKER`, fixed `search_path = pg_catalog, public`,
--        `REVOKE ALL FROM PUBLIC, anon, authenticated`, `GRANT EXECUTE TO service_role`):
--          - `public.studio_claim_manual_fallback`
--          - `public.studio_mark_manual_fallback_running`
--          - `public.studio_renew_manual_fallback_lease`
--          - `public.studio_complete_manual_fallback_atomic`
--          - `public.studio_fail_manual_fallback_attempt`
--          - `public.studio_recover_stale_manual_fallbacks`
-- - Strictly adheres to audited global lock order from Migrations 003–007:
--     L0 (`pg_advisory_xact_lock(4301001, 1)`)
--     -> L1 / L1b (`pg_advisory_xact_lock(4301003, 1)` for fallback sweeper)
--     -> L2 (`public.episodes FOR NO KEY UPDATE`, multi-row `ORDER BY id ASC`)
--     -> L3 (`public.worker_jobs FOR UPDATE`, multi-row `ORDER BY id ASC`)
--     -> L3b (`public.worker_fallback_attempts FOR UPDATE`, multi-row `ORDER BY attempt_number/attempt_id ASC`)
--     -> L4 (`public.agent_states FOR UPDATE`, multi-row `ORDER BY agent_id ASC`)
-- - NOTE ON TIMEOUT & DRAIN MODEL:
--     `nominal_http_budget_seconds` (45s = 3 serial providers x 15s configured timeout) is a
--     NOMINAL aggregate timeout budget, NOT a guaranteed hard wall-clock maximum (Node.js event-loop
--     delay, abort teardown, and response parsing can exceed it). `grace_period_seconds` (30s) is a
--     conservative operational safety margin, NOT physical proof that an external cloud provider
--     stopped inference. Database write integrity is guaranteed 100% by monotonic fencing tokens,
--     non-resurrecting lease checks, and the active/draining partial unique index.

-- ============================================================================
-- 1. Sequence: `public.worker_fallback_fencing_seq`
-- ============================================================================

create sequence if not exists public.worker_fallback_fencing_seq
  as bigint
  start with 1
  increment by 1
  minvalue 1
  no cycle;

revoke all on sequence public.worker_fallback_fencing_seq
  from public, anon, authenticated;

grant usage, select on sequence public.worker_fallback_fencing_seq
  to service_role;

-- ============================================================================
-- 2. Table: `public.worker_fallback_policy` (Server-Controlled Policy SSOT)
--    `service_role` has SELECT ONLY; runtime application roles cannot mutate.
-- ============================================================================

create table if not exists public.worker_fallback_policy (
  policy_key text primary key
    check (policy_key = 'manual_3tier'),
  per_provider_timeout_seconds integer not null default 15
    check (per_provider_timeout_seconds between 5 and 30),
  provider_count integer not null default 3
    check (provider_count between 1 and 5),
  nominal_http_budget_seconds integer generated always as (
    per_provider_timeout_seconds * provider_count
  ) stored,
  default_lease_ttl_seconds integer not null default 120
    check (default_lease_ttl_seconds between 30 and 300),
  grace_period_seconds integer not null default 30
    check (grace_period_seconds between 10 and 120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint worker_fallback_policy_lease_gt_budget_check
    check (default_lease_ttl_seconds > nominal_http_budget_seconds)
);

insert into public.worker_fallback_policy (
  policy_key,
  per_provider_timeout_seconds,
  provider_count,
  default_lease_ttl_seconds,
  grace_period_seconds
)
values ('manual_3tier', 15, 3, 120, 30)
on conflict (policy_key) do nothing;

drop trigger if exists trg_worker_fallback_policy_updated_at
  on public.worker_fallback_policy;
create trigger trg_worker_fallback_policy_updated_at
  before update on public.worker_fallback_policy
  for each row execute function public.set_updated_at();

alter table public.worker_fallback_policy enable row level security;

revoke all on table public.worker_fallback_policy
  from public, anon, authenticated;

-- Strictly read-only for service_role: runtime application code cannot alter policy.
grant select on table public.worker_fallback_policy
  to service_role;

drop policy if exists "service_role_read_worker_fallback_policy"
  on public.worker_fallback_policy;
create policy "service_role_read_worker_fallback_policy"
  on public.worker_fallback_policy
  for select
  to service_role
  using (true);

-- ============================================================================
-- 3. Table: `public.worker_fallback_attempts` (Audit & Concurrency Tracking)
--    RLS enabled; `service_role` SELECT/INSERT/UPDATE only (NO DELETE).
-- ============================================================================

create table if not exists public.worker_fallback_attempts (
  attempt_id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.worker_jobs(id) on delete restrict,
  episode_id uuid not null references public.episodes(id) on delete restrict,
  agent_id text not null
    check (agent_id in ('nolan', 'tifa', 'rohan', 'evelyn')),
  attempt_number integer not null
    check (attempt_number between 1 and 2),
  fencing_token bigint not null unique
    check (fencing_token > 0),
  idempotency_key text not null
    check (
      length(trim(idempotency_key)) between 8 and 128
      and idempotency_key !~ E'[\\r\\n\\x00]'
    ),
  status text not null
    check (status in ('claimed', 'running', 'draining', 'completed', 'failed')),
  provider_termination_state text not null default 'not_started'
    check (
      provider_termination_state in (
        'not_started',
        'in_flight',
        'confirmed_stopped',
        'unconfirmed'
      )
    ),
  ceo_session_ref text not null
    check (
      length(trim(ceo_session_ref)) between 1 and 200
      and ceo_session_ref !~ E'[\\r\\n\\x00]'
    ),
  ceo_approval_reason text not null
    check (
      length(trim(ceo_approval_reason)) between 1 and 500
      and ceo_approval_reason !~ E'\\x00'
    ),
  provider_used text
    check (
      provider_used is null
      or provider_used in ('gemini', 'groq', 'openrouter')
    ),
  per_provider_timeout_seconds integer not null
    check (per_provider_timeout_seconds between 5 and 30),
  provider_count integer not null
    check (provider_count between 1 and 5),
  nominal_http_budget_seconds integer not null
    check (nominal_http_budget_seconds between 5 and 150),
  grace_period_seconds integer not null
    check (grace_period_seconds between 10 and 120),
  lease_expires_at timestamptz not null,
  drain_until timestamptz,
  heartbeat_at timestamptz not null default now(),
  result_json jsonb
    check (result_json is null or jsonb_typeof(result_json) = 'object'),
  error_code text
    check (error_code is null or length(trim(error_code)) between 1 and 80),
  error_message text
    check (error_message is null or length(trim(error_message)) between 1 and 1000),
  claimed_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint worker_fallback_attempts_terminal_finished_check check (
    (status in ('completed', 'failed') and finished_at is not null)
    or (status in ('claimed', 'running', 'draining') and finished_at is null)
  ),
  constraint worker_fallback_attempts_draining_check check (
    (
      status = 'draining'
      and drain_until is not null
      and provider_termination_state = 'unconfirmed'
    )
    or status <> 'draining'
  ),
  constraint worker_fallback_attempts_completed_check check (
    (
      status = 'completed'
      and provider_used in ('gemini', 'groq', 'openrouter')
      and provider_termination_state = 'confirmed_stopped'
      and result_json is not null
    )
    or status <> 'completed'
  ),
  constraint worker_fallback_attempts_budget_parity_check check (
    nominal_http_budget_seconds = per_provider_timeout_seconds * provider_count
  )
);

-- At most 2 attempts per job (attempt_number in 1..2)
create unique index if not exists worker_fallback_attempts_job_attempt_uidx
  on public.worker_fallback_attempts (job_id, attempt_number);

-- Deterministic idempotency replay per (job_id, idempotency_key)
create unique index if not exists worker_fallback_attempts_job_idempotency_uidx
  on public.worker_fallback_attempts (job_id, idempotency_key);

-- Physically prevents Attempt #2 while Attempt #1 is claimed, running, or draining
create unique index if not exists worker_fallback_attempts_one_active_per_job_uidx
  on public.worker_fallback_attempts (job_id)
  where status in ('claimed', 'running', 'draining');

-- Supports stale/draining recovery sweeper
create index if not exists worker_fallback_attempts_recovery_idx
  on public.worker_fallback_attempts (status, lease_expires_at, drain_until)
  where status in ('claimed', 'running', 'draining');

drop trigger if exists trg_worker_fallback_attempts_updated_at
  on public.worker_fallback_attempts;
create trigger trg_worker_fallback_attempts_updated_at
  before update on public.worker_fallback_attempts
  for each row execute function public.set_updated_at();

alter table public.worker_fallback_attempts enable row level security;

revoke all on table public.worker_fallback_attempts
  from public, anon, authenticated;

-- No DELETE grant: historical fallback attempt records are strictly preserved.
grant select, insert, update on table public.worker_fallback_attempts
  to service_role;

drop policy if exists "service_role_access_worker_fallback_attempts"
  on public.worker_fallback_attempts;
create policy "service_role_access_worker_fallback_attempts"
  on public.worker_fallback_attempts
  for all
  to service_role
  using (true)
  with check (true);

-- ============================================================================
-- 4. RPC 1: `public.studio_claim_manual_fallback`
--    Lock Order: Snapshot (`worker_jobs`, unlocked)
--             -> L0 (`studio_acquire_worker_reset_lock`)
--             -> L2 (`episodes FOR NO KEY UPDATE`)
--             -> L3 (`worker_jobs FOR UPDATE`)
--             -> L3b (`worker_fallback_attempts ORDER BY attempt_number ASC FOR UPDATE`)
--             -> L4 (`agent_states FOR UPDATE`)
--    F-008-06: Checks `(job_id, idempotency_key)` BEFORE new-claim eligibility checks.
--    F-008-07: Reads immutable timeout/grace policy exclusively from `worker_fallback_policy`.
-- ============================================================================

create or replace function public.studio_claim_manual_fallback(
  p_job_id uuid,
  p_idempotency_key text,
  p_ceo_fallback_approved boolean,
  p_ceo_session_ref text,
  p_reason text,
  p_lease_ttl_seconds integer default null
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_idempotency_key text;
  v_session_ref text;
  v_safe_reason text;
  v_policy record;
  v_lease_ttl integer;
  v_snap record;
  v_ep record;
  v_job record;
  v_existing record;
  v_active record;
  v_effective_start timestamptz;
  v_recovery_after timestamptz;
  v_agent_id text;
  v_snap_agent_id text;
  v_next_attempt integer;
  v_fencing_token bigint;
  v_agent record;
  v_agent_updated integer;
  v_recovered_working_attempt boolean := false;
  v_inserted record;
  v_now timestamptz;
begin
  -- 1. Strict pre-lock input validation
  if p_job_id is null then
    raise exception 'INVALID_FALLBACK_CLAIM_ARGS'
      using errcode = '22023';
  end if;

  if p_idempotency_key is null or p_idempotency_key ~ E'[\\r\\n\\x00]' then
    raise exception 'INVALID_IDEMPOTENCY_KEY'
      using errcode = '22023';
  end if;
  v_idempotency_key := trim(p_idempotency_key);
  if length(v_idempotency_key) < 8 or length(v_idempotency_key) > 128 then
    raise exception 'INVALID_IDEMPOTENCY_KEY'
      using errcode = '22023';
  end if;

  if p_ceo_session_ref is null or p_ceo_session_ref ~ E'[\\r\\n\\x00]' then
    raise exception 'INVALID_CEO_SESSION_REF'
      using errcode = '22023';
  end if;
  v_session_ref := trim(p_ceo_session_ref);
  if length(v_session_ref) = 0 or length(v_session_ref) > 200 then
    raise exception 'INVALID_CEO_SESSION_REF'
      using errcode = '22023';
  end if;

  if p_reason is null or p_reason ~ E'\\x00' then
    raise exception 'INVALID_FALLBACK_REASON'
      using errcode = '22023';
  end if;
  v_safe_reason := trim(regexp_replace(p_reason, E'[\\r\\n]+', ' ', 'g'));
  if length(v_safe_reason) = 0 or length(v_safe_reason) > 500 then
    raise exception 'INVALID_FALLBACK_REASON'
      using errcode = '22023';
  end if;

  if p_ceo_fallback_approved is not true then
    raise exception 'CONFLICT_CEO_APPROVAL_REQUIRED'
      using errcode = 'P0409';
  end if;

  -- 2. Read & validate server-controlled policy (fail-closed if missing or invalid)
  select *
    into v_policy
  from public.worker_fallback_policy
  where policy_key = 'manual_3tier';

  if not found
     or v_policy.per_provider_timeout_seconds is null
     or v_policy.provider_count is null
     or v_policy.nominal_http_budget_seconds is null
     or v_policy.default_lease_ttl_seconds is null
     or v_policy.grace_period_seconds is null
     or v_policy.per_provider_timeout_seconds not between 5 and 30
     or v_policy.provider_count not between 1 and 5
     or v_policy.nominal_http_budget_seconds <> (v_policy.per_provider_timeout_seconds * v_policy.provider_count)
     or v_policy.default_lease_ttl_seconds not between 30 and 300
     or v_policy.grace_period_seconds not between 10 and 120
     or v_policy.default_lease_ttl_seconds <= v_policy.nominal_http_budget_seconds then
    raise exception 'FALLBACK_POLICY_NOT_CONFIGURED'
      using errcode = 'P0001';
  end if;

  v_lease_ttl := coalesce(p_lease_ttl_seconds, v_policy.default_lease_ttl_seconds);
  if v_lease_ttl < 30
     or v_lease_ttl > 300
     or v_lease_ttl <= v_policy.nominal_http_budget_seconds then
    raise exception 'INVALID_FALLBACK_LEASE_TTL'
      using errcode = '22023';
  end if;

  -- 3. Unlocked snapshot lookup of `worker_jobs` (never lock L3 before L2)
  select id, episode_id, job_type
    into v_snap
  from public.worker_jobs
  where id = p_job_id;

  if not found then
    raise exception 'JOB_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  if v_snap.job_type <> 'ai_text' then
    raise exception 'CONFLICT_JOB_NOT_ELIGIBLE_FOR_FALLBACK'
      using errcode = 'P0409';
  end if;

  -- 4. Acquire locks strictly in global lock order: L0 -> L2 -> L3 -> L3b
  perform public.studio_acquire_worker_reset_lock();

  -- L2: Lock episode row
  select e.id, e.channel_id, e.status
    into v_ep
  from public.episodes e
  where e.id = v_snap.episode_id
  for no key update of e;

  if not found then
    raise exception 'EPISODE_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  -- L3: Lock target worker_jobs row
  select *
    into v_job
  from public.worker_jobs
  where id = p_job_id
  for update;

  if not found then
    raise exception 'JOB_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  if v_job.job_type <> 'ai_text' then
    raise exception 'CONFLICT_JOB_NOT_ELIGIBLE_FOR_FALLBACK'
      using errcode = 'P0409';
  end if;

  -- L3b: Lock all existing fallback attempts for this job in deterministic order
  perform 1
  from public.worker_fallback_attempts
  where job_id = v_job.id
  order by attempt_number asc
  for update;

  v_now := now();

  -- 5. F-008-06: Check `(job_id, idempotency_key)` BEFORE new-claim eligibility checks
  select *
    into v_existing
  from public.worker_fallback_attempts
  where job_id = v_job.id
    and idempotency_key = v_idempotency_key;

  if found then
    if v_existing.status = 'completed' then
      return jsonb_build_object(
        'idempotent_replay', true,
        'attempt_id', v_existing.attempt_id,
        'job_id', v_existing.job_id,
        'episode_id', v_existing.episode_id,
        'agent_id', v_existing.agent_id,
        'attempt_number', v_existing.attempt_number,
        'fallback_count', v_job.fallback_count,
        'fencing_token', v_existing.fencing_token,
        'idempotency_key', v_existing.idempotency_key,
        'status', v_existing.status,
        'job_status', v_job.status,
        'provider_used', v_existing.provider_used,
        'per_provider_timeout_ms', v_existing.per_provider_timeout_seconds * 1000,
        'nominal_http_budget_seconds', v_existing.nominal_http_budget_seconds,
        'grace_period_seconds', v_existing.grace_period_seconds
      );
    end if;

    if v_existing.status = 'draining' then
      if v_now <= v_existing.drain_until then
        raise exception 'CONFLICT_FALLBACK_DRAINING'
          using errcode = 'P0409';
      end if;
      raise exception 'CONFLICT_IDEMPOTENCY_KEY_EXHAUSTED'
        using errcode = 'P0409';
    end if;

    if v_existing.status in ('claimed', 'running') then
      v_effective_start := coalesce(v_existing.started_at, v_existing.claimed_at);
      v_recovery_after := greatest(
        v_existing.lease_expires_at,
        v_effective_start + make_interval(secs => v_existing.nominal_http_budget_seconds)
      ) + make_interval(secs => v_existing.grace_period_seconds);

      if v_now <= v_existing.lease_expires_at then
        raise exception 'CONFLICT_FALLBACK_IN_PROGRESS'
          using errcode = 'P0409';
      elsif v_now <= v_recovery_after then
        raise exception 'CONFLICT_FALLBACK_IN_GRACE_PERIOD'
          using errcode = 'P0409';
      else
        raise exception 'CONFLICT_IDEMPOTENCY_KEY_EXHAUSTED'
          using errcode = 'P0409';
      end if;
    end if;

    -- status = 'failed'
    raise exception 'CONFLICT_IDEMPOTENCY_KEY_EXHAUSTED'
      using errcode = 'P0409';
  end if;

  -- 6. New-claim eligibility checks (ONLY reached for a brand-new idempotency_key)
  if v_job.status <> 'failed' or v_job.locked_by is not null then
    raise exception 'CONFLICT_JOB_NOT_ELIGIBLE_FOR_FALLBACK'
      using errcode = 'P0409';
  end if;

  -- Prevent Web Studio takeover when another active ai_text job exists for this episode
  if exists (
    select 1
    from public.worker_jobs w
    where w.episode_id = v_ep.id
      and w.job_type = 'ai_text'
      and w.status in ('queued', 'running')
  ) then
    raise exception 'CONFLICT_ACTIVE_WORKER_JOB_EXISTS'
      using errcode = 'P0409';
  end if;

  if v_job.config_snapshot_json is null
     or jsonb_typeof(v_job.config_snapshot_json) <> 'object' then
    raise exception 'CONFLICT_MISSING_CONFIG_SNAPSHOT'
      using errcode = 'P0409';
  end if;

  v_agent_id := lower(trim(coalesce(v_job.payload_json->>'agent_id', '')));
  v_snap_agent_id := lower(trim(coalesce(v_job.config_snapshot_json->>'agent_id', '')));
  if v_agent_id not in ('nolan', 'tifa', 'rohan', 'evelyn')
     or (length(v_snap_agent_id) > 0 and v_snap_agent_id <> v_agent_id) then
    raise exception 'INVALID_AI_TEXT_AGENT'
      using errcode = 'P0001';
  end if;

  -- Enforce per-agent episode status allowlist (aligned with Migration 006)
  if (v_agent_id = 'nolan' and v_ep.status <> 'draft')
     or (v_agent_id = 'tifa' and v_ep.status not in ('draft', 'researching', 'revision_requested'))
     or (v_agent_id = 'rohan' and v_ep.status not in ('scripting', 'revision_requested'))
     or (v_agent_id = 'evelyn' and v_ep.status not in ('script_approved', 'rendering', 'waiting_final_approval', 'revision_requested')) then
    raise exception 'CONFLICT_INVALID_AI_TEXT_STATUS'
      using errcode = 'P0409';
  end if;

  -- 7. Check any active/draining attempt on this job & perform conservative lazy recovery ONLY past drain/recovery cutoff
  select *
    into v_active
  from public.worker_fallback_attempts
  where job_id = v_job.id
    and status in ('claimed', 'running', 'draining')
  order by attempt_number asc
  limit 1;

  if found then
    if v_active.status = 'draining' then
      if v_now <= v_active.drain_until then
        raise exception 'CONFLICT_FALLBACK_DRAINING'
          using errcode = 'P0409';
      end if;

      update public.worker_fallback_attempts
      set
        status = 'failed',
        finished_at = v_now
      where attempt_id = v_active.attempt_id
        and status = 'draining';
    else
      v_effective_start := coalesce(v_active.started_at, v_active.claimed_at);
      v_recovery_after := greatest(
        v_active.lease_expires_at,
        v_effective_start + make_interval(secs => v_active.nominal_http_budget_seconds)
      ) + make_interval(secs => v_active.grace_period_seconds);

      if v_now <= v_active.lease_expires_at then
        raise exception 'CONFLICT_FALLBACK_IN_PROGRESS'
          using errcode = 'P0409';
      elsif v_now <= v_recovery_after then
        raise exception 'CONFLICT_FALLBACK_IN_GRACE_PERIOD'
          using errcode = 'P0409';
      end if;

      update public.worker_fallback_attempts
      set
        status = 'failed',
        provider_termination_state = 'unconfirmed',
        error_code = coalesce(error_code, 'fallback_lease_expired'),
        error_message = coalesce(error_message, 'Manual fallback lease expired and passed conservative recovery grace window.'),
        finished_at = v_now
      where attempt_id = v_active.attempt_id
        and status in ('claimed', 'running');

      v_recovered_working_attempt := true;
    end if;
  end if;

  -- 8. Enforce hard 2-attempt cap & historical fallback_count consistency
  if v_job.fallback_count >= 2 then
    raise exception 'CONFLICT_FALLBACK_LIMIT_REACHED'
      using errcode = 'P0409';
  end if;

  v_next_attempt := v_job.fallback_count + 1;
  if exists (
    select 1
    from public.worker_fallback_attempts
    where job_id = v_job.id
      and attempt_number >= v_next_attempt
  ) then
    raise exception 'CONFLICT_FALLBACK_STATE_INCONSISTENT'
      using errcode = 'P0409';
  end if;

  -- 9. L4: Lock owning agent_states row & verify availability
  select *
    into v_agent
  from public.agent_states
  where agent_id = v_agent_id
  for update;

  if not found then
    raise exception 'AI_TEXT_AGENT_STATE_NOT_FOUND'
      using errcode = 'P0001';
  end if;

  if v_agent.state not in ('idle', 'done', 'error', 'waiting_approval') then
    -- Allow reclaiming if the same agent was left in 'working' ONLY by an expired claimed/running
    -- fallback attempt that this transaction just lazy-recovered (NEVER from a `draining` attempt)
    if not (
      v_recovered_working_attempt is true
      and v_agent.state = 'working'
      and v_agent.current_episode_id = v_ep.id
    ) then
      raise exception 'CONFLICT_AGENT_BUSY'
        using errcode = 'P0409';
    end if;
  end if;

  update public.agent_states
  set
    state = 'working',
    bubble_text = 'Menjalankan fallback manual 3-Tier (Percobaan ' || v_next_attempt::text || '/2)...',
    current_episode_id = v_ep.id
  where agent_id = v_agent_id;

  get diagnostics v_agent_updated = row_count;
  if v_agent_updated <> 1 then
    raise exception 'AI_TEXT_AGENT_STATE_NOT_FOUND'
      using errcode = 'P0001';
  end if;

  -- 10. Atomically consume attempt slot on worker_jobs & insert immutable attempt record
  v_fencing_token := nextval('public.worker_fallback_fencing_seq');

  update public.worker_jobs
  set fallback_count = v_next_attempt
  where id = v_job.id;

  insert into public.worker_fallback_attempts (
    job_id,
    episode_id,
    agent_id,
    attempt_number,
    fencing_token,
    idempotency_key,
    status,
    provider_termination_state,
    ceo_session_ref,
    ceo_approval_reason,
    per_provider_timeout_seconds,
    provider_count,
    nominal_http_budget_seconds,
    grace_period_seconds,
    lease_expires_at,
    heartbeat_at,
    claimed_at
  )
  values (
    v_job.id,
    v_ep.id,
    v_agent_id,
    v_next_attempt,
    v_fencing_token,
    v_idempotency_key,
    'claimed',
    'not_started',
    v_session_ref,
    v_safe_reason,
    v_policy.per_provider_timeout_seconds,
    v_policy.provider_count,
    v_policy.nominal_http_budget_seconds,
    v_policy.grace_period_seconds,
    v_now + make_interval(secs => v_lease_ttl),
    v_now,
    v_now
  )
  returning *
    into v_inserted;

  return jsonb_build_object(
    'idempotent_replay', false,
    'attempt_id', v_inserted.attempt_id,
    'job_id', v_inserted.job_id,
    'episode_id', v_inserted.episode_id,
    'agent_id', v_inserted.agent_id,
    'attempt_number', v_inserted.attempt_number,
    'fallback_count', v_next_attempt,
    'fencing_token', v_inserted.fencing_token,
    'idempotency_key', v_inserted.idempotency_key,
    'status', v_inserted.status,
    'job_status', v_job.status,
    'lease_expires_at', v_inserted.lease_expires_at,
    'per_provider_timeout_ms', v_inserted.per_provider_timeout_seconds * 1000,
    'nominal_http_budget_seconds', v_inserted.nominal_http_budget_seconds,
    'grace_period_seconds', v_inserted.grace_period_seconds,
    'config_snapshot_json', v_job.config_snapshot_json
  );
end;
$$;

-- ============================================================================
-- 5. RPC 2: `public.studio_mark_manual_fallback_running`
--    Lock Order: Snapshot (`worker_jobs`, unlocked) -> L2 -> L3 -> L3b
-- ============================================================================

create or replace function public.studio_mark_manual_fallback_running(
  p_attempt_id uuid,
  p_job_id uuid,
  p_fencing_token bigint,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_idempotency_key text;
  v_snap record;
  v_job record;
  v_attempt record;
  v_now timestamptz;
begin
  if p_attempt_id is null
     or p_job_id is null
     or p_fencing_token is null
     or p_fencing_token <= 0
     or p_idempotency_key is null
     or p_idempotency_key ~ E'[\\r\\n\\x00]' then
    raise exception 'INVALID_FALLBACK_RUNNING_ARGS'
      using errcode = '22023';
  end if;

  v_idempotency_key := trim(p_idempotency_key);
  if length(v_idempotency_key) < 8 or length(v_idempotency_key) > 128 then
    raise exception 'INVALID_IDEMPOTENCY_KEY'
      using errcode = '22023';
  end if;

  select id, episode_id, job_type
    into v_snap
  from public.worker_jobs
  where id = p_job_id;

  if not found or v_snap.job_type <> 'ai_text' then
    raise exception 'CONFLICT_STALE_FALLBACK_ATTEMPT'
      using errcode = 'P0409';
  end if;

  -- L2 -> L3 -> L3b
  perform 1
  from public.episodes e
  where e.id = v_snap.episode_id
  for no key update of e;

  select *
    into v_job
  from public.worker_jobs
  where id = p_job_id
  for update;

  select *
    into v_attempt
  from public.worker_fallback_attempts
  where attempt_id = p_attempt_id
    and job_id = p_job_id
  for update;

  if not found
     or v_job.status <> 'failed'
     or v_attempt.fencing_token is distinct from p_fencing_token
     or v_attempt.idempotency_key is distinct from v_idempotency_key then
    raise exception 'CONFLICT_STALE_FALLBACK_ATTEMPT'
      using errcode = 'P0409';
  end if;

  v_now := now();
  if v_attempt.lease_expires_at < v_now then
    raise exception 'CONFLICT_STALE_FALLBACK_ATTEMPT'
      using errcode = 'P0409';
  end if;

  if v_attempt.status = 'running' then
    return jsonb_build_object(
      'idempotent_replay', true,
      'attempt_id', v_attempt.attempt_id,
      'job_id', v_attempt.job_id,
      'fencing_token', v_attempt.fencing_token,
      'status', v_attempt.status,
      'provider_termination_state', v_attempt.provider_termination_state,
      'started_at', v_attempt.started_at,
      'lease_expires_at', v_attempt.lease_expires_at
    );
  end if;

  if v_attempt.status <> 'claimed' then
    raise exception 'CONFLICT_STALE_FALLBACK_ATTEMPT'
      using errcode = 'P0409';
  end if;

  update public.worker_fallback_attempts
  set
    status = 'running',
    provider_termination_state = 'in_flight',
    started_at = v_now,
    heartbeat_at = v_now
  where attempt_id = v_attempt.attempt_id
  returning *
    into v_attempt;

  return jsonb_build_object(
    'idempotent_replay', false,
    'attempt_id', v_attempt.attempt_id,
    'job_id', v_attempt.job_id,
    'fencing_token', v_attempt.fencing_token,
    'status', v_attempt.status,
    'provider_termination_state', v_attempt.provider_termination_state,
    'started_at', v_attempt.started_at,
    'lease_expires_at', v_attempt.lease_expires_at
  );
end;
$$;

-- ============================================================================
-- 6. RPC 3: `public.studio_renew_manual_fallback_lease`
--    Lock Order: Snapshot (`worker_jobs`, unlocked) -> L2 -> L3 -> L3b
--    Non-resurrecting: expired lease (`lease_expires_at < now()`) MUST fail P0409.
-- ============================================================================

create or replace function public.studio_renew_manual_fallback_lease(
  p_attempt_id uuid,
  p_job_id uuid,
  p_fencing_token bigint,
  p_lease_ttl_seconds integer default null
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_policy record;
  v_lease_ttl integer;
  v_snap record;
  v_job record;
  v_attempt record;
  v_now timestamptz;
begin
  if p_attempt_id is null
     or p_job_id is null
     or p_fencing_token is null
     or p_fencing_token <= 0 then
    raise exception 'INVALID_FALLBACK_RENEW_ARGS'
      using errcode = '22023';
  end if;

  select *
    into v_policy
  from public.worker_fallback_policy
  where policy_key = 'manual_3tier';

  if not found
     or v_policy.default_lease_ttl_seconds is null
     or v_policy.nominal_http_budget_seconds is null
     or v_policy.default_lease_ttl_seconds <= v_policy.nominal_http_budget_seconds then
    raise exception 'FALLBACK_POLICY_NOT_CONFIGURED'
      using errcode = 'P0001';
  end if;

  v_lease_ttl := coalesce(p_lease_ttl_seconds, v_policy.default_lease_ttl_seconds);
  if v_lease_ttl < 30
     or v_lease_ttl > 300
     or v_lease_ttl <= v_policy.nominal_http_budget_seconds then
    raise exception 'INVALID_FALLBACK_LEASE_TTL'
      using errcode = '22023';
  end if;

  select id, episode_id, job_type
    into v_snap
  from public.worker_jobs
  where id = p_job_id;

  if not found or v_snap.job_type <> 'ai_text' then
    raise exception 'CONFLICT_STALE_FALLBACK_ATTEMPT'
      using errcode = 'P0409';
  end if;

  -- L2 -> L3 -> L3b
  perform 1
  from public.episodes e
  where e.id = v_snap.episode_id
  for no key update of e;

  select *
    into v_job
  from public.worker_jobs
  where id = p_job_id
  for update;

  select *
    into v_attempt
  from public.worker_fallback_attempts
  where attempt_id = p_attempt_id
    and job_id = p_job_id
  for update;

  v_now := now();

  if not found
     or v_job.status <> 'failed'
     or v_attempt.status not in ('claimed', 'running')
     or v_attempt.fencing_token is distinct from p_fencing_token
     or v_attempt.lease_expires_at < v_now then
    raise exception 'CONFLICT_STALE_FALLBACK_ATTEMPT'
      using errcode = 'P0409';
  end if;

  update public.worker_fallback_attempts
  set
    heartbeat_at = v_now,
    lease_expires_at = v_now + make_interval(secs => v_lease_ttl)
  where attempt_id = v_attempt.attempt_id
  returning *
    into v_attempt;

  return jsonb_build_object(
    'attempt_id', v_attempt.attempt_id,
    'job_id', v_attempt.job_id,
    'fencing_token', v_attempt.fencing_token,
    'status', v_attempt.status,
    'heartbeat_at', v_attempt.heartbeat_at,
    'lease_expires_at', v_attempt.lease_expires_at
  );
end;
$$;

-- ============================================================================
-- 7. RPC 4: `public.studio_complete_manual_fallback_atomic`
--    Lock Order: Snapshot (`worker_jobs`, unlocked)
--             -> L2 (`episodes FOR NO KEY UPDATE`)
--             -> L3 (`worker_jobs FOR UPDATE`)
--             -> L3b (`worker_fallback_attempts FOR UPDATE`)
--             -> L4 (`agent_states FOR UPDATE`, verified `ROW_COUNT = 1`)
--    Persists domain output, `worker_jobs`, `worker_fallback_attempts`, and
--    `agent_states = 'waiting_approval'` in ONE atomic transaction.
-- ============================================================================

create or replace function public.studio_complete_manual_fallback_atomic(
  p_attempt_id uuid,
  p_job_id uuid,
  p_fencing_token bigint,
  p_idempotency_key text,
  p_provider_used text,
  p_result_json jsonb,
  p_domain_payload_json jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_idempotency_key text;
  v_provider text;
  v_snap record;
  v_ep record;
  v_job record;
  v_attempt record;
  v_agent_id text;
  v_payload_agent text;
  v_target_ep_status text;
  v_ideas_inserted integer := 0;
  v_idea_elem jsonb;
  v_idea_title text;
  v_idea_summary text;
  v_idea_source_url text;
  v_idea_id_raw text;
  v_idea_id uuid;
  v_idea_updated integer;
  v_hooks_json jsonb;
  v_selected_script text;
  v_hook_score integer;
  v_hype_score integer;
  v_storyboard_json jsonb;
  v_captions_json jsonb;
  v_agent_updated integer;
  v_now timestamptz;
begin
  -- 1. Strict pre-lock input validation
  if p_attempt_id is null
     or p_job_id is null
     or p_fencing_token is null
     or p_fencing_token <= 0
     or p_idempotency_key is null
     or p_idempotency_key ~ E'[\\r\\n\\x00]' then
    raise exception 'INVALID_FALLBACK_COMPLETE_ARGS'
      using errcode = '22023';
  end if;

  v_idempotency_key := trim(p_idempotency_key);
  if length(v_idempotency_key) < 8 or length(v_idempotency_key) > 128 then
    raise exception 'INVALID_IDEMPOTENCY_KEY'
      using errcode = '22023';
  end if;

  v_provider := lower(trim(coalesce(p_provider_used, '')));
  if v_provider not in ('gemini', 'groq', 'openrouter') then
    raise exception 'INVALID_FALLBACK_PROVIDER'
      using errcode = '22023';
  end if;

  if p_result_json is null or jsonb_typeof(p_result_json) <> 'object' then
    raise exception 'INVALID_RESULT_JSON'
      using errcode = '22023';
  end if;

  if p_domain_payload_json is null or jsonb_typeof(p_domain_payload_json) <> 'object' then
    raise exception 'INVALID_DOMAIN_PAYLOAD'
      using errcode = '22023';
  end if;

  -- 2. Unlocked snapshot lookup
  select id, episode_id, job_type
    into v_snap
  from public.worker_jobs
  where id = p_job_id;

  if not found or v_snap.job_type <> 'ai_text' then
    raise exception 'CONFLICT_STALE_FALLBACK_ATTEMPT'
      using errcode = 'P0409';
  end if;

  -- 3. L2 -> L3 -> L3b
  select e.id, e.channel_id, e.status, e.video_url
    into v_ep
  from public.episodes e
  where e.id = v_snap.episode_id
  for no key update of e;

  if not found then
    raise exception 'EPISODE_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  select *
    into v_job
  from public.worker_jobs
  where id = p_job_id
    and job_type = 'ai_text'
  for update;

  if not found then
    raise exception 'CONFLICT_STALE_FALLBACK_ATTEMPT'
      using errcode = 'P0409';
  end if;

  select *
    into v_attempt
  from public.worker_fallback_attempts
  where attempt_id = p_attempt_id
    and job_id = p_job_id
  for update;

  if not found
     or v_attempt.episode_id is distinct from v_ep.id
     or v_attempt.fencing_token is distinct from p_fencing_token
     or v_attempt.idempotency_key is distinct from v_idempotency_key then
    raise exception 'CONFLICT_STALE_FALLBACK_ATTEMPT'
      using errcode = 'P0409';
  end if;

  -- 4. Idempotent replay & cross-outcome conflict checks BEFORE domain writes
  if v_attempt.status = 'completed' then
    return jsonb_build_object(
      'idempotent_replay', true,
      'attempt_id', v_attempt.attempt_id,
      'job_id', v_attempt.job_id,
      'episode_id', v_attempt.episode_id,
      'agent_id', v_attempt.agent_id,
      'attempt_number', v_attempt.attempt_number,
      'fencing_token', v_attempt.fencing_token,
      'status', v_attempt.status,
      'job_status', v_job.status,
      'episode_status', v_ep.status,
      'provider_used', v_attempt.provider_used,
      'ideas_inserted', 0
    );
  end if;

  if v_attempt.status in ('failed', 'draining') then
    raise exception 'CONFLICT_ALREADY_FINALIZED'
      using errcode = 'P0409';
  end if;

  v_now := now();
  if v_attempt.status not in ('claimed', 'running')
     or v_attempt.lease_expires_at < v_now
     or v_job.status <> 'failed'
     or v_job.locked_by is not null then
    raise exception 'CONFLICT_STALE_FALLBACK_ATTEMPT'
      using errcode = 'P0409';
  end if;

  -- Trusted agent_id derived strictly from worker_jobs
  v_agent_id := lower(trim(coalesce(v_job.payload_json->>'agent_id', '')));
  if v_agent_id not in ('nolan', 'tifa', 'rohan', 'evelyn')
     or v_agent_id <> v_attempt.agent_id then
    raise exception 'INVALID_AI_TEXT_AGENT'
      using errcode = 'P0001';
  end if;

  if p_domain_payload_json ? 'agent_id' then
    v_payload_agent := lower(trim(coalesce(p_domain_payload_json->>'agent_id', '')));
    if v_payload_agent <> v_agent_id then
      raise exception 'INVALID_DOMAIN_PAYLOAD'
        using errcode = '22023';
    end if;
  end if;

  v_target_ep_status := v_ep.status;

  -- 5. Atomic Domain Persistence (identical invariants to Migration 007)
  if v_agent_id = 'nolan' then
    if jsonb_typeof(p_domain_payload_json->'ideas') <> 'array'
       or jsonb_array_length(p_domain_payload_json->'ideas') < 1 then
      raise exception 'INVALID_DOMAIN_PAYLOAD'
        using errcode = '22023';
    end if;

    for v_idea_elem in
      select value from jsonb_array_elements(p_domain_payload_json->'ideas')
    loop
      if jsonb_typeof(v_idea_elem) <> 'object' then
        raise exception 'INVALID_DOMAIN_PAYLOAD'
          using errcode = '22023';
      end if;

      v_idea_title := trim(coalesce(v_idea_elem->>'title', ''));
      if length(v_idea_title) = 0 then
        raise exception 'INVALID_DOMAIN_PAYLOAD'
          using errcode = '22023';
      end if;

      v_idea_summary := trim(coalesce(v_idea_elem->>'summary', ''));
      v_idea_source_url := nullif(trim(coalesce(v_idea_elem->>'source_url', '')), '');

      insert into public.ideas_ledger (
        channel_id,
        title,
        summary,
        source_url,
        status
      )
      values (
        v_ep.channel_id,
        v_idea_title,
        v_idea_summary,
        v_idea_source_url,
        'new'
      )
      on conflict (channel_id, lower(trim(title))) do nothing;

      if found then
        v_ideas_inserted := v_ideas_inserted + 1;
      end if;
    end loop;

    if v_ideas_inserted < 1 then
      raise exception 'CONFLICT_DUPLICATE_IDEAS'
        using errcode = 'P0409';
    end if;

    if v_ep.status = 'draft' then
      v_target_ep_status := 'researching';
      update public.episodes
      set status = v_target_ep_status
      where id = v_ep.id;
    end if;

  elsif v_agent_id = 'tifa' then
    v_hooks_json := p_domain_payload_json->'hooks_json';
    v_selected_script := trim(coalesce(p_domain_payload_json->>'selected_script', ''));

    if v_hooks_json is null
       or jsonb_typeof(v_hooks_json) <> 'array'
       or jsonb_array_length(v_hooks_json) <> 3
       or length(v_selected_script) = 0
       or jsonb_typeof(p_domain_payload_json->'hook_score') <> 'number'
       or jsonb_typeof(p_domain_payload_json->'hype_score') <> 'number' then
      raise exception 'INVALID_DOMAIN_PAYLOAD'
        using errcode = '22023';
    end if;

    begin
      v_hook_score := (p_domain_payload_json->>'hook_score')::integer;
      v_hype_score := (p_domain_payload_json->>'hype_score')::integer;
    exception when others then
      raise exception 'INVALID_DOMAIN_PAYLOAD'
        using errcode = '22023';
    end;

    if v_hook_score < 0 or v_hook_score > 100 or v_hype_score < 0 or v_hype_score > 100 then
      raise exception 'INVALID_DOMAIN_PAYLOAD'
        using errcode = '22023';
    end if;

    v_target_ep_status := 'scripting';
    update public.episodes
    set
      hooks_json = v_hooks_json,
      selected_script = v_selected_script,
      hook_score = v_hook_score,
      hype_score = v_hype_score,
      status = v_target_ep_status
    where id = v_ep.id;

    v_idea_id_raw := nullif(trim(coalesce(p_domain_payload_json->>'idea_id', '')), '');
    if v_idea_id_raw is not null then
      begin
        v_idea_id := v_idea_id_raw::uuid;
      exception when invalid_text_representation then
        raise exception 'INVALID_DOMAIN_PAYLOAD'
          using errcode = '22023';
      end;

      update public.ideas_ledger
      set status = 'selected'
      where id = v_idea_id
        and channel_id = v_ep.channel_id;

      get diagnostics v_idea_updated = row_count;
      if v_idea_updated <> 1 then
        raise exception 'IDEA_NOT_FOUND'
          using errcode = 'P0002';
      end if;
    end if;

  elsif v_agent_id = 'rohan' then
    v_storyboard_json := p_domain_payload_json->'storyboard_json';
    if v_storyboard_json is null
       or jsonb_typeof(v_storyboard_json) <> 'array'
       or jsonb_array_length(v_storyboard_json) < 3 then
      raise exception 'INVALID_DOMAIN_PAYLOAD'
        using errcode = '22023';
    end if;

    v_target_ep_status := 'waiting_script_approval';
    update public.episodes
    set
      storyboard_json = v_storyboard_json,
      status = v_target_ep_status
    where id = v_ep.id;

  elsif v_agent_id = 'evelyn' then
    v_captions_json := p_domain_payload_json->'captions_json';
    if v_captions_json is null
       or jsonb_typeof(v_captions_json) <> 'array'
       or jsonb_array_length(v_captions_json) <> 4 then
      raise exception 'INVALID_DOMAIN_PAYLOAD'
        using errcode = '22023';
    end if;

    if length(trim(coalesce(v_ep.video_url, ''))) > 0
       and v_ep.status in ('rendering', 'revision_requested') then
      v_target_ep_status := 'waiting_final_approval';
    else
      v_target_ep_status := v_ep.status;
    end if;

    update public.episodes
    set
      captions_json = v_captions_json,
      status = v_target_ep_status
    where id = v_ep.id;
  end if;

  -- 6. Complete `worker_jobs` & `worker_fallback_attempts` atomically
  update public.worker_jobs
  set
    status = 'completed',
    provider_used = v_provider,
    last_error = null,
    payload_json = coalesce(payload_json, '{}'::jsonb) || jsonb_build_object(
      'result', p_result_json,
      'manual_fallback_attempt_id', v_attempt.attempt_id,
      'manual_fallback_attempt_number', v_attempt.attempt_number
    )
  where id = v_job.id;

  update public.worker_fallback_attempts
  set
    status = 'completed',
    provider_termination_state = 'confirmed_stopped',
    provider_used = v_provider,
    result_json = p_result_json,
    drain_until = null,
    heartbeat_at = v_now,
    finished_at = v_now
  where attempt_id = v_attempt.attempt_id;

  -- 7. L4: Explicitly lock `agent_states` and require exact episode match (`ROW_COUNT = 1`)
  perform 1
  from public.agent_states
  where agent_id = v_agent_id
  for update;

  update public.agent_states
  set
    state = 'waiting_approval',
    bubble_text = 'Hasil fallback manual siap! Menunggu persetujuan Bos.'
  where agent_id = v_agent_id
    and current_episode_id = v_ep.id;

  get diagnostics v_agent_updated = row_count;
  if v_agent_updated <> 1 then
    raise exception 'AI_TEXT_AGENT_STATE_MISMATCH'
      using errcode = 'P0409';
  end if;

  return jsonb_build_object(
    'idempotent_replay', false,
    'attempt_id', v_attempt.attempt_id,
    'job_id', v_job.id,
    'episode_id', v_ep.id,
    'agent_id', v_agent_id,
    'attempt_number', v_attempt.attempt_number,
    'fencing_token', v_attempt.fencing_token,
    'status', 'completed',
    'job_status', 'completed',
    'episode_status', v_target_ep_status,
    'provider_used', v_provider,
    'ideas_inserted', v_ideas_inserted
  );
end;
$$;

-- ============================================================================
-- 8. RPC 5: `public.studio_fail_manual_fallback_attempt`
--    Lock Order: Snapshot (`worker_jobs`, unlocked)
--             -> L2 (`episodes FOR NO KEY UPDATE`)
--             -> L3 (`worker_jobs FOR UPDATE`)
--             -> L3b (`worker_fallback_attempts FOR UPDATE`)
--             -> L4 (`agent_states FOR UPDATE`, verified `ROW_COUNT = 1`)
--    F-008-01 / F-008-07: Uncertain termination MUST enter `draining` with
--      `drain_until = GREATEST(now() + grace_period, effective_start + nominal_http_budget + grace_period)`.
-- ============================================================================

create or replace function public.studio_fail_manual_fallback_attempt(
  p_attempt_id uuid,
  p_job_id uuid,
  p_fencing_token bigint,
  p_idempotency_key text,
  p_error_code text,
  p_error_message text,
  p_provider_termination_confirmed boolean default false
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_idempotency_key text;
  v_error_code text;
  v_error_message text;
  v_snap record;
  v_ep record;
  v_job record;
  v_attempt record;
  v_agent_id text;
  v_target_status text;
  v_term_state text;
  v_drain_until timestamptz;
  v_finished_at timestamptz;
  v_effective_start timestamptz;
  v_agent_updated integer;
  v_now timestamptz;
begin
  if p_attempt_id is null
     or p_job_id is null
     or p_fencing_token is null
     or p_fencing_token <= 0
     or p_idempotency_key is null
     or p_idempotency_key ~ E'[\\r\\n\\x00]'
     or p_provider_termination_confirmed is null then
    raise exception 'INVALID_FALLBACK_FAIL_ARGS'
      using errcode = '22023';
  end if;

  v_idempotency_key := trim(p_idempotency_key);
  if length(v_idempotency_key) < 8 or length(v_idempotency_key) > 128 then
    raise exception 'INVALID_IDEMPOTENCY_KEY'
      using errcode = '22023';
  end if;

  if p_error_code is null or p_error_code ~ E'[\\r\\n\\x00]' then
    raise exception 'INVALID_ERROR_CODE'
      using errcode = '22023';
  end if;
  v_error_code := lower(trim(p_error_code));
  if length(v_error_code) = 0 or length(v_error_code) > 80 then
    raise exception 'INVALID_ERROR_CODE'
      using errcode = '22023';
  end if;

  if p_error_message is null or p_error_message ~ E'\\x00' then
    raise exception 'INVALID_ERROR_MESSAGE'
      using errcode = '22023';
  end if;
  v_error_message := left(trim(regexp_replace(p_error_message, E'[\\r\\n]+', ' ', 'g')), 1000);
  if length(v_error_message) = 0 then
    raise exception 'INVALID_ERROR_MESSAGE'
      using errcode = '22023';
  end if;

  select id, episode_id, job_type
    into v_snap
  from public.worker_jobs
  where id = p_job_id;

  if not found or v_snap.job_type <> 'ai_text' then
    raise exception 'CONFLICT_STALE_FALLBACK_ATTEMPT'
      using errcode = 'P0409';
  end if;

  -- L2 -> L3 -> L3b
  select e.id
    into v_ep
  from public.episodes e
  where e.id = v_snap.episode_id
  for no key update of e;

  if not found then
    raise exception 'EPISODE_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  select *
    into v_job
  from public.worker_jobs
  where id = p_job_id
    and job_type = 'ai_text'
  for update;

  select *
    into v_attempt
  from public.worker_fallback_attempts
  where attempt_id = p_attempt_id
    and job_id = p_job_id
  for update;

  if not found
     or v_attempt.episode_id is distinct from v_ep.id
     or v_attempt.fencing_token is distinct from p_fencing_token
     or v_attempt.idempotency_key is distinct from v_idempotency_key then
    raise exception 'CONFLICT_STALE_FALLBACK_ATTEMPT'
      using errcode = 'P0409';
  end if;

  -- Idempotent replay & cross-outcome conflict
  if v_attempt.status in ('failed', 'draining') then
    return jsonb_build_object(
      'idempotent_replay', true,
      'attempt_id', v_attempt.attempt_id,
      'job_id', v_attempt.job_id,
      'fencing_token', v_attempt.fencing_token,
      'status', v_attempt.status,
      'provider_termination_state', v_attempt.provider_termination_state,
      'drain_until', v_attempt.drain_until,
      'error_code', v_attempt.error_code
    );
  end if;

  if v_attempt.status = 'completed' then
    raise exception 'CONFLICT_ALREADY_FINALIZED'
      using errcode = 'P0409';
  end if;

  -- M-02: Non-replay mutation requires target job to still be `failed` and unlocked
  if v_job.status <> 'failed' or v_job.locked_by is not null then
    raise exception 'CONFLICT_STALE_FALLBACK_ATTEMPT'
      using errcode = 'P0409';
  end if;

  v_agent_id := lower(trim(coalesce(v_job.payload_json->>'agent_id', '')));
  if v_agent_id not in ('nolan', 'tifa', 'rohan', 'evelyn')
     or v_agent_id <> v_attempt.agent_id then
    raise exception 'INVALID_AI_TEXT_AGENT'
      using errcode = 'P0001';
  end if;

  v_now := now();

  -- Determine draining vs terminal failed based strictly on termination certainty
  if v_attempt.status = 'claimed' and v_attempt.started_at is null then
    v_target_status := 'failed';
    v_term_state := 'not_started';
    v_drain_until := null;
    v_finished_at := v_now;
  elsif v_attempt.status = 'running'
        and p_provider_termination_confirmed is true
        and v_error_code in ('validation_failed', 'provider_http_error') then
    v_target_status := 'failed';
    v_term_state := 'confirmed_stopped';
    v_drain_until := null;
    v_finished_at := v_now;
  else
    -- Timeout, network error, abort, lease expiry, or unconfirmed termination MUST enter draining
    v_effective_start := coalesce(v_attempt.started_at, v_attempt.claimed_at);
    v_target_status := 'draining';
    v_term_state := 'unconfirmed';
    v_drain_until := greatest(
      v_now + make_interval(secs => v_attempt.grace_period_seconds),
      v_effective_start + make_interval(
        secs => v_attempt.nominal_http_budget_seconds + v_attempt.grace_period_seconds
      )
    );
    v_finished_at := null;
  end if;

  update public.worker_fallback_attempts
  set
    status = v_target_status,
    provider_termination_state = v_term_state,
    drain_until = v_drain_until,
    error_code = v_error_code,
    error_message = v_error_message,
    heartbeat_at = v_now,
    finished_at = v_finished_at
  where attempt_id = v_attempt.attempt_id
  returning *
    into v_attempt;

  -- L4: Lock agent_states & require exact episode match (`ROW_COUNT = 1`)
  perform 1
  from public.agent_states
  where agent_id = v_agent_id
  for update;

  update public.agent_states
  set
    state = 'error',
    bubble_text = case
      when v_target_status = 'draining'
        then 'Fallback gagal (menunggu drain keamanan sebelum percobaan ulang).'
      else 'Fallback manual gagal (' || v_error_code || '). Butuh keputusan Bos.'
    end
  where agent_id = v_agent_id
    and current_episode_id = v_ep.id;

  get diagnostics v_agent_updated = row_count;
  if v_agent_updated <> 1 then
    raise exception 'AI_TEXT_AGENT_STATE_MISMATCH'
      using errcode = 'P0409';
  end if;

  return jsonb_build_object(
    'idempotent_replay', false,
    'attempt_id', v_attempt.attempt_id,
    'job_id', v_attempt.job_id,
    'fencing_token', v_attempt.fencing_token,
    'status', v_attempt.status,
    'provider_termination_state', v_attempt.provider_termination_state,
    'drain_until', v_attempt.drain_until,
    'error_code', v_attempt.error_code
  );
end;
$$;

-- ============================================================================
-- 9. RPC 6: `public.studio_recover_stale_manual_fallbacks`
--    Lock Order: L1b (`pg_advisory_xact_lock(4301003, 1)`)
--             -> Unlocked candidate snapshot
--             -> Phase 1: L2 (`episodes ORDER BY id ASC FOR NO KEY UPDATE`)
--             -> Phase 2: L3 (`worker_jobs ORDER BY id ASC FOR UPDATE`)
--             -> Phase 3: L3b (`worker_fallback_attempts ORDER BY attempt_id ASC FOR UPDATE`)
--             -> Phase 4: L4 (`agent_states ORDER BY agent_id ASC FOR UPDATE`)
--    Post-lock revalidation enforces:
--      - `draining`: `now() > drain_until`
--      - `claimed`/`running`: `now() > GREATEST(lease_expires_at, effective_start + nominal_http_budget) + grace_period`
-- ============================================================================

create or replace function public.studio_recover_stale_manual_fallbacks()
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_now timestamptz := now();
  v_candidate_attempt_ids uuid[];
  v_candidate_job_ids uuid[];
  v_candidate_episode_ids uuid[];
  v_candidate_agent_ids text[];
  v_attempt record;
  v_effective_start timestamptz;
  v_recovery_after timestamptz;
  v_recovered_draining integer := 0;
  v_recovered_expired integer := 0;
  v_recovered_ids uuid[] := array[]::uuid[];
begin
  -- L1b: Serialize fallback stale sweeper cleanly without blocking Worker sweeper (4301002)
  perform pg_catalog.pg_advisory_xact_lock(4301003, 1);

  -- Unlocked candidate snapshot
  select
    coalesce(array_agg(a.attempt_id order by a.attempt_id asc), array[]::uuid[]),
    coalesce(array_agg(distinct a.job_id order by a.job_id asc), array[]::uuid[]),
    coalesce(array_agg(distinct a.episode_id order by a.episode_id asc), array[]::uuid[]),
    coalesce(array_agg(distinct a.agent_id order by a.agent_id asc), array[]::text[])
  into
    v_candidate_attempt_ids,
    v_candidate_job_ids,
    v_candidate_episode_ids,
    v_candidate_agent_ids
  from public.worker_fallback_attempts a
  where (
    a.status = 'draining'
    and a.drain_until < v_now
  )
  or (
    a.status in ('claimed', 'running')
    and greatest(
      a.lease_expires_at,
      coalesce(a.started_at, a.claimed_at) + make_interval(secs => a.nominal_http_budget_seconds)
    ) + make_interval(secs => a.grace_period_seconds) < v_now
  );

  if coalesce(array_length(v_candidate_attempt_ids, 1), 0) = 0 then
    return jsonb_build_object(
      'recovered_count', 0,
      'recovered_draining_count', 0,
      'recovered_expired_count', 0,
      'recovered_attempt_ids', '[]'::jsonb
    );
  end if;

  -- Phase 1 (L2): Lock candidate episodes in ascending ID order
  perform 1
  from public.episodes
  where id = any(v_candidate_episode_ids)
  order by id asc
  for no key update;

  -- Phase 2 (L3): Lock candidate worker_jobs in ascending ID order
  perform 1
  from public.worker_jobs
  where id = any(v_candidate_job_ids)
  order by id asc
  for update;

  -- Phase 3 (L3b): Lock candidate attempts in ascending attempt_id order
  perform 1
  from public.worker_fallback_attempts
  where attempt_id = any(v_candidate_attempt_ids)
  order by attempt_id asc
  for update;

  -- Phase 4 (L4): Lock candidate agent_states in ascending agent_id order
  perform 1
  from public.agent_states
  where agent_id = any(v_candidate_agent_ids)
  order by agent_id asc
  for update;

  -- Refresh wall-clock after acquiring locks and revalidate each row
  v_now := now();

  for v_attempt in
    select *
    from public.worker_fallback_attempts
    where attempt_id = any(v_candidate_attempt_ids)
    order by attempt_id asc
  loop
    if v_attempt.status = 'draining' then
      if v_attempt.drain_until is null or v_now <= v_attempt.drain_until then
        continue;
      end if;

      update public.worker_fallback_attempts
      set
        status = 'failed',
        finished_at = v_now
      where attempt_id = v_attempt.attempt_id;

      v_recovered_draining := v_recovered_draining + 1;
      v_recovered_ids := array_append(v_recovered_ids, v_attempt.attempt_id);

    elsif v_attempt.status in ('claimed', 'running') then
      v_effective_start := coalesce(v_attempt.started_at, v_attempt.claimed_at);
      v_recovery_after := greatest(
        v_attempt.lease_expires_at,
        v_effective_start + make_interval(secs => v_attempt.nominal_http_budget_seconds)
      ) + make_interval(secs => v_attempt.grace_period_seconds);

      if v_now <= v_recovery_after then
        continue;
      end if;

      update public.worker_fallback_attempts
      set
        status = 'failed',
        provider_termination_state = 'unconfirmed',
        error_code = coalesce(error_code, 'fallback_lease_expired'),
        error_message = coalesce(error_message, 'Manual fallback lease expired and passed conservative recovery grace window.'),
        finished_at = v_now
      where attempt_id = v_attempt.attempt_id;

      update public.agent_states
      set
        state = 'error',
        bubble_text = 'Lease fallback manual habis; butuh tinjauan Bos.'
      where agent_id = v_attempt.agent_id
        and current_episode_id = v_attempt.episode_id
        and state = 'working';

      v_recovered_expired := v_recovered_expired + 1;
      v_recovered_ids := array_append(v_recovered_ids, v_attempt.attempt_id);
    end if;
  end loop;

  return jsonb_build_object(
    'recovered_count', v_recovered_draining + v_recovered_expired,
    'recovered_draining_count', v_recovered_draining,
    'recovered_expired_count', v_recovered_expired,
    'recovered_attempt_ids', to_jsonb(v_recovered_ids)
  );
end;
$$;

-- ============================================================================
-- 10. Function Privileges (`service_role` ONLY)
-- ============================================================================

revoke all on function public.studio_claim_manual_fallback(uuid, text, boolean, text, text, integer)
  from public, anon, authenticated;
revoke all on function public.studio_mark_manual_fallback_running(uuid, uuid, bigint, text)
  from public, anon, authenticated;
revoke all on function public.studio_renew_manual_fallback_lease(uuid, uuid, bigint, integer)
  from public, anon, authenticated;
revoke all on function public.studio_complete_manual_fallback_atomic(uuid, uuid, bigint, text, text, jsonb, jsonb)
  from public, anon, authenticated;
revoke all on function public.studio_fail_manual_fallback_attempt(uuid, uuid, bigint, text, text, text, boolean)
  from public, anon, authenticated;
revoke all on function public.studio_recover_stale_manual_fallbacks()
  from public, anon, authenticated;

grant execute on function public.studio_claim_manual_fallback(uuid, text, boolean, text, text, integer)
  to service_role;
grant execute on function public.studio_mark_manual_fallback_running(uuid, uuid, bigint, text)
  to service_role;
grant execute on function public.studio_renew_manual_fallback_lease(uuid, uuid, bigint, integer)
  to service_role;
grant execute on function public.studio_complete_manual_fallback_atomic(uuid, uuid, bigint, text, text, jsonb, jsonb)
  to service_role;
grant execute on function public.studio_fail_manual_fallback_attempt(uuid, uuid, bigint, text, text, text, boolean)
  to service_role;
grant execute on function public.studio_recover_stale_manual_fallbacks()
  to service_role;
