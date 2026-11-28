-- CurioHouse — Phase 2.1 Migration 004: Worker Queue Lease/Retry RPCs & Private Media Storage
-- Source of truth: AGENTS.md, docs/PRD.md, docs/BLUEPRINT.md
--
-- IMPORTANT:
-- - Does NOT modify Migrations 001, 002, or 003.
-- - Adds lease, heartbeat, retry, and deduplication safeguards to `public.worker_jobs`.
-- - Adds 7 atomic PostgreSQL RPC functions (`SECURITY INVOKER`, fixed `search_path`,
--   executable ONLY by `service_role`):
--     1. public.worker_enqueue_job(...)      [acquires studio_acquire_worker_reset_lock()]
--     2. public.worker_claim_next_job(...)   [FOR UPDATE SKIP LOCKED]
--     3. public.worker_heartbeat_job(...)    [lease owner verified]
--     4. public.worker_complete_job(...)     [lease owner verified]
--     5. public.worker_fail_job(...)         [retryable vs permanent failure]
--     6. public.worker_cancel_job(...)       [safe cancellation]
--     7. public.worker_recover_stale_jobs(...) [expired lease + scoped agent lock recovery]
-- - Creates private Supabase Storage bucket `curiohouse-media` (public = false,
--   100 MB limit, strict audio/json/mp4 MIME allowlist, service_role-only policy).

-- ============================================================================
-- 1. Extend `public.worker_jobs` with Lease, Heartbeat, Retry, & Deduplication
-- ============================================================================

alter table public.worker_jobs
  add column if not exists locked_by text,
  add column if not exists locked_at timestamptz,
  add column if not exists heartbeat_at timestamptz,
  add column if not exists attempts integer not null default 0,
  add column if not exists max_attempts integer not null default 3,
  add column if not exists last_error text;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.worker_jobs'::regclass
      and conname = 'worker_jobs_attempts_check'
  ) then
    alter table public.worker_jobs
      add constraint worker_jobs_attempts_check check (attempts >= 0);
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.worker_jobs'::regclass
      and conname = 'worker_jobs_max_attempts_check'
  ) then
    alter table public.worker_jobs
      add constraint worker_jobs_max_attempts_check check (max_attempts between 1 and 10);
  end if;
end;
$$;

-- Prevent duplicate active (`queued` or `running`) jobs for the same episode + job_type
create unique index if not exists worker_jobs_active_episode_type_uniq
  on public.worker_jobs (episode_id, job_type)
  where status in ('queued', 'running');

-- Fast index for stale-lease recovery scans
create index if not exists worker_jobs_running_heartbeat_idx
  on public.worker_jobs (heartbeat_at asc)
  where status = 'running';

