-- CurioHouse — Milestone 3.5A Migration 006: AI Text Queue & Heavy Resource Governance
-- Source of truth: AGENTS.md, docs/PRD.md, docs/BLUEPRINT.md, Milestone 3.5A Final Design Lock
--
-- IMPORTANT:
-- - Forward-only migration: does NOT modify Migrations 001–005.
-- - Adds `public.worker_resource_leases` (`heavy_compute` singleton gate) and
--   `public.worker_quarantine_audit_logs` (immutable quarantine audit trail) with RLS enabled.
-- - Extends `public.worker_jobs` for `ai_text`, fencing tokens, idempotent finalization,
--   config snapshots, manual fallback cap (`0..2`), and provider attribution.
-- - Enforces global lock order `L0 -> L1 -> L2 -> L3 -> L4` across all RPCs:
--     L0: pg_advisory_xact_lock(4301001, 1) (`studio_acquire_worker_reset_lock`)
--     L1: pg_advisory_xact_lock(4301002, 1) (stale sweeper) & `worker_resource_leases`
--     L2: `public.episodes` (`FOR NO KEY UPDATE`)
--     L3: `public.worker_jobs` (`FOR UPDATE`)
--     L4: `public.agent_states` (`FOR UPDATE ORDER BY agent_id ASC`)
-- - Closes legacy bypasses:
--     * Drops old 5-arg `worker_complete_render_job(uuid, text, text, jsonb, text)` WITHOUT CASCADE
--       (verified zero SQL dependencies in Migrations 001–005).
--     * Restricts `worker_claim_next_job`, `worker_heartbeat_job`, `worker_complete_job`, and
--       `worker_fail_job` strictly to light jobs (`audio`, `yt_dlp`), rejecting `render`/`ai_text`
--       with `P0409`.
-- - All RPCs use `SECURITY INVOKER`, fixed `search_path = pg_catalog, public`, and are
--   executable ONLY by `service_role`.
--   SECURITY LIMITATION (documented): While local Worker temporarily holds `SUPABASE_SECRET_KEY`
--   for Marika/Ekko (until the separate Signed Upload URL milestone), DB-role isolation between
--   Web Studio and local Worker on `service_role` RPCs is enforced at the application boundary.

-- ============================================================================
-- 1. Extend `public.worker_jobs` for `ai_text`, Fencing, & Idempotent Replay
-- ============================================================================

alter table public.worker_jobs
  add column if not exists fencing_token bigint,
  add column if not exists finalized_fencing_token bigint,
  add column if not exists finalized_by_worker_id text,
  add column if not exists last_requeued_fencing_token bigint,
  add column if not exists last_requeued_by_worker_id text,
  add column if not exists config_snapshot_json jsonb,
  add column if not exists fallback_count integer not null default 0,
  add column if not exists provider_used text;

-- Replace existing `job_type` CHECK constraint to include `ai_text`
do $$
declare
  v_con record;
begin
  for v_con in
    select conname
    from pg_constraint
    where conrelid = 'public.worker_jobs'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%job_type%'
  loop
    execute format('alter table public.worker_jobs drop constraint if exists %I', v_con.conname);
  end loop;

  alter table public.worker_jobs
    add constraint worker_jobs_job_type_check
    check (job_type in ('yt_dlp', 'audio', 'render', 'ai_text'));

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.worker_jobs'::regclass
      and conname = 'worker_jobs_fencing_token_check'
  ) then
    alter table public.worker_jobs
      add constraint worker_jobs_fencing_token_check
      check (fencing_token is null or fencing_token > 0);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.worker_jobs'::regclass
      and conname = 'worker_jobs_finalized_fencing_token_check'
  ) then
    alter table public.worker_jobs
      add constraint worker_jobs_finalized_fencing_token_check
      check (finalized_fencing_token is null or finalized_fencing_token > 0);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.worker_jobs'::regclass
      and conname = 'worker_jobs_last_requeued_fencing_token_check'
  ) then
    alter table public.worker_jobs
      add constraint worker_jobs_last_requeued_fencing_token_check
      check (last_requeued_fencing_token is null or last_requeued_fencing_token > 0);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.worker_jobs'::regclass
      and conname = 'worker_jobs_config_snapshot_json_check'
  ) then
    alter table public.worker_jobs
      add constraint worker_jobs_config_snapshot_json_check
      check (config_snapshot_json is null or jsonb_typeof(config_snapshot_json) = 'object');
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.worker_jobs'::regclass
      and conname = 'worker_jobs_fallback_count_check'
  ) then
    alter table public.worker_jobs
      add constraint worker_jobs_fallback_count_check
      check (fallback_count between 0 and 2);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.worker_jobs'::regclass
      and conname = 'worker_jobs_provider_used_check'
  ) then
    alter table public.worker_jobs
      add constraint worker_jobs_provider_used_check
      check (
        provider_used is null
        or provider_used in (
          'antigravity_cli',
          'gemini',
          'groq',
          'openrouter',
          'edge_tts',
          'remotion',
          'yt_dlp'
        )
      );
  end if;
end;
$$;

create index if not exists worker_jobs_finalization_lookup_idx
  on public.worker_jobs (id, finalized_fencing_token)
  where status in ('completed', 'failed');

-- ============================================================================
-- 2. New Table: `public.worker_resource_leases` (`heavy_compute` Singleton Gate)
-- ============================================================================

create table if not exists public.worker_resource_leases (
  resource_key text primary key
    check (resource_key = 'heavy_compute'),
  status text not null default 'free'
    check (status in ('free', 'leased', 'quarantined')),
  fencing_token bigint not null default 0
    check (fencing_token >= 0),
  holder_worker_id text,
  holder_job_id uuid references public.worker_jobs(id) on delete restrict,
  lease_expires_at timestamptz,
  quarantine_id uuid,
  quarantine_epoch bigint not null default 0
    check (quarantine_epoch >= 0),
  quarantine_reason text,
  quarantined_at timestamptz,
  last_cleared_quarantine_id uuid,
  last_cleared_epoch bigint not null default 0
    check (last_cleared_epoch >= 0),
  last_cleared_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint worker_resource_leases_state_consistency_check check (
    (
      status = 'free'
      and holder_worker_id is null
      and holder_job_id is null
      and lease_expires_at is null
      and quarantine_id is null
      and quarantine_reason is null
      and quarantined_at is null
    )
    or (
      status = 'leased'
      and holder_worker_id is not null
      and length(trim(holder_worker_id)) > 0
      and holder_job_id is not null
      and lease_expires_at is not null
      and fencing_token > 0
      and quarantine_id is null
      and quarantine_reason is null
      and quarantined_at is null
    )
    or (
      status = 'quarantined'
      and holder_worker_id is null
      and holder_job_id is null
      and lease_expires_at is null
      and quarantine_id is not null
      and quarantine_epoch > 0
      and quarantine_reason is not null
      and length(trim(quarantine_reason)) > 0
      and quarantined_at is not null
    )
  )
);

drop trigger if exists trg_worker_resource_leases_updated_at on public.worker_resource_leases;
create trigger trg_worker_resource_leases_updated_at
  before update on public.worker_resource_leases
  for each row execute function public.set_updated_at();

insert into public.worker_resource_leases (resource_key, status, fencing_token)
values ('heavy_compute', 'free', 0)
on conflict (resource_key) do nothing;

-- ============================================================================
-- 3. New Table: `public.worker_quarantine_audit_logs`
-- ============================================================================

create table if not exists public.worker_quarantine_audit_logs (
  id uuid primary key default gen_random_uuid(),
  resource_key text not null
    references public.worker_resource_leases(resource_key) on delete restrict,
  quarantine_id uuid not null,
  quarantine_epoch bigint not null check (quarantine_epoch > 0),
  reported_local_id uuid,
  action text not null
    check (action in ('entered', 'attached_report', 'cleared')),
  actor text not null
    check (actor in ('ceo', 'worker', 'sweeper')),
  actor_ref text not null check (length(trim(actor_ref)) > 0),
  reason text not null check (length(trim(reason)) > 0),
  previous_quarantine_reason text,
  fencing_token bigint check (fencing_token is null or fencing_token >= 0),
  created_at timestamptz not null default now()
);

create index if not exists worker_quarantine_audit_resource_created_idx
  on public.worker_quarantine_audit_logs (resource_key, created_at desc);

create index if not exists worker_quarantine_audit_qid_action_idx
  on public.worker_quarantine_audit_logs (quarantine_id, action);

-- ============================================================================
-- 4. Row Level Security & Table Privileges (Default-Deny, `service_role` Only)
-- ============================================================================

alter table public.worker_resource_leases enable row level security;
alter table public.worker_quarantine_audit_logs enable row level security;

revoke all on table
  public.worker_resource_leases,
  public.worker_quarantine_audit_logs
from public, anon, authenticated;

grant select, insert, update, delete on table public.worker_resource_leases
  to service_role;

-- Append-only audit log posture for service_role (no update/delete needed)
grant select, insert on table public.worker_quarantine_audit_logs
  to service_role;

drop policy if exists "service_role_full_access_worker_resource_leases"
  on public.worker_resource_leases;
create policy "service_role_full_access_worker_resource_leases"
  on public.worker_resource_leases
  for all
  to service_role
  using (true)
  with check (true);

drop policy if exists "service_role_access_worker_quarantine_audit_logs"
  on public.worker_quarantine_audit_logs;
create policy "service_role_access_worker_quarantine_audit_logs"
  on public.worker_quarantine_audit_logs
  for all
  to service_role
  using (true)
  with check (true);

-- ============================================================================
-- 5. Remove Legacy 5-Argument Overload of `worker_complete_render_job`
--    Verified zero dependent SQL objects in Migrations 001–005; NO CASCADE.
-- ============================================================================

do $$
begin
  if to_regprocedure(
    'public.worker_complete_render_job(uuid, text, text, jsonb, text)'
  ) is not null then
    revoke all on function public.worker_complete_render_job(uuid, text, text, jsonb, text)
      from public, anon, authenticated, service_role;
    drop function public.worker_complete_render_job(uuid, text, text, jsonb, text);
  end if;
end;
$$;

-- ============================================================================
-- 6. RPC: `public.worker_enqueue_job`
--    Lock Order: L0 -> L2 (`episodes FOR NO KEY UPDATE`) -> L3 (`INSERT worker_jobs`)
--    Handles `unique_violation (23505)` -> `CONFLICT_DUPLICATE_ACTIVE_JOB (P0409)`
-- ============================================================================

