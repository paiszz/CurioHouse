-- CurioHouse — Phase 1D.2.4.1 Migration 003: Transactional Studio Actions & State Machine Integrity
-- Source of truth: docs/PRD.md (2-checkpoint HITL approval), docs/BLUEPRINT.md, AGENTS.md
--
-- IMPORTANT:
-- - Does NOT modify Migration 001 or Migration 002.
-- - Adds `revision_count` to `public.episodes` so human-requested revisions remain
--   distinct from technical failures (`error_count`).
-- - Expands `public.episodes.status` CHECK constraint with explicit non-claiming states:
--   `script_approved` (Checkpoint 1 approved, waiting production) and
--   `revision_requested` (Checkpoint 2 revision requested, waiting follow-up).
-- - Adds partial unique index enforcing at most ONE active episode per channel.
-- - Adds 1 internal coordination helper + 4 atomic PostgreSQL RPC functions
--   (`SECURITY INVOKER`, fixed `search_path`, executable ONLY by `service_role`):
--     0. public.studio_acquire_worker_reset_lock()  [internal advisory lock helper]
--     1. public.studio_start_mission(p_channel_slug text)
--     2. public.studio_approve_episode(p_episode_id uuid)
--     3. public.studio_request_revision(p_episode_id uuid)
--     4. public.studio_reset_agents_idle()

-- ============================================================================
-- 1. Episodes Schema Integrity: revision_count, status CHECK, active uniqueness
-- ============================================================================

alter table public.episodes
  add column if not exists revision_count integer not null default 0;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.episodes'::regclass
      and conname = 'episodes_revision_count_check'
  ) then
    alter table public.episodes
      add constraint episodes_revision_count_check check (revision_count >= 0);
  end if;
end;
$$;

-- Replace ONLY the Migration 001 single-column status CHECK constraint (`episodes_status_check`).
-- Explicitly preserves all other constraints on `public.episodes` (episode_number, hook_score,
-- hype_score, error_count, revision_count, any future multi-column CHECK referencing `status`,
-- plus primary key, foreign keys, and `episodes_channel_number_uniq`).
alter table public.episodes
  drop constraint if exists episodes_status_check;

alter table public.episodes
  add constraint episodes_status_check
  check (
    status in (
      'draft',
      'researching',
      'scripting',
      'storyboarding',
      'waiting_script_approval',
      'script_approved',
      'producing_audio',
      'rendering',
      'waiting_final_approval',
      'revision_requested',
      'approved',
      'published',
      'error'
    )
  );

-- Active episode uniqueness:
-- Terminal / non-locking statuses: 'approved', 'published', 'error'.
-- All 10 in-production statuses are active; at most ONE active episode per channel.
-- Existing unique constraint `episodes_channel_number_uniq (channel_id, episode_number)` is preserved.
create unique index if not exists episodes_one_active_per_channel_uniq
  on public.episodes (channel_id)
  where status not in ('approved', 'published', 'error');

-- ============================================================================
-- 1.5 Internal Coordination Helper: Advisory Lock for Reset <-> Worker Enqueue
-- ============================================================================
-- COORDINATION PROTOCOL (MANDATORY FOR FUTURE WORKER ENQUEUE):
-- Locking rows in `public.agent_states` alone cannot prevent a concurrent
-- transaction from inserting a new row into `public.worker_jobs` after
-- `studio_reset_agents_idle()` checks `worker_jobs`.
--
-- To coordinate reset and worker job creation without table-level locks:
-- - Reserved PostgreSQL transaction-level advisory lock key pair: (4301001, 1).
-- - `public.studio_reset_agents_idle()` acquires this lock FIRST (before
--   checking `worker_jobs` and locking `agent_states`).
-- - EVERY future worker enqueue transaction (Phase 1D.3 / Phase 2) MUST call
--   `perform public.studio_acquire_worker_reset_lock();` FIRST inside its
--   enclosing transaction before inserting into `public.worker_jobs` or
--   updating `public.agent_states`.
-- - Note: Until future worker enqueue paths are implemented and acquire this
--   lock, full reset/enqueue mutual exclusion is a protocol contract rather
--   than an already-verified worker runtime guarantee.
-- - Deadlock safety: `studio_start_mission`, `studio_approve_episode`, and
--   `studio_request_revision` do NOT acquire this advisory lock; and
--   `studio_reset_agents_idle()` never locks `channels` or `episodes` FOR UPDATE.
--   Lock ordering is strictly: advisory lock (4301001, 1) -> `agent_states` (ordered by agent_id).
create or replace function public.studio_acquire_worker_reset_lock()
returns void
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(4301001, 1);
end;
$$;

-- ============================================================================
-- 2. RPC 1: public.studio_start_mission
-- ============================================================================
create or replace function public.studio_start_mission(p_channel_slug text)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, public
as $$
declare
  v_slug text;
  v_channel record;
  v_active_episode_id uuid;
  v_next_number integer;
  v_inserted record;
  v_ep_label text;
  v_boss_updated integer;
