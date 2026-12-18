-- ============================================================================
-- Migration 009: Increment 3.6M-C2 — Persistent Dialogue Handoff
-- ============================================================================
-- Strictly additive migration:
-- 1. Adds nullable `public.episodes.dialogue_turns_json` (`jsonb`, default NULL)
--    for Distriklol structured Tifa dialogue turns.
--    - Legacy episodes keep `NULL`.
--    - LunaVault episodes always keep `NULL`.
-- 2. Updates `public.worker_complete_ai_text_job_atomic(...)` (Migration 007)
--    AND `public.studio_complete_manual_fallback_atomic(...)` (Migration 008)
--    with identical signatures, lock orders, SECURITY INVOKER, and service_role
--    privileges to atomically persist optional `dialogue_turns_json` alongside
--    `selected_script` for Tifa on channel `distriklol` only (clearing stale
--    metadata to `NULL` on legacy/revision payloads and keeping `NULL` for
--    `lunavault`).
-- ============================================================================

alter table public.episodes
  add column if not exists dialogue_turns_json jsonb
    check (dialogue_turns_json is null or jsonb_typeof(dialogue_turns_json) = 'array');

comment on column public.episodes.dialogue_turns_json is
  'Optional verified Distriklol dialogue turns array ([{speaker, text}]) from Tifa for Marika speaker-aware audio handoff. Always NULL for legacy episodes and LunaVault.';

