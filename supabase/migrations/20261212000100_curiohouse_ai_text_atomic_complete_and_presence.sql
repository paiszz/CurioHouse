-- CurioHouse — Milestone 3.5C Step 3A Migration 007:
-- Atomic AI Text Domain Persistence & Worker Presence
--
-- IMPORTANT:
-- - Strictly additive and forward-only: does NOT modify Migrations 001–006.
-- - Zero destructive DDL (no DROP TABLE, DROP COLUMN, DROP FUNCTION, TRUNCATE, DELETE).
-- - Adds `public.worker_presence` (RLS enabled, `service_role` SELECT/INSERT/UPDATE only)
--   with server-computed 90-second offline threshold RPCs (`worker_report_presence` and
--   `worker_get_presence_status`). Presence NEVER mutates jobs, leases, episodes, or agents.
-- - Adds `public.worker_complete_ai_text_job_atomic(...)` executing domain persistence
--   (`ideas_ledger` / `episodes`), `worker_jobs` completion, `agent_states` (`row_count = 1`),
--   and `worker_resource_leases` release in ONE atomic PostgreSQL transaction.
-- - Preserves global lock order `L1 -> L2 -> L3 -> L4` compatible with Migration 006:
--     Snapshot (`worker_jobs`, unlocked)
--     -> L1: `public.worker_resource_leases` (`FOR UPDATE`)
--     -> L2: `public.episodes` (`FOR NO KEY UPDATE`)
--     -> L3: `public.worker_jobs` (`FOR UPDATE`)
--     -> L4: `public.agent_states` (`UPDATE` single row, verified `row_count = 1`)
-- - All functions use `SECURITY INVOKER`, fixed `search_path = pg_catalog, public`,
--   `REVOKE ALL FROM PUBLIC, anon, authenticated`, and `GRANT EXECUTE TO service_role`.

-- ============================================================================
-- 1. New Table: `public.worker_presence`
-- ============================================================================

