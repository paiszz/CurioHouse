import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ChannelDna } from "@/lib/ai/contracts/types";
import type { generateStructuredJson } from "@/lib/ai/router";
import type {
  fetchStudioSnapshot,
  StudioSnapshotDto,
} from "@/lib/supabase/studio-repository";
import type {
  Database,
  DbAgentId,
  DbAgentState,
} from "@/lib/supabase/types";

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const ALLOWED_CHANNEL_SLUGS = new Set(["distriklol", "lunavault"]);

export type ChannelRow = Database["public"]["Tables"]["channels"]["Row"];

export interface AiAgentDependencies {
  supabase?: SupabaseClient<Database>;
  generateJson?: typeof generateStructuredJson;
  fetchSnapshot?: typeof fetchStudioSnapshot;
}

export function mapChannelRowToDna(row: ChannelRow): ChannelDna {
  return {
    slug: row.slug,
    name: row.name,
    styleType: row.style_type,
    tonePrompt: row.tone_prompt,
    voiceId: row.voice_id,
    characterManifest: row.character_manifest_json,
  };
}

export function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function normalizeTitleKey(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Safely updates `public.agent_states` and returns an explicit boolean indicating
 * whether the database update actually succeeded.
 *
 * - Inspects Supabase `{ error }` (PostgREST does not throw on DB errors).
 * - Catches thrown runtime/network exceptions.
 * - Logs only safe, non-sensitive diagnostics (no keys, tokens, or prompts).
 */
export async function updateAgentStateSafely(
  supabase: SupabaseClient<Database>,
  agentId: DbAgentId,
  patch: {
    state: DbAgentState;
    bubble_text: string;
    current_episode_id?: string | null;
  }
): Promise<boolean> {
  try {
    const { error } = await supabase
      .from("agent_states")
      .update(patch)
      .eq("agent_id", agentId);

    if (error) {
      console.error(
        `[ai/agents] Failed to update agent_states (${agentId} -> ${patch.state}):`,
        error.code ?? "DB_ERROR"
      );
      return false;
    }

    return true;
  } catch (err) {
    console.error(
      `[ai/agents] Exception updating agent_states (${agentId} -> ${patch.state}):`,
      err instanceof Error ? err.name : "UNKNOWN_ERROR"
    );
    return false;
  }
}

/**
 * Fetches a post-commit studio snapshot without failing an already-persisted
 * workflow if the read-only snapshot refresh encounters an error.
 */
export async function fetchSnapshotSafely(
  fetchSnapshot: typeof fetchStudioSnapshot,
  agentLabel: string
): Promise<{
  snapshot: StudioSnapshotDto | null;
  snapshotUnavailable: boolean;
}> {
  try {
    const snapshot = await fetchSnapshot();
    return { snapshot, snapshotUnavailable: false };
  } catch (err) {
    console.error(
      `[ai/${agentLabel}] Post-commit snapshot refresh failed:`,
      err instanceof Error ? err.name : "UNKNOWN_ERROR"
    );
    return { snapshot: null, snapshotUnavailable: true };
  }
}