create or replace function public.worker_enqueue_job(
  p_episode_id uuid,
  p_job_type text,
  p_payload_json jsonb default '{}'::jsonb,
  p_channel_slug text default null,
  p_max_attempts integer default 3
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_job_type text;
  v_slug_filter text;
  v_ep record;
  v_inserted record;
  v_config_snapshot jsonb;
  v_ai_agent text;
begin
  if p_episode_id is null then
    raise exception 'INVALID_EPISODE_ID'
      using errcode = '22023';
  end if;

  v_job_type := lower(trim(coalesce(p_job_type, '')));
  if v_job_type not in ('yt_dlp', 'audio', 'render', 'ai_text') then
    raise exception 'INVALID_JOB_TYPE'
      using errcode = '22023';
  end if;

  if p_max_attempts is null or p_max_attempts < 1 or p_max_attempts > 10 then
    raise exception 'INVALID_MAX_ATTEMPTS'
      using errcode = '22023';
  end if;

  if p_payload_json is null or jsonb_typeof(p_payload_json) <> 'object' then
    raise exception 'INVALID_PAYLOAD_JSON'
      using errcode = '22023';
  end if;

  v_slug_filter := nullif(lower(trim(coalesce(p_channel_slug, ''))), '');
  if v_slug_filter is not null and v_slug_filter not in ('distriklol', 'lunavault') then
    raise exception 'INVALID_CHANNEL_SLUG'
      using errcode = '22023';
  end if;

  if v_job_type = 'ai_text' then
    v_ai_agent := lower(trim(coalesce(p_payload_json->>'agent_id', '')));
    if v_ai_agent not in ('nolan', 'tifa', 'rohan', 'evelyn') then
      raise exception 'INVALID_AI_TEXT_AGENT'
        using errcode = '22023';
    end if;
    if jsonb_typeof(p_payload_json->'config_snapshot') = 'object' then
      v_config_snapshot := p_payload_json->'config_snapshot';
    else
      v_config_snapshot := p_payload_json;
    end if;
  else
    v_config_snapshot := null;
  end if;

  -- L0: Coordinate with `studio_reset_agents_idle()`
  perform public.studio_acquire_worker_reset_lock();

  -- L2: Lock episode with `FOR NO KEY UPDATE` so FK `FOR KEY SHARE` never conflicts
  select
    e.id,
    e.channel_id,
    e.status,
    e.selected_script,
    e.audio_url,
    c.slug as channel_slug
  into v_ep
  from public.episodes e
  join public.channels c on c.id = e.channel_id
  where e.id = p_episode_id
  for no key update of e;

  if not found then
    raise exception 'EPISODE_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  if v_slug_filter is not null and v_ep.channel_slug <> v_slug_filter then
    raise exception 'EPISODE_CHANNEL_MISMATCH'
      using errcode = 'P0002';
  end if;

  -- Enforce strict episode lifecycle prerequisites per job_type
  if v_job_type = 'audio' then
    if v_ep.status <> 'script_approved' then
      raise exception 'CONFLICT_INVALID_AUDIO_STATUS'
        using errcode = 'P0409';
    end if;
    if length(trim(coalesce(v_ep.selected_script, ''))) = 0 then
      raise exception 'CONFLICT_MISSING_SCRIPT'
        using errcode = 'P0409';
    end if;
  elsif v_job_type = 'render' then
    if v_ep.status not in ('producing_audio', 'rendering') then
      raise exception 'CONFLICT_INVALID_RENDER_STATUS'
        using errcode = 'P0409';
    end if;
    if length(trim(coalesce(v_ep.audio_url, ''))) = 0 then
      raise exception 'CONFLICT_MISSING_AUDIO_URL'
        using errcode = 'P0409';
    end if;
  elsif v_job_type = 'yt_dlp' then
    if v_ep.status not in ('draft', 'researching') then
      raise exception 'CONFLICT_INVALID_YTDLP_STATUS'
        using errcode = 'P0409';
    end if;
  elsif v_job_type = 'ai_text' then
    if (v_ai_agent = 'nolan' and v_ep.status <> 'draft')
       or (v_ai_agent = 'tifa' and v_ep.status not in ('draft', 'researching', 'revision_requested'))
       or (v_ai_agent = 'rohan' and v_ep.status not in ('scripting', 'revision_requested'))
       or (v_ai_agent = 'evelyn' and v_ep.status not in ('script_approved', 'rendering', 'waiting_final_approval', 'revision_requested')) then
      raise exception 'CONFLICT_INVALID_AI_TEXT_STATUS'
        using errcode = 'P0409';
    end if;
  end if;

  -- Explicit duplicate active job check (reinforced by partial unique index + 23505 handler)
  if exists (
    select 1
    from public.worker_jobs w
    where w.episode_id = v_ep.id
      and w.job_type = v_job_type
      and w.status in ('queued', 'running')
  ) then
    raise exception 'CONFLICT_DUPLICATE_ACTIVE_JOB'
      using errcode = 'P0409';
  end if;

  -- L3: Insert queued job with deterministic 23505 -> P0409 mapping
  begin
    insert into public.worker_jobs (
      episode_id,
      job_type,
      payload_json,
      config_snapshot_json,
      status,
      attempts,
      max_attempts
    )
    values (
      v_ep.id,
      v_job_type,
      p_payload_json,
      v_config_snapshot,
      'queued',
      0,
      p_max_attempts
    )
    returning id, episode_id, job_type, status, attempts, max_attempts, created_at
    into v_inserted;
  exception
    when unique_violation then
      raise exception 'CONFLICT_DUPLICATE_ACTIVE_JOB'
        using errcode = 'P0409';
  end;

  return jsonb_build_object(
    'job_id', v_inserted.id,
    'episode_id', v_inserted.episode_id,
    'channel_slug', v_ep.channel_slug,
    'job_type', v_inserted.job_type,
    'status', v_inserted.status,
    'attempts', v_inserted.attempts,
    'max_attempts', v_inserted.max_attempts,
    'created_at', v_inserted.created_at
  );
end;
$$;

-- ============================================================================
-- 7. RPC: `public.worker_claim_light_job` (Light Jobs ONLY: `audio`, `yt_dlp`)
--    Lock Order: Snapshot -> L2 (`episodes FOR NO KEY UPDATE SKIP LOCKED`)
--                         -> L3 (`worker_jobs FOR UPDATE SKIP LOCKED`)
--                         -> L4 (`agent_states`)
--    Never touches `worker_resource_leases` (runs even while heavy is leased/quarantined).
-- ============================================================================

create or replace function public.worker_claim_light_job(
  p_worker_id text,
  p_job_types text[] default array['audio', 'yt_dlp']
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_worker_id text;
  v_types text[];
  v_cand record;
  v_ep record;
  v_job record;
  v_updated record;
  v_agent_id text;
  v_agent_busy_bubble text;
  v_agent_claimed integer;
begin
  v_worker_id := trim(coalesce(p_worker_id, ''));
  if length(v_worker_id) = 0 or length(v_worker_id) > 120 then
    raise exception 'INVALID_WORKER_ID'
      using errcode = '22023';
  end if;

  v_types := coalesce(p_job_types, array['audio', 'yt_dlp']);
  if array_length(v_types, 1) is null then
    raise exception 'INVALID_LIGHT_JOB_TYPE'
      using errcode = '22023';
  end if;

  v_types := array(
    select lower(trim(coalesce(t.val, '')))
    from unnest(v_types) as t(val)
  );

  if exists (
    select 1
    from unnest(v_types) as t(val)
    where t.val in ('render', 'ai_text')
  ) then
    raise exception 'CONFLICT_USE_HEAVY_CLAIM_RPC'
      using errcode = 'P0409';
  end if;

  if exists (
    select 1
    from unnest(v_types) as t(val)
    where t.val not in ('audio', 'yt_dlp')
  ) then
    raise exception 'INVALID_LIGHT_JOB_TYPE'
      using errcode = '22023';
  end if;

  -- Snapshot candidate IDs without holding row locks
  for v_cand in
    select w.id, w.episode_id
    from public.worker_jobs w
    where w.status = 'queued'
      and w.attempts < w.max_attempts
      and w.job_type in ('audio', 'yt_dlp')
      and w.job_type = any(v_types)
    order by w.created_at asc
    limit 20
  loop
    -- L2: Lock episode first (`SKIP LOCKED` prevents cross-candidate blocking)
    select e.id, e.status, e.selected_script, e.audio_url, c.slug as channel_slug
      into v_ep
    from public.episodes e
    join public.channels c on c.id = e.channel_id
    where e.id = v_cand.episode_id
    for no key update of e skip locked;

    if not found then
      continue;
    end if;

    -- L3: Lock candidate job and revalidate post-lock
    select w.*
      into v_job
    from public.worker_jobs w
    where w.id = v_cand.id
      and w.episode_id = v_ep.id
      and w.status = 'queued'
      and w.attempts < w.max_attempts
      and w.job_type in ('audio', 'yt_dlp')
      and w.job_type = any(v_types)
    for update skip locked;

    if not found then
      continue;
    end if;

    -- Symmetric episode lifecycle validation
    if v_job.job_type = 'audio' then
      if length(trim(coalesce(v_ep.selected_script, ''))) = 0 then
        update public.worker_jobs
        set status = 'failed',
            last_error = 'CONFLICT_MISSING_SCRIPT'
        where id = v_job.id;
        continue;
      end if;

      if (v_job.attempts = 0 and v_ep.status <> 'script_approved')
         or (v_job.attempts > 0 and v_ep.status not in ('script_approved', 'producing_audio')) then
        update public.worker_jobs
        set status = 'failed',
            last_error = 'CONFLICT_INVALID_AUDIO_STATUS'
        where id = v_job.id;
        continue;
      end if;
    elsif v_job.job_type = 'yt_dlp' then
      if v_ep.status not in ('draft', 'researching') then
        update public.worker_jobs
        set status = 'failed',
            last_error = 'CONFLICT_INVALID_YTDLP_STATUS'
        where id = v_job.id;
        continue;
      end if;
    end if;

    v_agent_id := case v_job.job_type
      when 'audio' then 'marika'
      else 'nolan'
    end;
    v_agent_busy_bubble := case v_job.job_type
      when 'audio' then 'Memproduksi voiceover & SFX...'
      else 'Mengambil transkrip referensi...'
    end;

    -- L4: Conditionally claim owning agent state
    update public.agent_states
    set
      state = 'working',
      bubble_text = v_agent_busy_bubble,
      current_episode_id = v_ep.id
    where agent_id = v_agent_id
      and state in ('idle', 'done', 'error', 'waiting_approval');

    get diagnostics v_agent_claimed = row_count;
    if v_agent_claimed <> 1 then
      continue;
    end if;

    update public.worker_jobs
    set
      status = 'running',
      locked_by = v_worker_id,
      locked_at = now(),
      heartbeat_at = now(),
      attempts = attempts + 1
    where id = v_job.id
      and status = 'queued'
    returning
      id,
      episode_id,
      job_type,
      payload_json,
      status,
      locked_by,
      locked_at,
      heartbeat_at,
      attempts,
      max_attempts
    into v_updated;

    if not found then
      update public.agent_states
      set state = 'idle'
      where agent_id = v_agent_id
        and current_episode_id = v_ep.id;
      continue;
    end if;

    if v_updated.job_type = 'audio' then
      update public.episodes
      set status = 'producing_audio'
      where id = v_ep.id
        and status = 'script_approved';
    end if;

    return jsonb_build_object(
      'id', v_updated.id,
      'episode_id', v_updated.episode_id,
      'channel_slug', v_ep.channel_slug,
      'job_type', v_updated.job_type,
      'payload_json', v_updated.payload_json,
      'status', v_updated.status,
      'locked_by', v_updated.locked_by,
      'locked_at', v_updated.locked_at,
      'heartbeat_at', v_updated.heartbeat_at,
      'attempts', v_updated.attempts,
      'max_attempts', v_updated.max_attempts
    );
  end loop;

  return null;
end;
$$;

-- ============================================================================
-- 8. RPC: `public.worker_claim_next_job` (Legacy Signature — Light-Only Guard)
--    Maintains backward compatibility for light jobs; strictly rejects `render`/`ai_text`.
-- ============================================================================

create or replace function public.worker_claim_next_job(
  p_worker_id text,
  p_job_types text[] default array['audio', 'yt_dlp']
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
begin
  return public.worker_claim_light_job(p_worker_id, p_job_types);
end;
$$;

-- ============================================================================
-- 9. RPC: `public.worker_claim_heavy_job` (Heavy Jobs ONLY: `ai_text`, `render`)
--    Lock Order: L1 (`worker_resource_leases FOR UPDATE`)
--             -> L2 (`episodes FOR NO KEY UPDATE SKIP LOCKED`)
--             -> L3 (`worker_jobs FOR UPDATE SKIP LOCKED`)
--             -> L4 (`agent_states`)
-- ============================================================================

create or replace function public.worker_claim_heavy_job(
  p_worker_id text,
  p_job_types text[] default array['ai_text', 'render'],
  p_lease_ttl_seconds integer default 90
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_worker_id text;
  v_types text[];
  v_lease record;
  v_cand record;
  v_ep record;
  v_job record;
  v_updated record;
  v_next_token bigint;
  v_lease_expires timestamptz;
  v_agent_id text;
  v_agent_busy_state text;
  v_agent_busy_bubble text;
  v_agent_claimed integer;
begin
  v_worker_id := trim(coalesce(p_worker_id, ''));
  if length(v_worker_id) = 0 or length(v_worker_id) > 120 then
    raise exception 'INVALID_WORKER_ID'
      using errcode = '22023';
  end if;

  if p_lease_ttl_seconds is null or p_lease_ttl_seconds < 30 or p_lease_ttl_seconds > 3600 then
    raise exception 'INVALID_LEASE_TTL'
      using errcode = '22023';
  end if;

  v_types := coalesce(p_job_types, array['ai_text', 'render']);
  if array_length(v_types, 1) is null then
    raise exception 'INVALID_HEAVY_JOB_TYPE'
      using errcode = '22023';
  end if;

  v_types := array(
    select lower(trim(coalesce(t.val, '')))
    from unnest(v_types) as t(val)
  );

  if exists (
    select 1
    from unnest(v_types) as t(val)
    where t.val not in ('ai_text', 'render')
  ) then
    raise exception 'INVALID_HEAVY_JOB_TYPE'
      using errcode = '22023';
  end if;

  -- L1: Lock singleton heavy resource gate FIRST
  select *
    into v_lease
  from public.worker_resource_leases
  where resource_key = 'heavy_compute'
  for update;

  if not found then
    raise exception 'RESOURCE_LEASE_NOT_INITIALIZED'
      using errcode = 'P0001';
  end if;

  if v_lease.status = 'quarantined' then
    raise exception 'CONFLICT_RESOURCE_QUARANTINED'
      using errcode = 'P0409';
  end if;

  if v_lease.status <> 'free' then
    return null;
  end if;

  -- Snapshot candidate heavy jobs without locking L3 before L2
  for v_cand in
    select w.id, w.episode_id
    from public.worker_jobs w
    where w.status = 'queued'
      and w.attempts < w.max_attempts
      and w.job_type in ('ai_text', 'render')
      and w.job_type = any(v_types)
    order by w.created_at asc
    limit 20
  loop
    -- L2: Lock episode first
    select e.id, e.status, e.selected_script, e.audio_url, c.slug as channel_slug
      into v_ep
    from public.episodes e
    join public.channels c on c.id = e.channel_id
    where e.id = v_cand.episode_id
    for no key update of e skip locked;

    if not found then
      continue;
    end if;

    -- L3: Lock candidate job and revalidate post-lock
    select w.*
      into v_job
    from public.worker_jobs w
    where w.id = v_cand.id
      and w.episode_id = v_ep.id
      and w.status = 'queued'
      and w.attempts < w.max_attempts
      and w.job_type in ('ai_text', 'render')
      and w.job_type = any(v_types)
    for update skip locked;

    if not found then
      continue;
    end if;

    -- Validate lifecycle prerequisites per heavy job_type
    if v_job.job_type = 'render' then
      if v_ep.status not in ('producing_audio', 'rendering')
         or length(trim(coalesce(v_ep.audio_url, ''))) = 0 then
        update public.worker_jobs
        set status = 'failed',
            last_error = 'CONFLICT_INVALID_RENDER_STATUS'
        where id = v_job.id;
        continue;
      end if;
      v_agent_id := 'ekko';
      v_agent_busy_state := 'on_fire';
      v_agent_busy_bubble := 'Merender video 9:16...';
    else
      -- `ai_text`
      v_agent_id := lower(trim(coalesce(v_job.payload_json->>'agent_id', '')));
      if v_agent_id not in ('nolan', 'tifa', 'rohan', 'evelyn') then
        update public.worker_jobs
        set status = 'failed',
            last_error = 'INVALID_AI_TEXT_AGENT'
        where id = v_job.id;
        continue;
      end if;

      if (v_agent_id = 'nolan' and v_ep.status <> 'draft')
         or (v_agent_id = 'tifa' and v_ep.status not in ('draft', 'researching', 'revision_requested'))
         or (v_agent_id = 'rohan' and v_ep.status not in ('scripting', 'revision_requested'))
         or (v_agent_id = 'evelyn' and v_ep.status not in ('script_approved', 'rendering', 'waiting_final_approval', 'revision_requested')) then
        update public.worker_jobs
        set status = 'failed',
            last_error = 'CONFLICT_INVALID_AI_TEXT_STATUS'
        where id = v_job.id;
        continue;
      end if;
      v_agent_busy_state := 'working';
      v_agent_busy_bubble := case v_agent_id
        when 'nolan' then 'Meriset ide & tren...'
        when 'tifa' then 'Menulis naskah & 3 versi hook...'
        when 'rohan' then 'Menyusun storyboard visual...'
        else 'Menyiapkan metadata publikasi...'
      end;
    end if;

    -- L4: Conditionally claim owning agent state
    update public.agent_states
    set
      state = v_agent_busy_state,
      bubble_text = v_agent_busy_bubble,
      current_episode_id = v_ep.id
    where agent_id = v_agent_id
      and state in ('idle', 'done', 'error', 'waiting_approval');

    get diagnostics v_agent_claimed = row_count;
    if v_agent_claimed <> 1 then
      continue;
    end if;

    v_next_token := v_lease.fencing_token + 1;
    v_lease_expires := now() + make_interval(secs => p_lease_ttl_seconds);

    update public.worker_jobs
    set
      status = 'running',
      locked_by = v_worker_id,
      locked_at = now(),
      heartbeat_at = now(),
      fencing_token = v_next_token,
      last_requeued_fencing_token = null,
      last_requeued_by_worker_id = null,
      attempts = attempts + 1
    where id = v_job.id
      and status = 'queued'
    returning
      id,
      episode_id,
      job_type,
      payload_json,
      config_snapshot_json,
      status,
      locked_by,
      locked_at,
      heartbeat_at,
      fencing_token,
      attempts,
      max_attempts,
      fallback_count
    into v_updated;

    if not found then
      update public.agent_states
      set state = 'idle'
      where agent_id = v_agent_id
        and current_episode_id = v_ep.id;
      continue;
    end if;

    -- Acquire heavy compute resource lease atomically
    update public.worker_resource_leases
    set
      status = 'leased',
      fencing_token = v_next_token,
      holder_worker_id = v_worker_id,
      holder_job_id = v_updated.id,
      lease_expires_at = v_lease_expires
    where resource_key = 'heavy_compute'
      and status = 'free';

    if v_updated.job_type = 'render' then
      update public.episodes
      set status = 'rendering'
      where id = v_ep.id
        and status in ('producing_audio', 'rendering');
    end if;

    return jsonb_build_object(
      'id', v_updated.id,
      'episode_id', v_updated.episode_id,
      'channel_slug', v_ep.channel_slug,
      'job_type', v_updated.job_type,
      'payload_json', v_updated.payload_json,
      'config_snapshot_json', v_updated.config_snapshot_json,
      'status', v_updated.status,
      'locked_by', v_updated.locked_by,
      'locked_at', v_updated.locked_at,
      'heartbeat_at', v_updated.heartbeat_at,
      'fencing_token', v_updated.fencing_token,
      'lease_expires_at', v_lease_expires,
      'attempts', v_updated.attempts,
      'max_attempts', v_updated.max_attempts,
      'fallback_count', v_updated.fallback_count
    );
  end loop;

  return null;
end;
$$;

-- ============================================================================
-- 10. RPC: `public.worker_heartbeat_job` (Legacy Signature — Light-Only Guard)
-- ============================================================================

create or replace function public.worker_heartbeat_job(
  p_job_id uuid,
  p_worker_id text,
  p_log_line text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_worker_id text;
  v_safe_log text;
  v_job record;
  v_updated record;
begin
  v_worker_id := trim(coalesce(p_worker_id, ''));
  if p_job_id is null or length(v_worker_id) = 0 then
    raise exception 'INVALID_HEARTBEAT_ARGS'
      using errcode = '22023';
  end if;

  v_safe_log := left(trim(coalesce(p_log_line, '')), 500);

  select id, job_type, status, locked_by
    into v_job
  from public.worker_jobs
  where id = p_job_id
  for update;

  if not found then
    raise exception 'CONFLICT_LEASE_LOST'
      using errcode = 'P0409';
  end if;

  if v_job.job_type in ('render', 'ai_text') then
    raise exception 'CONFLICT_USE_HEAVY_HEARTBEAT_RPC'
      using errcode = 'P0409';
  end if;

  update public.worker_jobs
  set
    heartbeat_at = now(),
    logs = case
      when length(v_safe_log) > 0 then right(logs || E'\n' || v_safe_log, 16000)
      else logs
    end
  where id = p_job_id
    and status = 'running'
    and locked_by = v_worker_id
  returning id, status, heartbeat_at, locked_by
  into v_updated;

  if not found then
    raise exception 'CONFLICT_LEASE_LOST'
      using errcode = 'P0409';
  end if;

  return jsonb_build_object(
    'job_id', v_updated.id,
    'status', v_updated.status,
    'heartbeat_at', v_updated.heartbeat_at,
    'locked_by', v_updated.locked_by
  );
end;
$$;

-- ============================================================================
-- 11. RPC: `public.worker_heartbeat_heavy_job` (Heavy Jobs ONLY)
--     Lock Order: L1 (`worker_resource_leases`) -> L3 (`worker_jobs`)
-- ============================================================================

create or replace function public.worker_heartbeat_heavy_job(
  p_job_id uuid,
  p_worker_id text,
  p_fencing_token bigint,
  p_lease_ttl_seconds integer default 90,
  p_log_line text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_worker_id text;
  v_safe_log text;
  v_lease record;
  v_job record;
  v_new_expires timestamptz;
begin
  v_worker_id := trim(coalesce(p_worker_id, ''));
  if p_job_id is null
     or length(v_worker_id) = 0
     or p_fencing_token is null
     or p_fencing_token <= 0 then
    raise exception 'INVALID_HEARTBEAT_ARGS'
      using errcode = '22023';
  end if;

  if p_lease_ttl_seconds is null or p_lease_ttl_seconds < 30 or p_lease_ttl_seconds > 3600 then
    raise exception 'INVALID_LEASE_TTL'
      using errcode = '22023';
  end if;

  v_safe_log := left(trim(coalesce(p_log_line, '')), 500);

  -- L1: Lock heavy resource lease FIRST
  select *
    into v_lease
  from public.worker_resource_leases
  where resource_key = 'heavy_compute'
  for update;

  if not found
     or v_lease.status <> 'leased'
     or v_lease.lease_expires_at is null
     or v_lease.lease_expires_at < now()
     or v_lease.holder_worker_id is distinct from v_worker_id
     or v_lease.holder_job_id is distinct from p_job_id
     or v_lease.fencing_token is distinct from p_fencing_token then
    raise exception 'CONFLICT_STALE_FENCING_TOKEN'
      using errcode = 'P0409';
  end if;

  -- L3: Lock worker job and verify exact ownership + fencing token
  select *
    into v_job
  from public.worker_jobs
  where id = p_job_id
    and job_type in ('ai_text', 'render')
    and status = 'running'
    and locked_by = v_worker_id
    and fencing_token = p_fencing_token
  for update;

  if not found then
    raise exception 'CONFLICT_STALE_FENCING_TOKEN'
      using errcode = 'P0409';
  end if;

  v_new_expires := now() + make_interval(secs => p_lease_ttl_seconds);

  update public.worker_resource_leases
  set lease_expires_at = v_new_expires
  where resource_key = 'heavy_compute';

  update public.worker_jobs
  set
    heartbeat_at = now(),
    logs = case
      when length(v_safe_log) > 0 then right(logs || E'\n' || v_safe_log, 16000)
      else logs
    end
  where id = v_job.id;

  return jsonb_build_object(
    'job_id', v_job.id,
    'status', v_job.status,
    'fencing_token', p_fencing_token,
    'heartbeat_at', now(),
    'lease_expires_at', v_new_expires,
    'locked_by', v_worker_id
  );
end;
$$;

-- ============================================================================
-- 12. RPC: `public.worker_complete_job` (Legacy Signature — Light-Only Guard)
--     Lock Order: Snapshot -> L2 (`episodes FOR NO KEY UPDATE`)
--                          -> L3 (`worker_jobs FOR UPDATE`)
--                          -> L4 (`agent_states`)
-- ============================================================================

create or replace function public.worker_complete_job(
  p_job_id uuid,
  p_worker_id text,
  p_result_json jsonb default '{}'::jsonb,
  p_log_line text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_worker_id text;
  v_safe_log text;
  v_result jsonb;
  v_snap record;
  v_updated record;
  v_agent_id text;
  v_done_bubble text;
begin
  v_worker_id := trim(coalesce(p_worker_id, ''));
  if p_job_id is null or length(v_worker_id) = 0 then
    raise exception 'INVALID_COMPLETE_ARGS'
      using errcode = '22023';
  end if;

  v_result := case
    when p_result_json is not null and jsonb_typeof(p_result_json) = 'object'
      then p_result_json
    else '{}'::jsonb
  end;
  v_safe_log := left(trim(coalesce(p_log_line, '')), 500);

  -- Snapshot read to obtain episode_id and reject heavy job types early
  select id, episode_id, job_type
    into v_snap
  from public.worker_jobs
  where id = p_job_id;

  if not found then
    raise exception 'CONFLICT_LEASE_LOST'
      using errcode = 'P0409';
  end if;

  if v_snap.job_type in ('render', 'ai_text') then
    raise exception 'CONFLICT_USE_HEAVY_COMPLETE_RPC'
      using errcode = 'P0409';
  end if;

  -- L2: Lock episode before L3 worker_jobs
  perform 1
  from public.episodes
  where id = v_snap.episode_id
  for no key update;

  -- L3: Lock and complete light job
  update public.worker_jobs
  set
    status = 'completed',
    locked_by = null,
    locked_at = null,
    heartbeat_at = now(),
    payload_json = payload_json || jsonb_build_object('result', v_result),
    logs = case
      when length(v_safe_log) > 0 then right(logs || E'\n' || v_safe_log, 16000)
      else logs
    end
  where id = p_job_id
    and job_type in ('audio', 'yt_dlp')
    and status = 'running'
    and locked_by = v_worker_id
  returning id, episode_id, job_type, status, attempts
  into v_updated;

  if not found then
    raise exception 'CONFLICT_LEASE_LOST'
      using errcode = 'P0409';
  end if;

  v_agent_id := case v_updated.job_type
    when 'audio' then 'marika'
    else 'nolan'
  end;
  v_done_bubble := case v_updated.job_type
    when 'audio' then 'Audio selesai diproses!'
    else 'Transkrip referensi siap!'
  end;

  -- L4: Update agent state
  update public.agent_states
  set
    state = 'done',
    bubble_text = v_done_bubble
  where agent_id = v_agent_id
    and current_episode_id = v_updated.episode_id;

  return jsonb_build_object(
    'job_id', v_updated.id,
    'episode_id', v_updated.episode_id,
    'job_type', v_updated.job_type,
    'status', v_updated.status,
    'attempts', v_updated.attempts
  );
end;
$$;

-- ============================================================================
-- 13. RPC: `public.worker_complete_render_job` (NEW Fenced Signature)
--     Lock Order: L1 (`worker_resource_leases`)
--              -> L2 (`episodes FOR NO KEY UPDATE`)
--              -> L3 (`worker_jobs FOR UPDATE`)
--              -> L4 (`agent_states`)
--     Implements full 6-case idempotent replay matrix & process-stop gate.
-- ============================================================================

create or replace function public.worker_complete_render_job(
  p_job_id uuid,
  p_worker_id text,
  p_fencing_token bigint,
  p_video_url text,
  p_process_confirmed_stopped boolean,
  p_result_json jsonb default '{}'::jsonb,
  p_log_line text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_worker_id text;
  v_video_url text;
  v_safe_log text;
  v_result jsonb;
  v_snap record;
  v_lease record;
  v_ep record;
  v_job record;
  v_expected_uri text;
  v_ep_updated record;
  v_job_updated record;
  v_ekko_updated integer;
  v_new_qid uuid;
  v_new_epoch bigint;
  v_resource_status text;
begin
  v_worker_id := trim(coalesce(p_worker_id, ''));
  if p_job_id is null
     or length(v_worker_id) = 0
     or p_fencing_token is null
     or p_fencing_token <= 0
     or p_process_confirmed_stopped is null then
    raise exception 'INVALID_COMPLETE_ARGS'
      using errcode = '22023';
  end if;

  v_video_url := trim(coalesce(p_video_url, ''));
  if length(v_video_url) = 0 then
    raise exception 'INVALID_VIDEO_URL'
      using errcode = '22023';
  end if;

  if p_result_json is null then
    v_result := '{}'::jsonb;
  elsif jsonb_typeof(p_result_json) = 'object' then
    v_result := p_result_json;
  else
    raise exception 'INVALID_RESULT_JSON'
      using errcode = '22023';
  end if;

  v_safe_log := left(trim(coalesce(p_log_line, '')), 500);

  -- Snapshot read to obtain episode_id (zero row lock)
  select id, episode_id, job_type
    into v_snap
  from public.worker_jobs
  where id = p_job_id;

  if not found or v_snap.job_type <> 'render' then
    raise exception 'CONFLICT_STALE_FENCING_TOKEN'
      using errcode = 'P0409';
  end if;

  -- L1: Lock singleton heavy resource gate FIRST
  select *
    into v_lease
  from public.worker_resource_leases
  where resource_key = 'heavy_compute'
  for update;

  -- L2: Lock target episode row
  select e.id, e.status, e.video_url, c.slug as channel_slug
    into v_ep
  from public.episodes e
  join public.channels c on c.id = e.channel_id
  where e.id = v_snap.episode_id
  for no key update of e;

  if not found then
    raise exception 'EPISODE_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  -- L3: Lock worker_jobs row and evaluate replay vs active completion
  select *
    into v_job
  from public.worker_jobs
  where id = p_job_id
    and job_type = 'render'
  for update;

  if not found then
    raise exception 'CONFLICT_STALE_FENCING_TOKEN'
      using errcode = 'P0409';
  end if;

  -- Idempotent replay & conflict matrix for already-finalized jobs
  if v_job.status in ('completed', 'failed') then
    if v_job.finalized_fencing_token is distinct from p_fencing_token
       or v_job.finalized_by_worker_id is distinct from v_worker_id then
      raise exception 'CONFLICT_STALE_FENCING_TOKEN'
        using errcode = 'P0409';
    end if;

    if v_job.status = 'completed' then
      return jsonb_build_object(
        'job_id', v_job.id,
        'episode_id', v_job.episode_id,
        'job_type', v_job.job_type,
        'status', v_job.status,
        'episode_status', v_ep.status,
        'video_url', v_ep.video_url,
        'attempts', v_job.attempts,
        'fencing_token', p_fencing_token,
        'resource_status', v_lease.status,
        'idempotent_replay', true
      );
    end if;

    -- Cross-outcome replay (`failed` -> `completed`)
    raise exception 'CONFLICT_ALREADY_FINALIZED'
      using errcode = 'P0409';
  end if;

  -- Active running validation: job & resource lease must match worker + fencing_token
  if v_job.status <> 'running'
     or v_job.locked_by is distinct from v_worker_id
     or v_job.fencing_token is distinct from p_fencing_token
     or v_lease.status <> 'leased'
     or v_lease.holder_worker_id is distinct from v_worker_id
     or v_lease.holder_job_id is distinct from v_job.id
     or v_lease.fencing_token is distinct from p_fencing_token then
    raise exception 'CONFLICT_STALE_FENCING_TOKEN'
      using errcode = 'P0409';
  end if;

  v_expected_uri :=
    'storage://curiohouse-media/'
    || v_ep.channel_slug
    || '/'
    || v_ep.id::text
    || '/video/final_video.mp4';

  if v_ep.channel_slug is null
     or length(trim(v_ep.channel_slug)) = 0
     or v_video_url is distinct from v_expected_uri then
    raise exception 'INVALID_VIDEO_URL'
      using errcode = '22023';
  end if;

  if v_ep.status <> 'rendering' then
    raise exception 'CONFLICT_INVALID_RENDER_STATUS'
      using errcode = 'P0409';
  end if;

  update public.episodes
  set
    video_url = v_video_url,
    status = 'waiting_final_approval'
  where id = v_ep.id
    and status = 'rendering'
  returning id, status, video_url
    into v_ep_updated;

  if not found then
    raise exception 'CONFLICT_INVALID_RENDER_STATUS'
      using errcode = 'P0409';
  end if;

  update public.worker_jobs
  set
    status = 'completed',
    locked_by = null,
    locked_at = null,
    heartbeat_at = now(),
    finalized_fencing_token = p_fencing_token,
    finalized_by_worker_id = v_worker_id,
    provider_used = 'remotion',
    payload_json = coalesce(payload_json, '{}'::jsonb) || jsonb_build_object('result', v_result),
    logs = case
      when length(v_safe_log) > 0 then
        right(
          case
            when length(coalesce(logs, '')) > 0 then coalesce(logs, '') || E'\n' || v_safe_log
            else v_safe_log
          end,
          16000
        )
      else coalesce(logs, '')
    end
  where id = v_job.id
  returning id, episode_id, job_type, status, attempts
    into v_job_updated;

  -- L4: Update Ekko agent state
  update public.agent_states
  set
    state = 'done',
    bubble_text = 'Render video selesai!'
  where agent_id = 'ekko'
    and current_episode_id = v_ep.id;

  get diagnostics v_ekko_updated = row_count;
  if v_ekko_updated <> 1 then
    raise exception 'EKKO_STATE_NOT_FOUND'
      using errcode = 'P0001';
  end if;

  -- Release resource lease ONLY if OS process confirmed stopped; otherwise QUARANTINE
  if p_process_confirmed_stopped is true then
    update public.worker_resource_leases
    set
      status = 'free',
      holder_worker_id = null,
      holder_job_id = null,
      lease_expires_at = null
    where resource_key = 'heavy_compute';
    v_resource_status := 'free';
  else
    v_new_qid := gen_random_uuid();
    v_new_epoch := v_lease.quarantine_epoch + 1;
    update public.worker_resource_leases
    set
      status = 'quarantined',
      holder_worker_id = null,
      holder_job_id = null,
      lease_expires_at = null,
      quarantine_id = v_new_qid,
      quarantine_epoch = v_new_epoch,
      quarantine_reason = 'PROCESS_STOP_UNCONFIRMED_ON_COMPLETE',
      quarantined_at = now()
    where resource_key = 'heavy_compute';

    insert into public.worker_quarantine_audit_logs (
      resource_key,
      quarantine_id,
      quarantine_epoch,
      action,
      actor,
      actor_ref,
      reason,
      fencing_token
    )
    values (
      'heavy_compute',
      v_new_qid,
      v_new_epoch,
      'entered',
      'worker',
      v_worker_id,
      'PROCESS_STOP_UNCONFIRMED_ON_COMPLETE',
      p_fencing_token
    );
    v_resource_status := 'quarantined';
  end if;

  return jsonb_build_object(
    'job_id', v_job_updated.id,
    'episode_id', v_job_updated.episode_id,
    'job_type', v_job_updated.job_type,
    'status', v_job_updated.status,
    'episode_status', v_ep_updated.status,
    'video_url', v_ep_updated.video_url,
    'attempts', v_job_updated.attempts,
    'fencing_token', p_fencing_token,
    'resource_status', v_resource_status,
    'idempotent_replay', false
  );
end;
$$;

-- ============================================================================
-- 14. RPC: `public.worker_complete_ai_text_job` (NEW — Heavy AI Text Finalization)
--     Lock Order: L1 (`worker_resource_leases`)
--              -> L2 (`episodes FOR NO KEY UPDATE`)
--              -> L3 (`worker_jobs FOR UPDATE`)
--              -> L4 (`agent_states`)
-- ============================================================================

create or replace function public.worker_complete_ai_text_job(
  p_job_id uuid,
  p_worker_id text,
  p_fencing_token bigint,
  p_result_json jsonb,
  p_process_confirmed_stopped boolean,
  p_provider_used text default 'antigravity_cli',
  p_log_line text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_worker_id text;
  v_provider text;
  v_safe_log text;
  v_snap record;
  v_lease record;
  v_ep record;
  v_job record;
  v_agent_id text;
  v_agent_updated integer;
  v_job_updated record;
  v_new_qid uuid;
  v_new_epoch bigint;
  v_resource_status text;
begin
  v_worker_id := trim(coalesce(p_worker_id, ''));
  if p_job_id is null
     or length(v_worker_id) = 0
     or p_fencing_token is null
     or p_fencing_token <= 0
     or p_process_confirmed_stopped is null then
    raise exception 'INVALID_COMPLETE_ARGS'
      using errcode = '22023';
  end if;

  if p_result_json is null or jsonb_typeof(p_result_json) <> 'object' then
    raise exception 'INVALID_RESULT_JSON'
      using errcode = '22023';
  end if;

  v_provider := lower(trim(coalesce(p_provider_used, 'antigravity_cli')));
  if v_provider not in ('antigravity_cli', 'gemini', 'groq', 'openrouter') then
    raise exception 'INVALID_PROVIDER'
      using errcode = '22023';
  end if;

  v_safe_log := left(trim(coalesce(p_log_line, '')), 500);

  select id, episode_id, job_type
    into v_snap
  from public.worker_jobs
  where id = p_job_id;

  if not found or v_snap.job_type <> 'ai_text' then
    raise exception 'CONFLICT_STALE_FENCING_TOKEN'
      using errcode = 'P0409';
  end if;

  -- L1: Lock singleton heavy resource gate FIRST
  select *
    into v_lease
  from public.worker_resource_leases
  where resource_key = 'heavy_compute'
  for update;

  -- L2: Lock target episode row
  select e.id, e.status
    into v_ep
  from public.episodes e
  where e.id = v_snap.episode_id
  for no key update of e;

  if not found then
    raise exception 'EPISODE_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  -- L3: Lock worker_jobs row
  select *
    into v_job
  from public.worker_jobs
  where id = p_job_id
    and job_type = 'ai_text'
  for update;

  if not found then
    raise exception 'CONFLICT_STALE_FENCING_TOKEN'
      using errcode = 'P0409';
  end if;

  -- Idempotent replay & conflict matrix
  if v_job.status in ('completed', 'failed') then
    if v_job.finalized_fencing_token is distinct from p_fencing_token
       or v_job.finalized_by_worker_id is distinct from v_worker_id then
      raise exception 'CONFLICT_STALE_FENCING_TOKEN'
        using errcode = 'P0409';
    end if;

    if v_job.status = 'completed' then
      return jsonb_build_object(
        'job_id', v_job.id,
        'episode_id', v_job.episode_id,
        'job_type', v_job.job_type,
        'status', v_job.status,
        'attempts', v_job.attempts,
        'fencing_token', p_fencing_token,
        'provider_used', v_job.provider_used,
        'resource_status', v_lease.status,
        'idempotent_replay', true
      );
    end if;

    raise exception 'CONFLICT_ALREADY_FINALIZED'
      using errcode = 'P0409';
  end if;

  -- Active running validation
  if v_job.status <> 'running'
     or v_job.locked_by is distinct from v_worker_id
     or v_job.fencing_token is distinct from p_fencing_token
     or v_lease.status <> 'leased'
     or v_lease.holder_worker_id is distinct from v_worker_id
     or v_lease.holder_job_id is distinct from v_job.id
     or v_lease.fencing_token is distinct from p_fencing_token then
    raise exception 'CONFLICT_STALE_FENCING_TOKEN'
      using errcode = 'P0409';
  end if;

  update public.worker_jobs
  set
    status = 'completed',
    locked_by = null,
    locked_at = null,
    heartbeat_at = now(),
    finalized_fencing_token = p_fencing_token,
    finalized_by_worker_id = v_worker_id,
    provider_used = v_provider,
    payload_json = coalesce(payload_json, '{}'::jsonb) || jsonb_build_object('result', p_result_json),
    logs = case
      when length(v_safe_log) > 0 then right(coalesce(logs, '') || E'\n' || v_safe_log, 16000)
      else coalesce(logs, '')
    end
  where id = v_job.id
  returning id, episode_id, job_type, status, attempts, provider_used
    into v_job_updated;

  -- L4: Mark owning text agent `waiting_approval` (Owner approval required before next stage)
  v_agent_id := lower(trim(coalesce(v_job.payload_json->>'agent_id', '')));
  if v_agent_id not in ('nolan', 'tifa', 'rohan', 'evelyn') then
    raise exception 'INVALID_AI_TEXT_AGENT'
      using errcode = 'P0001';
  end if;

  update public.agent_states
  set
    state = 'waiting_approval',
    bubble_text = 'Hasil siap! Menunggu persetujuan Bos.'
  where agent_id = v_agent_id
    and current_episode_id = v_ep.id;

  get diagnostics v_agent_updated = row_count;
  if v_agent_updated <> 1 then
    raise exception 'AI_TEXT_AGENT_STATE_NOT_FOUND'
      using errcode = 'P0001';
  end if;

  -- Release resource lease ONLY if OS process confirmed stopped; otherwise QUARANTINE
  if p_process_confirmed_stopped is true then
    update public.worker_resource_leases
    set
      status = 'free',
      holder_worker_id = null,
      holder_job_id = null,
      lease_expires_at = null
    where resource_key = 'heavy_compute';
    v_resource_status := 'free';
  else
    v_new_qid := gen_random_uuid();
    v_new_epoch := v_lease.quarantine_epoch + 1;
    update public.worker_resource_leases
    set
      status = 'quarantined',
      holder_worker_id = null,
      holder_job_id = null,
      lease_expires_at = null,
      quarantine_id = v_new_qid,
      quarantine_epoch = v_new_epoch,
      quarantine_reason = 'PROCESS_STOP_UNCONFIRMED_ON_COMPLETE',
      quarantined_at = now()
    where resource_key = 'heavy_compute';

    insert into public.worker_quarantine_audit_logs (
      resource_key,
      quarantine_id,
      quarantine_epoch,
      action,
      actor,
      actor_ref,
      reason,
      fencing_token
    )
    values (
      'heavy_compute',
      v_new_qid,
      v_new_epoch,
      'entered',
      'worker',
      v_worker_id,
      'PROCESS_STOP_UNCONFIRMED_ON_COMPLETE',
      p_fencing_token
    );
    v_resource_status := 'quarantined';
  end if;

  return jsonb_build_object(
    'job_id', v_job_updated.id,
    'episode_id', v_job_updated.episode_id,
    'job_type', v_job_updated.job_type,
    'status', v_job_updated.status,
    'attempts', v_job_updated.attempts,
    'fencing_token', p_fencing_token,
    'provider_used', v_job_updated.provider_used,
    'resource_status', v_resource_status,
    'idempotent_replay', false
  );
end;
$$;

-- ============================================================================
-- 15. RPC: `public.worker_fail_job` (Legacy Signature — Light-Only Guard)
--     Lock Order: Snapshot -> L2 (`episodes`) -> L3 (`worker_jobs`) -> L4 (`agent_states`)
-- ============================================================================

create or replace function public.worker_fail_job(
  p_job_id uuid,
  p_worker_id text,
  p_error text,
  p_retryable boolean default true,
  p_log_line text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_worker_id text;
  v_safe_error text;
  v_safe_log text;
  v_snap record;
  v_job record;
  v_next_status text;
  v_agent_id text;
begin
  v_worker_id := trim(coalesce(p_worker_id, ''));
  if p_job_id is null or length(v_worker_id) = 0 then
    raise exception 'INVALID_FAIL_ARGS'
      using errcode = '22023';
  end if;

  v_safe_error := left(coalesce(nullif(trim(p_error), ''), 'WORKER_JOB_FAILED'), 500);
  v_safe_log := left(trim(coalesce(p_log_line, '')), 500);

  select id, episode_id, job_type
    into v_snap
  from public.worker_jobs
  where id = p_job_id;

  if not found then
    raise exception 'CONFLICT_LEASE_LOST'
      using errcode = 'P0409';
  end if;

  if v_snap.job_type in ('render', 'ai_text') then
    raise exception 'CONFLICT_USE_HEAVY_FAIL_RPC'
      using errcode = 'P0409';
  end if;

  -- L2: Lock episode before L3 worker_jobs
  perform 1
  from public.episodes
  where id = v_snap.episode_id
  for no key update;

  -- L3: Lock light job
  select *
    into v_job
  from public.worker_jobs
  where id = p_job_id
    and job_type in ('audio', 'yt_dlp')
    and status = 'running'
    and locked_by = v_worker_id
  for update;

  if not found then
    raise exception 'CONFLICT_LEASE_LOST'
      using errcode = 'P0409';
  end if;

  if coalesce(p_retryable, true) and v_job.attempts < v_job.max_attempts then
    v_next_status := 'queued';
  else
    v_next_status := 'failed';
  end if;

  update public.worker_jobs
  set
    status = v_next_status,
    locked_by = null,
    locked_at = null,
    heartbeat_at = null,
    last_error = v_safe_error,
    logs = case
      when length(v_safe_log) > 0 then right(logs || E'\n' || v_safe_log, 16000)
      else logs
    end
  where id = v_job.id;

  v_agent_id := case v_job.job_type
    when 'audio' then 'marika'
    else 'nolan'
  end;

  -- L4: Update episodes & agent_states
  if v_next_status = 'queued' then
    if v_job.job_type = 'audio' then
      update public.episodes
      set status = 'script_approved'
      where id = v_job.episode_id
        and status = 'producing_audio'
        and length(trim(coalesce(audio_url, ''))) = 0;
    end if;

    update public.agent_states
    set
      state = 'idle',
      bubble_text = 'Menjadwalkan ulang tugas worker...'
    where agent_id = v_agent_id
      and current_episode_id = v_job.episode_id;
  else
    update public.episodes
    set error_count = error_count + 1
    where id = v_job.episode_id;

    if v_job.job_type = 'audio' then
      update public.episodes
      set status = 'script_approved'
      where id = v_job.episode_id
        and status = 'producing_audio'
        and length(trim(coalesce(audio_url, ''))) = 0;
    end if;

    update public.agent_states
    set
      state = 'error',
      bubble_text = 'Tugas worker gagal permanen.'
    where agent_id = v_agent_id
      and current_episode_id = v_job.episode_id;
  end if;

  return jsonb_build_object(
    'job_id', v_job.id,
    'episode_id', v_job.episode_id,
    'job_type', v_job.job_type,
    'status', v_next_status,
    'attempts', v_job.attempts,
    'max_attempts', v_job.max_attempts,
    'last_error', v_safe_error
  );
end;
$$;

-- ============================================================================
-- 16. RPC: `public.worker_fail_heavy_job` (NEW — Heavy Jobs ONLY)
--     Lock Order: L1 (`worker_resource_leases`) -> L2 (`episodes`)
--              -> L3 (`worker_jobs`) -> L4 (`agent_states`)
--     Rules:
--       - `validation_failed` => 0 retries (always `failed`).
--       - `p_process_confirmed_stopped = FALSE` => resource QUARANTINED & no requeue.
--       - Full 6-case idempotent replay matrix.
-- ============================================================================

create or replace function public.worker_fail_heavy_job(
  p_job_id uuid,
  p_worker_id text,
  p_fencing_token bigint,
  p_error text,
  p_error_code text default null,
  p_retryable boolean default false,
  p_process_confirmed_stopped boolean default false,
  p_log_line text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_worker_id text;
  v_safe_error text;
  v_error_code text;
  v_safe_log text;
  v_snap record;
  v_lease record;
  v_job record;
  v_next_status text;
  v_agent_id text;
  v_new_qid uuid;
  v_new_epoch bigint;
  v_resource_status text;
begin
  v_worker_id := trim(coalesce(p_worker_id, ''));
  if p_job_id is null
     or length(v_worker_id) = 0
     or p_fencing_token is null
     or p_fencing_token <= 0
     or p_process_confirmed_stopped is null then
    raise exception 'INVALID_FAIL_ARGS'
      using errcode = '22023';
  end if;

  v_safe_error := left(coalesce(nullif(trim(p_error), ''), 'WORKER_HEAVY_JOB_FAILED'), 500);
  v_error_code := lower(trim(coalesce(p_error_code, '')));
  v_safe_log := left(trim(coalesce(p_log_line, '')), 500);

  select id, episode_id, job_type
    into v_snap
  from public.worker_jobs
  where id = p_job_id;

  if not found or v_snap.job_type not in ('ai_text', 'render') then
    raise exception 'CONFLICT_STALE_FENCING_TOKEN'
      using errcode = 'P0409';
  end if;

  -- L1: Lock singleton heavy resource gate FIRST
  select *
    into v_lease
  from public.worker_resource_leases
  where resource_key = 'heavy_compute'
  for update;

  -- L2: Lock episode row
  perform 1
  from public.episodes
  where id = v_snap.episode_id
  for no key update;

  -- L3: Lock worker job
  select *
    into v_job
  from public.worker_jobs
  where id = p_job_id
    and job_type in ('ai_text', 'render')
  for update;

  if not found then
    raise exception 'CONFLICT_STALE_FENCING_TOKEN'
      using errcode = 'P0409';
  end if;

  -- Idempotent replay & conflict matrix
  if v_job.status in ('completed', 'failed') then
    if v_job.finalized_fencing_token is distinct from p_fencing_token
       or v_job.finalized_by_worker_id is distinct from v_worker_id then
      raise exception 'CONFLICT_STALE_FENCING_TOKEN'
        using errcode = 'P0409';
    end if;

    if v_job.status = 'failed' then
      return jsonb_build_object(
        'job_id', v_job.id,
        'episode_id', v_job.episode_id,
        'job_type', v_job.job_type,
        'status', v_job.status,
        'attempts', v_job.attempts,
        'max_attempts', v_job.max_attempts,
        'last_error', v_job.last_error,
        'fencing_token', p_fencing_token,
        'resource_status', v_lease.status,
        'idempotent_replay', true
      );
    end if;

    -- Cross-outcome replay (`completed` -> `failed`)
    raise exception 'CONFLICT_ALREADY_FINALIZED'
      using errcode = 'P0409';
  end if;

  -- Idempotent replay for retryable requeue (`running` -> `queued`)
  if v_job.status = 'queued'
     and v_job.last_requeued_fencing_token = p_fencing_token
     and v_job.last_requeued_by_worker_id = v_worker_id then
    return jsonb_build_object(
      'job_id', v_job.id,
      'episode_id', v_job.episode_id,
      'job_type', v_job.job_type,
      'status', v_job.status,
      'attempts', v_job.attempts,
      'max_attempts', v_job.max_attempts,
      'last_error', v_job.last_error,
      'fencing_token', p_fencing_token,
      'resource_status', v_lease.status,
      'idempotent_replay', true
    );
  end if;

  -- Active running validation
  if v_job.status <> 'running'
     or v_job.locked_by is distinct from v_worker_id
     or v_job.fencing_token is distinct from p_fencing_token
     or v_lease.status <> 'leased'
     or v_lease.holder_worker_id is distinct from v_worker_id
     or v_lease.holder_job_id is distinct from v_job.id
     or v_lease.fencing_token is distinct from p_fencing_token then
    raise exception 'CONFLICT_STALE_FENCING_TOKEN'
      using errcode = 'P0409';
  end if;

  -- Retry policy:
  -- 1. `validation_failed` ALWAYS has 0 retries.
  -- 2. Unconfirmed OS process stop (`p_process_confirmed_stopped = FALSE`) NEVER requeues.
  if v_error_code = 'validation_failed'
     or p_process_confirmed_stopped is not true
     or coalesce(p_retryable, false) is not true
     or v_job.attempts >= v_job.max_attempts then
    v_next_status := 'failed';
  else
    v_next_status := 'queued';
  end if;

  update public.worker_jobs
  set
    status = v_next_status,
    locked_by = null,
    locked_at = null,
    heartbeat_at = null,
    finalized_fencing_token = case when v_next_status = 'failed' then p_fencing_token else finalized_fencing_token end,
    finalized_by_worker_id = case when v_next_status = 'failed' then v_worker_id else finalized_by_worker_id end,
    last_requeued_fencing_token = case when v_next_status = 'queued' then p_fencing_token else null end,
    last_requeued_by_worker_id = case when v_next_status = 'queued' then v_worker_id else null end,
    last_error = v_safe_error,
    logs = case
      when length(v_safe_log) > 0 then right(coalesce(logs, '') || E'\n' || v_safe_log, 16000)
      else coalesce(logs, '')
    end
  where id = v_job.id;

  v_agent_id := case
    when v_job.job_type = 'render' then 'ekko'
    else lower(trim(coalesce(v_job.payload_json->>'agent_id', 'nolan')))
  end;

  -- L4: Update episodes & agent_states
  if v_next_status = 'queued' then
    update public.agent_states
    set
      state = 'idle',
      bubble_text = 'Menjadwalkan ulang tugas worker...'
    where agent_id = v_agent_id
      and current_episode_id = v_job.episode_id;
  else
    update public.episodes
    set error_count = error_count + 1
    where id = v_job.episode_id;

    update public.agent_states
    set
      state = 'error',
      bubble_text = case
        when v_error_code = 'validation_failed' then 'Validasi output gagal (perlu review Bos).'
        else 'Tugas worker gagal.'
      end
    where agent_id = v_agent_id
      and current_episode_id = v_job.episode_id;
  end if;

  -- Resource lease transition: free ONLY if process confirmed stopped; otherwise QUARANTINE
  if p_process_confirmed_stopped is true then
    update public.worker_resource_leases
    set
      status = 'free',
      holder_worker_id = null,
      holder_job_id = null,
      lease_expires_at = null
    where resource_key = 'heavy_compute';
    v_resource_status := 'free';
  else
    v_new_qid := gen_random_uuid();
    v_new_epoch := v_lease.quarantine_epoch + 1;
    update public.worker_resource_leases
    set
      status = 'quarantined',
      holder_worker_id = null,
      holder_job_id = null,
      lease_expires_at = null,
      quarantine_id = v_new_qid,
      quarantine_epoch = v_new_epoch,
      quarantine_reason = 'PROCESS_STOP_UNCONFIRMED_ON_FAIL',
      quarantined_at = now()
    where resource_key = 'heavy_compute';

    insert into public.worker_quarantine_audit_logs (
      resource_key,
      quarantine_id,
      quarantine_epoch,
      action,
      actor,
      actor_ref,
      reason,
      fencing_token
    )
    values (
      'heavy_compute',
      v_new_qid,
      v_new_epoch,
      'entered',
      'worker',
      v_worker_id,
      'PROCESS_STOP_UNCONFIRMED_ON_FAIL',
      p_fencing_token
    );
    v_resource_status := 'quarantined';
  end if;

  return jsonb_build_object(
    'job_id', v_job.id,
    'episode_id', v_job.episode_id,
    'job_type', v_job.job_type,
    'status', v_next_status,
    'attempts', v_job.attempts,
    'max_attempts', v_job.max_attempts,
    'last_error', v_safe_error,
    'fencing_token', p_fencing_token,
    'resource_status', v_resource_status,
    'idempotent_replay', false
  );
end;
$$;

-- ============================================================================
-- 17. RPC: `public.worker_cancel_job`
--     Lock Order: L1 (`worker_resource_leases`, if heavy)
--              -> L2 (`episodes FOR NO KEY UPDATE`)
--              -> L3 (`worker_jobs FOR UPDATE`)
--              -> L4 (`agent_states`)
--     Cancelling a `running` heavy job ALWAYS moves `heavy_compute` -> `quarantined`.
-- ============================================================================

create or replace function public.worker_cancel_job(
  p_job_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_snap record;
  v_lease record;
  v_job record;
  v_safe_reason text;
  v_agent_id text;
  v_new_qid uuid;
  v_new_epoch bigint;
  v_resource_status text := null;
begin
  if p_job_id is null then
    raise exception 'INVALID_JOB_ID'
      using errcode = '22023';
  end if;

  v_safe_reason := left(coalesce(nullif(trim(p_reason), ''), 'CANCELLED_BY_OPERATOR'), 300);

  select id, episode_id, job_type
    into v_snap
  from public.worker_jobs
  where id = p_job_id;

  if not found then
    raise exception 'CONFLICT_JOB_NOT_CANCELLABLE'
      using errcode = 'P0409';
  end if;

  -- L1: Lock heavy resource lease if heavy job
  if v_snap.job_type in ('ai_text', 'render') then
    select *
      into v_lease
    from public.worker_resource_leases
    where resource_key = 'heavy_compute'
    for update;
  end if;

  -- L2: Lock episode row
  perform 1
  from public.episodes
  where id = v_snap.episode_id
  for no key update;

  -- L3: Lock worker job
  select *
    into v_job
  from public.worker_jobs
  where id = p_job_id
    and status in ('queued', 'running')
  for update;

  if not found then
    raise exception 'CONFLICT_JOB_NOT_CANCELLABLE'
      using errcode = 'P0409';
  end if;

  update public.worker_jobs
  set
    status = 'cancelled',
    locked_by = null,
    locked_at = null,
    heartbeat_at = null,
    last_error = v_safe_reason
  where id = v_job.id;

  v_agent_id := case v_job.job_type
    when 'audio' then 'marika'
    when 'render' then 'ekko'
    when 'ai_text' then lower(trim(coalesce(v_job.payload_json->>'agent_id', 'nolan')))
    else 'nolan'
  end;

  if v_job.job_type = 'audio' then
    update public.episodes
    set status = 'script_approved'
    where id = v_job.episode_id
      and status = 'producing_audio'
      and length(trim(coalesce(audio_url, ''))) = 0;
  end if;

  -- L4: Update agent state
  update public.agent_states
  set
    state = 'idle',
    bubble_text = 'Tugas worker dibatalkan.'
  where agent_id = v_agent_id
    and current_episode_id = v_job.episode_id
    and state in ('working', 'on_fire');

  -- If a RUNNING heavy job held the lease, move resource to QUARANTINED (OS process unverified)
  if v_job.job_type in ('ai_text', 'render')
     and v_job.status = 'running'
     and v_lease.status = 'leased'
     and v_lease.holder_job_id = v_job.id then
    v_new_qid := gen_random_uuid();
    v_new_epoch := v_lease.quarantine_epoch + 1;
    update public.worker_resource_leases
    set
      status = 'quarantined',
      holder_worker_id = null,
      holder_job_id = null,
      lease_expires_at = null,
      quarantine_id = v_new_qid,
      quarantine_epoch = v_new_epoch,
      quarantine_reason = 'HEAVY_JOB_CANCELLED_WHILE_RUNNING',
      quarantined_at = now()
    where resource_key = 'heavy_compute';

    insert into public.worker_quarantine_audit_logs (
      resource_key,
      quarantine_id,
      quarantine_epoch,
      action,
      actor,
      actor_ref,
      reason,
      fencing_token
    )
    values (
      'heavy_compute',
      v_new_qid,
      v_new_epoch,
      'entered',
      'ceo',
      'worker_cancel_job',
      'HEAVY_JOB_CANCELLED_WHILE_RUNNING',
      v_lease.fencing_token
    );
    v_resource_status := 'quarantined';
  elsif v_job.job_type in ('ai_text', 'render') then
    v_resource_status := v_lease.status;
  end if;

  return jsonb_build_object(
    'job_id', v_job.id,
    'episode_id', v_job.episode_id,
    'status', 'cancelled',
    'resource_status', v_resource_status
  );
end;
$$;

-- ============================================================================
-- 18. RPC: `public.worker_recover_stale_jobs`
--     Lock Order: L1 (`pg_advisory_xact_lock(4301002, 1)` -> `worker_resource_leases`)
--              -> Phase 1: ALL L2 `episodes` (`ORDER BY id ASC FOR NO KEY UPDATE`)
--              -> Phase 2: ALL L3 `worker_jobs` (`ORDER BY id ASC FOR UPDATE`)
--              -> Phase 3: ALL L4 `agent_states` (`ORDER BY agent_id ASC FOR UPDATE`)
--     Heavy stale jobs (`> 90s` or expired lease) ALWAYS quarantine `heavy_compute`.
-- ============================================================================

create or replace function public.worker_recover_stale_jobs(
  p_lease_timeout_seconds integer default 90
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_cutoff timestamptz;
  v_lease record;
  v_stale_job_ids uuid[];
  v_stale_episode_ids uuid[];
  v_stale_agent_ids text[];
  v_job record;
  v_agent_id text;
  v_requeued_count integer := 0;
  v_failed_count integer := 0;
  v_quarantined_triggered boolean := false;
  v_active_qid uuid;
  v_active_epoch bigint;
  v_recovered_ids jsonb := '[]'::jsonb;
begin
  if p_lease_timeout_seconds is null
     or p_lease_timeout_seconds < 30
     or p_lease_timeout_seconds > 86400 then
    raise exception 'INVALID_LEASE_TIMEOUT'
      using errcode = '22023';
  end if;

  v_cutoff := now() - make_interval(secs => p_lease_timeout_seconds);

  -- L1: Serialize concurrent sweepers and lock singleton heavy resource gate FIRST
  perform pg_catalog.pg_advisory_xact_lock(4301002, 1);

  select *
    into v_lease
  from public.worker_resource_leases
  where resource_key = 'heavy_compute'
  for update;

  -- Snapshot candidate stale jobs (zero row locks on L2/L3/L4)
  select
    coalesce(array_agg(w.id order by w.id asc), array[]::uuid[]),
    coalesce(array_agg(distinct w.episode_id order by w.episode_id asc), array[]::uuid[])
  into v_stale_job_ids, v_stale_episode_ids
  from public.worker_jobs w
  where w.status = 'running'
    and (
      coalesce(w.heartbeat_at, w.locked_at, w.updated_at) < v_cutoff
      or (
        w.job_type in ('ai_text', 'render')
        and v_lease.status = 'leased'
        and v_lease.holder_job_id = w.id
        and v_lease.lease_expires_at < now()
      )
      or (
        w.job_type in ('ai_text', 'render')
        and v_lease.status = 'quarantined'
      )
    );

  if coalesce(array_length(v_stale_job_ids, 1), 0) = 0 then
    -- Orphan expired lease safety: if lease itself is expired with no running job, quarantine it
    if v_lease.status = 'leased' and v_lease.lease_expires_at < now() then
      v_active_qid := gen_random_uuid();
      v_active_epoch := v_lease.quarantine_epoch + 1;
      update public.worker_resource_leases
      set
        status = 'quarantined',
        holder_worker_id = null,
        holder_job_id = null,
        lease_expires_at = null,
        quarantine_id = v_active_qid,
        quarantine_epoch = v_active_epoch,
        quarantine_reason = 'ORPHAN_EXPIRED_HEAVY_LEASE',
        quarantined_at = now()
      where resource_key = 'heavy_compute';

      insert into public.worker_quarantine_audit_logs (
        resource_key,
        quarantine_id,
        quarantine_epoch,
        action,
        actor,
        actor_ref,
        reason,
        fencing_token
      )
      values (
        'heavy_compute',
        v_active_qid,
        v_active_epoch,
        'entered',
        'sweeper',
        'worker_recover_stale_jobs',
        'ORPHAN_EXPIRED_HEAVY_LEASE',
        v_lease.fencing_token
      );
      v_quarantined_triggered := true;
    end if;

    return jsonb_build_object(
      'requeued_count', 0,
      'failed_count', 0,
      'quarantined_triggered', v_quarantined_triggered,
      'quarantine_id', v_active_qid,
      'quarantine_epoch', v_active_epoch,
      'recovered_job_ids', '[]'::jsonb
    );
  end if;

  -- Phase 1 (L2): Lock ALL candidate episodes in ascending ID order
  perform 1
  from public.episodes
  where id = any(v_stale_episode_ids)
  order by id asc
  for no key update;

  -- Phase 2 (L3): Lock ALL candidate worker_jobs in ascending ID order
  perform 1
  from public.worker_jobs
  where id = any(v_stale_job_ids)
  order by id asc
  for update;

  -- Collect deterministic owning agent_ids for Phase 3 (L4)
  select coalesce(
    array_agg(distinct ag.agent_id order by ag.agent_id asc),
    array[]::text[]
  )
  into v_stale_agent_ids
  from (
    select case w.job_type
      when 'audio' then 'marika'
      when 'render' then 'ekko'
      when 'ai_text' then lower(trim(coalesce(w.payload_json->>'agent_id', 'nolan')))
      else 'nolan'
    end as agent_id
    from public.worker_jobs w
    where w.id = any(v_stale_job_ids)
  ) ag;

  -- Phase 3 (L4): Lock ALL candidate agent_states in ascending agent_id order
  if coalesce(array_length(v_stale_agent_ids, 1), 0) > 0 then
    perform 1
    from public.agent_states
    where agent_id = any(v_stale_agent_ids)
    order by agent_id asc
    for update;
  end if;

  -- Process each locked job AFTER post-lock revalidation
  for v_job in
    select *
    from public.worker_jobs
    where id = any(v_stale_job_ids)
    order by id asc
  loop
    -- Post-lock revalidation: skip jobs that completed or renewed heartbeat before lock
    if v_job.status <> 'running' then
      continue;
    end if;

    if coalesce(v_job.heartbeat_at, v_job.locked_at, v_job.updated_at) >= v_cutoff
       and not (
         v_job.job_type in ('ai_text', 'render')
         and v_lease.status = 'leased'
         and v_lease.holder_job_id = v_job.id
         and v_lease.lease_expires_at < now()
       )
       and not (
         v_job.job_type in ('ai_text', 'render')
         and v_lease.status = 'quarantined'
       ) then
      continue;
    end if;

    v_agent_id := case v_job.job_type
      when 'audio' then 'marika'
      when 'render' then 'ekko'
      when 'ai_text' then lower(trim(coalesce(v_job.payload_json->>'agent_id', 'nolan')))
      else 'nolan'
    end;

    -- Heavy stale jobs NEVER assume OS process stopped: mark failed & QUARANTINE resource
    if v_job.job_type in ('ai_text', 'render') then
      update public.worker_jobs
      set
        status = 'failed',
        locked_by = null,
        locked_at = null,
        heartbeat_at = null,
        last_error = 'HEAVY_LEASE_EXPIRED_QUARANTINED'
      where id = v_job.id;

      update public.episodes
      set error_count = error_count + 1
      where id = v_job.episode_id;

      update public.agent_states
      set
        state = 'error',
        bubble_text = 'Lease worker habis; resource dikarantina (butuh review Bos).'
      where agent_id = v_agent_id
        and current_episode_id = v_job.episode_id
        and state in ('working', 'on_fire');

      -- Only generate a new quarantine_id / bump epoch if NOT already quarantined
      if v_lease.status <> 'quarantined' then
        v_active_qid := gen_random_uuid();
        v_active_epoch := v_lease.quarantine_epoch + 1;

        update public.worker_resource_leases
        set
          status = 'quarantined',
          holder_worker_id = null,
          holder_job_id = null,
          lease_expires_at = null,
          quarantine_id = v_active_qid,
          quarantine_epoch = v_active_epoch,
          quarantine_reason = 'HEAVY_LEASE_EXPIRED_SWEEPER',
          quarantined_at = now()
        where resource_key = 'heavy_compute'
        returning * into v_lease;

        insert into public.worker_quarantine_audit_logs (
          resource_key,
          quarantine_id,
          quarantine_epoch,
          action,
          actor,
          actor_ref,
          reason,
          fencing_token
        )
        values (
          'heavy_compute',
          v_active_qid,
          v_active_epoch,
          'entered',
          'sweeper',
          'worker_recover_stale_jobs',
          'HEAVY_LEASE_EXPIRED_SWEEPER',
          v_job.fencing_token
        );
        v_quarantined_triggered := true;
      else
        v_active_qid := v_lease.quarantine_id;
        v_active_epoch := v_lease.quarantine_epoch;
      end if;

      v_failed_count := v_failed_count + 1;
    else
      -- Light stale jobs (`audio`, `yt_dlp`) keep retry/fail semantics
      if v_job.attempts < v_job.max_attempts then
        update public.worker_jobs
        set
          status = 'queued',
          locked_by = null,
          locked_at = null,
          heartbeat_at = null,
          last_error = 'LEASE_EXPIRED_REQUEUED'
        where id = v_job.id;

        if v_job.job_type = 'audio' then
          update public.episodes
          set status = 'script_approved'
          where id = v_job.episode_id
            and status = 'producing_audio'
            and length(trim(coalesce(audio_url, ''))) = 0;
        end if;

        update public.agent_states
        set
          state = 'idle',
          bubble_text = 'Lease worker kedaluwarsa; tugas diantrekan ulang.'
        where agent_id = v_agent_id
          and current_episode_id = v_job.episode_id
          and state in ('working', 'on_fire');

        v_requeued_count := v_requeued_count + 1;
      else
        update public.worker_jobs
        set
          status = 'failed',
          locked_by = null,
          locked_at = null,
          heartbeat_at = null,
          last_error = 'LEASE_EXPIRED_MAX_ATTEMPTS'
        where id = v_job.id;

        update public.episodes
        set error_count = error_count + 1
        where id = v_job.episode_id;

        if v_job.job_type = 'audio' then
          update public.episodes
          set status = 'script_approved'
          where id = v_job.episode_id
            and status = 'producing_audio'
            and length(trim(coalesce(audio_url, ''))) = 0;
        end if;

        update public.agent_states
        set
          state = 'error',
          bubble_text = 'Tugas worker gagal setelah batas percobaan.'
        where agent_id = v_agent_id
          and current_episode_id = v_job.episode_id
          and state in ('working', 'on_fire');

        v_failed_count := v_failed_count + 1;
      end if;
    end if;

    v_recovered_ids := v_recovered_ids || jsonb_build_array(v_job.id);
  end loop;

  return jsonb_build_object(
    'requeued_count', v_requeued_count,
    'failed_count', v_failed_count,
    'quarantined_triggered', v_quarantined_triggered,
    'quarantine_id', v_active_qid,
    'quarantine_epoch', v_active_epoch,
    'recovered_job_ids', v_recovered_ids
  );
end;
$$;

-- ============================================================================
-- 19. RPC: `public.worker_report_quarantine` (NEW)
--     Lock Order: L1 (`worker_resource_leases FOR UPDATE`) ONLY
--     Enforces Final Quarantine Identity Lifecycle:
--       - Rejects any already-cleared ID (`P0409`).
--       - Accepts new ID when `free`/`leased` and increments `quarantine_epoch`.
--       - Idempotent when `quarantined` with same ID (epoch unchanged).
--       - Rejects replacing active ID when `quarantined` with different ID, logs
--         `attached_report`, and returns active server `quarantine_id` & `quarantine_epoch`.
-- ============================================================================

create or replace function public.worker_report_quarantine(
  p_worker_id text,
  p_quarantine_id uuid,
  p_reason text,
  p_fencing_token bigint default null
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_worker_id text;
  v_safe_reason text;
  v_lease record;
  v_new_epoch bigint;
begin
  v_worker_id := trim(coalesce(p_worker_id, ''));
  v_safe_reason := left(trim(coalesce(p_reason, '')), 500);

  if length(v_worker_id) = 0
     or length(v_worker_id) > 120
     or p_quarantine_id is null
     or length(v_safe_reason) = 0
     or (p_fencing_token is not null and p_fencing_token < 0) then
    raise exception 'INVALID_QUARANTINE_REPORT_ARGS'
      using errcode = '22023';
  end if;

  -- L1: Lock singleton heavy resource gate ONLY
  select *
    into v_lease
  from public.worker_resource_leases
  where resource_key = 'heavy_compute'
  for update;

  if not found then
    raise exception 'RESOURCE_LEASE_NOT_INITIALIZED'
      using errcode = 'P0001';
  end if;

  -- Reject any ID that has already been cleared (prevents old-ID replay)
  if v_lease.last_cleared_quarantine_id = p_quarantine_id
     or exists (
       select 1
       from public.worker_quarantine_audit_logs a
       where a.quarantine_id = p_quarantine_id
         and a.action = 'cleared'
     ) then
    raise exception 'CONFLICT_ALREADY_CLEARED_QUARANTINE_ID'
      using errcode = 'P0409';
  end if;

  -- Case 1: Already quarantined
  if v_lease.status = 'quarantined' then
    -- 1A. Same ID => Idempotent, epoch unchanged
    if v_lease.quarantine_id = p_quarantine_id then
      return jsonb_build_object(
        'accepted', true,
        'already_quarantined', true,
        'code', 'QUARANTINE_IDEMPOTENT',
        'active_quarantine_id', v_lease.quarantine_id,
        'active_quarantine_epoch', v_lease.quarantine_epoch,
        'resource_status', v_lease.status
      );
    end if;

    -- 1B. Different ID => DO NOT replace active ID; attach report & return server identity
    insert into public.worker_quarantine_audit_logs (
      resource_key,
      quarantine_id,
      quarantine_epoch,
      reported_local_id,
      action,
      actor,
      actor_ref,
      reason,
      previous_quarantine_reason,
      fencing_token
    )
    values (
      'heavy_compute',
      v_lease.quarantine_id,
      v_lease.quarantine_epoch,
      p_quarantine_id,
      'attached_report',
      'worker',
      v_worker_id,
      v_safe_reason,
      v_lease.quarantine_reason,
      p_fencing_token
    );

    return jsonb_build_object(
      'accepted', false,
      'already_quarantined', true,
      'code', 'QUARANTINE_ALREADY_ACTIVE',
      'active_quarantine_id', v_lease.quarantine_id,
      'active_quarantine_epoch', v_lease.quarantine_epoch,
      'resource_status', v_lease.status
    );
  end if;

  -- Case 2: `free` or `leased` => accept new quarantine_id and increment epoch
  v_new_epoch := v_lease.quarantine_epoch + 1;

  update public.worker_resource_leases
  set
    status = 'quarantined',
    holder_worker_id = null,
    holder_job_id = null,
    lease_expires_at = null,
    quarantine_id = p_quarantine_id,
    quarantine_epoch = v_new_epoch,
    quarantine_reason = v_safe_reason,
    quarantined_at = now()
  where resource_key = 'heavy_compute';

  insert into public.worker_quarantine_audit_logs (
    resource_key,
    quarantine_id,
    quarantine_epoch,
    reported_local_id,
    action,
    actor,
    actor_ref,
    reason,
    fencing_token
  )
  values (
    'heavy_compute',
    p_quarantine_id,
    v_new_epoch,
    p_quarantine_id,
    'entered',
    'worker',
    v_worker_id,
    v_safe_reason,
    coalesce(p_fencing_token, v_lease.fencing_token)
  );

  return jsonb_build_object(
    'accepted', true,
    'already_quarantined', false,
    'code', 'QUARANTINE_ENTERED',
    'active_quarantine_id', p_quarantine_id,
    'active_quarantine_epoch', v_new_epoch,
    'resource_status', 'quarantined'
  );
end;
$$;

-- ============================================================================
-- 20. RPC: `public.studio_clear_quarantine` (NEW — 100% Manual CEO Clear ONLY)
--     Lock Order: L1 (`worker_resource_leases FOR UPDATE`) ONLY
--     Must match exact `(quarantine_id, quarantine_epoch)` and `p_confirmed_processes_stopped = TRUE`.
-- ============================================================================

create or replace function public.studio_clear_quarantine(
  p_expected_quarantine_id uuid,
  p_expected_epoch bigint,
  p_reason text,
  p_confirmed_processes_stopped boolean,
  p_ceo_session_ref text
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_safe_reason text;
  v_session_ref text;
  v_lease record;
  v_cleared_at timestamptz;
begin
  v_safe_reason := left(trim(coalesce(p_reason, '')), 500);
  v_session_ref := left(trim(coalesce(p_ceo_session_ref, '')), 200);

  if p_expected_quarantine_id is null
     or p_expected_epoch is null
     or p_expected_epoch <= 0
     or length(v_safe_reason) = 0
     or length(v_session_ref) = 0 then
    raise exception 'INVALID_CLEAR_QUARANTINE_ARGS'
      using errcode = '22023';
  end if;

  if p_confirmed_processes_stopped is not true then
    raise exception 'CONFLICT_PROCESS_STOP_CONFIRMATION_REQUIRED'
      using errcode = 'P0409';
  end if;

  -- L1: Lock singleton heavy resource gate ONLY
  select *
    into v_lease
  from public.worker_resource_leases
  where resource_key = 'heavy_compute'
  for update;

  if not found then
    raise exception 'RESOURCE_LEASE_NOT_INITIALIZED'
      using errcode = 'P0001';
  end if;

  if v_lease.status <> 'quarantined'
     or v_lease.quarantine_id is distinct from p_expected_quarantine_id
     or v_lease.quarantine_epoch is distinct from p_expected_epoch then
    raise exception 'CONFLICT_QUARANTINE_MISMATCH'
      using errcode = 'P0409';
  end if;

  if exists (
    select 1
    from public.worker_jobs
    where job_type in ('ai_text', 'render')
      and status = 'running'
  ) then
    raise exception 'CONFLICT_RUNNING_HEAVY_JOB_EXISTS'
      using errcode = 'P0409';
  end if;

  v_cleared_at := now();

  update public.worker_resource_leases
  set
    status = 'free',
    holder_worker_id = null,
    holder_job_id = null,
    lease_expires_at = null,
    last_cleared_quarantine_id = v_lease.quarantine_id,
    last_cleared_epoch = v_lease.quarantine_epoch,
    last_cleared_at = v_cleared_at,
    quarantine_id = null,
    quarantine_reason = null,
    quarantined_at = null
  where resource_key = 'heavy_compute';

  insert into public.worker_quarantine_audit_logs (
    resource_key,
    quarantine_id,
    quarantine_epoch,
    action,
    actor,
    actor_ref,
    reason,
    previous_quarantine_reason,
    fencing_token
  )
  values (
    'heavy_compute',
    v_lease.quarantine_id,
    v_lease.quarantine_epoch,
    'cleared',
    'ceo',
    v_session_ref,
    v_safe_reason,
    v_lease.quarantine_reason,
    v_lease.fencing_token
  );

  return jsonb_build_object(
    'resource_key', 'heavy_compute',
    'resource_status', 'free',
    'cleared_quarantine_id', v_lease.quarantine_id,
    'cleared_epoch', v_lease.quarantine_epoch,
    'cleared_at', v_cleared_at
  );
end;
$$;

-- ============================================================================
-- 21. RPC: `public.worker_get_job_finalization_status` (NEW — Read-Only Anti-Enumeration)
--     STABLE, zero row locks, zero side effects, returns only 3 minimal statuses.
-- ============================================================================

create or replace function public.worker_get_job_finalization_status(
  p_job_id uuid,
  p_worker_id text,
  p_fencing_token bigint
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_worker_id text;
  v_job record;
  v_resource_status text;
begin
  v_worker_id := trim(coalesce(p_worker_id, ''));
  if p_job_id is null
     or length(v_worker_id) = 0
     or p_fencing_token is null
     or p_fencing_token <= 0 then
    raise exception 'INVALID_STATUS_LOOKUP_ARGS'
      using errcode = '22023';
  end if;

  select
    w.status,
    w.locked_by,
    w.fencing_token,
    w.finalized_fencing_token,
    w.finalized_by_worker_id,
    w.last_requeued_fencing_token,
    w.last_requeued_by_worker_id
  into v_job
  from public.worker_jobs w
  where w.id = p_job_id;

  if not found then
    return jsonb_build_object(
      'status', 'not_found_or_mismatch',
      'finalized_outcome', null,
      'resource_status', null
    );
  end if;

  select r.status
    into v_resource_status
  from public.worker_resource_leases r
  where r.resource_key = 'heavy_compute';

  -- Finalized match: same worker + same finalized fencing token
  if v_job.status in ('completed', 'failed')
     and v_job.finalized_fencing_token = p_fencing_token
     and v_job.finalized_by_worker_id = v_worker_id then
    return jsonb_build_object(
      'status', 'finalized_match',
      'finalized_outcome', v_job.status,
      'resource_status', v_resource_status
    );
  end if;

  -- Requeued match: same worker + same requeue fencing token while still queued
  if v_job.status = 'queued'
     and v_job.last_requeued_fencing_token = p_fencing_token
     and v_job.last_requeued_by_worker_id = v_worker_id then
    return jsonb_build_object(
      'status', 'finalized_match',
      'finalized_outcome', 'queued',
      'resource_status', v_resource_status
    );
  end if;

  -- Still in progress: same worker + same active fencing token
  if v_job.status = 'running'
     and v_job.fencing_token = p_fencing_token
     and v_job.locked_by = v_worker_id then
    return jsonb_build_object(
      'status', 'in_progress',
      'finalized_outcome', null,
      'resource_status', v_resource_status
    );
  end if;

  -- Anti-enumeration: unify token mismatch, wrong worker, and non-matching states
  return jsonb_build_object(
    'status', 'not_found_or_mismatch',
    'finalized_outcome', null,
    'resource_status', null
  );
end;
$$;

-- ============================================================================
-- 22. Studio RPC Lock-Order & Resource-Gate Updates
--     - `studio_approve_episode`: L2 (`FOR NO KEY UPDATE OF e`) -> L4
--     - `studio_request_revision`: L2 (`FOR NO KEY UPDATE OF e`) -> L4
--     - `studio_reset_agents_idle`: L0 -> L4, also blocks if heavy resource leased/quarantined
-- ============================================================================

create or replace function public.studio_approve_episode(p_episode_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_ep record;
  v_ep_label text;
  v_next_status text;
  v_checkpoint text;
  v_boss_state text;
  v_boss_bubble text;
  v_updated record;
  v_boss_updated integer;
begin
  if p_episode_id is null then
    raise exception 'INVALID_EPISODE_ID'
      using errcode = '22023';
  end if;

  -- L2: Lock target episode with `FOR NO KEY UPDATE`
  select e.id, e.episode_number, e.status, c.slug as channel_slug, c.name as channel_name
    into v_ep
  from public.episodes e
  join public.channels c on c.id = e.channel_id
  where e.id = p_episode_id
  for no key update of e;

  if not found then
    raise exception 'EPISODE_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  v_ep_label := case
    when v_ep.channel_slug = 'lunavault'
      then 'BERKAS #' || lpad(v_ep.episode_number::text, 3, '0')
    else 'EP #' || lpad(v_ep.episode_number::text, 2, '0')
  end;

  if v_ep.status = 'waiting_script_approval' then
    v_next_status := 'script_approved';
    v_checkpoint := 'script';
    v_boss_state := 'idle';
    v_boss_bubble := 'Naskah ' || v_ep_label || ' disetujui. Menunggu produksi.';
  elsif v_ep.status = 'waiting_final_approval' then
    v_next_status := 'approved';
    v_checkpoint := 'final';
    v_boss_state := 'done';
    v_boss_bubble := v_ep_label || ' disetujui final CEO.';
  else
    raise exception 'CONFLICT_INVALID_APPROVAL_STATUS'
      using errcode = 'P0409';
  end if;

  update public.episodes
  set status = v_next_status
  where id = v_ep.id
    and status = v_ep.status
  returning id, status
    into v_updated;

  if not found then
    raise exception 'CONFLICT_STALE_EPISODE_STATUS'
      using errcode = 'P0409';
  end if;

  -- L4: Update Boss state
  update public.agent_states
  set
    state = v_boss_state,
    bubble_text = v_boss_bubble,
    current_episode_id = v_ep.id
  where agent_id = 'boss';

  get diagnostics v_boss_updated = row_count;
  if v_boss_updated <> 1 then
    raise exception 'BOSS_STATE_NOT_FOUND'
      using errcode = 'P0001';
  end if;

  return jsonb_build_object(
    'episode_id', v_updated.id,
    'episode_number', v_ep.episode_number,
    'episode_code', v_ep_label,
    'channel_slug', v_ep.channel_slug,
    'channel_name', v_ep.channel_name,
    'previous_status', v_ep.status,
    'status', v_updated.status,
    'checkpoint', v_checkpoint
  );
end;
$$;

create or replace function public.studio_request_revision(p_episode_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_ep record;
  v_ep_label text;
  v_next_status text;
  v_checkpoint text;
  v_boss_bubble text;
  v_updated record;
  v_boss_updated integer;
begin
  if p_episode_id is null then
    raise exception 'INVALID_EPISODE_ID'
      using errcode = '22023';
  end if;

  -- L2: Lock target episode with `FOR NO KEY UPDATE`
  select e.id, e.episode_number, e.status, c.slug as channel_slug, c.name as channel_name
    into v_ep
  from public.episodes e
  join public.channels c on c.id = e.channel_id
  where e.id = p_episode_id
  for no key update of e;

  if not found then
    raise exception 'EPISODE_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  v_ep_label := case
    when v_ep.channel_slug = 'lunavault'
      then 'BERKAS #' || lpad(v_ep.episode_number::text, 3, '0')
    else 'EP #' || lpad(v_ep.episode_number::text, 2, '0')
  end;

  if v_ep.status = 'waiting_script_approval' then
    v_next_status := 'draft';
    v_checkpoint := 'script';
    v_boss_bubble := 'Revisi naskah ' || v_ep_label || ' dicatat.';
  elsif v_ep.status = 'waiting_final_approval' then
    v_next_status := 'revision_requested';
    v_checkpoint := 'final';
    v_boss_bubble := 'Revisi final ' || v_ep_label || ' dicatat.';
  else
    raise exception 'CONFLICT_INVALID_REVISION_STATUS'
      using errcode = 'P0409';
  end if;

  update public.episodes
  set
    status = v_next_status,
    revision_count = revision_count + 1
  where id = v_ep.id
    and status = v_ep.status
  returning id, status, revision_count
    into v_updated;

  if not found then
    raise exception 'CONFLICT_STALE_EPISODE_STATUS'
      using errcode = 'P0409';
  end if;

  -- L4: Update Boss state
  update public.agent_states
  set
    state = 'idle',
    bubble_text = v_boss_bubble,
    current_episode_id = v_ep.id
  where agent_id = 'boss';

  get diagnostics v_boss_updated = row_count;
  if v_boss_updated <> 1 then
    raise exception 'BOSS_STATE_NOT_FOUND'
      using errcode = 'P0001';
  end if;

  return jsonb_build_object(
    'episode_id', v_updated.id,
    'episode_number', v_ep.episode_number,
    'episode_code', v_ep_label,
    'channel_slug', v_ep.channel_slug,
    'channel_name', v_ep.channel_name,
    'previous_status', v_ep.status,
    'status', v_updated.status,
    'checkpoint', v_checkpoint,
    'revision_count', v_updated.revision_count
  );
end;
$$;

create or replace function public.studio_reset_agents_idle()
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_active_boss_episode_id uuid;
  v_active_boss_episode_status text;
  v_updated_count integer;
begin
  -- L0: Acquire reset advisory lock FIRST
  perform public.studio_acquire_worker_reset_lock();

  -- L4: Lock all agent_states rows in deterministic ascending order
  perform 1
  from public.agent_states
  order by agent_id asc
  for update;

  -- Snapshot check: block reset if heavy resource is leased or quarantined
  if exists (
    select 1
    from public.worker_resource_leases
    where resource_key = 'heavy_compute'
      and status in ('leased', 'quarantined')
  ) then
    raise exception 'CONFLICT_ACTIVE_HEAVY_RESOURCE'
      using errcode = 'P0409';
  end if;

  -- Snapshot check: block reset if real worker jobs are queued or running
  if exists (
    select 1
    from public.worker_jobs
    where status in ('queued', 'running')
  ) then
    raise exception 'CONFLICT_ACTIVE_WORKER_JOBS'
      using errcode = 'P0409';
  end if;

  if exists (
    select 1
    from public.agent_states
    where state in ('working', 'on_fire')
  ) then
    raise exception 'CONFLICT_ACTIVE_AGENTS'
      using errcode = 'P0409';
  end if;

  select e.id, e.status
    into v_active_boss_episode_id, v_active_boss_episode_status
  from public.agent_states a
  join public.episodes e on e.id = a.current_episode_id
  where a.agent_id = 'boss'
    and e.status not in ('approved', 'published', 'error')
  limit 1;

  update public.agent_states as a
  set
    state = case
      when a.agent_id = 'boss'
        and v_active_boss_episode_status in ('waiting_script_approval', 'waiting_final_approval')
        then 'waiting_approval'
      else 'idle'
    end,
    bubble_text = case a.agent_id
      when 'boss' then
        case
          when v_active_boss_episode_id is not null then a.bubble_text
          else 'Siap memberi misi.'
        end
      when 'nolan' then 'Standby riset ide.'
      when 'tifa' then 'Standby penulisan naskah.'
      when 'rohan' then 'Standby storyboard visual.'
      when 'marika' then 'Standby audio & SFX.'
      when 'ekko' then 'Standby render video.'
      when 'evelyn' then 'Standby publikasi sosmed.'
      else a.bubble_text
    end,
    current_episode_id = case
      when a.agent_id = 'boss' and v_active_boss_episode_id is not null
        then v_active_boss_episode_id
      when a.current_episode_id is not null and exists (
        select 1
        from public.episodes e
        where e.id = a.current_episode_id
          and e.status not in ('approved', 'published', 'error')
      ) then a.current_episode_id
      else null
    end
  where a.agent_id in ('boss', 'nolan', 'tifa', 'rohan', 'marika', 'ekko', 'evelyn');

  get diagnostics v_updated_count = row_count;
  if v_updated_count <> 7 then
    raise exception 'AGENT_STATES_INCOMPLETE'
      using errcode = 'P0001';
  end if;

  return jsonb_build_object(
    'updated_count', v_updated_count,
    'preserved_boss_episode_id', v_active_boss_episode_id
  );
end;
$$;

-- ============================================================================
-- 23. Strict Least-Privilege Execution Grants (`service_role` ONLY)
-- ============================================================================

revoke all on function public.worker_enqueue_job(uuid, text, jsonb, text, integer) from public, anon, authenticated;
revoke all on function public.worker_claim_light_job(text, text[]) from public, anon, authenticated;
revoke all on function public.worker_claim_next_job(text, text[]) from public, anon, authenticated;
revoke all on function public.worker_claim_heavy_job(text, text[], integer) from public, anon, authenticated;
revoke all on function public.worker_heartbeat_job(uuid, text, text) from public, anon, authenticated;
revoke all on function public.worker_heartbeat_heavy_job(uuid, text, bigint, integer, text) from public, anon, authenticated;
revoke all on function public.worker_complete_job(uuid, text, jsonb, text) from public, anon, authenticated;
revoke all on function public.worker_complete_render_job(uuid, text, bigint, text, boolean, jsonb, text) from public, anon, authenticated;
revoke all on function public.worker_complete_ai_text_job(uuid, text, bigint, jsonb, boolean, text, text) from public, anon, authenticated;
revoke all on function public.worker_fail_job(uuid, text, text, boolean, text) from public, anon, authenticated;
revoke all on function public.worker_fail_heavy_job(uuid, text, bigint, text, text, boolean, boolean, text) from public, anon, authenticated;
revoke all on function public.worker_cancel_job(uuid, text) from public, anon, authenticated;
revoke all on function public.worker_recover_stale_jobs(integer) from public, anon, authenticated;
revoke all on function public.worker_report_quarantine(text, uuid, text, bigint) from public, anon, authenticated;
revoke all on function public.studio_clear_quarantine(uuid, bigint, text, boolean, text) from public, anon, authenticated;
revoke all on function public.worker_get_job_finalization_status(uuid, text, bigint) from public, anon, authenticated;
revoke all on function public.studio_approve_episode(uuid) from public, anon, authenticated;
revoke all on function public.studio_request_revision(uuid) from public, anon, authenticated;
revoke all on function public.studio_reset_agents_idle() from public, anon, authenticated;

grant execute on function public.worker_enqueue_job(uuid, text, jsonb, text, integer) to service_role;
grant execute on function public.worker_claim_light_job(text, text[]) to service_role;
grant execute on function public.worker_claim_next_job(text, text[]) to service_role;
grant execute on function public.worker_claim_heavy_job(text, text[], integer) to service_role;
grant execute on function public.worker_heartbeat_job(uuid, text, text) to service_role;
grant execute on function public.worker_heartbeat_heavy_job(uuid, text, bigint, integer, text) to service_role;
grant execute on function public.worker_complete_job(uuid, text, jsonb, text) to service_role;
grant execute on function public.worker_complete_render_job(uuid, text, bigint, text, boolean, jsonb, text) to service_role;
grant execute on function public.worker_complete_ai_text_job(uuid, text, bigint, jsonb, boolean, text, text) to service_role;
grant execute on function public.worker_fail_job(uuid, text, text, boolean, text) to service_role;
grant execute on function public.worker_fail_heavy_job(uuid, text, bigint, text, text, boolean, boolean, text) to service_role;
grant execute on function public.worker_cancel_job(uuid, text) to service_role;
grant execute on function public.worker_recover_stale_jobs(integer) to service_role;
grant execute on function public.worker_report_quarantine(text, uuid, text, bigint) to service_role;
grant execute on function public.studio_clear_quarantine(uuid, bigint, text, boolean, text) to service_role;
grant execute on function public.worker_get_job_finalization_status(uuid, text, bigint) to service_role;
grant execute on function public.studio_approve_episode(uuid) to service_role;
grant execute on function public.studio_request_revision(uuid) to service_role;
grant execute on function public.studio_reset_agents_idle() to service_role;