create table if not exists public.worker_presence (
  worker_id text primary key
    check (
      length(trim(worker_id)) between 1 and 120
      and worker_id !~ E'[\\r\\n\\x00]'
    ),
  reported_status text not null default 'online'
    check (reported_status in ('online', 'offline', 'busy')),
  quarantined boolean not null default false,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists worker_presence_last_seen_idx
  on public.worker_presence (last_seen_at desc);

drop trigger if exists trg_worker_presence_updated_at on public.worker_presence;
create trigger trg_worker_presence_updated_at
  before update on public.worker_presence
  for each row execute function public.set_updated_at();

alter table public.worker_presence enable row level security;

revoke all on table public.worker_presence
  from public, anon, authenticated;

-- No DELETE grant needed: presence records are upserted and audited by timestamp.
grant select, insert, update on table public.worker_presence
  to service_role;

drop policy if exists "service_role_access_worker_presence"
  on public.worker_presence;
create policy "service_role_access_worker_presence"
  on public.worker_presence
  for all
  to service_role
  using (true)
  with check (true);

-- ============================================================================
-- 2. RPC: `public.worker_report_presence`
--    Records server-timestamped worker presence heartbeat without touching
--    `worker_jobs`, `worker_resource_leases`, `episodes`, or `agent_states`.
-- ============================================================================

create or replace function public.worker_report_presence(
  p_worker_id text,
  p_status text default 'online',
  p_quarantined boolean default false
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_worker_id text;
  v_status text;
  v_quarantined boolean;
  v_now timestamptz;
  v_row record;
  v_is_online boolean;
  v_effective_status text;
begin
  if p_worker_id is null or p_worker_id ~ E'[\\r\\n\\x00]' then
    raise exception 'INVALID_WORKER_ID'
      using errcode = '22023';
  end if;

  v_worker_id := trim(p_worker_id);
  if length(v_worker_id) = 0 or length(v_worker_id) > 120 then
    raise exception 'INVALID_WORKER_ID'
      using errcode = '22023';
  end if;

  v_status := lower(trim(coalesce(p_status, 'online')));
  if v_status not in ('online', 'offline', 'busy') then
    raise exception 'INVALID_PRESENCE_STATUS'
      using errcode = '22023';
  end if;

  if p_quarantined is null then
    raise exception 'INVALID_PRESENCE_QUARANTINED'
      using errcode = '22023';
  end if;
  v_quarantined := p_quarantined;

  v_now := now();

  insert into public.worker_presence (
    worker_id,
    reported_status,
    quarantined,
    last_seen_at
  )
  values (
    v_worker_id,
    v_status,
    v_quarantined,
    v_now
  )
  on conflict (worker_id) do update
    set
      reported_status = excluded.reported_status,
      quarantined = excluded.quarantined,
      last_seen_at = v_now
  returning *
    into v_row;

  -- Server-derived status: offline when worker explicitly reports offline;
  -- subsequent reads also enforce the 90-second freshness threshold.
  v_is_online := (v_row.reported_status <> 'offline');
  v_effective_status := case
    when v_row.reported_status = 'offline' then 'offline'
    else v_row.reported_status
  end;

  return jsonb_build_object(
    'worker_id', v_row.worker_id,
    'reported_status', v_row.reported_status,
    'effective_status', v_effective_status,
    'is_online', v_is_online,
    'quarantined', v_row.quarantined,
    'last_seen_at', v_row.last_seen_at,
    'offline_threshold_seconds', 90
  );
end;
$$;

-- ============================================================================
-- 3. RPC: `public.worker_get_presence_status` (STABLE, Read-Only)
--    Server-authoritative presence evaluation using the 90-second threshold.
--    A worker CANNOT remain online solely via stored `reported_status = 'online'`
--    once `(now() - last_seen_at) > interval '90 seconds'`.
-- ============================================================================

create or replace function public.worker_get_presence_status(
  p_worker_id text default null,
  p_offline_threshold_seconds integer default 90
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_threshold integer;
  v_worker_id text;
  v_row record;
  v_is_online boolean;
  v_effective_status text;
  v_workers jsonb;
begin
  if p_offline_threshold_seconds is null
     or p_offline_threshold_seconds < 30
     or p_offline_threshold_seconds > 3600 then
    raise exception 'INVALID_OFFLINE_THRESHOLD'
      using errcode = '22023';
  end if;
  v_threshold := p_offline_threshold_seconds;

  if p_worker_id is not null then
    if p_worker_id ~ E'[\\r\\n\\x00]' then
      raise exception 'INVALID_WORKER_ID'
        using errcode = '22023';
    end if;
    v_worker_id := trim(p_worker_id);
    if length(v_worker_id) = 0 or length(v_worker_id) > 120 then
      raise exception 'INVALID_WORKER_ID'
        using errcode = '22023';
    end if;

    select *
      into v_row
    from public.worker_presence wp
    where wp.worker_id = v_worker_id;

    if not found then
      return jsonb_build_object(
        'found', false,
        'worker_id', v_worker_id,
        'reported_status', null,
        'effective_status', 'offline',
        'is_online', false,
        'quarantined', false,
        'last_seen_at', null,
        'offline_threshold_seconds', v_threshold
      );
    end if;

    v_is_online := (
      v_row.reported_status <> 'offline'
      and (now() - v_row.last_seen_at) <= make_interval(secs => v_threshold)
    );
    v_effective_status := case
      when not v_is_online then 'offline'
      else v_row.reported_status
    end;

    return jsonb_build_object(
      'found', true,
      'worker_id', v_row.worker_id,
      'reported_status', v_row.reported_status,
      'effective_status', v_effective_status,
      'is_online', v_is_online,
      'quarantined', v_row.quarantined,
      'last_seen_at', v_row.last_seen_at,
      'offline_threshold_seconds', v_threshold
    );
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'worker_id', wp.worker_id,
        'reported_status', wp.reported_status,
        'effective_status', case
          when wp.reported_status = 'offline'
               or (now() - wp.last_seen_at) > make_interval(secs => v_threshold)
            then 'offline'
          else wp.reported_status
        end,
        'is_online', (
          wp.reported_status <> 'offline'
          and (now() - wp.last_seen_at) <= make_interval(secs => v_threshold)
        ),
        'quarantined', wp.quarantined,
        'last_seen_at', wp.last_seen_at
      )
      order by wp.last_seen_at desc
    ),
    '[]'::jsonb
  )
    into v_workers
  from public.worker_presence wp;

  return jsonb_build_object(
    'offline_threshold_seconds', v_threshold,
    'workers', v_workers
  );
