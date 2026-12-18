export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type ChannelStyleType = "hybrid_25d" | "documentary_collage";
export type IdeaStatus = "new" | "selected" | "used" | "rejected";
export type EpisodeStatus =
  | "draft"
  | "researching"
  | "scripting"
  | "storyboarding"
  | "waiting_script_approval"
  | "script_approved"
  | "producing_audio"
  | "rendering"
  | "waiting_final_approval"
  | "revision_requested"
  | "approved"
  | "published"
  | "error";
export type DbAgentId =
  | "boss"
  | "nolan"
  | "tifa"
  | "rohan"
  | "marika"
  | "ekko"
  | "evelyn";
export type DbAgentState =
  | "idle"
  | "working"
  | "on_fire"
  | "waiting_approval"
  | "done"
  | "error";
export type WorkerJobType = "yt_dlp" | "audio" | "render" | "ai_text";
export type WorkerJobStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";
export type WorkerJobProvider =
  | "antigravity_cli"
  | "gemini"
  | "groq"
  | "openrouter"
  | "edge_tts"
  | "remotion"
  | "yt_dlp";
export type WorkerResourceKey = "heavy_compute";
export type WorkerResourceLeaseStatus = "free" | "leased" | "quarantined";
export type WorkerQuarantineAuditAction =
  | "entered"
  | "attached_report"
  | "cleared";
export type WorkerQuarantineAuditActor = "ceo" | "worker" | "sweeper";
export type WorkerPresenceStatus = "online" | "offline" | "busy";
export type WorkerFallbackPolicyKey = "manual_3tier";
export type WorkerFallbackAttemptStatus =
  | "claimed"
  | "running"
  | "draining"
  | "completed"
  | "failed";
export type WorkerFallbackTerminationState =
  | "not_started"
  | "in_flight"
  | "confirmed_stopped"
  | "unconfirmed";
export type WorkerFallbackProvider = "gemini" | "groq" | "openrouter";

