"""High-level Antigravity CLI Bridge orchestrating Runner and Stream Parser (Step 2C).

Security & honesty notes:
- Composes Step 2A (`types`, `settings_builder`, `env_builder`), Step 2B
  (`stream_parser`), and Step 2C (`process_runner`).
- Always distinguishes `model_requested` from `model_reported` (never fabricates
  `model_reported` if the CLI did not report it in `init.model`).
- NOTE (`UNVERIFIED`): Live runtime compatibility of the combined flags
  `--input-format stream-json`, `--output-format stream-json`, `--json-schema`,
  and `--print-timeout` has NOT yet been verified against live `agy` (scheduled
  for Step 2D).
"""

from __future__ import annotations

import json
import os
import re
import shutil
import tempfile
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Mapping

from worker.src.antigravity.env_builder import build_isolated_cli_env
from worker.src.antigravity.process_runner import (
    AgyExecutableNotFoundError,
    AntigravityProcessRunner,
    ClockFn,
    LeaseCheckCallback,
    WhichFn,
    create_isolated_run_dir,
    redact_bridge_text,
    resolve_agy_executable,
)
from worker.src.antigravity.settings_builder import write_session_settings
from worker.src.antigravity.stream_parser import (
    AntigravityStreamParser,
    StreamParserLimits,
)
from worker.src.antigravity.types import (
    AntigravityGenerateRequest,
    AntigravityGenerateResult,
    BridgeErrorCode,
)

_MODEL_SLUG_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$")
DEFAULT_SCHEMA_FILENAME = "schema.json"


@dataclass(frozen=True)
class AntigravityModelInfo:
    """Single model entry reported by `agy models`."""

    slug: str
    label: str


@dataclass(frozen=True)
class AntigravityModelListResult:
    """Structured result for `AntigravityCliBridge.list_models()`."""

    success: bool
    models: tuple[AntigravityModelInfo, ...] = ()
    duration_ms: int = 0
    exit_code: int | None = None
    error_code: BridgeErrorCode | str | None = None
    error_message: str | None = None
    trace_metadata: Mapping[str, Any] = field(default_factory=dict)


def build_generate_cli_args(
    executable_path: str,
    *,
    settings_path: Path,
    request: AntigravityGenerateRequest,
    schema_path: Path | None = None,
) -> list[str]:
    """Builds the argument list for headless `agy` generation (`shell=False`).

    Prompt text is NEVER passed on the command line; it is delivered via stdin
    NDJSON (`--input-format stream-json`).
    """
    args = [
        executable_path,
        "--settings",
        str(settings_path),
    ]
    if request.model.upper() != "DEFAULT":
        args.extend(["--model", request.model])
    args.extend(
        [
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--print-timeout",
            f"{request.generation_timeout_sec}s",
            "--disable-slash-commands",
            "--sandbox",
        ]
    )
    if request.effort is not None:
        args.extend(["--effort", request.effort])
    if schema_path is not None:
        args.extend(["--json-schema", str(schema_path)])
    return args


def build_stdin_prompt_payload(prompt: str) -> bytes:
    """Encodes a single user turn as NDJSON for `agy --input-format stream-json`."""
    payload = {"event": "user", "message": {"content": prompt}}
    return (json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8")


def _write_schema_file(run_dir: Path, schema: Mapping[str, Any]) -> Path:
    """Atomically writes strict JSON schema file inside `run_dir`."""
    resolved_dir = run_dir.resolve()
    raw_target = resolved_dir / DEFAULT_SCHEMA_FILENAME
    if raw_target.is_symlink():
        raise ValueError("Target schema path must not be a symlink.")

    serialized = json.dumps(dict(schema), indent=2, ensure_ascii=False, allow_nan=False) + "\n"
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=str(resolved_dir),
            prefix=".schema_",
            suffix=".tmp",
            delete=False,
        ) as tmp_file:
            tmp_path = Path(tmp_file.name)
            tmp_file.write(serialized)
            tmp_file.flush()
            os.fsync(tmp_file.fileno())
        os.replace(tmp_path, raw_target)
        tmp_path = None
    except Exception:
        if tmp_path is not None:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass
        raise
    return raw_target.resolve()


