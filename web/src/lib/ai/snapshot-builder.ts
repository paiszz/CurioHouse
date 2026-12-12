import "server-only";
import {
  buildEvelynPrompt,
  buildNolanPrompt,
  buildRohanPrompt,
  buildTifaPrompt,
} from "@/lib/ai/contracts/prompts";
import {
  validateEvelynInput,
  validateNolanInput,
  validateRohanInput,
  validateTifaInput,
} from "@/lib/ai/contracts/validators";
import type {
  ChannelDna,
  EvelynInput,
  NolanInput,
  PromptPair,
  RohanInput,
  TifaInput,
} from "@/lib/ai/contracts/types";
import type { Json } from "@/lib/supabase/types";

export type AiTextAgentId = "nolan" | "tifa" | "rohan" | "evelyn";

export const AI_TEXT_AGENT_IDS = new Set<AiTextAgentId>([
  "nolan",
  "tifa",
  "rohan",
  "evelyn",
]);

export const DEFAULT_AI_TEXT_MODEL = "DEFAULT" as const;
export const AI_TEXT_SNAPSHOT_VERSION = 1 as const;

const DEFAULT_GENERATION_TIMEOUT_SEC = 90;
const DEFAULT_STARTUP_TIMEOUT_SEC = 20;
const DEFAULT_OUTER_TIMEOUT_SEC = 120;

const ALLOWED_CHANNEL_SLUGS = new Set<"distriklol" | "lunavault">([
  "distriklol",
  "lunavault",
]);

const FORBIDDEN_SECRET_KEY_PATTERN =
  /(api[_-]?key|secret|token|cookie|authorization|password|credential)/i;

export class SnapshotBuilderError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "SnapshotBuilderError";
    this.code = code;
  }
}

export interface AiTextConfigSnapshot {
  readonly snapshot_version: typeof AI_TEXT_SNAPSHOT_VERSION;
  readonly agent_id: AiTextAgentId;
  readonly channel_slug: "distriklol" | "lunavault";
  readonly model: typeof DEFAULT_AI_TEXT_MODEL;
  readonly system_prompt: string;
  readonly user_prompt: string;
  readonly prompt: string;
  readonly validation_options: Readonly<Record<string, Json>>;
  readonly domain_context: Readonly<Record<string, Json>>;
  readonly generation_timeout_sec: number;
  readonly startup_timeout_sec: number;
  readonly outer_timeout_sec: number;
  readonly created_at: string;
}

export type BuildAiTextSnapshotParams =
  | {
      agentId: "nolan";
      channelId: string;
      input: NolanInput;
      now?: Date;
    }
  | {
      agentId: "tifa";
      channelId: string;
      ideaId?: string | null;
      input: TifaInput;
      now?: Date;
    }
  | {
      agentId: "rohan";
      channelId: string;
      input: RohanInput;
      now?: Date;
    }
  | {
      agentId: "evelyn";
      channelId: string;
      input: EvelynInput;
      now?: Date;
    };

function assertNoForbiddenSecretKeys(value: unknown, path = "snapshot"): void {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoForbiddenSecretKeys(value[i], `${path}[${i}]`);
    }
    return;
  }

  if (value && typeof value === "object") {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_SECRET_KEY_PATTERN.test(key)) {
        throw new SnapshotBuilderError(
          "FORBIDDEN_SNAPSHOT_KEY",
          `Snapshot tidak boleh mengandung field sensitif: ${path}.${key}`
        );
      }
      assertNoForbiddenSecretKeys(nested, `${path}.${key}`);
    }
  }
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const nested of Object.values(value as Record<string, unknown>)) {
      if (nested && typeof nested === "object" && !Object.isFrozen(nested)) {
        deepFreeze(nested);
      }
    }
  }
  return value;
}

function normalizeChannelSlug(dna: ChannelDna): "distriklol" | "lunavault" {
  const slug = typeof dna?.slug === "string" ? dna.slug.trim().toLowerCase() : "";
  if (!ALLOWED_CHANNEL_SLUGS.has(slug as "distriklol" | "lunavault")) {
    throw new SnapshotBuilderError(
      "INVALID_CHANNEL_SLUG",
      "Slug channel tidak valid untuk pembuatan snapshot AI Text."
    );
  }
  return slug as "distriklol" | "lunavault";
}

function assertNonEmptyPromptPair(pair: PromptPair, agentId: AiTextAgentId): {
  systemPrompt: string;
  userPrompt: string;
  combinedPrompt: string;
} {
  const systemPrompt =
    typeof pair?.systemPrompt === "string" ? pair.systemPrompt.trim() : "";
  const userPrompt =
    typeof pair?.userPrompt === "string" ? pair.userPrompt.trim() : "";

  if (!systemPrompt || !userPrompt) {
    throw new SnapshotBuilderError(
      "EMPTY_SSOT_PROMPT",
      `Prompt SSOT untuk agent '${agentId}' tidak boleh kosong.`
    );
  }

  return {
    systemPrompt,
    userPrompt,
    combinedPrompt: `${systemPrompt}\n\n${userPrompt}`,
  };
}

/**
 * Builds an immutable `config_snapshot_json` strictly from Web Studio's
 * `prompts.ts` Single Source of Truth (SSOT).
 *
 * Security & architecture invariants:
 * - Server-only (`import "server-only"`).
 * - Model is always `"DEFAULT"` (never hardcoded to a specific provider model).
 * - Never reads `process.env` or embeds secrets, API keys, tokens, or cookies.
 * - Fails closed when agent input or SSOT prompts are invalid/empty.
 * - Returns a deep-cloned, deep-frozen object so post-build mutation is impossible.
 */
