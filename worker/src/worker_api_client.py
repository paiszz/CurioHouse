"""Authenticated HTTP client for Local Worker -> Web Studio Proxy API communication.

Milestone 3.5B.2:
- Authenticates every request with `Authorization: Bearer <WORKER_API_TOKEN>`.
- Enforces explicit `httpx.Timeout` (connect/read/write/pool).
- Strict retry policy:
  * Non-idempotent requests (e.g. `claim`) use 0 retries (`idempotent=False`)
    so read timeouts can NEVER cause double-claims.
  * Idempotent requests (`complete`, `fail`, `report_quarantine`,
    `get_job_finalization_status`, `report_presence`) use bounded retries
    (default 2, max 3) ONLY on transient network/timeout or HTTP 429/502/503/504,
    always sending the exact same `job_id` + `fencing_token` without re-running
    any OS subprocess.
- Redacts `WORKER_API_TOKEN` and secret patterns from ALL logs and exception
  messages via `redact_secrets(...)`, and hides the token from `repr()`.

IMPORTANT (Provisional 3.5C Contract):
- The Web Studio Proxy API routes for `ai_text` are NOT implemented yet (Phase 3.5C).
- All default endpoint paths in `PROVISIONAL_WORKER_API_PATHS` are explicitly
  marked PROVISIONAL and can be overridden via `endpoint_paths` once 3.5C locks
  the final Web Studio route contracts.
"""

from __future__ import annotations

import logging
import time
from typing import Any, Callable, Mapping

import httpx

from worker.src.errors import (
    FinalizationConflictError,
    LeaseLostError,
    PermanentJobError,
    ResourceQuarantinedError,
    RpcCategoryMismatchError,
    TransientNetworkError,
    WorkerError,
)
from worker.src.logging_utils import redact_secrets

_LOGGER = logging.getLogger("curiohouse.worker.api_client")

_TRANSIENT_HTTP_STATUSES = frozenset({429, 502, 503, 504})

# PROVISIONAL endpoint paths — Web Studio routes will be finalized in Milestone 3.5C.
PROVISIONAL_WORKER_API_PATHS: dict[str, str] = {
    "claim": "/api/worker/ai-text/claim",
    "heartbeat": "/api/worker/ai-text/heartbeat",
    "complete": "/api/worker/ai-text/complete",
    "fail": "/api/worker/ai-text/fail",
    "presence": "/api/worker/presence",
    "quarantine": "/api/worker/quarantine",
    "finalization_status": "/api/worker/finalization-status",
}


class WorkerApiAuthError(PermanentJobError):
    """Raised on HTTP 401/403 authentication or authorization rejection (0 retries)."""


class WorkerApiNotImplementedError(PermanentJobError):
    """Raised on HTTP 501 Not Implemented (strictly 0 retries, non-transient)."""