def _parse_models_tsv(raw_stdout: bytes) -> tuple[AntigravityModelInfo, ...]:
    """Parses `agy models` stdout lines formatted as `<slug>\\t<label>`."""
    text = raw_stdout.decode("utf-8", errors="replace")
    models: list[AntigravityModelInfo] = []
    seen: set[str] = set()
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if "\t" in line:
            slug_part, label_part = line.split("\t", 1)
            slug = slug_part.strip()
            label = label_part.strip() or slug
        else:
            slug = line
            label = line
        if not _MODEL_SLUG_RE.match(slug) or slug in seen:
            continue
        seen.add(slug)
        models.append(AntigravityModelInfo(slug=slug, label=label))
    return tuple(models)


class AntigravityCliBridge:
    """High-level interface for running headless Antigravity CLI commands."""

    def __init__(
        self,
        *,
        executable: str = "agy",
        process_runner: AntigravityProcessRunner | None = None,
        source_env: Mapping[str, str] | None = None,
        temp_base_dir: Path | None = None,
        stream_limits: StreamParserLimits | None = None,
        shutdown_event: threading.Event | None = None,
        which_fn: WhichFn | None = None,
        clock: ClockFn = time.monotonic,
        repo_root: Path | None = None,
    ) -> None:
        self._executable = executable
        self._runner = (
            process_runner
            if process_runner is not None
            else AntigravityProcessRunner(clock=clock)
        )
        self._source_env = source_env
        self._temp_base_dir = temp_base_dir
        self._stream_limits = stream_limits
        self._shutdown_event = shutdown_event
        self._which_fn = which_fn
        self._clock = clock
        self._repo_root = repo_root

    def _elapsed_ms(self, start_ts: float) -> int:
        return max(0, int(round((self._clock() - start_ts) * 1000)))

    def list_models(
        self,
        *,
        timeout_sec: float = 20.0,
        cancel_event: threading.Event | None = None,
        shutdown_event: threading.Event | None = None,
    ) -> AntigravityModelListResult:
        """Lists available Antigravity models via `agy models` under containment."""
        start_ts = self._clock()
        if isinstance(timeout_sec, bool) or not isinstance(timeout_sec, (int, float)) or timeout_sec <= 0:
            return AntigravityModelListResult(
                success=False,
                duration_ms=self._elapsed_ms(start_ts),
                error_code=BridgeErrorCode.INVALID_REQUEST,
                error_message="timeout_sec must be a positive number.",
            )

        try:
            exe_path = resolve_agy_executable(self._executable, which_fn=self._which_fn)
        except AgyExecutableNotFoundError as exc:
            return AntigravityModelListResult(
                success=False,
                duration_ms=self._elapsed_ms(start_ts),
                error_code=BridgeErrorCode.CLI_NOT_FOUND,
                error_message=redact_bridge_text(str(exc)),
            )

        run_dir: Path | None = None
        try:
            run_dir = create_isolated_run_dir(
                temp_base_dir=self._temp_base_dir,
                repo_root=self._repo_root,
            )
            isolated_env = build_isolated_cli_env(run_dir, source_env=self._source_env)
        except Exception as exc:
            if run_dir is not None and run_dir.exists():
                shutil.rmtree(run_dir, ignore_errors=True)
            return AntigravityModelListResult(
                success=False,
                duration_ms=self._elapsed_ms(start_ts),
                error_code=BridgeErrorCode.INVALID_REQUEST,
                error_message=redact_bridge_text(str(exc)),
            )

        outcome = self._runner.run(
            [exe_path, "models"],
            cwd=run_dir,
            env=isolated_env,
            stdin_bytes=None,
            stream_parser=None,
            startup_timeout_sec=float(timeout_sec),
            outer_timeout_sec=float(timeout_sec),
            cancel_event=cancel_event,
            shutdown_event=shutdown_event or self._shutdown_event,
            cleanup_run_dir=True,
        )

        trace = dict(outcome.trace_metadata)
        if outcome.stderr_redacted:
            trace["stderr_excerpt"] = outcome.stderr_redacted

        if outcome.abort_code is not None:
            return AntigravityModelListResult(
                success=False,
                duration_ms=outcome.duration_ms,
                exit_code=outcome.exit_code,
                error_code=outcome.abort_code,
                error_message=outcome.abort_message,
                trace_metadata=trace,
            )

        if outcome.stdout_truncated:
            return AntigravityModelListResult(
                success=False,
                duration_ms=outcome.duration_ms,
                exit_code=outcome.exit_code,
                error_code=BridgeErrorCode.OUTPUT_TOO_LARGE,
                error_message="`agy models` output exceeded maximum allowed size.",
                trace_metadata=trace,
            )

        if outcome.exit_code != 0:
            return AntigravityModelListResult(
                success=False,
                duration_ms=outcome.duration_ms,
                exit_code=outcome.exit_code,
                error_code=BridgeErrorCode.CLI_ERROR,
                error_message=f"`agy models` exited with code {outcome.exit_code}.",
                trace_metadata=trace,
            )

        models = _parse_models_tsv(outcome.raw_stdout_bytes)
        if not models:
            return AntigravityModelListResult(
                success=False,
                duration_ms=outcome.duration_ms,
                exit_code=outcome.exit_code,
                error_code=BridgeErrorCode.CLI_ERROR,
                error_message="`agy models` returned no parseable models.",
                trace_metadata=trace,
            )

        return AntigravityModelListResult(
            success=True,
            models=models,
            duration_ms=outcome.duration_ms,
            exit_code=0,
            error_code=None,
            error_message=None,
            trace_metadata=trace,
        )

    def generate(
        self,
        request: AntigravityGenerateRequest,
        *,
        shutdown_event: threading.Event | None = None,
        is_lease_valid: LeaseCheckCallback | None = None,
    ) -> AntigravityGenerateResult:
        """Executes a single headless Antigravity generation request with fail-closed parsing."""
        start_ts = self._clock()
        if not isinstance(request, AntigravityGenerateRequest):
            return AntigravityGenerateResult(
                success=False,
                model_requested="unknown",
                duration_ms=self._elapsed_ms(start_ts),
                error_code=BridgeErrorCode.INVALID_REQUEST,
                error_message="request must be an AntigravityGenerateRequest instance.",
            )

        try:
            exe_path = resolve_agy_executable(self._executable, which_fn=self._which_fn)
        except AgyExecutableNotFoundError as exc:
            return AntigravityGenerateResult(
                success=False,
                model_requested=request.model,
                duration_ms=self._elapsed_ms(start_ts),
                error_code=BridgeErrorCode.CLI_NOT_FOUND,
                error_message=redact_bridge_text(str(exc)),
            )

        run_dir: Path | None = None
        try:
            base_dir = (
                request.temp_base_dir
                if request.temp_base_dir is not None
                else self._temp_base_dir
            )
            run_dir = create_isolated_run_dir(
                temp_base_dir=base_dir,
                repo_root=self._repo_root,
            )
            settings_path = write_session_settings(run_dir)
            schema_path = (
                _write_schema_file(run_dir, request.json_schema)
                if request.json_schema is not None
                else None
            )
            isolated_env = build_isolated_cli_env(run_dir, source_env=self._source_env)
        except Exception as exc:
            if run_dir is not None and run_dir.exists():
                shutil.rmtree(run_dir, ignore_errors=True)
            return AntigravityGenerateResult(
                success=False,
                model_requested=request.model,
                duration_ms=self._elapsed_ms(start_ts),
                error_code=BridgeErrorCode.INVALID_REQUEST,
                error_message=redact_bridge_text(str(exc)),
            )

        args = build_generate_cli_args(
            exe_path,
            settings_path=settings_path,
            request=request,
            schema_path=schema_path,
        )
        stdin_payload = build_stdin_prompt_payload(request.prompt)
        parser = AntigravityStreamParser(limits=self._stream_limits)

        outcome = self._runner.run(
            args,
            cwd=run_dir,
            env=isolated_env,
            stdin_bytes=stdin_payload,
            stream_parser=parser,
            startup_timeout_sec=request.startup_timeout_sec,
            outer_timeout_sec=request.outer_timeout_sec,
            cancel_event=request.cancel_event,
            shutdown_event=shutdown_event or self._shutdown_event,
            lease_lost_event=request.lease_lost_event,
            is_lease_valid=is_lease_valid,
            cleanup_run_dir=True,
        )

        runner_trace = dict(outcome.trace_metadata)
        if outcome.stderr_redacted:
            runner_trace["stderr_excerpt"] = outcome.stderr_redacted

        if outcome.abort_code is not None:
            summary = parser.build_summary()
            guardrail_reasons: list[str] = []
            if summary.tool_executed_done:
                guardrail_reasons.append("tool_executed_done")
            if summary.tool_errors:
                guardrail_reasons.append("tool_error_detected")
            if summary.tool_active_unclosed:
                guardrail_reasons.append("tool_active_unclosed")
            if summary.init_count > 0 and summary.permission_mode != "strict":
                guardrail_reasons.append("permission_mode_not_strict")

            merged_trace = {
                **runner_trace,
                "init_count": summary.init_count,
                "result_count": summary.result_count,
                "permission_mode": summary.permission_mode,
                "event_counts": dict(summary.event_counts),
                "bytes_read": summary.bytes_read,
            }

            final_error_code = outcome.abort_code
            final_error_message = outcome.abort_message
            if guardrail_reasons and outcome.abort_code not in (
                BridgeErrorCode.TERMINATION_FAILED,
                BridgeErrorCode.JOB_ASSIGN_FAILED,
            ):
                final_error_code = BridgeErrorCode.GUARDRAIL_VIOLATION
                final_error_message = (
                    f"Guardrail violation detected ({', '.join(guardrail_reasons)}) "
                    f"before abort ({outcome.abort_code.value})."
                )
                merged_trace["original_abort_code"] = outcome.abort_code.value
                merged_trace["guardrail_reasons"] = guardrail_reasons
                merged_trace["fallback_eligible"] = False
            elif guardrail_reasons:
                merged_trace["guardrail_reasons"] = guardrail_reasons
                merged_trace["fallback_eligible"] = False

            return AntigravityGenerateResult(
                success=False,
                model_requested=request.model,
                duration_ms=outcome.duration_ms,
                content=None,
                model_reported=summary.model_reported,
                cli_duration_ms=summary.cli_duration_ms,
                exit_code=outcome.exit_code,
                error_code=final_error_code,
                error_message=final_error_message,
                usage=summary.usage,
                tool_errors=summary.tool_errors,
                tool_executed_done=summary.tool_executed_done,
                trace_metadata=merged_trace,
            )

        parsed_result = parser.finalize(
            exit_code=outcome.exit_code,
            model_requested=request.model,
            duration_ms=outcome.duration_ms,
            json_schema=request.json_schema,
            stderr_text=outcome.stderr_redacted,
        )

        merged_trace = {**dict(parsed_result.trace_metadata), **runner_trace}
        if parsed_result.error_code == BridgeErrorCode.GUARDRAIL_VIOLATION:
            merged_trace["fallback_eligible"] = False
        return AntigravityGenerateResult(
            success=parsed_result.success,
            model_requested=parsed_result.model_requested,
            duration_ms=parsed_result.duration_ms,
            content=parsed_result.content,
            model_reported=parsed_result.model_reported,
            cli_duration_ms=parsed_result.cli_duration_ms,
            exit_code=parsed_result.exit_code,
            error_code=parsed_result.error_code,
            error_message=parsed_result.error_message,
            usage=parsed_result.usage,
            tool_errors=parsed_result.tool_errors,
            tool_executed_done=parsed_result.tool_executed_done,
            trace_metadata=merged_trace,
        )
