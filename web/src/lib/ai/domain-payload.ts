import "server-only";
import {
  toSerializedPlatformCaptions,
  validateEvelynOutput,
  validateNolanOutput,
  validateRohanOutput,
  validateTifaOutput,
} from "@/lib/ai/contracts/validators";
import { AI_TEXT_AGENT_IDS, type AiTextAgentId } from "@/lib/ai/snapshot-builder";
import type { Json } from "@/lib/supabase/types";
import { isPlainObject, isUuidString } from "@/lib/worker-auth";

const ALLOWED_CHANNEL_SLUGS = new Set(["distriklol", "lunavault"]);

export type DomainPayloadValidationResult =
  | { ok: true; domainPayload: Record<string, Json> }
  | {
      ok: false;
      status: 400 | 409;
      code: "VALIDATION_FAILED" | "CONFLICT_DUPLICATE_IDEAS";
      error: string;
    };

function readStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items: string[] = [];
  for (const entry of value) {
    if (typeof entry === "string" && entry.trim().length > 0) {
      items.push(entry.trim());
    }
  }
  return items;
}

function readTargetDurationSec(
  value: unknown
): { min: number; max: number } | undefined {
  if (!isPlainObject(value)) return undefined;
  const min =
    typeof value.min === "number" && Number.isFinite(value.min)
      ? value.min
      : null;
  const max =
    typeof value.max === "number" && Number.isFinite(value.max)
      ? value.max
      : null;
  if (min === null || max === null) return undefined;
  return { min, max };
}

/**
 * Resolves the trusted AI Text agent ID strictly from server-stored job metadata
 * (`payload_json` and `config_snapshot_json`). Fails closed (`null`) if neither
 * carries a valid agent ID or if both exist and disagree.
 */
export function resolveTrustedAgentId(
  payloadJson: unknown,
  snapshotJson: unknown
): AiTextAgentId | null {
  const fromPayload =
    isPlainObject(payloadJson) && typeof payloadJson.agent_id === "string"
      ? payloadJson.agent_id.trim().toLowerCase()
      : "";
  const fromSnapshot =
    isPlainObject(snapshotJson) && typeof snapshotJson.agent_id === "string"
      ? snapshotJson.agent_id.trim().toLowerCase()
      : "";

  const candidate = fromPayload || fromSnapshot;
  if (!AI_TEXT_AGENT_IDS.has(candidate as AiTextAgentId)) {
    return null;
  }
  // If both exist and disagree, fail closed
  if (fromPayload && fromSnapshot && fromPayload !== fromSnapshot) {
    return null;
  }
  return candidate as AiTextAgentId;
}

/**
 * Validates candidate AI Text output against `validators.ts` using the trusted
 * immutable `config_snapshot_json` and maps it into the exact domain payload
 * shape expected by Migration 007 (`worker_complete_ai_text_job_atomic`) and
 * Migration 008 (`studio_complete_manual_fallback_atomic`).
 */
