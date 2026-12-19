-- ============================================================================
-- Migration 010: Durable Render Composition Pinning (Increment 3.6M-F-C.2-B)
-- ============================================================================
-- Strictly additive schema & atomic claim update for Ekko render jobs:
--   1. Adds nullable `public.worker_jobs.composition_id text` (no default, no backfill).
--   2. Adds strict CHECK constraints:
--        - `worker_jobs_composition_id_check`: NULL or allowlisted Remotion ID.
--        - `worker_jobs_composition_id_render_only_check`: non-render jobs MUST be NULL.
--   3. Replaces `public.worker_claim_heavy_job(text, text[], integer)` atomically
--      in-transaction with `public.worker_claim_heavy_job(text, text[], integer, boolean default false)`
--      (zero overload ambiguity for SQL and PostgREST callers; backward-compatible
--      with 3-arg callers).
--   4. First-write-once atomic pinning (`COALESCE(composition_id, v_resolved_composition_id)`)
--      under existing L1 -> L2 -> L3 -> L4 lock hierarchy; pinned value always wins
--      on retry, restart, and stale lease recovery, and fails closed on mismatch.
--   5. Preserves Migration 009 (`dialogue_turns_json`), `SECURITY INVOKER`,
--      `search_path = pg_catalog, public`, and `service_role`-only EXECUTE grants.
-- ============================================================================

alter table public.worker_jobs
  add column if not exists composition_id text;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.worker_jobs'::regclass
      and conname = 'worker_jobs_composition_id_check'
  ) then
    alter table public.worker_jobs
      add constraint worker_jobs_composition_id_check
      check (
        composition_id is null
        or composition_id in ('Distriklol', 'DistriklolHybrid25D', 'LunaVaultComposition')
      );
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.worker_jobs'::regclass
      and conname = 'worker_jobs_composition_id_render_only_check'
  ) then
    alter table public.worker_jobs
      add constraint worker_jobs_composition_id_render_only_check
      check (job_type = 'render' or composition_id is null);
  end if;
end $$;

-- Drop the 3-arg overload inside this migration transaction so no ambiguous
-- overload exists for 3-arg SQL or PostgREST RPC calls.
drop function if exists public.worker_claim_heavy_job(text, text[], integer);

create or replace function public.worker_claim_heavy_job(
  p_worker_id text,
  p_job_types text[] default array['ai_text', 'render'],
  p_lease_ttl_seconds integer default 90,
  p_distriklol_hybrid25d_enabled boolean default false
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
  v_channel_slug text;
  v_resolved_composition_id text;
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

  if p_distriklol_hybrid25d_enabled is null then
    raise exception 'INVALID_HYBRID25D_FLAG'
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

    v_channel_slug := lower(trim(coalesce(v_ep.channel_slug, '')));
    v_resolved_composition_id := null;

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

      -- Durable composition pinning (first-write-once, fail-closed on mismatch)
      if v_job.composition_id is not null then
        if (v_channel_slug = 'distriklol' and v_job.composition_id in ('Distriklol', 'DistriklolHybrid25D'))
           or (v_channel_slug = 'lunavault' and v_job.composition_id = 'LunaVaultComposition') then
          v_resolved_composition_id := v_job.composition_id;
        else
          raise exception 'INVALID_PINNED_COMPOSITION'
            using errcode = '22023';
        end if;
      else
        if v_channel_slug = 'distriklol' then
          v_resolved_composition_id := case
            when p_distriklol_hybrid25d_enabled then 'DistriklolHybrid25D'
            else 'Distriklol'
          end;
        elsif v_channel_slug = 'lunavault' then
          v_resolved_composition_id := 'LunaVaultComposition';
        else
          raise exception 'INVALID_CHANNEL_SLUG'
            using errcode = '22023';
        end if;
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
      attempts = attempts + 1,
      composition_id = case
        when job_type = 'render' then coalesce(composition_id, v_resolved_composition_id)
        else null
      end
    where id = v_job.id
      and status = 'queued'
    returning
      id,
      episode_id,
      job_type,
      payload_json,
      config_snapshot_json,
      composition_id,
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
      'composition_id', v_updated.composition_id,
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

-- Strict Least-Privilege Execution Grants (service_role ONLY)
revoke all on function public.worker_claim_heavy_job(text, text[], integer, boolean)
  from public, anon, authenticated;
grant execute on function public.worker_claim_heavy_job(text, text[], integer, boolean)
  to service_role;
