-- CurioHouse — Milestone 2.3.6 Migration 005: Atomic Ekko Render Finalization
-- Source of truth: AGENTS.md, docs/PRD.md, docs/BLUEPRINT.md
--
-- IMPORTANT:
-- - Forward-only migration: does NOT modify Migrations 001, 002, 003, or 004.
-- - Does NOT alter tables, constraints, indexes, triggers, RLS, or `worker_complete_job`.
-- - Adds `public.worker_complete_render_job(...)` (`SECURITY INVOKER`, fixed `search_path`,
--   executable ONLY by `service_role`) to finalize Ekko `render` jobs atomically in a
--   single PostgreSQL transaction:
--     1. Validate arguments & canonical private Storage URI
--     2. Lock `worker_jobs` (`FOR UPDATE`) and verify active `render` lease
--     3. Lock `episodes` (`FOR UPDATE OF e`) and verify status = 'rendering'
--     4. Update `episodes` (`video_url`, `status = 'waiting_final_approval'`)
--     5. Update `worker_jobs` (`status = 'completed'`, release lease, persist `result` & `logs`)
--     6. Update `agent_states` (`ekko` -> `'done'`, verify row updated)
--   Any failed validation or update raises an exception and rolls back the entire transaction.

-- ============================================================================
-- 1. RPC: public.worker_complete_render_job (Atomic Ekko Render Finalization)
-- ============================================================================
create or replace function public.worker_complete_render_job(
  p_job_id uuid,
  p_worker_id text,
  p_video_url text,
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
  v_job record;
  v_ep record;
  v_expected_uri text;
  v_ep_updated record;
  v_job_updated record;
  v_ekko_updated integer;
begin
  -- 1. Validate arguments
  v_worker_id := trim(coalesce(p_worker_id, ''));
  if p_job_id is null or length(v_worker_id) = 0 then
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

  -- 2. Lock and validate active `render` job & lease ownership
  select *
    into v_job
  from public.worker_jobs
  where id = p_job_id
    and job_type = 'render'
    and status = 'running'
    and locked_by = v_worker_id
  for update;

  if not found then
    raise exception 'CONFLICT_LEASE_LOST'
      using errcode = 'P0409';
  end if;

  -- 3. Lock target episode row and fetch channel slug (lock order: worker_jobs -> episodes -> agent_states)
  select e.id, e.status, c.slug as channel_slug
    into v_ep
  from public.episodes e
  join public.channels c on c.id = e.channel_id
  where e.id = v_job.episode_id
  for update of e;

  if not found then
    raise exception 'EPISODE_NOT_FOUND'
      using errcode = 'P0002';
  end if;

  -- 4. Strictly validate canonical private Storage URI for this exact channel & episode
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

  -- 5. Validate episode status is still `rendering`
  if v_ep.status <> 'rendering' then
    raise exception 'CONFLICT_INVALID_RENDER_STATUS'
      using errcode = 'P0409';
  end if;

  -- 6. Conditionally update episode with canonical video_url and advance to `waiting_final_approval`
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

  -- 7. Complete worker job, release lease, persist render result metadata & append logs
  update public.worker_jobs
  set
    status = 'completed',
    locked_by = null,
    locked_at = null,
    heartbeat_at = now(),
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
    and status = 'running'
    and locked_by = v_worker_id
  returning id, episode_id, job_type, status, attempts
    into v_job_updated;

  if not found then
    raise exception 'CONFLICT_LEASE_LOST'
      using errcode = 'P0409';
  end if;

  -- 8. Update Ekko agent state and verify exact row match (rollback entire tx if missing/mismatched)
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

  -- 9. Return atomic completion summary
  return jsonb_build_object(
    'job_id', v_job_updated.id,
    'episode_id', v_job_updated.episode_id,
    'job_type', v_job_updated.job_type,
    'status', v_job_updated.status,
    'episode_status', v_ep_updated.status,
    'video_url', v_ep_updated.video_url,
    'attempts', v_job_updated.attempts
  );
end;
$$;

-- ============================================================================
-- 2. Strict Least-Privilege Execution Grants (service_role ONLY)
-- ============================================================================
revoke all on function public.worker_complete_render_job(uuid, text, text, jsonb, text)
  from public, anon, authenticated;

grant execute on function public.worker_complete_render_job(uuid, text, text, jsonb, text)
  to service_role;