export function buildValidatedDomainPayload(
  agentId: AiTextAgentId,
  candidateOutput: unknown,
  snapshotJson: unknown
): DomainPayloadValidationResult {
  if (!isPlainObject(snapshotJson)) {
    return {
      ok: false,
      status: 400,
      code: "VALIDATION_FAILED",
      error: "config_snapshot_json pekerjaan tidak valid atau kosong.",
    };
  }

  const snapshot = snapshotJson;
  const validationOptions = isPlainObject(snapshot.validation_options)
    ? snapshot.validation_options
    : null;
  const domainContext = isPlainObject(snapshot.domain_context)
    ? snapshot.domain_context
    : {};

  if (agentId === "nolan") {
    if (!validationOptions) {
      return {
        ok: false,
        status: 400,
        code: "VALIDATION_FAILED",
        error: "Snapshot Nolan wajib memuat validation_options yang valid.",
      };
    }

    const existingIdeaTitles = readStringArray(
      validationOptions.existingIdeaTitles
    );
    const hasProvidedSource =
      typeof validationOptions.hasProvidedSource === "boolean"
        ? validationOptions.hasProvidedSource
        : typeof domainContext.has_provided_source === "boolean"
          ? domainContext.has_provided_source
          : null;

    if (hasProvidedSource === null) {
      return {
        ok: false,
        status: 400,
        code: "VALIDATION_FAILED",
        error:
          "Snapshot Nolan tidak lengkap: hasProvidedSource wajib tersedia untuk menjaga proteksi sumber.",
      };
    }

    const validation = validateNolanOutput(candidateOutput, {
      ...(existingIdeaTitles ? { existingIdeaTitles } : {}),
      hasProvidedSource,
    });

    if (!validation.valid) {
      return {
        ok: false,
        status: 400,
        code: "VALIDATION_FAILED",
        error:
          validation.reason ??
          "Output agent AI Text tidak memenuhi skema validasi.",
      };
    }

    const nonDuplicateIdeas = validation.value.ideas.filter(
      (item) => !item.duplicateCheck.isPotentialDuplicate
    );
    if (nonDuplicateIdeas.length === 0) {
      return {
        ok: false,
        status: 409,
        code: "CONFLICT_DUPLICATE_IDEAS",
        error:
          "Seluruh ide hasil Nolan terdeteksi sebagai duplikat dari riwayat ide yang sudah ada.",
      };
    }

    return {
      ok: true,
      domainPayload: {
        agent_id: "nolan",
        ideas: nonDuplicateIdeas.map((item) => ({
          title: item.title,
          summary: item.summary,
          source_url: item.sourceReference,
        })),
      },
    };
  }

  if (agentId === "tifa") {
    const targetDurationSec = validationOptions
      ? readTargetDurationSec(validationOptions.targetDurationSec)
      : undefined;
    const channelSlug =
      typeof domainContext.channel_slug === "string"
        ? domainContext.channel_slug
        : undefined;
    const validation = validateTifaOutput(candidateOutput, {
      ...(targetDurationSec ? { targetDurationSec } : {}),
      ...(channelSlug ? { channelSlug } : {}),
    });

    if (!validation.valid) {
      return {
        ok: false,
        status: 400,
        code: "VALIDATION_FAILED",
        error:
          validation.reason ??
          "Output agent AI Text tidak memenuhi skema validasi.",
      };
    }

    const rawIdeaId = domainContext.idea_id;
    const ideaId = isUuidString(rawIdeaId) ? rawIdeaId.trim() : null;
    const isDistriklol = channelSlug?.trim().toLowerCase() === "distriklol";
    const dialogueTurnsJson: Json | null =
      isDistriklol && validation.value.dialogueTurns
        ? validation.value.dialogueTurns.map((turn) => ({
            speaker: turn.speaker,
            text: turn.text,
          }))
        : null;

    return {
      ok: true,
      domainPayload: {
        agent_id: "tifa",
        hooks_json: validation.value.hooks as unknown as Json,
        selected_script: validation.value.fullScript,
        ...(dialogueTurnsJson !== null
          ? { dialogue_turns_json: dialogueTurnsJson }
          : {}),
        hook_score: validation.value.hookScore,
        hype_score: validation.value.hypeScore,
        ...(ideaId ? { idea_id: ideaId } : {}),
      },
    };
  }

  if (agentId === "rohan") {
    if (!validationOptions) {
      return {
        ok: false,
        status: 400,
        code: "VALIDATION_FAILED",
        error: "Snapshot Rohan wajib memuat validation_options yang valid.",
      };
    }

    const allowedCharacters = readStringArray(
      validationOptions.allowedCharacters
    );
    if (!allowedCharacters || allowedCharacters.length === 0) {
      return {
        ok: false,
        status: 400,
        code: "VALIDATION_FAILED",
        error:
          "Snapshot Rohan wajib memuat daftar allowedCharacters yang non-kosong.",
      };
    }

    const channelSlug =
      typeof validationOptions.channelSlug === "string"
        ? validationOptions.channelSlug.trim().toLowerCase()
        : typeof snapshot.channel_slug === "string"
          ? snapshot.channel_slug.trim().toLowerCase()
          : "";
    if (!ALLOWED_CHANNEL_SLUGS.has(channelSlug)) {
      return {
        ok: false,
        status: 400,
        code: "VALIDATION_FAILED",
        error:
          "Snapshot Rohan wajib memuat channelSlug yang valid (distriklol atau lunavault).",
      };
    }

    const validation = validateRohanOutput(candidateOutput, {
      allowedCharacters,
      channelSlug,
    });

    if (!validation.valid) {
      return {
        ok: false,
        status: 400,
        code: "VALIDATION_FAILED",
        error:
          validation.reason ??
          "Output agent AI Text tidak memenuhi skema validasi.",
      };
    }

    return {
      ok: true,
      domainPayload: {
        agent_id: "rohan",
        storyboard_json: validation.value.scenes as unknown as Json,
      },
    };
  }

  // Evelyn
  const validation = validateEvelynOutput(candidateOutput);
  if (!validation.valid) {
    return {
      ok: false,
      status: 400,
      code: "VALIDATION_FAILED",
      error:
        validation.reason ??
        "Output agent AI Text tidak memenuhi skema validasi.",
    };
  }

  return {
    ok: true,
    domainPayload: {
      agent_id: "evelyn",
      captions_json: toSerializedPlatformCaptions(
        validation.value
      ) as unknown as Json,
    },
  };
}