export interface Database {
  public: {
    Tables: {
      channels: {
        Row: {
          id: string;
          slug: string;
          name: string;
          style_type: ChannelStyleType;
          tone_prompt: string;
          voice_id: string;
          character_manifest_json: Json;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          slug: string;
          name: string;
          style_type: ChannelStyleType;
          tone_prompt: string;
          voice_id: string;
          character_manifest_json?: Json;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          slug?: string;
          name?: string;
          style_type?: ChannelStyleType;
          tone_prompt?: string;
          voice_id?: string;
          character_manifest_json?: Json;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      ideas_ledger: {
        Row: {
          id: string;
          channel_id: string;
          title: string;
          summary: string;
          source_url: string | null;
          status: IdeaStatus;
          created_at: string;
        };
        Insert: {
          id?: string;
          channel_id: string;
          title: string;
          summary?: string;
          source_url?: string | null;
          status?: IdeaStatus;
          created_at?: string;
        };
        Update: {
          id?: string;
          channel_id?: string;
          title?: string;
          summary?: string;
          source_url?: string | null;
          status?: IdeaStatus;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "ideas_ledger_channel_id_fkey";
            columns: ["channel_id"];
            isOneToOne: false;
            referencedRelation: "channels";
            referencedColumns: ["id"];
          },
        ];
      };
      episodes: {
        Row: {
          id: string;
          channel_id: string;
          episode_number: number;
          status: EpisodeStatus;
          hooks_json: Json;
          selected_script: string | null;
          dialogue_turns_json: Json | null;
          storyboard_json: Json;
          captions_json: Json;
          audio_url: string | null;
          video_url: string | null;
          hook_score: number;
          hype_score: number;
          error_count: number;
          revision_count: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          channel_id: string;
          episode_number: number;
          status?: EpisodeStatus;
          hooks_json?: Json;
          selected_script?: string | null;
          dialogue_turns_json?: Json | null;
          storyboard_json?: Json;
          captions_json?: Json;
          audio_url?: string | null;
          video_url?: string | null;
          hook_score?: number;
          hype_score?: number;
          error_count?: number;
          revision_count?: number;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          channel_id?: string;
          episode_number?: number;
          status?: EpisodeStatus;
          hooks_json?: Json;
          selected_script?: string | null;
          dialogue_turns_json?: Json | null;
          storyboard_json?: Json;
          captions_json?: Json;
          audio_url?: string | null;
          video_url?: string | null;
          hook_score?: number;
          hype_score?: number;
          error_count?: number;
          revision_count?: number;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "episodes_channel_id_fkey";
            columns: ["channel_id"];
            isOneToOne: false;
            referencedRelation: "channels";
            referencedColumns: ["id"];
          },
        ];
      };
      agent_states: {
        Row: {
          agent_id: DbAgentId;
          name: string;
          state: DbAgentState;
          bubble_text: string;
          current_episode_id: string | null;
          updated_at: string;
        };
        Insert: {
          agent_id: DbAgentId;
          name: string;
          state?: DbAgentState;
          bubble_text?: string;
          current_episode_id?: string | null;
          updated_at?: string;
        };
        Update: {
          agent_id?: DbAgentId;
          name?: string;
          state?: DbAgentState;
          bubble_text?: string;
          current_episode_id?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "agent_states_current_episode_id_fkey";
            columns: ["current_episode_id"];
            isOneToOne: false;
            referencedRelation: "episodes";
            referencedColumns: ["id"];
          },
        ];
      };
      worker_jobs: {
        Row: {
          id: string;
          episode_id: string;
          job_type: WorkerJobType;
          payload_json: Json;
          status: WorkerJobStatus;
          logs: string;
          locked_by: string | null;
          locked_at: string | null;
          heartbeat_at: string | null;
          attempts: number;
          max_attempts: number;
          last_error: string | null;
          fencing_token: number | null;
          finalized_fencing_token: number | null;
          finalized_by_worker_id: string | null;
          last_requeued_fencing_token: number | null;
          last_requeued_by_worker_id: string | null;
          config_snapshot_json: Json | null;
          fallback_count: number;
          provider_used: WorkerJobProvider | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          episode_id: string;
          job_type: WorkerJobType;
          payload_json?: Json;
          status?: WorkerJobStatus;
          logs?: string;
          locked_by?: string | null;
          locked_at?: string | null;
          heartbeat_at?: string | null;
          attempts?: number;
          max_attempts?: number;
          last_error?: string | null;
          fencing_token?: number | null;
          finalized_fencing_token?: number | null;
          finalized_by_worker_id?: string | null;
          last_requeued_fencing_token?: number | null;
          last_requeued_by_worker_id?: string | null;
          config_snapshot_json?: Json | null;
          fallback_count?: number;
          provider_used?: WorkerJobProvider | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          episode_id?: string;
          job_type?: WorkerJobType;
          payload_json?: Json;
          status?: WorkerJobStatus;
          logs?: string;
          locked_by?: string | null;
          locked_at?: string | null;
          heartbeat_at?: string | null;
          attempts?: number;
          max_attempts?: number;
          last_error?: string | null;
          fencing_token?: number | null;
          finalized_fencing_token?: number | null;
          finalized_by_worker_id?: string | null;
          last_requeued_fencing_token?: number | null;
          last_requeued_by_worker_id?: string | null;
          config_snapshot_json?: Json | null;
          fallback_count?: number;
          provider_used?: WorkerJobProvider | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "worker_jobs_episode_id_fkey";
            columns: ["episode_id"];
            isOneToOne: false;
            referencedRelation: "episodes";
            referencedColumns: ["id"];
          },
        ];
      };
      worker_resource_leases: {
        Row: {
          resource_key: WorkerResourceKey;
          status: WorkerResourceLeaseStatus;
          fencing_token: number;
          holder_worker_id: string | null;
          holder_job_id: string | null;
          lease_expires_at: string | null;
          quarantine_id: string | null;
          quarantine_epoch: number;
          quarantine_reason: string | null;
          quarantined_at: string | null;
          last_cleared_quarantine_id: string | null;
          last_cleared_epoch: number;
          last_cleared_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          resource_key: WorkerResourceKey;
          status?: WorkerResourceLeaseStatus;
          fencing_token?: number;
          holder_worker_id?: string | null;
          holder_job_id?: string | null;
          lease_expires_at?: string | null;
          quarantine_id?: string | null;
          quarantine_epoch?: number;
          quarantine_reason?: string | null;
          quarantined_at?: string | null;
          last_cleared_quarantine_id?: string | null;
          last_cleared_epoch?: number;
          last_cleared_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          resource_key?: WorkerResourceKey;
          status?: WorkerResourceLeaseStatus;
          fencing_token?: number;
          holder_worker_id?: string | null;
          holder_job_id?: string | null;
          lease_expires_at?: string | null;
          quarantine_id?: string | null;
          quarantine_epoch?: number;
          quarantine_reason?: string | null;
          quarantined_at?: string | null;
          last_cleared_quarantine_id?: string | null;
          last_cleared_epoch?: number;
          last_cleared_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "worker_resource_leases_holder_job_id_fkey";
            columns: ["holder_job_id"];
            isOneToOne: false;
            referencedRelation: "worker_jobs";
            referencedColumns: ["id"];
          },
        ];
      };
      worker_quarantine_audit_logs: {
        Row: {
          id: string;
          resource_key: WorkerResourceKey;
          quarantine_id: string;
          quarantine_epoch: number;
          reported_local_id: string | null;
          action: WorkerQuarantineAuditAction;
          actor: WorkerQuarantineAuditActor;
          actor_ref: string;
          reason: string;
          previous_quarantine_reason: string | null;
          fencing_token: number | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          resource_key: WorkerResourceKey;
          quarantine_id: string;
          quarantine_epoch: number;
          reported_local_id?: string | null;
          action: WorkerQuarantineAuditAction;
          actor: WorkerQuarantineAuditActor;
          actor_ref: string;
          reason: string;
          previous_quarantine_reason?: string | null;
          fencing_token?: number | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          resource_key?: WorkerResourceKey;
          quarantine_id?: string;
          quarantine_epoch?: number;
          reported_local_id?: string | null;
          action?: WorkerQuarantineAuditAction;
          actor?: WorkerQuarantineAuditActor;
          actor_ref?: string;
          reason?: string;
          previous_quarantine_reason?: string | null;
          fencing_token?: number | null;
          created_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "worker_quarantine_audit_logs_resource_key_fkey";
            columns: ["resource_key"];
            isOneToOne: false;
            referencedRelation: "worker_resource_leases";
            referencedColumns: ["resource_key"];
          },
        ];
      };
      worker_presence: {
        Row: {
          worker_id: string;
          reported_status: WorkerPresenceStatus;
          quarantined: boolean;
          last_seen_at: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          worker_id: string;
          reported_status?: WorkerPresenceStatus;
          quarantined?: boolean;
          last_seen_at?: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          worker_id?: string;
          reported_status?: WorkerPresenceStatus;
          quarantined?: boolean;
          last_seen_at?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      worker_fallback_policy: {
        Row: {
          policy_key: WorkerFallbackPolicyKey;
          per_provider_timeout_seconds: number;
          provider_count: number;
          nominal_http_budget_seconds: number;
          default_lease_ttl_seconds: number;
          grace_period_seconds: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          policy_key?: WorkerFallbackPolicyKey;
          per_provider_timeout_seconds?: number;
          provider_count?: number;
          default_lease_ttl_seconds?: number;
          grace_period_seconds?: number;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          policy_key?: WorkerFallbackPolicyKey;
          per_provider_timeout_seconds?: number;
          provider_count?: number;
          default_lease_ttl_seconds?: number;
          grace_period_seconds?: number;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      worker_fallback_attempts: {
        Row: {
          attempt_id: string;
          job_id: string;
          episode_id: string;
          agent_id: "nolan" | "tifa" | "rohan" | "evelyn";
          attempt_number: number;
          fencing_token: number;
          idempotency_key: string;
          status: WorkerFallbackAttemptStatus;
          provider_termination_state: WorkerFallbackTerminationState;
          ceo_session_ref: string;
          ceo_approval_reason: string;
          provider_used: WorkerFallbackProvider | null;
          per_provider_timeout_seconds: number;
          provider_count: number;
          nominal_http_budget_seconds: number;
          grace_period_seconds: number;
          lease_expires_at: string;
          drain_until: string | null;
          heartbeat_at: string;
          result_json: Json | null;
          error_code: string | null;
          error_message: string | null;
          claimed_at: string;
          started_at: string | null;
          finished_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          attempt_id?: string;
          job_id: string;
          episode_id: string;
          agent_id: "nolan" | "tifa" | "rohan" | "evelyn";
          attempt_number: number;
          fencing_token: number;
          idempotency_key: string;
          status: WorkerFallbackAttemptStatus;
          provider_termination_state?: WorkerFallbackTerminationState;
          ceo_session_ref: string;
          ceo_approval_reason: string;
          provider_used?: WorkerFallbackProvider | null;
          per_provider_timeout_seconds: number;
          provider_count: number;
          nominal_http_budget_seconds: number;
          grace_period_seconds: number;
          lease_expires_at: string;
          drain_until?: string | null;
          heartbeat_at?: string;
          result_json?: Json | null;
          error_code?: string | null;
          error_message?: string | null;
          claimed_at?: string;
          started_at?: string | null;
          finished_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          attempt_id?: string;
          job_id?: string;
          episode_id?: string;
          agent_id?: "nolan" | "tifa" | "rohan" | "evelyn";
          attempt_number?: number;
          fencing_token?: number;
          idempotency_key?: string;
          status?: WorkerFallbackAttemptStatus;
          provider_termination_state?: WorkerFallbackTerminationState;
          ceo_session_ref?: string;
          ceo_approval_reason?: string;
          provider_used?: WorkerFallbackProvider | null;
          per_provider_timeout_seconds?: number;
          provider_count?: number;
          nominal_http_budget_seconds?: number;
          grace_period_seconds?: number;
          lease_expires_at?: string;
          drain_until?: string | null;
          heartbeat_at?: string;
          result_json?: Json | null;
          error_code?: string | null;
          error_message?: string | null;
          claimed_at?: string;
          started_at?: string | null;
          finished_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "worker_fallback_attempts_job_id_fkey";
            columns: ["job_id"];
            isOneToOne: false;
            referencedRelation: "worker_jobs";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "worker_fallback_attempts_episode_id_fkey";
            columns: ["episode_id"];
            isOneToOne: false;
            referencedRelation: "episodes";
            referencedColumns: ["id"];
          },
        ];
      };
    };
    Views: Record<string, never>;
    Functions: {
      studio_start_mission: {
        Args: { p_channel_slug: string };
        Returns: Json;
      };
      studio_approve_episode: {
        Args: { p_episode_id: string };
        Returns: Json;
      };
      studio_request_revision: {
        Args: { p_episode_id: string };
        Returns: Json;
      };
      studio_reset_agents_idle: {
        Args: Record<string, never>;
        Returns: Json;
      };
      worker_enqueue_job: {
        Args: {
          p_episode_id: string;
          p_job_type: string;
          p_payload_json?: Json;
          p_channel_slug?: string | null;
          p_max_attempts?: number;
        };
        Returns: Json;
      };
      worker_claim_light_job: {
        Args: {
          p_worker_id: string;
          p_job_types?: string[];
        };
        Returns: Json;
      };
      worker_claim_next_job: {
        Args: {
          p_worker_id: string;
          p_job_types?: string[];
        };
        Returns: Json;
      };
      worker_claim_heavy_job: {
        Args: {
          p_worker_id: string;
          p_job_types?: string[];
          p_lease_ttl_seconds?: number;
        };
        Returns: Json;
      };
      worker_heartbeat_job: {
        Args: {
          p_job_id: string;
          p_worker_id: string;
          p_log_line?: string | null;
        };
        Returns: Json;
      };
      worker_heartbeat_heavy_job: {
        Args: {
          p_job_id: string;
          p_worker_id: string;
          p_fencing_token: number;
          p_lease_ttl_seconds?: number;
          p_log_line?: string | null;
        };
        Returns: Json;
      };
      worker_complete_job: {
        Args: {
          p_job_id: string;
          p_worker_id: string;
          p_result_json?: Json;
          p_log_line?: string | null;
        };
        Returns: Json;
      };
      worker_complete_render_job: {
        Args: {
          p_job_id: string;
          p_worker_id: string;
          p_fencing_token: number;
          p_video_url: string;
          p_process_confirmed_stopped: boolean;
          p_result_json?: Json;
          p_log_line?: string | null;
        };
        Returns: Json;
      };
      worker_complete_ai_text_job: {
        Args: {
          p_job_id: string;
          p_worker_id: string;
          p_fencing_token: number;
          p_result_json: Json;
          p_process_confirmed_stopped: boolean;
          p_provider_used?: string;
          p_log_line?: string | null;
        };
        Returns: Json;
      };
      worker_complete_ai_text_job_atomic: {
        Args: {
          p_job_id: string;
          p_worker_id: string;
          p_fencing_token: number;
          p_result_json: Json;
          p_domain_payload_json: Json;
          p_process_confirmed_stopped: boolean;
          p_provider_used?: string;
          p_log_line?: string | null;
        };
        Returns: Json;
      };
      worker_fail_job: {
        Args: {
          p_job_id: string;
          p_worker_id: string;
          p_error: string;
          p_retryable?: boolean;
          p_log_line?: string | null;
        };
        Returns: Json;
      };
      worker_fail_heavy_job: {
        Args: {
          p_job_id: string;
          p_worker_id: string;
          p_fencing_token: number;
          p_error: string;
          p_error_code?: string | null;
          p_retryable?: boolean;
          p_process_confirmed_stopped?: boolean;
          p_log_line?: string | null;
        };
        Returns: Json;
      };
      worker_cancel_job: {
        Args: {
          p_job_id: string;
          p_reason?: string | null;
        };
        Returns: Json;
      };
      worker_recover_stale_jobs: {
        Args: {
          p_lease_timeout_seconds?: number;
        };
        Returns: Json;
      };
      worker_report_quarantine: {
        Args: {
          p_worker_id: string;
          p_quarantine_id: string;
          p_reason: string;
          p_fencing_token?: number | null;
        };
        Returns: Json;
      };
      studio_clear_quarantine: {
        Args: {
          p_expected_quarantine_id: string;
          p_expected_epoch: number;
          p_reason: string;
          p_confirmed_processes_stopped: boolean;
          p_ceo_session_ref: string;
        };
        Returns: Json;
      };
      worker_get_job_finalization_status: {
        Args: {
          p_job_id: string;
          p_worker_id: string;
          p_fencing_token: number;
        };
        Returns: Json;
      };
      worker_report_presence: {
        Args: {
          p_worker_id: string;
          p_status?: WorkerPresenceStatus;
          p_quarantined?: boolean;
        };
        Returns: Json;
      };
      worker_get_presence_status: {
        Args: {
          p_worker_id?: string | null;
          p_offline_threshold_seconds?: number;
        };
        Returns: Json;
      };
      studio_claim_manual_fallback: {
        Args: {
          p_job_id: string;
          p_idempotency_key: string;
          p_ceo_fallback_approved: boolean;
          p_ceo_session_ref: string;
          p_reason: string;
          p_lease_ttl_seconds?: number | null;
        };
        Returns: Json;
      };
      studio_mark_manual_fallback_running: {
        Args: {
          p_attempt_id: string;
          p_job_id: string;
          p_fencing_token: number;
          p_idempotency_key: string;
        };
        Returns: Json;
      };
      studio_renew_manual_fallback_lease: {
        Args: {
          p_attempt_id: string;
          p_job_id: string;
          p_fencing_token: number;
          p_lease_ttl_seconds?: number | null;
        };
        Returns: Json;
      };
      studio_complete_manual_fallback_atomic: {
        Args: {
          p_attempt_id: string;
          p_job_id: string;
          p_fencing_token: number;
          p_idempotency_key: string;
          p_provider_used: WorkerFallbackProvider;
          p_result_json: Json;
          p_domain_payload_json: Json;
        };
        Returns: Json;
      };
      studio_fail_manual_fallback_attempt: {
        Args: {
          p_attempt_id: string;
          p_job_id: string;
          p_fencing_token: number;
          p_idempotency_key: string;
          p_error_code: string;
          p_error_message: string;
          p_provider_termination_confirmed?: boolean;
        };
        Returns: Json;
      };
      studio_recover_stale_manual_fallbacks: {
        Args: Record<string, never>;
        Returns: Json;
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
}
