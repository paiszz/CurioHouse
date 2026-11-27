-- CurioHouse — Phase 1D.1 Migration 001: Core Database Schema
-- Source of truth: docs/BLUEPRINT.md (Section 5) & docs/PRD.md

create extension if not exists pgcrypto;

-- Shared trigger function to automatically maintain updated_at timestamps
-- Explicit search_path prevents mutable search_path warnings in Supabase Security Advisor.
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ============================================================================
-- 1. channels — Content account profiles (Distriklol & LunaVault)
-- ============================================================================
create table if not exists public.channels (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9-]+$'),
  name text not null check (length(trim(name)) > 0),
  style_type text not null check (style_type in ('hybrid_25d', 'documentary_collage')),
  tone_prompt text not null check (length(trim(tone_prompt)) > 0),
  voice_id text not null check (length(trim(voice_id)) > 0),
  character_manifest_json jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_channels_updated_at on public.channels;
create trigger trg_channels_updated_at
  before update on public.channels
  for each row execute function public.set_updated_at();

-- ============================================================================
-- 2. ideas_ledger — Anti-duplicate research memory for Nolan
-- ============================================================================
create table if not exists public.ideas_ledger (
  id uuid primary key default gen_random_uuid(),
  channel_id uuid not null references public.channels(id) on delete cascade,
  title text not null check (length(trim(title)) > 0),
  summary text not null default '',
  source_url text,
  status text not null default 'new'
    check (status in ('new', 'selected', 'used', 'rejected')),
  created_at timestamptz not null default now()
);

-- Prevent duplicate topic titles per channel (case- and whitespace-insensitive)
create unique index if not exists ideas_ledger_channel_title_uniq
  on public.ideas_ledger (channel_id, lower(trim(title)));

create index if not exists ideas_ledger_channel_status_idx
  on public.ideas_ledger (channel_id, status);

create index if not exists ideas_ledger_channel_created_idx
  on public.ideas_ledger (channel_id, created_at desc);

-- ============================================================================
-- 3. episodes — Core production records per short video
-- ============================================================================
create table if not exists public.episodes (
  id uuid primary key default gen_random_uuid(),
  channel_id uuid not null references public.channels(id) on delete cascade,
  episode_number integer not null check (episode_number > 0),
  status text not null default 'draft'
    check (
      status in (
        'draft',
        'researching',
        'scripting',
        'storyboarding',
        'waiting_script_approval',
        'producing_audio',
        'rendering',
        'waiting_final_approval',
        'approved',
        'published',
        'error'
      )
    ),
  hooks_json jsonb not null default '[]'::jsonb,
  selected_script text,
  storyboard_json jsonb not null default '[]'::jsonb,
  captions_json jsonb not null default '[]'::jsonb,
  audio_url text,
  video_url text,
  hook_score smallint not null default 0 check (hook_score between 0 and 100),
  hype_score smallint not null default 0 check (hype_score between 0 and 100),
  error_count integer not null default 0 check (error_count >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint episodes_channel_number_uniq unique (channel_id, episode_number)
);

create index if not exists episodes_channel_status_idx
  on public.episodes (channel_id, status);

create index if not exists episodes_channel_number_desc_idx
  on public.episodes (channel_id, episode_number desc);

drop trigger if exists trg_episodes_updated_at on public.episodes;
create trigger trg_episodes_updated_at
  before update on public.episodes
  for each row execute function public.set_updated_at();

-- ============================================================================
-- 4. agent_states — Live status for Boss + 6 AI employees
-- ============================================================================
create table if not exists public.agent_states (
  agent_id text primary key
    check (agent_id in ('boss', 'nolan', 'tifa', 'rohan', 'marika', 'ekko', 'evelyn')),
  name text not null check (length(trim(name)) > 0),
  state text not null default 'idle'
    check (state in ('idle', 'working', 'on_fire', 'waiting_approval', 'done', 'error')),
  bubble_text text not null default '',
  current_episode_id uuid references public.episodes(id) on delete set null,
  updated_at timestamptz not null default now()
);

create index if not exists agent_states_episode_idx
  on public.agent_states (current_episode_id);

drop trigger if exists trg_agent_states_updated_at on public.agent_states;
create trigger trg_agent_states_updated_at
  before update on public.agent_states
  for each row execute function public.set_updated_at();

-- ============================================================================
-- 5. worker_jobs — Async CLI/media job queue for local/VPS worker
-- ============================================================================
create table if not exists public.worker_jobs (
  id uuid primary key default gen_random_uuid(),
  episode_id uuid not null references public.episodes(id) on delete cascade,
  job_type text not null check (job_type in ('yt_dlp', 'audio', 'render')),
  payload_json jsonb not null default '{}'::jsonb,
  status text not null default 'queued'
    check (status in ('queued', 'running', 'completed', 'failed', 'cancelled')),
  logs text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists worker_jobs_queue_poll_idx
  on public.worker_jobs (status, created_at asc);

create index if not exists worker_jobs_episode_type_idx
  on public.worker_jobs (episode_id, job_type);

drop trigger if exists trg_worker_jobs_updated_at on public.worker_jobs;
create trigger trg_worker_jobs_updated_at
  before update on public.worker_jobs
  for each row execute function public.set_updated_at();
