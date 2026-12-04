"""Typed contracts and input validation for the Antigravity CLI Bridge (Step 2A).

This module defines pure data structures and validation rules only.
It does NOT spawn subprocesses or invoke `agy`.
"""

from __future__ import annotations

import json
import math
import re
import threading
from dataclasses import dataclass, field
from enum import Enum
from pathlib import Path
from typing import Any, Mapping

ALLOWED_EFFORT_LEVELS: frozenset[str] = frozenset(
    {"low", "medium", "high", "xhigh", "max"}
)

_MODEL_SLUG_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$")
_URL_PREFIXES = ("http://", "https://", "file://", "storage://", "data:")


class BridgeErrorCode(str, Enum):
    """Normalized error classifications for Antigravity CLI Bridge execution."""

    CLI_NOT_FOUND = "cli_not_found"
    INVALID_REQUEST = "invalid_request"
    AUTH_REQUIRED = "auth_required"
    QUOTA_EXCEEDED = "quota_exceeded"
    INVALID_MODEL = "invalid_model"
    STARTUP_TIMEOUT = "startup_timeout"
    CLI_TIMEOUT = "cli_timeout"
    OUTER_TIMEOUT = "outer_timeout"
    CANCELLED = "cancelled"
    LEASE_LOST = "lease_lost"
    JOB_ASSIGN_FAILED = "job_assign_failed"
    GUARDRAIL_VIOLATION = "guardrail_violation"
    STREAM_TRUNCATED = "stream_truncated"
    MALFORMED_STREAM_JSON = "malformed_stream_json"
    MISSING_INIT_EVENT = "missing_init_event"
    DUPLICATE_INIT_EVENT = "duplicate_init_event"
    MISSING_RESULT_EVENT = "missing_result_event"
    DUPLICATE_RESULT_EVENT = "duplicate_result_event"
    UNKNOWN_STREAM_EVENT = "unknown_stream_event"
    INVALID_EVENT_ORDER = "invalid_event_order"
    OUTPUT_TOO_LARGE = "output_too_large"
    INVALID_RESULT_STATUS = "invalid_result_status"
    SCHEMA_MISMATCH = "schema_mismatch"
    INVALID_JSON = "invalid_json"
    CLI_ERROR = "cli_error"
    TERMINATION_FAILED = "termination_failed"


def _validate_positive_int(value: Any, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"{name} must be a positive integer.")
    if value <= 0:
        raise ValueError(f"{name} must be greater than 0.")
    return value


def _validate_positive_float(value: Any, name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a positive finite number.")
    as_float = float(value)
    if not math.isfinite(as_float) or as_float <= 0.0:
        raise ValueError(f"{name} must be greater than 0 and finite.")
    return as_float


def _validate_json_schema(schema: Any) -> dict[str, Any]:
    if not isinstance(schema, Mapping):
        raise ValueError("json_schema must be a JSON object (mapping).")
    if len(schema) == 0:
        raise ValueError("json_schema must not be empty.")

    if "type" in schema:
        schema_type = schema["type"]
        if isinstance(schema_type, str):
            if not schema_type.strip():
                raise ValueError("json_schema 'type' must be a non-empty string.")
        elif isinstance(schema_type, list):
            if not schema_type or any(
                not isinstance(t, str) or not t.strip() for t in schema_type
            ):
                raise ValueError(
                    "json_schema 'type' list must contain only non-empty strings."
                )
        else:
            raise ValueError("json_schema 'type' must be a string or list of strings.")

    try:
        serialized = json.dumps(dict(schema), allow_nan=False)
        parsed = json.loads(serialized)
    except (TypeError, ValueError) as exc:
        raise ValueError("json_schema must be strictly JSON-serializable (no NaN/Infinity).") from exc

    if not isinstance(parsed, dict):
        raise ValueError("json_schema must serialize to a JSON object.")
    return parsed


@dataclass(frozen=True)
class AntigravityGenerateRequest:
    """Validated input contract for a single headless Antigravity CLI request."""

    prompt: str
    model: str
    effort: str | None = None
    json_schema: Mapping[str, Any] | None = None
    generation_timeout_sec: int = 90
    startup_timeout_sec: float = 20.0
    outer_timeout_sec: float = 120.0
    cancel_event: threading.Event | None = None
    lease_lost_event: threading.Event | None = None
    temp_base_dir: Path | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.prompt, str) or not self.prompt.strip():
            raise ValueError("prompt must be a non-empty string.")

        if not isinstance(self.model, str) or not self.model.strip():
            raise ValueError("model must be a non-empty string.")
        cleaned_model = self.model.strip()
        if not _MODEL_SLUG_PATTERN.match(cleaned_model):
            raise ValueError("model must be a valid model slug without whitespace.")
        object.__setattr__(self, "model", cleaned_model)

        if self.effort is not None:
            if not isinstance(self.effort, str) or not self.effort.strip():
                raise ValueError("effort must be a valid effort level or None.")
            cleaned_effort = self.effort.strip().lower()
            if cleaned_effort not in ALLOWED_EFFORT_LEVELS:
                raise ValueError(
                    f"effort must be one of {sorted(ALLOWED_EFFORT_LEVELS)}."
                )
            object.__setattr__(self, "effort", cleaned_effort)

        if self.json_schema is not None:
            validated_schema = _validate_json_schema(self.json_schema)
            object.__setattr__(self, "json_schema", validated_schema)

        gen_timeout = _validate_positive_int(
            self.generation_timeout_sec, "generation_timeout_sec"
        )
        startup_timeout = _validate_positive_float(
            self.startup_timeout_sec, "startup_timeout_sec"
        )
        outer_timeout = _validate_positive_float(
            self.outer_timeout_sec, "outer_timeout_sec"
        )

        if outer_timeout <= gen_timeout:
            raise ValueError(
                "outer_timeout_sec must be strictly greater than generation_timeout_sec."
            )
        if outer_timeout <= startup_timeout:
            raise ValueError(
                "outer_timeout_sec must be strictly greater than startup_timeout_sec."
            )

        object.__setattr__(self, "generation_timeout_sec", gen_timeout)
        object.__setattr__(self, "startup_timeout_sec", startup_timeout)
        object.__setattr__(self, "outer_timeout_sec", outer_timeout)

        if self.cancel_event is not None and not isinstance(
            self.cancel_event, threading.Event
        ):
            raise ValueError("cancel_event must be a threading.Event or None.")

        if self.lease_lost_event is not None and not isinstance(
            self.lease_lost_event, threading.Event
        ):
            raise ValueError("lease_lost_event must be a threading.Event or None.")

        if self.temp_base_dir is not None:
            if not isinstance(self.temp_base_dir, Path):
                raise ValueError("temp_base_dir must be a pathlib.Path or None.")
            raw_path = str(self.temp_base_dir).strip().lower()
            if not raw_path or raw_path.startswith(_URL_PREFIXES):
                raise ValueError("temp_base_dir must be a valid local filesystem path.")