end;
$$;

-- ============================================================================
-- 4. RPC: `public.worker_complete_ai_text_job_atomic`
--    Atomic single-transaction finalization for `ai_text` jobs:
--      - Validates worker, fencing token, active non-expired lease, and
--        `p_process_confirmed_stopped = true`.
--      - Preserves idempotent replay (never re-writes domain tables on replay)
--        and cross-outcome conflict rejection (`CONFLICT_ALREADY_FINALIZED`).
--      - Persists validated domain payload into `ideas_ledger` / `episodes`
--        atomically with `worker_jobs` completion, `agent_states` (`row_count = 1`),
--        and `worker_resource_leases` release (`status = 'free'`).
--    Lock Order (identical to Migration 006):
--      Snapshot (`worker_jobs`, unlocked)
--      -> L1 (`worker_resource_leases FOR UPDATE`)
--      -> L2 (`episodes FOR NO KEY UPDATE`)
--      -> L3 (`worker_jobs FOR UPDATE`)
--      -> L4 (`agent_states` single-row UPDATE)
-- ============================================================================

create or replace function public.worker_complete_ai_text_job_atomic(
  p_job_id uuid,
  p_worker_id text,
  p_fencing_token bigint,
  p_result_json jsonb,
  p_domain_payload_json jsonb,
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
  v_job_updated record;
begin
  -- 1. Strict argument validation BEFORE acquiring any lock
  v_worker_id := trim(coalesce(p_worker_id, ''));
  if p_job_id is null
     or length(v_worker_id) = 0
     or length(v_worker_id) > 120
     or p_fencing_token is null
     or p_fencing_token <= 0
     or p_process_confirmed_stopped is null then
    raise exception 'INVALID_COMPLETE_ARGS'
      using errcode = '22023';
  end if;

  -- Strictly reject finalization when OS process is not confirmed stopped
  if p_process_confirmed_stopped is not true then
    raise exception 'CONFLICT_PROCESS_STOP_CONFIRMATION_REQUIRED'
      using errcode = 'P0409';
  end if;

  if p_result_json is null or jsonb_typeof(p_result_json) <> 'object' then
    raise exception 'INVALID_RESULT_JSON'
      using errcode = '22023';
  end if;

  if p_domain_payload_json is null or jsonb_typeof(p_domain_payload_json) <> 'object' then
    raise exception 'INVALID_DOMAIN_PAYLOAD'
      using errcode = '22023';
  end if;

  v_provider := lower(trim(coalesce(p_provider_used, 'antigravity_cli')));
  if v_provider not in ('antigravity_cli', 'gemini', 'groq', 'openrouter') then
    raise exception 'INVALID_PROVIDER'
      using errcode = '22023';
  end if;

  v_safe_log := left(trim(coalesce(p_log_line, '')), 500);

  -- 2. Unlocked snapshot lookup of `worker_jobs` (never lock L3 before L1)
  select id, episode_id, job_type
    into v_snap
  from public.worker_jobs
  where id = p_job_id;

  if not found or v_snap.job_type <> 'ai_text' then
    raise exception 'CONFLICT_STALE_FENCING_TOKEN'
      using errcode = 'P0409';
  end if;

  -- 3. L1: Lock singleton heavy resource gate FIRST
  select *
    into v_lease
  from public.worker_resource_leases
  where resource_key = 'heavy_compute'
  for update;

  if not found then
    raise exception 'RESOURCE_LEASE_NOT_INITIALIZED'
      using errcode = 'P0001';
  end if;

  -- 4. L2: Lock target episode row (`FOR NO KEY UPDATE` matches Migration 006)
  select e.id, e.channel_id, e.status, e.video_url
    into v_ep
  from public.episodes e
  where e.id = v_snap.episode_id
  for no key update of e;

  if not found then
    raise exception 'EPISODE_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  -- 5. L3: Lock `worker_jobs` row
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

  v_agent_id := lower(trim(coalesce(v_job.payload_json->>'agent_id', '')));

  -- 6. Idempotent replay & cross-outcome conflict matrix BEFORE any domain write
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
        'agent_id', v_agent_id,
        'status', v_job.status,
        'episode_status', v_ep.status,
        'ideas_inserted', 0,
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

  -- 7. Active running + active non-expired lease + exact fencing token validation
  if v_job.status <> 'running'
     or v_job.locked_by is distinct from v_worker_id
     or v_job.fencing_token is distinct from p_fencing_token
     or v_lease.status <> 'leased'
     or v_lease.lease_expires_at is null
     or v_lease.lease_expires_at < now()
     or v_lease.holder_worker_id is distinct from v_worker_id
     or v_lease.holder_job_id is distinct from v_job.id
     or v_lease.fencing_token is distinct from p_fencing_token then
    raise exception 'CONFLICT_STALE_FENCING_TOKEN'
      using errcode = 'P0409';
  end if;

  if v_agent_id not in ('nolan', 'tifa', 'rohan', 'evelyn') then
    raise exception 'INVALID_AI_TEXT_AGENT'
      using errcode = 'P0001';
  end if;

  -- Prevent cross-agent domain payload mismatch
  if p_domain_payload_json ? 'agent_id' then
    v_payload_agent := lower(trim(coalesce(p_domain_payload_json->>'agent_id', '')));
    if v_payload_agent <> v_agent_id then
      raise exception 'INVALID_DOMAIN_PAYLOAD'
        using errcode = '22023';
    end if;
  end if;

  v_target_ep_status := v_ep.status;

  -- 8. Atomic Domain Persistence (all inside this single PostgreSQL transaction)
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

    -- Optional atomic idea status transition (`selected`) within the same transaction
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

    -- Checkpoint 1: Owner script & storyboard approval gate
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

    -- Honest post-captioning episode status (matches `evelyn.ts` `resolveTargetEpisodeStatus`)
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

  -- 9. Complete `worker_jobs` atomically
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

  -- 10. L4: Mark owning text agent `waiting_approval` (strictly `row_count = 1`)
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

  -- 11. Release `heavy_compute` resource lease ONLY after all prior operations succeed
  update public.worker_resource_leases
  set
    status = 'free',
    holder_worker_id = null,
    holder_job_id = null,
    lease_expires_at = null
  where resource_key = 'heavy_compute';

  return jsonb_build_object(
    'job_id', v_job_updated.id,
    'episode_id', v_job_updated.episode_id,
    'job_type', v_job_updated.job_type,
    'agent_id', v_agent_id,
    'status', v_job_updated.status,
    'episode_status', v_target_ep_status,
    'ideas_inserted', v_ideas_inserted,
    'attempts', v_job_updated.attempts,
    'fencing_token', p_fencing_token,
    'provider_used', v_job_updated.provider_used,
    'resource_status', 'free',
    'idempotent_replay', false
  );
end;
$$;

-- ============================================================================
-- 5. Function Privileges (`service_role` ONLY)
-- ============================================================================

revoke all on function public.worker_report_presence(text, text, boolean)
  from public, anon, authenticated;
revoke all on function public.worker_get_presence_status(text, integer)
  from public, anon, authenticated;
revoke all on function public.worker_complete_ai_text_job_atomic(uuid, text, bigint, jsonb, jsonb, boolean, text, text)
  from public, anon, authenticated;

grant execute on function public.worker_report_presence(text, text, boolean)
  to service_role;
grant execute on function public.worker_get_presence_status(text, integer)
  to service_role;
grant execute on function public.worker_complete_ai_text_job_atomic(uuid, text, bigint, jsonb, jsonb, boolean, text, text)
  to service_role;