class WorkerApiClient:
    """Bounded, secret-redacting HTTP client using Bearer `WORKER_API_TOKEN`."""

    def __init__(
        self,
        base_url: str,
        worker_api_token: str,
        *,
        connect_timeout_sec: float = 5.0,
        read_timeout_sec: float = 15.0,
        write_timeout_sec: float = 10.0,
        pool_timeout_sec: float = 5.0,
        max_idempotent_retries: int = 2,
        retry_backoff_sec: float = 0.25,
        endpoint_paths: Mapping[str, str] | None = None,
        http_client: httpx.Client | None = None,
        sleep_fn: Callable[[float], None] = time.sleep,
        logger: logging.Logger | None = None,
    ) -> None:
        clean_url = (base_url or "").strip().rstrip("/")
        if not clean_url or not clean_url.startswith(("http://", "https://")):
            raise ValueError("base_url must start with http:// or https://.")

        clean_token = (worker_api_token or "").strip()
        if not clean_token or any(ch in clean_token for ch in ("\r", "\n", "\x00")):
            raise ValueError("worker_api_token must be a non-empty single-line token.")

        if isinstance(max_idempotent_retries, bool) or not (0 <= int(max_idempotent_retries) <= 3):
            raise ValueError("max_idempotent_retries must be an integer between 0 and 3.")

        self._base_url = clean_url
        self._api_token = clean_token
        self._max_idempotent_retries = int(max_idempotent_retries)
        self._retry_backoff_sec = max(0.0, float(retry_backoff_sec))
        self._sleep_fn = sleep_fn
        self._logger = logger or _LOGGER

        merged_paths = dict(PROVISIONAL_WORKER_API_PATHS)
        if endpoint_paths:
            for key, val in endpoint_paths.items():
                if isinstance(val, str) and val.startswith("/"):
                    merged_paths[key] = val
        self._paths = merged_paths

        self._timeout = httpx.Timeout(
            connect=max(0.1, float(connect_timeout_sec)),
            read=max(0.1, float(read_timeout_sec)),
            write=max(0.1, float(write_timeout_sec)),
            pool=max(0.1, float(pool_timeout_sec)),
        )
        self._owns_client = http_client is None
        self._client = http_client or httpx.Client(
            base_url=self._base_url,
            timeout=self._timeout,
            follow_redirects=False,
        )

    def __repr__(self) -> str:
        return f"WorkerApiClient(base_url={self._base_url!r}, token='[REDACTED]')"

    @property
    def base_url(self) -> str:
        return self._base_url

    @property
    def provisional_paths(self) -> dict[str, str]:
        return dict(self._paths)

    def close(self) -> None:
        if self._owns_client:
            self._client.close()

    def __enter__(self) -> "WorkerApiClient":
        return self

    def __exit__(self, *_exc: Any) -> None:
        self.close()

    def _redact(self, text: str) -> str:
        return redact_secrets(text, (self._api_token,))

    def _build_headers(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self._api_token}",
            "Accept": "application/json",
            "Content-Type": "application/json",
        }

    def _map_http_error(self, path: str, status_code: int, body_text: str) -> WorkerError:
        error_code = ""
        error_detail = ""
        try:
            parsed = httpx.Response(status_code=status_code, text=body_text).json()
            if isinstance(parsed, Mapping):
                error_code = str(parsed.get("code") or parsed.get("error_code") or "").upper()
                error_detail = str(parsed.get("error") or parsed.get("message") or "")
        except Exception:
            error_detail = body_text[:300]

        combined_upper = f"{error_code} {error_detail}".upper()
        safe_detail = self._redact(error_detail[:300])

        if status_code in (401, 403):
            return WorkerApiAuthError(
                f"Worker API authentication rejected on {path} (HTTP {status_code})."
            )

        if status_code == 409:
            if "CONFLICT_STALE_FENCING_TOKEN" in combined_upper or "CONFLICT_LEASE_LOST" in combined_upper:
                return LeaseLostError(
                    f"Worker API lease/fencing conflict on {path} (HTTP 409)."
                )
            if (
                "CONFLICT_RESOURCE_QUARANTINED" in combined_upper
                or "CONFLICT_ALREADY_CLEARED_QUARANTINE_ID" in combined_upper
            ):
                return ResourceQuarantinedError(
                    f"Worker API resource quarantined on {path} (HTTP 409)."
                )
            if "CONFLICT_ALREADY_FINALIZED" in combined_upper:
                return FinalizationConflictError(
                    f"Worker API cross-outcome finalization conflict on {path} (HTTP 409)."
                )
            if "CONFLICT_USE_HEAVY_" in combined_upper:
                return RpcCategoryMismatchError(
                    f"Worker API RPC category mismatch on {path} (HTTP 409)."
                )
            return PermanentJobError(
                f"Worker API conflict on {path} (HTTP 409): {safe_detail or 'CONFLICT'}"
            )

        if status_code == 501:
            return WorkerApiNotImplementedError(
                f"Worker API endpoint not implemented on {path} (HTTP 501): {safe_detail or 'NOT_IMPLEMENTED'}"
            )

        if status_code in _TRANSIENT_HTTP_STATUSES:
            return TransientNetworkError(
                f"Worker API transient HTTP {status_code} on {path}."
            )

        if 400 <= status_code < 500:
            return PermanentJobError(
                f"Worker API client error on {path} (HTTP {status_code}): {safe_detail or 'BAD_REQUEST'}"
            )

        return TransientNetworkError(
            f"Worker API server error on {path} (HTTP {status_code})."
        )

    def _request_json(
        self,
        method: str,
        path: str,
        *,
        json_body: Mapping[str, Any] | None = None,
        params: Mapping[str, Any] | None = None,
        idempotent: bool = False,
    ) -> dict[str, Any]:
        if not isinstance(path, str) or not path.startswith("/"):
            raise ValueError("API path must start with '/'.")

        max_attempts = (1 + self._max_idempotent_retries) if idempotent else 1
        last_transient: TransientNetworkError | None = None

        for attempt in range(1, max_attempts + 1):
            try:
                response = self._client.request(
                    method=method,
                    url=f"{self._base_url}{path}",
                    headers=self._build_headers(),
                    json=dict(json_body) if json_body is not None else None,
                    params=dict(params) if params is not None else None,
                    timeout=self._timeout,
                )
            except (httpx.TimeoutException, httpx.ConnectError, httpx.NetworkError) as exc:
                safe_type = type(exc).__name__
                last_transient = TransientNetworkError(
                    self._redact(
                        f"Worker API {method} {path} failed on attempt {attempt}/{max_attempts} ({safe_type})."
                    )
                )
                self._logger.warning(
                    "%s",
                    self._redact(
                        f"Transient Worker API error ({safe_type}) on {method} {path} "
                        f"attempt {attempt}/{max_attempts}"
                    ),
                )
                if attempt < max_attempts:
                    self._sleep_fn(self._retry_backoff_sec * attempt)
                    continue
                raise last_transient from exc
            except httpx.HTTPError as exc:
                raise WorkerError(
                    self._redact(
                        f"Worker API HTTP error on {method} {path} ({type(exc).__name__})."
                    )
                ) from exc

            if 200 <= response.status_code < 300:
                if not response.content:
                    return {}
                try:
                    parsed = response.json()
                except ValueError as exc:
                    raise WorkerError(
                        f"Worker API returned non-JSON response on {method} {path} (HTTP {response.status_code})."
                    ) from exc
                if not isinstance(parsed, Mapping):
                    raise WorkerError(
                        f"Worker API returned non-object JSON payload on {method} {path}."
                    )
                return dict(parsed)

            mapped = self._map_http_error(path, response.status_code, response.text)
            if isinstance(mapped, TransientNetworkError) and attempt < max_attempts:
                last_transient = mapped
                self._logger.warning(
                    "Retrying idempotent Worker API %s %s after HTTP %d (attempt %d/%d)",
                    method,
                    path,
                    response.status_code,
                    attempt,
                    max_attempts,
                )
                self._sleep_fn(self._retry_backoff_sec * attempt)
                continue
            raise mapped

        assert last_transient is not None
        raise last_transient

    def post_json(
        self,
        path: str,
        payload: Mapping[str, Any],
        *,
        idempotent: bool = False,
    ) -> dict[str, Any]:
        return self._request_json("POST", path, json_body=payload, idempotent=idempotent)

    def get_json(
        self,
        path: str,
        params: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        return self._request_json("GET", path, params=params, idempotent=True)

    # ------------------------------------------------------------------
    # PROVISIONAL Web Studio Proxy API wrappers (pending Phase 3.5C lock)
    # ------------------------------------------------------------------

    def claim_ai_text_job(
        self,
        *,
        worker_id: str,
        lease_ttl_seconds: int = 90,
    ) -> dict[str, Any]:
        """PROVISIONAL (3.5C): Non-idempotent claim — strictly 0 retries."""
        return self.post_json(
            self._paths["claim"],
            {
                "worker_id": worker_id,
                "job_types": ["ai_text"],
                "lease_ttl_seconds": int(lease_ttl_seconds),
            },
            idempotent=False,
        )

    def heartbeat_ai_text_job(
        self,
        *,
        job_id: str,
        worker_id: str,
        fencing_token: int,
        lease_ttl_seconds: int = 90,
        log_line: str | None = None,
    ) -> dict[str, Any]:
        """PROVISIONAL (3.5C): Single-attempt heartbeat (HeartbeatRunner manages cadence)."""
        payload: dict[str, Any] = {
            "job_id": job_id,
            "worker_id": worker_id,
            "fencing_token": int(fencing_token),
            "lease_ttl_seconds": int(lease_ttl_seconds),
        }
        if log_line is not None:
            payload["log_line"] = log_line[:500]
        return self.post_json(self._paths["heartbeat"], payload, idempotent=False)

    def complete_ai_text_job(
        self,
        *,
        job_id: str,
        worker_id: str,
        fencing_token: int,
        result_json: Mapping[str, Any],
        process_confirmed_stopped: bool,
        provider_used: str = "antigravity_cli",
        log_line: str | None = None,
    ) -> dict[str, Any]:
        """PROVISIONAL (3.5C): Idempotent fenced finalization (bounded retry, same token)."""
        payload: dict[str, Any] = {
            "job_id": job_id,
            "worker_id": worker_id,
            "fencing_token": int(fencing_token),
            "result_json": dict(result_json),
            "process_confirmed_stopped": bool(process_confirmed_stopped),
            "provider_used": provider_used,
        }
        if log_line is not None:
            payload["log_line"] = log_line[:500]
        return self.post_json(self._paths["complete"], payload, idempotent=True)

    def fail_ai_text_job(
        self,
        *,
        job_id: str,
        worker_id: str,
        fencing_token: int,
        error: str,
        error_code: str | None = None,
        retryable: bool = False,
        process_confirmed_stopped: bool = False,
        log_line: str | None = None,
    ) -> dict[str, Any]:
        """PROVISIONAL (3.5C): Idempotent fenced failure reporting (validation_failed => 0 retries)."""
        clean_code = error_code.strip().lower() if isinstance(error_code, str) and error_code.strip() else None
        effective_retryable = False if clean_code == "validation_failed" else bool(retryable)
        payload: dict[str, Any] = {
            "job_id": job_id,
            "worker_id": worker_id,
            "fencing_token": int(fencing_token),
            "error": self._redact(error)[:500],
            "error_code": clean_code,
            "retryable": effective_retryable,
            "process_confirmed_stopped": bool(process_confirmed_stopped),
        }
        if log_line is not None:
            payload["log_line"] = self._redact(log_line)[:500]
        return self.post_json(self._paths["fail"], payload, idempotent=True)

    def report_presence(
        self,
        *,
        worker_id: str,
        status: str = "online",
        quarantined: bool = False,
    ) -> dict[str, Any]:
        """PROVISIONAL (3.5C): Idempotent worker presence heartbeat."""
        return self.post_json(
            self._paths["presence"],
            {
                "worker_id": worker_id,
                "status": status,
                "quarantined": bool(quarantined),
            },
            idempotent=True,
        )

    def report_quarantine(
        self,
        *,
        worker_id: str,
        quarantine_id: str,
        reason: str,
        fencing_token: int | None = None,
    ) -> dict[str, Any]:
        """PROVISIONAL (3.5C): Idempotent quarantine incident report."""
        payload: dict[str, Any] = {
            "worker_id": worker_id,
            "quarantine_id": quarantine_id,
            "reason": self._redact(reason)[:500],
            "fencing_token": fencing_token,
        }
        return self.post_json(self._paths["quarantine"], payload, idempotent=True)

    def get_job_finalization_status(
        self,
        *,
        job_id: str,
        worker_id: str,
        fencing_token: int,
    ) -> dict[str, Any]:
        """PROVISIONAL (3.5C): Read-only idempotent finalization status lookup."""
        return self.get_json(
            self._paths["finalization_status"],
            params={
                "job_id": job_id,
                "worker_id": worker_id,
                "fencing_token": int(fencing_token),
            },
        )
