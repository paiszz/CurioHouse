"""Worker handler for `ai_text` jobs using `AntigravityCliBridge` and strict schemas.

Milestone 3.5B.3:
- Uses `AntigravityCliBridge` as the sole execution path (ZERO automatic 3-tier
  API fallback).
- Consumes `config_snapshot_json` from `ClaimedJob` as the sole source of prompts
  and generation settings (Web Studio `prompts.ts` remains SSOT; Worker NEVER
  fabricates or falls back to local prompts).
- Calls `bridge.generate()` strictly ONCE per job execution (ZERO CLI retries on
  validation failure).
- Maps validation failures (`INVALID_JSON`, `SCHEMA_MISMATCH`, or Python domain
  validator failure) to `ValidationFailedError` (subclass of `PermanentJobError`,
  strictly 0 retries).
- Maps containment/termination failures (`TERMINATION_FAILED`, `JOB_ASSIGN_FAILED`)
  to `ProcessTerminationError` (fail-closed quarantine).
- Never mutates episode status directly and never bypasses Owner approval.

PROVISIONAL `config_snapshot_json` CONTRACT (pending Web Studio Phase 3.5C producer):
{
    "agent_id": "nolan" | "tifa" | "rohan" | "evelyn",
    "system_prompt": "<string>" (or "systemPrompt"),   # paired with user_prompt / userPrompt
    "user_prompt": "<string>" (or "userPrompt"),       # OR pre-assembled "prompt": "<string>"
    "model": "DEFAULT" | "<explicit-model-slug>",      # optional, defaults to "DEFAULT"
    "effort": "low" | "medium" | "high" | "xhigh" | "max" | null,  # optional
    "json_schema": { ... } | null,                     # optional; defaults to agent schema
    "validation_options": { ... } | null,              # optional (existingIdeaTitles, etc.)
    "generation_timeout_sec": 90,                      # optional
    "startup_timeout_sec": 20.0,                       # optional
    "outer_timeout_sec": 120.0                         # optional
}
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Mapping, Protocol

from worker.src.ai_text.schemas import (
    ALLOWED_AI_TEXT_AGENTS,
    get_agent_json_schema,
    validate_agent_output,
)
from worker.src.antigravity.bridge import AntigravityCliBridge
from worker.src.antigravity.process_runner import LeaseCheckCallback
from worker.src.antigravity.types import (
    AntigravityGenerateRequest,
    AntigravityGenerateResult,
    BridgeErrorCode,
)
from worker.src.dispatcher import JobExecutionContext
from worker.src.errors import (
    JobTimeoutError,
    LeaseLostError,
    PermanentJobError,
    ProcessTerminationError,
    RetryableJobError,
    ValidationFailedError,
)
from worker.src.logging_utils import redact_secrets

DEFAULT_MODEL_SENTINEL = "DEFAULT"
DEFAULT_PROVIDER_USED = "antigravity_cli"

_VALIDATION_BRIDGE_ERRORS = frozenset(
    {
        BridgeErrorCode.INVALID_JSON,
        BridgeErrorCode.SCHEMA_MISMATCH,
    }
)
_TERMINATION_BRIDGE_ERRORS = frozenset(
    {
        BridgeErrorCode.TERMINATION_FAILED,
        BridgeErrorCode.JOB_ASSIGN_FAILED,
    }
)
_PERMANENT_BRIDGE_ERRORS = frozenset(
    {
        BridgeErrorCode.GUARDRAIL_VIOLATION,
        BridgeErrorCode.CLI_NOT_FOUND,
        BridgeErrorCode.AUTH_REQUIRED,
        BridgeErrorCode.INVALID_MODEL,
        BridgeErrorCode.INVALID_REQUEST,
    }
)
_TIMEOUT_BRIDGE_ERRORS = frozenset(
    {
        BridgeErrorCode.STARTUP_TIMEOUT,
        BridgeErrorCode.CLI_TIMEOUT,
        BridgeErrorCode.OUTER_TIMEOUT,
    }
)
_RETRYABLE_BRIDGE_ERRORS = frozenset(
    {
        BridgeErrorCode.QUOTA_EXCEEDED,
        BridgeErrorCode.STREAM_TRUNCATED,
        BridgeErrorCode.MALFORMED_STREAM_JSON,
        BridgeErrorCode.MISSING_INIT_EVENT,
        BridgeErrorCode.DUPLICATE_INIT_EVENT,
        BridgeErrorCode.MISSING_RESULT_EVENT,
        BridgeErrorCode.DUPLICATE_RESULT_EVENT,
        BridgeErrorCode.UNKNOWN_STREAM_EVENT,
        BridgeErrorCode.INVALID_EVENT_ORDER,
        BridgeErrorCode.OUTPUT_TOO_LARGE,
        BridgeErrorCode.INVALID_RESULT_STATUS,
        BridgeErrorCode.CLI_ERROR,
    }
)


class AntigravityBridgeProtocol(Protocol):
    """Minimal structural protocol for dependency-injecting `AntigravityCliBridge`."""

    def generate(
        self,
        request: AntigravityGenerateRequest,
        *,
        shutdown_event: Any = None,
        is_lease_valid: LeaseCheckCallback | None = None,
    ) -> AntigravityGenerateResult: ...


@dataclass(frozen=True)
class ParsedAiTextSnapshot:
    """Validated provisional `config_snapshot_json` contract consumed by `AiTextHandler`."""

    agent_id: str
    prompt: str
    model: str = DEFAULT_MODEL_SENTINEL
    effort: str | None = None
    json_schema: dict[str, Any] | None = None
    validation_options: dict[str, Any] = field(default_factory=dict)
    generation_timeout_sec: int = 90
    startup_timeout_sec: float = 20.0
    outer_timeout_sec: float = 120.0


def _read_prompt_from_snapshot(snapshot: Mapping[str, Any]) -> str:
    raw_prompt = snapshot.get("prompt")
    if isinstance(raw_prompt, str) and raw_prompt.strip():
        return raw_prompt.strip()

    sys_prompt = snapshot.get("system_prompt")
    if sys_prompt is None:
        sys_prompt = snapshot.get("systemPrompt")
    usr_prompt = snapshot.get("user_prompt")
    if usr_prompt is None:
        usr_prompt = snapshot.get("userPrompt")

    if (
        isinstance(sys_prompt, str)
        and sys_prompt.strip()
        and isinstance(usr_prompt, str)
        and usr_prompt.strip()
    ):
        return f"{sys_prompt.strip()}\n\n{usr_prompt.strip()}"

    raise PermanentJobError(
        "config_snapshot_json must provide a non-empty prompt (either `prompt` or "
        "`system_prompt` + `user_prompt`) from Web Studio; refusing to fabricate local prompt."
    )


def parse_ai_text_snapshot(
    snapshot: Any,
    *,
    expected_agent_id: str | None = None,
    channel_slug: str | None = None,
) -> ParsedAiTextSnapshot:
    """Strictly validates `config_snapshot_json` fail-closed without fabricating defaults."""
    if not isinstance(snapshot, Mapping) or len(snapshot) == 0:
        raise PermanentJobError("config_snapshot_json must be a non-empty JSON object.")

    raw_agent = snapshot.get("agent_id")
    if raw_agent is None:
        raw_agent = snapshot.get("agentId")
    if not isinstance(raw_agent, str) or not raw_agent.strip():
        raise PermanentJobError("config_snapshot_json is missing required `agent_id`.")

    clean_agent = raw_agent.strip().lower()
    if clean_agent not in ALLOWED_AI_TEXT_AGENTS:
        raise PermanentJobError(f"Unsupported ai_text agent_id in snapshot: '{clean_agent}'.")

    if expected_agent_id is not None:
        clean_expected = expected_agent_id.strip().lower()
        if clean_expected and clean_expected != clean_agent:
            raise PermanentJobError(
                f"Snapshot agent_id '{clean_agent}' does not match job agent_id '{clean_expected}'."
            )

    prompt = _read_prompt_from_snapshot(snapshot)

    raw_model = snapshot.get("model")
    if raw_model is None:
        model = DEFAULT_MODEL_SENTINEL
    elif isinstance(raw_model, str) and raw_model.strip():
        model = raw_model.strip()
    else:
        raise PermanentJobError("Snapshot `model` must be a non-empty string or null.")

    raw_effort = snapshot.get("effort")
    if raw_effort is None:
        effort: str | None = None
    elif isinstance(raw_effort, str) and raw_effort.strip():
        effort = raw_effort.strip().lower()
    else:
        raise PermanentJobError("Snapshot `effort` must be a non-empty string or null.")

    raw_schema = snapshot.get("json_schema")
    if raw_schema is None:
        raw_schema = snapshot.get("jsonSchema")
    if raw_schema is None:
        json_schema: dict[str, Any] | None = None
    elif isinstance(raw_schema, Mapping) and len(raw_schema) > 0:
        json_schema = dict(raw_schema)
    else:
        raise PermanentJobError("Snapshot `json_schema` must be a non-empty JSON object or null.")

    raw_val_opts = snapshot.get("validation_options")
    if raw_val_opts is None:
        raw_val_opts = snapshot.get("validationOptions")
    if raw_val_opts is None:
        val_opts: dict[str, Any] = {}
    elif isinstance(raw_val_opts, Mapping):
        val_opts = dict(raw_val_opts)
    else:
        raise PermanentJobError("Snapshot `validation_options` must be a JSON object or null.")

    if channel_slug and "channelSlug" not in val_opts and "channel_slug" not in val_opts:
        val_opts["channelSlug"] = channel_slug

    gen_timeout = snapshot.get("generation_timeout_sec", 90)
    startup_timeout = snapshot.get("startup_timeout_sec", 20.0)
    outer_timeout = snapshot.get("outer_timeout_sec", 120.0)

    return ParsedAiTextSnapshot(
        agent_id=clean_agent,
        prompt=prompt,
        model=model,
        effort=effort,
        json_schema=json_schema,
        validation_options=val_opts,
        generation_timeout_sec=gen_timeout,
        startup_timeout_sec=startup_timeout,
        outer_timeout_sec=outer_timeout,
    )


def _normalize_bridge_error_code(raw_code: BridgeErrorCode | str | None) -> BridgeErrorCode | None:
    if isinstance(raw_code, BridgeErrorCode):
        return raw_code
    if isinstance(raw_code, str) and raw_code.strip():
        try:
            return BridgeErrorCode(raw_code.strip().lower())
        except ValueError:
            return None
    return None


def _raise_for_bridge_failure(result: AntigravityGenerateResult) -> None:
    code = _normalize_bridge_error_code(result.error_code)
    safe_msg = redact_secrets(result.error_message or f"Antigravity CLI failed ({result.error_code}).")

    if code in _VALIDATION_BRIDGE_ERRORS:
        raise ValidationFailedError(f"Antigravity output validation failed ({code.value}): {safe_msg}")

    if code in _TERMINATION_BRIDGE_ERRORS:
        raise ProcessTerminationError(
            f"Antigravity process containment/termination failed ({code.value}): {safe_msg}"
        )

    if code == BridgeErrorCode.LEASE_LOST:
        raise LeaseLostError(f"Antigravity execution aborted due to lease loss: {safe_msg}")

    if code == BridgeErrorCode.CANCELLED:
        raise RetryableJobError(f"Antigravity execution cancelled: {safe_msg}")

    if code in _PERMANENT_BRIDGE_ERRORS:
        raise PermanentJobError(f"Antigravity permanent error ({code.value}): {safe_msg}")

    if code in _TIMEOUT_BRIDGE_ERRORS:
        raise JobTimeoutError(f"Antigravity timeout ({code.value}): {safe_msg}")

    if code in _RETRYABLE_BRIDGE_ERRORS:
        raise RetryableJobError(f"Antigravity transient error ({code.value}): {safe_msg}")

    raise RetryableJobError(f"Antigravity execution failed ({result.error_code}): {safe_msg}")


class AiTextHandler:
    """Executes a single `ai_text` job via `AntigravityCliBridge` + strict domain validation."""

    def __init__(
        self,
        bridge: AntigravityBridgeProtocol | None = None,
        *,
        temp_base_dir: Path | None = None,
        is_lease_valid_provider: Callable[[JobExecutionContext], LeaseCheckCallback | None] | None = None,
    ) -> None:
        self._bridge: AntigravityBridgeProtocol = (
            bridge if bridge is not None else AntigravityCliBridge(temp_base_dir=temp_base_dir)
        )
        self._temp_base_dir = temp_base_dir
        self._is_lease_valid_provider = is_lease_valid_provider

    def handle(self, ctx: JobExecutionContext) -> dict[str, Any]:
        """Runs Antigravity CLI once from `config_snapshot_json` and validates agent output."""
        job = ctx.job
        if (job.job_type or "").strip().lower() != "ai_text":
            raise PermanentJobError(
                f"AiTextHandler received unsupported job_type '{job.job_type}'."
            )

        if (
            isinstance(job.fencing_token, bool)
            or not isinstance(job.fencing_token, int)
            or job.fencing_token <= 0
        ):
            raise PermanentJobError(
                "ai_text job requires a positive integer fencing_token before execution."
            )

        if ctx.lease_lost_event.is_set():
            raise LeaseLostError("Lease lost before starting ai_text execution.")
        if ctx.shutdown_event.is_set():
            raise RetryableJobError("Worker shutdown requested before starting ai_text execution.")
        if ctx.cancel_event is not None and ctx.cancel_event.is_set():
            raise RetryableJobError("Job cancelled before starting ai_text execution.")

        payload_agent = job.payload_json.get("agent_id")
        expected_agent = str(payload_agent).strip().lower() if isinstance(payload_agent, str) and payload_agent.strip() else None

        snapshot = parse_ai_text_snapshot(
            job.config_snapshot_json,
            expected_agent_id=expected_agent,
            channel_slug=job.channel_slug or None,
        )

        schema = (
            snapshot.json_schema
            if snapshot.json_schema is not None
            else get_agent_json_schema(snapshot.agent_id)
        )

        try:
            request = AntigravityGenerateRequest(
                prompt=snapshot.prompt,
                model=snapshot.model,
                effort=snapshot.effort,
                json_schema=schema,
                generation_timeout_sec=snapshot.generation_timeout_sec,
                startup_timeout_sec=snapshot.startup_timeout_sec,
                outer_timeout_sec=snapshot.outer_timeout_sec,
                cancel_event=ctx.cancel_event,
                lease_lost_event=ctx.lease_lost_event,
                temp_base_dir=self._temp_base_dir,
            )
        except ValueError as exc:
            raise PermanentJobError(f"Invalid AntigravityGenerateRequest from snapshot: {exc}") from exc

        is_lease_valid = (
            self._is_lease_valid_provider(ctx)
            if self._is_lease_valid_provider is not None
            else None
        )

        ctx.log(
            f"Running ai_text agent={snapshot.agent_id} provider={DEFAULT_PROVIDER_USED} "
            f"model_requested={snapshot.model} fencing_token={job.fencing_token}"
        )

        # Strictly single invocation: NEVER retry CLI on validation failure, NEVER auto-fallback.
        result = self._bridge.generate(
            request,
            shutdown_event=ctx.shutdown_event,
            is_lease_valid=is_lease_valid,
        )

        if not result.success:
            _raise_for_bridge_failure(result)

        if ctx.lease_lost_event.is_set():
            raise LeaseLostError("Lease lost right after Antigravity CLI completed.")

        validated_output = validate_agent_output(
            snapshot.agent_id,
            result.content,
            validation_options=snapshot.validation_options,
        )

        return {
            "agent_id": snapshot.agent_id,
            "provider_used": DEFAULT_PROVIDER_USED,
            "model_requested": result.model_requested,
            "model_reported": result.model_reported,
            "duration_ms": result.duration_ms,
            "cli_duration_ms": result.cli_duration_ms,
            "output": validated_output,
            "process_confirmed_stopped": True,
            "requires_owner_approval": True,
        }