-- ============================================================================
-- 2. RPC 1: public.worker_enqueue_job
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
begin
  if p_episode_id is null then
    raise exception 'INVALID_EPISODE_ID'
      using errcode = '22023';
  end if;

  v_job_type := lower(trim(coalesce(p_job_type, '')));
  if v_job_type not in ('yt_dlp', 'audio', 'render') then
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

  -- Coordinate with `studio_reset_agents_idle()` per Migration 003 protocol
  -- (advisory lock FIRST, before row locks on episodes / worker_jobs)
  perform public.studio_acquire_worker_reset_lock();

  -- Lock episode row to verify ownership and lifecycle eligibility atomically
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
  for update of e;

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
  end if;

  -- Explicit duplicate active job check (reinforced by partial unique index)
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

  insert into public.worker_jobs (
    episode_id,
    job_type,
    payload_json,
    status,
    attempts,
    max_attempts
  )
  values (
    v_ep.id,
    v_job_type,
    p_payload_json,
    'queued',
    0,
    p_max_attempts
  )
  returning id, episode_id, job_type, status, attempts, max_attempts, created_at
  into v_inserted;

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
-- 3. RPC 2: public.worker_claim_next_job (FOR UPDATE SKIP LOCKED + Scoped Agent Lock)
-- ============================================================================
create or replace function public.worker_claim_next_job(
  p_worker_id text,
  p_job_types text[] default array['audio', 'render', 'yt_dlp']
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_worker_id text;
  v_job record;
  v_ep record;
  v_updated record;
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

  -- Bounded scan (max 20 queued candidates) so an invalid job or busy agent
  -- does not starve later eligible jobs without causing an unbounded RPC loop.
  for v_job in
    select w.*
    from public.worker_jobs w
    where w.status = 'queued'
      and w.attempts < w.max_attempts
      and (p_job_types is null or w.job_type = any(p_job_types))
    order by w.created_at asc
    for update skip locked
    limit 20
  loop
    -- Lock episode row to verify symmetric lifecycle prerequisites atomically
    select e.id, e.status, e.selected_script, e.audio_url, c.slug as channel_slug
      into v_ep
    from public.episodes e
    join public.channels c on c.id = e.channel_id
    where e.id = v_job.episode_id
    for update of e;

    if not found then
      update public.worker_jobs
      set status = 'cancelled',
          last_error = 'EPISODE_NOT_FOUND'
      where id = v_job.id;
      continue;
    end if;

    -- Symmetric episode validation per job_type:
    -- - `audio`: requires non-empty `selected_script`. First attempt (`attempts = 0`)
    --   requires `script_approved`; retries (`attempts > 0`) accept `script_approved`
    --   or `producing_audio` so crash recovery after `audio_url` upload remains idempotent
    --   without wiping `audio_url`.
    -- - `render`: requires `producing_audio | rendering` AND non-empty `audio_url`.
    -- - `yt_dlp`: requires `draft | researching` (matching `worker_enqueue_job`).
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
    elsif v_job.job_type = 'render' then
      if v_ep.status not in ('producing_audio', 'rendering')
         or length(trim(coalesce(v_ep.audio_url, ''))) = 0 then
        update public.worker_jobs
        set status = 'failed',
            last_error = 'CONFLICT_INVALID_RENDER_STATUS'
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
      when 'render' then 'ekko'
      else 'nolan'
    end;
    v_agent_busy_state := case v_job.job_type
      when 'render' then 'on_fire'
      else 'working'
    end;
    v_agent_busy_bubble := case v_job.job_type
      when 'audio' then 'Memproduksi voiceover & SFX...'
      when 'render' then 'Merender video 9:16...'
      else 'Mengambil transkrip referensi...'
    end;

    -- Conditionally claim owning agent state BEFORE claiming the job:
    -- never overwrites an active (`working` / `on_fire`) agent or its `current_episode_id`.
    -- If the agent is busy, leave the job `queued` and inspect the next candidate.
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
      -- Defensive rollback of agent claim if job vanished
      update public.agent_states
      set state = 'idle'
      where agent_id = v_agent_id
        and current_episode_id = v_ep.id;
      continue;
    end if;

    -- Synchronize episode status atomically with job claim
    if v_updated.job_type = 'audio' then
      update public.episodes
      set status = 'producing_audio'
      where id = v_ep.id
        and status = 'script_approved';
    elsif v_updated.job_type = 'render' then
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
-- 4. RPC 3: public.worker_heartbeat_job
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
  v_updated record;
begin
  v_worker_id := trim(coalesce(p_worker_id, ''));
  if p_job_id is null or length(v_worker_id) = 0 then
    raise exception 'INVALID_HEARTBEAT_ARGS'
      using errcode = '22023';
  end if;

  v_safe_log := left(trim(coalesce(p_log_line, '')), 500);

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
-- 5. RPC 4: public.worker_complete_job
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
    when 'render' then 'ekko'
    else 'nolan'
  end;
  v_done_bubble := case v_updated.job_type
    when 'audio' then 'Audio selesai diproses!'
    when 'render' then 'Render video selesai!'
    else 'Transkrip referensi siap!'
  end;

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
-- 6. RPC 5: public.worker_fail_job (Retryable vs Permanent Failure)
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

  select *
    into v_job
  from public.worker_jobs
  where id = p_job_id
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
    when 'render' then 'ekko'
    else 'nolan'
  end;

  if v_next_status = 'queued' then
    -- Restore episode & agent to retryable state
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
-- 7. RPC 6: public.worker_cancel_job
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
  v_job record;
  v_safe_reason text;
  v_agent_id text;
begin
  if p_job_id is null then
    raise exception 'INVALID_JOB_ID'
      using errcode = '22023';
  end if;

  v_safe_reason := left(coalesce(nullif(trim(p_reason), ''), 'CANCELLED_BY_OPERATOR'), 300);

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
    else 'nolan'
  end;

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
    bubble_text = 'Tugas worker dibatalkan.'
  where agent_id = v_agent_id
    and current_episode_id = v_job.episode_id
    and state in ('working', 'on_fire');

  return jsonb_build_object(
    'job_id', v_job.id,
    'episode_id', v_job.episode_id,
    'status', 'cancelled'
  );
end;
$$;

-- ============================================================================
-- 8. RPC 7: public.worker_recover_stale_jobs (Scoped Stale-Lease Recovery)
-- ============================================================================
create or replace function public.worker_recover_stale_jobs(
  p_lease_timeout_seconds integer default 300
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_job record;
  v_requeued_count integer := 0;
  v_failed_count integer := 0;
  v_recovered_ids jsonb := '[]'::jsonb;
  v_agent_id text;
  v_cutoff timestamptz;
begin
  if p_lease_timeout_seconds is null
     or p_lease_timeout_seconds < 30
     or p_lease_timeout_seconds > 86400 then
    raise exception 'INVALID_LEASE_TIMEOUT'
      using errcode = '22023';
  end if;

  v_cutoff := now() - make_interval(secs => p_lease_timeout_seconds);

  for v_job in
    select *
    from public.worker_jobs
    where status = 'running'
      and coalesce(heartbeat_at, locked_at, updated_at) < v_cutoff
    order by coalesce(heartbeat_at, locked_at, updated_at) asc
    for update skip locked
  loop
    v_agent_id := case v_job.job_type
      when 'audio' then 'marika'
      when 'render' then 'ekko'
      else 'nolan'
    end;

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

      -- Scoped agent recovery: ONLY the agent bound to THIS stale job's episode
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

    v_recovered_ids := v_recovered_ids || jsonb_build_array(v_job.id);
  end loop;

  return jsonb_build_object(
    'requeued_count', v_requeued_count,
    'failed_count', v_failed_count,
    'recovered_job_ids', v_recovered_ids
  );
end;
$$;

-- ============================================================================
-- 9. Strict Least-Privilege Execution Grants (service_role ONLY)
-- ============================================================================
revoke all on function public.worker_enqueue_job(uuid, text, jsonb, text, integer) from public, anon, authenticated;
revoke all on function public.worker_claim_next_job(text, text[]) from public, anon, authenticated;
revoke all on function public.worker_heartbeat_job(uuid, text, text) from public, anon, authenticated;
revoke all on function public.worker_complete_job(uuid, text, jsonb, text) from public, anon, authenticated;
revoke all on function public.worker_fail_job(uuid, text, text, boolean, text) from public, anon, authenticated;
revoke all on function public.worker_cancel_job(uuid, text) from public, anon, authenticated;
revoke all on function public.worker_recover_stale_jobs(integer) from public, anon, authenticated;

grant execute on function public.worker_enqueue_job(uuid, text, jsonb, text, integer) to service_role;
grant execute on function public.worker_claim_next_job(text, text[]) to service_role;
grant execute on function public.worker_heartbeat_job(uuid, text, text) to service_role;
grant execute on function public.worker_complete_job(uuid, text, jsonb, text) to service_role;
grant execute on function public.worker_fail_job(uuid, text, text, boolean, text) to service_role;
grant execute on function public.worker_cancel_job(uuid, text) to service_role;
grant execute on function public.worker_recover_stale_jobs(integer) to service_role;

-- ============================================================================
-- 10. Private Supabase Storage Bucket (`curiohouse-media`) & Policies
-- ============================================================================
-- Storage layout convention (enforced by worker path validator):
--   {channel_slug}/{episode_id}/audio/final_audio.mp3
--   {channel_slug}/{episode_id}/audio/timestamps.json
--   {channel_slug}/{episode_id}/video/final_video.mp4
insert into storage.buckets (
  id,
  name,
  public,
  file_size_limit,
  allowed_mime_types
)
values (
  'curiohouse-media',
  'curiohouse-media',
  false,
  104857600,
  array[
    'audio/mpeg',
    'audio/mp3',
    'audio/wav',
    'application/json',
    'video/mp4'
  ]
)
on conflict (id) do update set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "service_role_full_access_curiohouse_media" on storage.objects;
create policy "service_role_full_access_curiohouse_media"
  on storage.objects
  for all
  to service_role
  using (bucket_id = 'curiohouse-media')
  with check (bucket_id = 'curiohouse-media');