@dataclass(frozen=True)
class AntigravityGenerateResult:
    """Structured output contract separating CLI-reported facts from Bridge measurements.

    CLI-reported fields (must remain None/empty if the CLI did not report them):
      - `model_reported`: from stream-json `init.model`
      - `cli_duration_ms`: derived from stream-json `result.duration_seconds`
      - `usage`: from stream-json `result.usage`
      - `tool_errors`: `step_type == "tool"` events with `state == "ERROR"`
      - `tool_executed_done`: `step_type == "tool"` names reaching `state == "DONE"`

    Bridge-measured / Bridge-classified fields:
      - `model_requested`, `duration_ms`, `exit_code`, `error_code`,
        `error_message`, `trace_metadata`
    """

    success: bool
    model_requested: str
    duration_ms: int
    content: dict[str, Any] | str | None = None
    model_reported: str | None = None
    cli_duration_ms: int | None = None
    exit_code: int | None = None
    error_code: BridgeErrorCode | str | None = None
    error_message: str | None = None
    usage: Mapping[str, int] | None = None
    tool_errors: tuple[dict[str, Any], ...] = ()
    tool_executed_done: tuple[str, ...] = ()
    trace_metadata: Mapping[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if not isinstance(self.success, bool):
            raise ValueError("success must be a boolean.")
        if not isinstance(self.model_requested, str) or not self.model_requested.strip():
            raise ValueError("model_requested must be a non-empty string.")
        if isinstance(self.duration_ms, bool) or not isinstance(self.duration_ms, int) or self.duration_ms < 0:
            raise ValueError("duration_ms must be a non-negative integer.")
        if self.cli_duration_ms is not None:
            if (
                isinstance(self.cli_duration_ms, bool)
                or not isinstance(self.cli_duration_ms, int)
                or self.cli_duration_ms < 0
            ):
                raise ValueError("cli_duration_ms must be a non-negative integer or None.")
        if self.content is not None and not isinstance(self.content, (dict, str)):
            raise ValueError("content must be a dict, str, or None.")
        if self.success:
            if isinstance(self.exit_code, bool) or self.exit_code != 0:
                raise ValueError("Successful result must have exit_code == 0.")
            if self.error_code is not None:
                raise ValueError("Successful result must not carry an error_code.")
            if self.error_message is not None:
                raise ValueError("Successful result must not carry an error_message.")
            if self.tool_errors:
                raise ValueError("Successful result must have empty tool_errors.")
            if self.tool_executed_done:
                raise ValueError(
                    "Successful result cannot contain executed tool_executed_done entries."
                )
            if self.content is None:
                raise ValueError("Successful result must have non-None content.")
            if isinstance(self.content, str) and not self.content.strip():
                raise ValueError("Successful result must not have empty string content.")
            if isinstance(self.content, dict) and len(self.content) == 0:
                raise ValueError("Successful result must not have empty dict content.")
