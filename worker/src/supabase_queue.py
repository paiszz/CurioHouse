"""Supabase RPC client wrapper for CurioHouse worker queue operations."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Mapping, Protocol

from worker.src.errors import LeaseLostError, WorkerError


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


def create_supabase_worker_client(
    supabase_url: str,
    supabase_secret_key: str,
) -> SupabaseRpcClientProtocol:
    """Creates a server-side Supabase client authenticated with `service_role`."""
    from supabase import create_client  # Lazy import so offline tests need no network

    return create_client(supabase_url, supabase_secret_key)


def _extract_error_details(exc: Exception) -> tuple[str, str]:
    code = str(getattr(exc, "code", "") or "").upper()
    message = str(getattr(exc, "message", "") or str(exc) or "")
    return code, message


class WorkerQueueClient:
    """Thin, typed wrapper over the Migration 004 PostgreSQL queue RPCs."""

    def __init__(self, client: SupabaseRpcClientProtocol) -> None:
        self._client = client

    def _exec_rpc(self, fn_name: str, params: dict[str, Any]) -> Any:
        try:
            response = self._client.rpc(fn_name, params).execute()
        except Exception as exc:
            code, msg = _extract_error_details(exc)
            if code == "P0409" and "CONFLICT_LEASE_LOST" in msg:
                raise LeaseLostError("Worker lease was lost.") from exc
            if "CONFLICT_LEASE_LOST" in msg:
                raise LeaseLostError("Worker lease was lost.") from exc
            raise WorkerError(f"RPC {fn_name} failed ({code or type(exc).__name__}).") from exc

        error = getattr(response, "error", None)
        if error:
            code = str(getattr(error, "code", None) or (error.get("code") if isinstance(error, Mapping) else "") or "").upper()
            msg = str(getattr(error, "message", None) or (error.get("message") if isinstance(error, Mapping) else "") or "")
            if code == "P0409" and "CONFLICT_LEASE_LOST" in msg:
                raise LeaseLostError("Worker lease was lost.")
            raise WorkerError(f"RPC {fn_name} returned error ({code or 'DB_ERROR'}).")

        return getattr(response, "data", None)

    def claim_next_job(
        self,
        worker_id: str,
        job_types: tuple[str, ...] = ("audio", "render", "yt_dlp"),
    ) -> ClaimedJob | None:
        data = self._exec_rpc(
            "worker_claim_next_job",
            {"p_worker_id": worker_id, "p_job_types": list(job_types)},
        )
        if not data or not isinstance(data, Mapping):
            return None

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
        )

    def heartbeat_job(
        self,
        job_id: str,
        worker_id: str,
        log_line: str | None = None,
    ) -> dict[str, Any]:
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

    def recover_stale_jobs(self, lease_timeout_seconds: int = 300) -> dict[str, Any]:
        data = self._exec_rpc(
            "worker_recover_stale_jobs",
            {"p_lease_timeout_seconds": int(lease_timeout_seconds)},
        )
        return dict(data) if isinstance(data, Mapping) else {}
