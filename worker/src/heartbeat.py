"""Background heartbeat thread keeping a claimed worker job lease alive (light & heavy).

Supports both:
- Light jobs (`audio`, `yt_dlp`) via `WorkerQueueClient.heartbeat_job(...)`
- Heavy jobs (`render`, `ai_text`) via `WorkerQueueClient.heartbeat_heavy_job(...)`
  with mandatory `fencing_token` and default 90-second lease TTL.

Safety guarantees (Milestone 3.5B.2):
- `LeaseLostError`, `ResourceQuarantinedError`, and `RpcCategoryMismatchError`
  immediately set `lease_lost_event` and terminate the heartbeat loop.
- A timed-out or failed heartbeat NEVER proves the lease was renewed: only
  confirmed responses advance `last_confirmed_lease_expires_at`. If the confirmed
  expiry elapses (or `consecutive_failures >= max_consecutive_failures`),
  `HeartbeatRunner` fails closed by setting `lease_lost_event`.
- `HeartbeatRunner` NEVER touches or releases `WindowsNamedMutex` (mutex
  acquire/release belongs strictly to the main poller thread).
"""

from __future__ import annotations

from datetime import datetime, timezone
import logging
import threading
from typing import Any, Callable, Mapping

from worker.src.errors import (
    LeaseLostError,
    ResourceQuarantinedError,
    RpcCategoryMismatchError,
)
from worker.src.supabase_queue import (
    DEFAULT_HEAVY_LEASE_TTL_SEC,
    HEAVY_JOB_TYPES,
    WorkerQueueClient,
)


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _parse_iso_utc(raw: str | None) -> datetime | None:
    if not isinstance(raw, str) or not raw.strip():
        return None
    text = raw.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