export function buildAiTextConfigSnapshot(
  params: BuildAiTextSnapshotParams
): Readonly<AiTextConfigSnapshot> {
  if (typeof window !== "undefined") {
    throw new SnapshotBuilderError(
      "SERVER_ONLY",
      "buildAiTextConfigSnapshot hanya boleh dijalankan di server."
    );
  }

  const channelId =
    typeof params.channelId === "string" ? params.channelId.trim() : "";
  if (!channelId) {
    throw new SnapshotBuilderError(
      "INVALID_CHANNEL_ID",
      "channelId wajib diisi untuk pembuatan snapshot AI Text."
    );
  }

  const createdAt = (params.now ?? new Date()).toISOString();

  let channelSlug: "distriklol" | "lunavault";
  let promptPair: PromptPair;
  let validationOptions: Record<string, Json>;
  let domainContext: Record<string, Json>;

  switch (params.agentId) {
    case "nolan": {
      const check = validateNolanInput(params.input);
      if (!check.valid) {
        throw new SnapshotBuilderError("INVALID_NOLAN_INPUT", check.reason);
      }
      channelSlug = normalizeChannelSlug(params.input.channelDna);
      promptPair = buildNolanPrompt(params.input);

      const existingIdeaTitles = params.input.existingIdeaHistory
        .map((item) => item.title.trim())
        .filter((title) => title.length > 0);
      const hasProvidedSource = Boolean(
        params.input.topicOrReference?.sourceUrl?.trim() ||
          params.input.topicOrReference?.referenceNotes?.trim()
      );

      validationOptions = {
        channelSlug,
        existingIdeaTitles,
        hasProvidedSource,
      };
      domainContext = {
        channel_id: channelId,
        channel_slug: channelSlug,
        has_provided_source: hasProvidedSource,
      };
      break;
    }

    case "tifa": {
      const check = validateTifaInput(params.input);
      if (!check.valid) {
        throw new SnapshotBuilderError("INVALID_TIFA_INPUT", check.reason);
      }
      channelSlug = normalizeChannelSlug(params.input.channelDna);
      promptPair = buildTifaPrompt(params.input);

      const minDur = params.input.targetDurationSec?.min ?? 45;
      const maxDur = params.input.targetDurationSec?.max ?? 60;
      const ideaId =
        typeof params.ideaId === "string" && params.ideaId.trim().length > 0
          ? params.ideaId.trim()
          : null;

      validationOptions = {
        channelSlug,
        targetDurationSec: {
          min: minDur,
          max: maxDur,
        },
      };
      domainContext = {
        channel_id: channelId,
        channel_slug: channelSlug,
        idea_id: ideaId,
      };
      break;
    }

    case "rohan": {
      const check = validateRohanInput(params.input);
      if (!check.valid) {
        throw new SnapshotBuilderError("INVALID_ROHAN_INPUT", check.reason);
      }
      channelSlug = normalizeChannelSlug(params.input.channelDna);
      promptPair = buildRohanPrompt(params.input);

      const allowedCharacters = params.input.availableAssets.characters
        .map((c) => c.trim())
        .filter((c) => c.length > 0);
      if (allowedCharacters.length === 0) {
        throw new SnapshotBuilderError(
          "INVALID_ROHAN_INPUT",
          "Daftar karakter Rohan tidak boleh kosong."
        );
      }

      validationOptions = {
        channelSlug,
        allowedCharacters,
      };
      domainContext = {
        channel_id: channelId,
        channel_slug: channelSlug,
      };
      break;
    }

    case "evelyn": {
      const check = validateEvelynInput(params.input);
      if (!check.valid) {
        throw new SnapshotBuilderError("INVALID_EVELYN_INPUT", check.reason);
      }
      channelSlug = normalizeChannelSlug(params.input.channelDna);
      promptPair = buildEvelynPrompt(params.input);

      validationOptions = {
        channelSlug,
      };
      domainContext = {
        channel_id: channelId,
        channel_slug: channelSlug,
      };
      break;
    }

    default: {
      throw new SnapshotBuilderError(
        "INVALID_AGENT_ID",
        "Agent AI Text tidak dikenali."
      );
    }
  }

  const { systemPrompt, userPrompt, combinedPrompt } = assertNonEmptyPromptPair(
    promptPair,
    params.agentId
  );

  // Clone via JSON round-trip to detach from all caller references & guarantee pure JSON compatibility
  const rawSnapshot: AiTextConfigSnapshot = JSON.parse(
    JSON.stringify({
      snapshot_version: AI_TEXT_SNAPSHOT_VERSION,
      agent_id: params.agentId,
      channel_slug: channelSlug,
      model: DEFAULT_AI_TEXT_MODEL,
      system_prompt: systemPrompt,
      user_prompt: userPrompt,
      prompt: combinedPrompt,
      validation_options: validationOptions,
      domain_context: domainContext,
      generation_timeout_sec: DEFAULT_GENERATION_TIMEOUT_SEC,
      startup_timeout_sec: DEFAULT_STARTUP_TIMEOUT_SEC,
      outer_timeout_sec: DEFAULT_OUTER_TIMEOUT_SEC,
      created_at: createdAt,
    })
  ) as AiTextConfigSnapshot;

  assertNoForbiddenSecretKeys(rawSnapshot);
  return deepFreeze(rawSnapshot);
}