-- ============================================================================
-- RPC: `public.worker_complete_ai_text_job_atomic`
-- Lock Order (unchanged from Migration 007):
--   Unlocked snapshot (`worker_jobs`)
--     -> L1 (`worker_resource_leases FOR UPDATE`)
--     -> L2 (`episodes FOR NO KEY UPDATE`)
--     -> L3 (`worker_jobs FOR UPDATE`)
--     -> L4 (`agent_states` single-row UPDATE)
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
  v_channel_slug text;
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
  v_dialogue_turns_raw jsonb;
  v_dialogue_turns_json jsonb := null;
  v_turn_elem jsonb;
  v_turn_speaker text;
  v_turn_text text;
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

    -- Resolve channel slug to enforce strict Distriklol-only persistence for `dialogue_turns_json`
    select lower(trim(c.slug))
      into v_channel_slug
    from public.channels c
    where c.id = v_ep.channel_id;

    v_dialogue_turns_json := null;
    if p_domain_payload_json ? 'dialogue_turns_json' then
      v_dialogue_turns_raw := p_domain_payload_json->'dialogue_turns_json';
      if v_dialogue_turns_raw is not null and jsonb_typeof(v_dialogue_turns_raw) is distinct from 'null' then
        if v_channel_slug = 'distriklol' then
          if jsonb_typeof(v_dialogue_turns_raw) is distinct from 'array'
             or jsonb_array_length(v_dialogue_turns_raw) < 1 then
            raise exception 'INVALID_DOMAIN_PAYLOAD'
              using errcode = '22023';
          end if;

          for v_turn_elem in
            select value from jsonb_array_elements(v_dialogue_turns_raw)
          loop
            if jsonb_typeof(v_turn_elem) is distinct from 'object'
               or jsonb_typeof(v_turn_elem->'speaker') is distinct from 'string'
               or jsonb_typeof(v_turn_elem->'text') is distinct from 'string' then
              raise exception 'INVALID_DOMAIN_PAYLOAD'
                using errcode = '22023';
            end if;

            v_turn_speaker := lower(trim(v_turn_elem->>'speaker'));
            v_turn_text := trim(v_turn_elem->>'text');
            if v_turn_speaker not in ('kiko', 'pak_kumis', 'bara', 'narrator')
               or length(v_turn_text) = 0 then
              raise exception 'INVALID_DOMAIN_PAYLOAD'
                using errcode = '22023';
            end if;
          end loop;

          v_dialogue_turns_json := v_dialogue_turns_raw;
        else
          -- LunaVault and any non-Distriklol channel strictly keep `dialogue_turns_json = NULL`
          v_dialogue_turns_json := null;
        end if;
      end if;
    end if;

    v_target_ep_status := 'scripting';
    update public.episodes
    set
      hooks_json = v_hooks_json,
      selected_script = v_selected_script,
      dialogue_turns_json = v_dialogue_turns_json,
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
-- RPC 2: `public.studio_complete_manual_fallback_atomic`
-- Lock Order (unchanged from Migration 008):
--   Unlocked snapshot (`worker_jobs`)
--     -> L2 (`episodes FOR NO KEY UPDATE`)
--     -> L3 (`worker_jobs FOR UPDATE`)
--     -> L3b (`worker_fallback_attempts FOR UPDATE`)
--     -> L4 (`agent_states FOR UPDATE`, verified `ROW_COUNT = 1`)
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
  v_channel_slug text;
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
  v_dialogue_turns_raw jsonb;
  v_dialogue_turns_json jsonb := null;
  v_turn_elem jsonb;
  v_turn_speaker text;
  v_turn_text text;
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

  -- 5. Atomic Domain Persistence (identical invariants to `worker_complete_ai_text_job_atomic`)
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

    -- Resolve channel slug to enforce strict Distriklol-only persistence for `dialogue_turns_json`
    select lower(trim(c.slug))
      into v_channel_slug
    from public.channels c
    where c.id = v_ep.channel_id;

    v_dialogue_turns_json := null;
    if p_domain_payload_json ? 'dialogue_turns_json' then
      v_dialogue_turns_raw := p_domain_payload_json->'dialogue_turns_json';
      if v_dialogue_turns_raw is not null and jsonb_typeof(v_dialogue_turns_raw) is distinct from 'null' then
        if v_channel_slug = 'distriklol' then
          if jsonb_typeof(v_dialogue_turns_raw) is distinct from 'array'
             or jsonb_array_length(v_dialogue_turns_raw) < 1 then
            raise exception 'INVALID_DOMAIN_PAYLOAD'
              using errcode = '22023';
          end if;

          for v_turn_elem in
            select value from jsonb_array_elements(v_dialogue_turns_raw)
          loop
            if jsonb_typeof(v_turn_elem) is distinct from 'object'
               or jsonb_typeof(v_turn_elem->'speaker') is distinct from 'string'
               or jsonb_typeof(v_turn_elem->'text') is distinct from 'string' then
              raise exception 'INVALID_DOMAIN_PAYLOAD'
                using errcode = '22023';
            end if;

            v_turn_speaker := lower(trim(v_turn_elem->>'speaker'));
            v_turn_text := trim(v_turn_elem->>'text');
            if v_turn_speaker not in ('kiko', 'pak_kumis', 'bara', 'narrator')
               or length(v_turn_text) = 0 then
              raise exception 'INVALID_DOMAIN_PAYLOAD'
                using errcode = '22023';
            end if;
          end loop;

          v_dialogue_turns_json := v_dialogue_turns_raw;
        else
          -- LunaVault and any non-Distriklol channel strictly keep `dialogue_turns_json = NULL`
          v_dialogue_turns_json := null;
        end if;
      end if;
    end if;

    v_target_ep_status := 'scripting';
    update public.episodes
    set
      hooks_json = v_hooks_json,
      selected_script = v_selected_script,
      dialogue_turns_json = v_dialogue_turns_json,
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
-- Function Privileges (`service_role` ONLY)
-- ============================================================================

revoke all on function public.worker_complete_ai_text_job_atomic(uuid, text, bigint, jsonb, jsonb, boolean, text, text)
  from public, anon, authenticated;
revoke all on function public.studio_complete_manual_fallback_atomic(uuid, uuid, bigint, text, text, jsonb, jsonb)
  from public, anon, authenticated;

grant execute on function public.worker_complete_ai_text_job_atomic(uuid, text, bigint, jsonb, jsonb, boolean, text, text)
  to service_role;
grant execute on function public.studio_complete_manual_fallback_atomic(uuid, uuid, bigint, text, text, jsonb, jsonb)
  to service_role;