begin
  v_slug := lower(trim(coalesce(p_channel_slug, '')));
  if v_slug not in ('distriklol', 'lunavault') then
    raise exception 'INVALID_CHANNEL_SLUG'
      using errcode = '22023';
  end if;

  -- Lock channel row to serialize concurrent start_mission requests on the same channel
  select id, slug, name
    into v_channel
  from public.channels
  where slug = v_slug
  for update;

  if not found then
    raise exception 'CHANNEL_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  -- Check active episode (must match partial unique index predicate exactly)
  select id
    into v_active_episode_id
  from public.episodes
  where channel_id = v_channel.id
    and status not in ('approved', 'published', 'error')
  limit 1;

  if found then
    raise exception 'CONFLICT_ACTIVE_EPISODE'
      using errcode = 'P0409';
  end if;

  select coalesce(max(episode_number), 0) + 1
    into v_next_number
  from public.episodes
  where channel_id = v_channel.id;

  insert into public.episodes (channel_id, episode_number, status)
  values (v_channel.id, v_next_number, 'draft')
  returning id, episode_number, status
    into v_inserted;

  if v_inserted.id is null then
    raise exception 'INSERT_EPISODE_FAILED'
      using errcode = 'P0001';
  end if;

  v_ep_label := case
    when v_channel.slug = 'lunavault'
      then 'BERKAS #' || lpad(v_inserted.episode_number::text, 3, '0')
    else 'EP #' || lpad(v_inserted.episode_number::text, 2, '0')
  end;

  -- Update Boss honestly in the same transaction; AI employees remain idle
  update public.agent_states
  set
    state = 'idle',
    bubble_text = 'Misi ' || v_ep_label || ' (Draft) tercatat.',
    current_episode_id = v_inserted.id
  where agent_id = 'boss';

  get diagnostics v_boss_updated = row_count;
  if v_boss_updated <> 1 then
    raise exception 'BOSS_STATE_NOT_FOUND'
      using errcode = 'P0001';
  end if;

  return jsonb_build_object(
    'episode_id', v_inserted.id,
    'episode_number', v_inserted.episode_number,
    'episode_code', v_ep_label,
    'channel_slug', v_channel.slug,
    'channel_name', v_channel.name,
    'status', v_inserted.status
  );
end;
$$;

-- ============================================================================
-- 3. RPC 2: public.studio_approve_episode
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

  -- Lock target episode row to prevent concurrent checkpoint transitions
  select e.id, e.episode_number, e.status, c.slug as channel_slug, c.name as channel_name
    into v_ep
  from public.episodes e
  join public.channels c on c.id = e.channel_id
  where e.id = p_episode_id
  for update of e;

  if not found then
    raise exception 'EPISODE_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  v_ep_label := case
    when v_ep.channel_slug = 'lunavault'
      then 'BERKAS #' || lpad(v_ep.episode_number::text, 3, '0')
    else 'EP #' || lpad(v_ep.episode_number::text, 2, '0')
  end;

  -- Separate transitions strictly per PRD 2-checkpoint HITL workflow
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

-- ============================================================================
-- 4. RPC 3: public.studio_request_revision
-- ============================================================================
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

  -- Lock target episode row to prevent concurrent revision / approval race
  select e.id, e.episode_number, e.status, c.slug as channel_slug, c.name as channel_name
    into v_ep
  from public.episodes e
  join public.channels c on c.id = e.channel_id
  where e.id = p_episode_id
  for update of e;

  if not found then
    raise exception 'EPISODE_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  v_ep_label := case
    when v_ep.channel_slug = 'lunavault'
      then 'BERKAS #' || lpad(v_ep.episode_number::text, 3, '0')
    else 'EP #' || lpad(v_ep.episode_number::text, 2, '0')
  end;

  -- Checkpoint-aware revision target (never mutates error_count)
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

-- ============================================================================
-- 5. RPC 4: public.studio_reset_agents_idle
-- ============================================================================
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
  -- 1. Acquire transaction-level advisory lock FIRST (coordinates with future worker enqueue)
  perform public.studio_acquire_worker_reset_lock();

  -- 2. Lock all agent_states rows in deterministic order to prevent concurrent transitions
  perform 1
  from public.agent_states
  order by agent_id
  for update;

  -- 3. Block reset if real worker jobs are queued or running
  if exists (
    select 1
    from public.worker_jobs
    where status in ('queued', 'running')
  ) then
    raise exception 'CONFLICT_ACTIVE_WORKER_JOBS'
      using errcode = 'P0409';
  end if;

  -- Block reset if any agent is actively working or on_fire
  if exists (
    select 1
    from public.agent_states
    where state in ('working', 'on_fire')
  ) then
    raise exception 'CONFLICT_ACTIVE_AGENTS'
      using errcode = 'P0409';
  end if;

  -- Preserve Boss's current_episode_id (and waiting_approval state if at a HITL checkpoint)
  select e.id, e.status
    into v_active_boss_episode_id, v_active_boss_episode_status
  from public.agent_states a
  join public.episodes e on e.id = a.current_episode_id
  where a.agent_id = 'boss'
    and e.status not in ('approved', 'published', 'error')
  limit 1;

  -- Single atomic UPDATE across all 7 studio actors (never deletes/alters episodes)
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
-- 6. Strict Least-Privilege Execution Grants (service_role ONLY)
-- ============================================================================
revoke all on function public.studio_acquire_worker_reset_lock() from public, anon, authenticated;
revoke all on function public.studio_start_mission(text) from public, anon, authenticated;
revoke all on function public.studio_approve_episode(uuid) from public, anon, authenticated;
revoke all on function public.studio_request_revision(uuid) from public, anon, authenticated;
revoke all on function public.studio_reset_agents_idle() from public, anon, authenticated;

grant execute on function public.studio_acquire_worker_reset_lock() to service_role;
grant execute on function public.studio_start_mission(text) to service_role;
grant execute on function public.studio_approve_episode(uuid) to service_role;
grant execute on function public.studio_request_revision(uuid) to service_role;
grant execute on function public.studio_reset_agents_idle() to service_role;
