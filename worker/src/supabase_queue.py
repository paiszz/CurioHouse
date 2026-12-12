"""Supabase RPC client wrapper for CurioHouse worker queue operations (Migration 006).

Aligns Python Worker RPC invocations with Migration 006 (`20261205000100`):
- Light-job RPCs (`audio`, `yt_dlp`): `worker_claim_light_job`, `worker_claim_next_job`,
  `worker_heartbeat_job`, `worker_complete_job`, `worker_fail_job`.
- Heavy-job RPCs (`ai_text`, `render`): `worker_claim_heavy_job`, `worker_heartbeat_heavy_job`,
  `worker_complete_render_job` (7-arg fenced via `complete_render_job_fenced`),
  `worker_complete_ai_text_job` (7-arg fenced), `worker_fail_heavy_job` (8-arg fenced).
- Quarantine & finalization lookup RPCs: `worker_report_quarantine`,
  `worker_get_job_finalization_status`.
- Operator/recovery RPCs: `worker_cancel_job`, `worker_recover_stale_jobs`.

NOTE (Milestone 3.5B.2 Option 1 compatibility shim):
- `complete_render_job(...)` (5-arg) is retained ONLY as a deprecated temporary
  interface shim for the legacy `WorkerPoller` and Milestone 2.3/3.4 Ekko offline
  tests until Phase 3.5B.4. It is NOT compatible with a Migration 006 database
  (which dropped the 5-arg overload). All Migration 006 render callers MUST use
  `complete_render_job_fenced(...)`.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Mapping, Protocol

from worker.src.errors import (
    FinalizationConflictError,
    LeaseLostError,
    PermanentJobError,
    ResourceQuarantinedError,
    RetryableJobError,
    RpcCategoryMismatchError,
    TransientNetworkError,
    WorkerError,
)
from worker.src.logging_utils import redact_secrets

LIGHT_JOB_TYPES = frozenset({"audio", "yt_dlp"})
HEAVY_JOB_TYPES = frozenset({"ai_text", "render"})
DEFAULT_HEAVY_LEASE_TTL_SEC = 90

_LEASE_LOST_REASONS = (
    "CONFLICT_LEASE_LOST",
    "CONFLICT_STALE_FENCING_TOKEN",
)

_QUARANTINE_REASONS = (
    "CONFLICT_RESOURCE_QUARANTINED",
    "CONFLICT_ALREADY_CLEARED_QUARANTINE_ID",
)

_CATEGORY_MISMATCH_REASONS = (
    "CONFLICT_USE_HEAVY_CLAIM_RPC",
    "CONFLICT_USE_HEAVY_HEARTBEAT_RPC",
    "CONFLICT_USE_HEAVY_COMPLETE_RPC",
    "CONFLICT_USE_HEAVY_FAIL_RPC",
)

_PERMANENT_DB_REASONS = (
    "CONFLICT_INVALID_RENDER_STATUS",
    "CONFLICT_INVALID_AUDIO_STATUS",
    "CONFLICT_INVALID_YTDLP_STATUS",
    "CONFLICT_INVALID_AI_TEXT_STATUS",
    "CONFLICT_MISSING_SCRIPT",
    "CONFLICT_MISSING_AUDIO_URL",
    "CONFLICT_DUPLICATE_ACTIVE_JOB",
    "CONFLICT_JOB_NOT_CANCELLABLE",
    "INVALID_COMPLETE_ARGS",
    "INVALID_HEARTBEAT_ARGS",
    "INVALID_FAIL_ARGS",
    "INVALID_VIDEO_URL",
    "INVALID_RESULT_JSON",
    "INVALID_PROVIDER",
    "INVALID_WORKER_ID",
    "INVALID_LEASE_TTL",
    "INVALID_LEASE_TIMEOUT",
    "INVALID_LIGHT_JOB_TYPE",
    "INVALID_HEAVY_JOB_TYPE",
    "INVALID_QUARANTINE_REPORT_ARGS",
    "INVALID_STATUS_LOOKUP_ARGS",
    "INVALID_AI_TEXT_AGENT",
    "INVALID_JOB_ID",
    "EPISODE_NOT_FOUND",
    "EKKO_STATE_NOT_FOUND",
    "AI_TEXT_AGENT_STATE_NOT_FOUND",
    "RESOURCE_LEASE_NOT_INITIALIZED",
)


class SupabaseRpcClientProtocol(Protocol):
    """Minimal structural protocol compatible with `supabase.Client` and test fakes."""

    def rpc(self, fn_name: str, params: dict[str, Any]) -> Any: ...


@dataclass(frozen=True)
class ClaimedJob:
    id: str
    episode_id: str
    channel_slug: str
    job_type: str
    payload_json: dict[str, Any]
    status: str
    locked_by: str
    locked_at: str
    heartbeat_at: str
    attempts: int
    max_attempts: int
    fencing_token: int | None = None
    config_snapshot_json: dict[str, Any] | None = None
    lease_expires_at: str | None = None
    fallback_count: int = 0

    @property
    def is_heavy(self) -> bool:
        return self.job_type.strip().lower() in HEAVY_JOB_TYPES


def create_supabase_worker_client(
    supabase_url: str,
    supabase_secret_key: str,
) -> SupabaseRpcClientProtocol:
    """Creates a server-side Supabase client authenticated with `service_role`.

    Sets an explicit bounded `postgrest_client_timeout` (15s instead of 120s default)
    so heartbeat/queue RPC calls cannot hang indefinitely during shutdown.
    """
    from supabase import ClientOptions, create_client  # Lazy import so offline tests need no network

    return create_client(
        supabase_url,
        supabase_secret_key,
        options=ClientOptions(postgrest_client_timeout=15),
    )


def _extract_error_details(exc: Exception) -> tuple[str, str]:
    code = str(getattr(exc, "code", "") or "").upper()
    message = str(getattr(exc, "message", "") or str(exc) or "")
    return code, message


def _is_transient_network_exception(exc: Exception) -> bool:
    if isinstance(exc, (TimeoutError, ConnectionError)):
        return True
    cls_name = type(exc).__name__.lower()
    module_name = type(exc).__module__.lower()
    if "httpx" in module_name and any(
        tok in cls_name for tok in ("timeout", "connect", "network", "transport", "readerror")
    ):
        return True
    return False


def _map_rpc_error(
    fn_name: str,
    code: str,
    msg: str,
    *,
    exc: Exception | None = None,
) -> WorkerError:
    """Maps Migration 006 SQLSTATEs and reason codes to distinct typed WorkerErrors."""
    upper_code = (code or "").strip().upper()
    upper_msg = (msg or "").upper()

    for reason in _LEASE_LOST_REASONS:
        if reason in upper_msg:
            return LeaseLostError(f"Worker lease/fencing conflict on {fn_name} ({reason}).")

    for reason in _QUARANTINE_REASONS:
        if reason in upper_msg:
            return ResourceQuarantinedError(
                f"Heavy compute resource quarantined on {fn_name} ({reason})."
            )

    for reason in _CATEGORY_MISMATCH_REASONS:
        if reason in upper_msg:
            return RpcCategoryMismatchError(
                f"Light/heavy RPC category mismatch on {fn_name} ({reason})."
            )

    if "CONFLICT_ALREADY_FINALIZED" in upper_msg:
        return FinalizationConflictError(
            f"Cross-outcome finalization conflict on {fn_name} (CONFLICT_ALREADY_FINALIZED)."
        )

    for reason in _PERMANENT_DB_REASONS:
        if reason in upper_msg:
            return PermanentJobError(f"RPC {fn_name} rejected permanently ({reason}).")

    if upper_code in ("22023", "P0002", "P0001"):
        return PermanentJobError(f"RPC {fn_name} failed with SQLSTATE {upper_code}.")

    if exc is not None and _is_transient_network_exception(exc):
        return TransientNetworkError(
            f"Transient network error calling RPC {fn_name} ({type(exc).__name__})."
        )

    safe_code = redact_secrets(upper_code or (type(exc).__name__ if exc is not None else "DB_ERROR"))
    return WorkerError(f"RPC {fn_name} failed ({safe_code}).")


def _parse_claimed_job(data: Any) -> ClaimedJob | None:
    if not data or not isinstance(data, Mapping):
        return None

    raw_token = data.get("fencing_token")
    fencing_token: int | None = None
    if raw_token is not None:
        if isinstance(raw_token, bool):
            raise PermanentJobError("Invalid fencing_token returned by claim RPC.")
        fencing_token = int(raw_token)

    raw_snapshot = data.get("config_snapshot_json")
    config_snapshot: dict[str, Any] | None = (
        dict(raw_snapshot) if isinstance(raw_snapshot, Mapping) else None
    )

    raw_expires = data.get("lease_expires_at")
    lease_expires_at = str(raw_expires) if raw_expires is not None else None

    raw_fallback = data.get("fallback_count", 0)
    fallback_count = 0 if raw_fallback is None else int(raw_fallback)

    return ClaimedJob(
        id=str(data["id"]),
        episode_id=str(data["episode_id"]),
        channel_slug=str(data.get("channel_slug", "")),
        job_type=str(data["job_type"]),
        payload_json=dict(data.get("payload_json") or {}),
        status=str(data["status"]),
        locked_by=str(data["locked_by"]),
        locked_at=str(data["locked_at"]),
        heartbeat_at=str(data["heartbeat_at"]),
        attempts=int(data["attempts"]),
        max_attempts=int(data["max_attempts"]),
        fencing_token=fencing_token,
        config_snapshot_json=config_snapshot,
        lease_expires_at=lease_expires_at,
        fallback_count=fallback_count,
    )


def _validate_positive_fencing_token(fencing_token: int) -> int:
    if isinstance(fencing_token, bool) or not isinstance(fencing_token, int) or fencing_token <= 0:
        raise ValueError("fencing_token must be a positive integer.")
    return fencing_token


class WorkerQueueClient:
    """Typed wrapper over CurioHouse Migration 006 PostgreSQL queue & governance RPCs."""

    def __init__(self, client: SupabaseRpcClientProtocol) -> None:
        self._client = client

    def _exec_rpc(self, fn_name: str, params: dict[str, Any]) -> Any:
        try:
            response = self._client.rpc(fn_name, params).execute()
        except Exception as exc:
            code, msg = _extract_error_details(exc)
            raise _map_rpc_error(fn_name, code, msg, exc=exc) from exc

        error = getattr(response, "error", None)
        if error:
            code = str(
                getattr(error, "code", None)
                or (error.get("code") if isinstance(error, Mapping) else "")
                or ""
            ).upper()
            msg = str(
                getattr(error, "message", None)
                or (error.get("message") if isinstance(error, Mapping) else "")
                or ""
            )
            raise _map_rpc_error(fn_name, code, msg)

        return getattr(response, "data", None)

    # ------------------------------------------------------------------
    # Light-Job RPCs (`audio`, `yt_dlp`)
    # ------------------------------------------------------------------

    def claim_light_job(
        self,
        worker_id: str,
        job_types: tuple[str, ...] = ("audio", "yt_dlp"),
    ) -> ClaimedJob | None:
        """Claims a light job (`audio`, `yt_dlp`) via `worker_claim_light_job`."""
        data = self._exec_rpc(
            "worker_claim_light_job",
            {"p_worker_id": worker_id, "p_job_types": list(job_types)},
        )
        return _parse_claimed_job(data)

    def claim_next_job(
        self,
        worker_id: str,
        job_types: tuple[str, ...] = ("audio", "render", "yt_dlp"),
    ) -> ClaimedJob | None:
        """Legacy compatibility claim signature delegating to `worker_claim_next_job`.

        NOTE: On a Migration 006 database, `worker_claim_next_job` rejects `render`/`ai_text`
        with `P0409 / CONFLICT_USE_HEAVY_CLAIM_RPC`. Use `claim_light_job(...)` for light
        jobs and `claim_heavy_job(...)` for heavy jobs.
        """
        data = self._exec_rpc(
            "worker_claim_next_job",
            {"p_worker_id": worker_id, "p_job_types": list(job_types)},
        )
        return _parse_claimed_job(data)

    def heartbeat_job(
        self,
        job_id: str,
        worker_id: str,
        log_line: str | None = None,
    ) -> dict[str, Any]:
        """Renews heartbeat for a light job (`audio`, `yt_dlp`) via `worker_heartbeat_job`."""
        params: dict[str, Any] = {
            "p_job_id": job_id,
            "p_worker_id": worker_id,
        }
        if log_line is not None:
            params["p_log_line"] = log_line[:500]
        data = self._exec_rpc("worker_heartbeat_job", params)
        return dict(data) if isinstance(data, Mapping) else {}

    def complete_job(
        self,
        job_id: str,
        worker_id: str,
        result_json: dict[str, Any] | None = None,
        log_line: str | None = None,
    ) -> dict[str, Any]:
        """Completes a light job (`audio`, `yt_dlp`) via `worker_complete_job`."""
        params: dict[str, Any] = {
            "p_job_id": job_id,
            "p_worker_id": worker_id,
            "p_result_json": result_json or {},
        }
        if log_line is not None:
            params["p_log_line"] = log_line[:500]
        data = self._exec_rpc("worker_complete_job", params)
        return dict(data) if isinstance(data, Mapping) else {}

    def fail_job(
        self,
        job_id: str,
        worker_id: str,
        error: str,
        retryable: bool = True,
        log_line: str | None = None,
    ) -> dict[str, Any]:
        """Fails or requeues a light job (`audio`, `yt_dlp`) via `worker_fail_job`."""
        params: dict[str, Any] = {
            "p_job_id": job_id,
            "p_worker_id": worker_id,
            "p_error": error[:500],
            "p_retryable": bool(retryable),
        }
        if log_line is not None:
            params["p_log_line"] = log_line[:500]
        data = self._exec_rpc("worker_fail_job", params)
        return dict(data) if isinstance(data, Mapping) else {}

    # ------------------------------------------------------------------
    # Heavy-Job RPCs (`ai_text`, `render`) — Fenced via Migration 006
    # ------------------------------------------------------------------

    def claim_heavy_job(
        self,
        worker_id: str,
        job_types: tuple[str, ...] = ("ai_text", "render"),
        lease_ttl_seconds: int = DEFAULT_HEAVY_LEASE_TTL_SEC,
    ) -> ClaimedJob | None:
        """Claims a heavy job (`ai_text`, `render`) atomically with `heavy_compute` lease."""
        data = self._exec_rpc(
            "worker_claim_heavy_job",
            {
                "p_worker_id": worker_id,
                "p_job_types": list(job_types),
                "p_lease_ttl_seconds": int(lease_ttl_seconds),
            },
        )
        return _parse_claimed_job(data)

    def heartbeat_heavy_job(
        self,
        job_id: str,
        worker_id: str,
        fencing_token: int,
        lease_ttl_seconds: int = DEFAULT_HEAVY_LEASE_TTL_SEC,
        log_line: str | None = None,
    ) -> dict[str, Any]:
        """Renews a fenced heavy job lease (`worker_heartbeat_heavy_job`)."""
        token = _validate_positive_fencing_token(fencing_token)
        params: dict[str, Any] = {
            "p_job_id": job_id,
            "p_worker_id": worker_id,
            "p_fencing_token": token,
            "p_lease_ttl_seconds": int(lease_ttl_seconds),
        }
        if log_line is not None:
            params["p_log_line"] = log_line[:500]
        data = self._exec_rpc("worker_heartbeat_heavy_job", params)
        return dict(data) if isinstance(data, Mapping) else {}

    def complete_render_job_fenced(
        self,
        job_id: str,
        worker_id: str,
        fencing_token: int,
        video_url: str,
        process_confirmed_stopped: bool,
        result_json: dict[str, Any] | None = None,
        log_line: str | None = None,
    ) -> dict[str, Any]:
        """Atomically finalizes an Ekko `render` job via Migration 006 7-arg RPC."""
        token = _validate_positive_fencing_token(fencing_token)
        params: dict[str, Any] = {
            "p_job_id": job_id,
            "p_worker_id": worker_id,
            "p_fencing_token": token,
            "p_video_url": video_url,
            "p_process_confirmed_stopped": bool(process_confirmed_stopped),
            "p_result_json": result_json if result_json is not None else {},
            "p_log_line": log_line[:500] if log_line is not None else None,
        }
        data = self._exec_rpc("worker_complete_render_job", params)
        return dict(data) if isinstance(data, Mapping) else {}

    def complete_ai_text_job(
        self,
        job_id: str,
        worker_id: str,
        fencing_token: int,
        result_json: dict[str, Any],
        process_confirmed_stopped: bool,
        provider_used: str = "antigravity_cli",
        log_line: str | None = None,
    ) -> dict[str, Any]:
        """Atomically finalizes an `ai_text` job via Migration 006 7-arg RPC."""
        token = _validate_positive_fencing_token(fencing_token)
        params: dict[str, Any] = {
            "p_job_id": job_id,
            "p_worker_id": worker_id,
            "p_fencing_token": token,
            "p_result_json": result_json,
            "p_process_confirmed_stopped": bool(process_confirmed_stopped),
            "p_provider_used": provider_used,
            "p_log_line": log_line[:500] if log_line is not None else None,
        }
        data = self._exec_rpc("worker_complete_ai_text_job", params)
        return dict(data) if isinstance(data, Mapping) else {}

    def fail_heavy_job(
        self,
        job_id: str,
        worker_id: str,
        fencing_token: int,
        error: str,
        *,
        error_code: str | None = None,
        retryable: bool = False,
        process_confirmed_stopped: bool = False,
        log_line: str | None = None,
    ) -> dict[str, Any]:
        """Fails or requeues a heavy job via Migration 006 8-arg `worker_fail_heavy_job`.

        Enforces policy: `validation_failed` ALWAYS sets `p_retryable = False` (0 retries).
        """
        token = _validate_positive_fencing_token(fencing_token)
        clean_error_code = error_code.strip().lower() if isinstance(error_code, str) and error_code.strip() else None
        effective_retryable = False if clean_error_code == "validation_failed" else bool(retryable)
        params: dict[str, Any] = {
            "p_job_id": job_id,
            "p_worker_id": worker_id,
            "p_fencing_token": token,
            "p_error": error[:500],
            "p_error_code": clean_error_code,
            "p_retryable": effective_retryable,
            "p_process_confirmed_stopped": bool(process_confirmed_stopped),
            "p_log_line": log_line[:500] if log_line is not None else None,
        }
        data = self._exec_rpc("worker_fail_heavy_job", params)
        return dict(data) if isinstance(data, Mapping) else {}

    # ------------------------------------------------------------------
    # Quarantine & Finalization Status Lookup RPCs (Migration 006)
    # ------------------------------------------------------------------

    def report_quarantine(
        self,
        worker_id: str,
        quarantine_id: str,
        reason: str,
        fencing_token: int | None = None,
    ) -> dict[str, Any]:
        """Reports a local heavy-compute quarantine incident (`worker_report_quarantine`)."""
        if fencing_token is not None and (
            isinstance(fencing_token, bool) or not isinstance(fencing_token, int) or fencing_token < 0
        ):
            raise ValueError("fencing_token must be None or a non-negative integer.")
        params: dict[str, Any] = {
            "p_worker_id": worker_id,
            "p_quarantine_id": quarantine_id,
            "p_reason": reason[:500],
            "p_fencing_token": fencing_token,
        }
        data = self._exec_rpc("worker_report_quarantine", params)
        return dict(data) if isinstance(data, Mapping) else {}

    def get_job_finalization_status(
        self,
        job_id: str,
        worker_id: str,
        fencing_token: int,
    ) -> dict[str, Any]:
        """Read-only anti-enumeration lookup (`worker_get_job_finalization_status`)."""
        token = _validate_positive_fencing_token(fencing_token)
        data = self._exec_rpc(
            "worker_get_job_finalization_status",
            {
                "p_job_id": job_id,
                "p_worker_id": worker_id,
                "p_fencing_token": token,
            },
        )
        return dict(data) if isinstance(data, Mapping) else {}

    # ------------------------------------------------------------------
    # Operator & Recovery RPCs
    # ------------------------------------------------------------------

    def cancel_job(
        self,
        job_id: str,
        reason: str | None = None,
    ) -> dict[str, Any]:
        params: dict[str, Any] = {"p_job_id": job_id}
        if reason is not None:
            params["p_reason"] = reason[:300]
        data = self._exec_rpc("worker_cancel_job", params)
        return dict(data) if isinstance(data, Mapping) else {}

    def recover_stale_jobs(
        self,
        lease_timeout_seconds: int = DEFAULT_HEAVY_LEASE_TTL_SEC,
    ) -> dict[str, Any]:
        data = self._exec_rpc(
            "worker_recover_stale_jobs",
            {"p_lease_timeout_seconds": int(lease_timeout_seconds)},
        )
        return dict(data) if isinstance(data, Mapping) else {}

    # ------------------------------------------------------------------
    # DEPRECATED Legacy Compatibility Shim (Removed in Phase 3.5B.4)
    # ------------------------------------------------------------------

    def complete_render_job(
        self,
        job_id: str,
        worker_id: str,
        video_url: str,
        result_json: dict[str, Any] | None = None,
        log_line: str | None = None,
    ) -> dict[str, Any]:
        """DEPRECATED 5-arg shim retained ONLY for legacy Poller/Ekko offline tests until 3.5B.4.

        WARNING: NOT compatible with a Migration 006 database (the 5-arg overload was
        dropped in Migration 006). Use `complete_render_job_fenced(...)` for Migration 006.
        """
        params: dict[str, Any] = {
            "p_job_id": job_id,
            "p_worker_id": worker_id,
            "p_video_url": video_url,
            "p_result_json": result_json if result_json is not None else {},
        }
        if log_line is not None:
            params["p_log_line"] = log_line[:500]

        try:
            response = self._client.rpc("worker_complete_render_job", params).execute()
        except Exception as exc:
            code, msg = _extract_error_details(exc)
            mapped = _map_rpc_error("worker_complete_render_job", code, msg, exc=exc)
            if isinstance(mapped, (LeaseLostError, PermanentJobError, ResourceQuarantinedError, FinalizationConflictError)):
                raise mapped from exc
            raise RetryableJobError(
                f"RPC worker_complete_render_job failed ({code or type(exc).__name__})."
            ) from exc

        error = getattr(response, "error", None)
        if error:
            code = str(
                getattr(error, "code", None)
                or (error.get("code") if isinstance(error, Mapping) else "")
                or ""
            ).upper()
            msg = str(
                getattr(error, "message", None)
                or (error.get("message") if isinstance(error, Mapping) else "")
                or ""
            )
            mapped = _map_rpc_error("worker_complete_render_job", code, msg)
            if isinstance(mapped, (LeaseLostError, PermanentJobError, ResourceQuarantinedError, FinalizationConflictError)):
                raise mapped
            raise RetryableJobError(
                f"RPC worker_complete_render_job returned error ({code or 'DB_ERROR'})."
            )

        data = getattr(response, "data", None)
        return dict(data) if isinstance(data, Mapping) else {}
