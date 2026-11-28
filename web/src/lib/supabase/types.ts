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
export type WorkerJobType = "yt_dlp" | "audio" | "render";
export type WorkerJobStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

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
      worker_claim_next_job: {
        Args: {
          p_worker_id: string;
          p_job_types?: string[];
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
      worker_complete_job: {
        Args: {
          p_job_id: string;
          p_worker_id: string;
          p_result_json?: Json;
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
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
}