class HeartbeatRunner:
    """Periodically renews a light or heavy job lease with fail-closed expiry tracking."""

    def __init__(
        self,
        queue: WorkerQueueClient,
        job_id: str,
        worker_id: str,
        interval_sec: float,
        logger: logging.Logger,
        max_consecutive_failures: int = 3,
        stop_timeout_sec: float = 18.0,
        *,
        job_type: str = "audio",
        fencing_token: int | None = None,
        lease_ttl_seconds: int = DEFAULT_HEAVY_LEASE_TTL_SEC,
        initial_lease_expires_at: str | None = None,
        heartbeat_fn: Callable[[], Mapping[str, Any] | None] | None = None,
        utc_now_fn: Callable[[], datetime] | None = None,
    ) -> None:
        clean_job_type = (job_type or "audio").strip().lower()
        is_heavy = clean_job_type in HEAVY_JOB_TYPES
        if is_heavy and heartbeat_fn is None:
            if (
                isinstance(fencing_token, bool)
                or not isinstance(fencing_token, int)
                or fencing_token <= 0
            ):
                raise ValueError(
                    "Heavy HeartbeatRunner requires a positive integer fencing_token."
                )

        self._queue = queue
        self._job_id = job_id
        self._worker_id = worker_id
        self._job_type = clean_job_type
        self._is_heavy = is_heavy
        self._fencing_token = fencing_token
        self._lease_ttl_seconds = max(30, int(lease_ttl_seconds))
        self._heartbeat_fn = heartbeat_fn
        self._utc_now_fn = utc_now_fn or _utc_now
        self._interval_sec = max(0.02, float(interval_sec))
        self._logger = logger
        self._max_consecutive_failures = max(1, int(max_consecutive_failures))
        self._stop_timeout_sec = max(0.05, float(stop_timeout_sec))
        self._stop_event = threading.Event()
        self.lease_lost_event = threading.Event()
        self.heartbeat_error: Exception | None = None
        self.consecutive_failures: int = 0
        self.successful_heartbeats: int = 0
        self.last_confirmed_lease_expires_at: datetime | None = _parse_iso_utc(
            initial_lease_expires_at
        )
        self._thread: threading.Thread | None = None

    @property
    def is_heavy(self) -> bool:
        return self._is_heavy

    @property
    def fencing_token(self) -> int | None:
        return self._fencing_token

    @property
    def is_alive(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def is_lease_confirmed_valid(self) -> bool:
        """Fail-closed check: returns False if lease_lost_event is set or confirmed expiry elapsed."""
        if self.lease_lost_event.is_set():
            return False
        if (
            self.last_confirmed_lease_expires_at is not None
            and self._utc_now_fn() >= self.last_confirmed_lease_expires_at
        ):
            return False
        return True

    def start(self) -> None:
        self._thread = threading.Thread(
            target=self._loop,
            name=f"heartbeat-{self._job_id[:8]}",
            daemon=True,
        )
        self._thread.start()

    def stop(self, *, timeout_sec: float | None = None) -> None:
        """Signals the heartbeat thread to stop and waits until it has fully exited.

        Never returns normally while the heartbeat thread is still alive: if the
        thread fails to exit within `timeout_sec`, marks `lease_lost_event` and
        raises `LeaseLostError` so the caller aborts finalization safely.
        """
        self._stop_event.set()
        if self._thread is None:
            return
        wait_sec = (
            self._stop_timeout_sec
            if timeout_sec is None
            else max(0.01, float(timeout_sec))
        )
        if self._thread.is_alive():
            self._thread.join(timeout=wait_sec)
        if self._thread.is_alive():
            self.lease_lost_event.set()
            self._logger.error(
                "Heartbeat thread for job %s did not stop within %.2fs; marking lease unsafe.",
                self._job_id,
                wait_sec,
            )
            raise LeaseLostError(
                f"Heartbeat thread for job {self._job_id} did not stop within {wait_sec:.2f}s."
            )

    def _send_heartbeat(self) -> Mapping[str, Any] | None:
        if self._heartbeat_fn is not None:
            return self._heartbeat_fn()
        if self._is_heavy:
            assert self._fencing_token is not None
            return self._queue.heartbeat_heavy_job(
                self._job_id,
                self._worker_id,
                fencing_token=self._fencing_token,
                lease_ttl_seconds=self._lease_ttl_seconds,
            )
        return self._queue.heartbeat_job(self._job_id, self._worker_id)

    def _check_confirmed_expiry_elapsed(self) -> bool:
        if (
            self.last_confirmed_lease_expires_at is not None
            and self._utc_now_fn() >= self.last_confirmed_lease_expires_at
        ):
            self.heartbeat_error = LeaseLostError(
                f"Confirmed lease expiry elapsed for job {self._job_id} without renewal."
            )
            self.lease_lost_event.set()
            self._logger.error(
                "Confirmed lease expiry elapsed for job %s; marking lease lost fail-closed.",
                self._job_id,
            )
            return True
        return False

    def _loop(self) -> None:
        while not self._stop_event.wait(self._interval_sec):
            if self._stop_event.is_set():
                return
            if self._check_confirmed_expiry_elapsed():
                return
            try:
                resp = self._send_heartbeat()
                self.consecutive_failures = 0
                self.heartbeat_error = None
                self.successful_heartbeats += 1
                if isinstance(resp, Mapping):
                    confirmed_exp = _parse_iso_utc(
                        str(resp["lease_expires_at"])
                        if resp.get("lease_expires_at") is not None
                        else None
                    )
                    if confirmed_exp is not None:
                        self.last_confirmed_lease_expires_at = confirmed_exp
            except (LeaseLostError, ResourceQuarantinedError, RpcCategoryMismatchError) as exc:
                self.heartbeat_error = exc
                self.lease_lost_event.set()
                self._logger.warning(
                    "Lease/governance lost during heartbeat for job %s (%s)",
                    self._job_id,
                    type(exc).__name__,
                )
                return
            except Exception as exc:
                self.consecutive_failures += 1
                self.heartbeat_error = exc
                self._logger.warning(
                    "Transient heartbeat failure %d/%d for job %s (%s)",
                    self.consecutive_failures,
                    self._max_consecutive_failures,
                    self._job_id,
                    type(exc).__name__,
                )
                if self._check_confirmed_expiry_elapsed():
                    return
                if self.consecutive_failures >= self._max_consecutive_failures:
                    self.lease_lost_event.set()
                    self._logger.error(
                        "Heartbeat exceeded max consecutive failures (%d) for job %s; marking lease lost.",
                        self._max_consecutive_failures,
                        self._job_id,
                    )
                    return
