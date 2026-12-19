"""Main polling loop, heavy mutex/quarantine governance, lease management, and shutdown.

Milestone 3.5B.4 Step 2:
- Separates light claims (`claim_light_job` for `audio`, `yt_dlp`) from heavy
  claims (`claim_heavy_job` for `ai_text`, `render`).
- Enforces single-session heavy mutual exclusion via `WindowsNamedMutex`
  (`Local\\CurioHouseHeavyComputeMutex`), acquired and released STRICTLY on the
  main poller thread (never passed to ThreadPoolExecutor, handlers, or HeartbeatRunner).
- Reads `PersistentQuarantineStore` fail-closed before heavy polling AND re-reads
  it immediately after `WAIT_OBJECT_0` before calling `claim_heavy_job()`.
- Handles `WAIT_ABANDONED`, `ProcessTerminationError`, and unverified finalization
  network errors fail-closed via persistent quarantine markers and `report_quarantine()`.
- Verifies `not heartbeat.lease_lost_event.is_set() and heartbeat.is_lease_confirmed_valid()`
  after `heartbeat.stop()` and before any finalization or failure mutation.
- Uses Migration 006 fenced RPCs (`complete_render_job_fenced`, `complete_ai_text_job`,
  `fail_heavy_job`, `get_job_finalization_status`) and routes `ai_text` through
  `WorkerApiClient` when provided.
"""

from __future__ import annotations

import concurrent.futures
import logging
import signal
import threading
import time
from typing import Any, Mapping, Protocol

from worker.src.config import WorkerConfig
from worker.src.dispatcher import JobDispatcher, JobExecutionContext
from worker.src.errors import (
    FinalizationConflictError,
    JobTimeoutError,
    LeaseLostError,
    PermanentJobError,
    ProcessTerminationError,
    ResourceQuarantinedError,
    RetryableJobError,
    RpcCategoryMismatchError,
    TransientNetworkError,
    UnknownJobTypeError,
    ValidationFailedError,
)
from worker.src.heartbeat import HeartbeatRunner
from worker.src.logging_utils import configure_worker_logger, redact_secrets
from worker.src.process_containment import (
    MutexAcquireResult,
    MutexAcquireStatus,
    PersistentQuarantineStore,
    QuarantineMarker,
    QuarantinePersistenceError,
    WindowsNamedMutex,
)
from worker.src.supabase_queue import (
    ClaimedJob,
    DEFAULT_HEAVY_LEASE_TTL_SEC,
    HEAVY_JOB_TYPES,
    LIGHT_JOB_TYPES,
    WorkerQueueClient,
    _parse_claimed_job,
)
from worker.src.temp_storage import job_temp_dir
from worker.src.worker_api_client import (
    WorkerApiClient,
    WorkerApiNotImplementedError,
)


DEFAULT_PRESENCE_INTERVAL_SEC: float = 30.0
DEFAULT_PRESENCE_SHUTDOWN_TIMEOUT_SEC: float = 3.0


class HeavyMutexProtocol(Protocol):
    """Structural protocol for `WindowsNamedMutex` (enables deterministic offline tests)."""

    @property
    def is_held(self) -> bool: ...

    def acquire(self, timeout_ms: int = 0) -> MutexAcquireResult: ...

    def release(self) -> None: ...

    def close(self) -> None: ...


class WorkerPoller:
    """Polls `public.worker_jobs`, enforces heavy mutex/quarantine governance, and executes handlers."""

    def __init__(
        self,
        config: WorkerConfig,
        queue: WorkerQueueClient,
        dispatcher: JobDispatcher,
        logger: logging.Logger | None = None,
        heartbeat_stop_timeout_sec: float = 18.0,
        *,
        heavy_mutex: HeavyMutexProtocol | None = None,
        quarantine_store: PersistentQuarantineStore | None = None,
        ai_text_api_client: WorkerApiClient | None = None,
        heavy_lease_ttl_sec: int = DEFAULT_HEAVY_LEASE_TTL_SEC,
        presence_interval_sec: float = DEFAULT_PRESENCE_INTERVAL_SEC,
        presence_shutdown_timeout_sec: float = DEFAULT_PRESENCE_SHUTDOWN_TIMEOUT_SEC,
    ) -> None:
        self._config = config
        self._queue = queue
        self._dispatcher = dispatcher
        self._secrets = tuple(
            s for s in (config.supabase_secret_key, config.worker_api_token) if s
        )
        self._logger = logger or configure_worker_logger(secrets=self._secrets)
        self._heartbeat_stop_timeout_sec = max(0.05, float(heartbeat_stop_timeout_sec))
        self._heavy_mutex: HeavyMutexProtocol = (
            heavy_mutex if heavy_mutex is not None else WindowsNamedMutex()
        )
        self._quarantine_store: PersistentQuarantineStore = (
            quarantine_store
            if quarantine_store is not None
            else PersistentQuarantineStore(config.state_dir)
        )
        self._ai_text_api_client = ai_text_api_client
        self._heavy_lease_ttl_sec = max(30, int(heavy_lease_ttl_sec))
        self._shutdown_event = threading.Event()
        self._quarantined: bool = False
        self._heavy_quarantined: bool = False
        self._quarantine_info: dict[str, Any] | None = None
        self._last_stale_recovery_ts: float = 0.0
        self._presence_interval_sec: float = max(0.05, float(presence_interval_sec))
        self._presence_shutdown_timeout_sec: float = max(
            0.05, float(presence_shutdown_timeout_sec)
        )
        self._last_presence_ts: float | None = None
        self._presence_lock = threading.Lock()
        self._presence_in_flight: bool = False
        self._active_job_count: int = 0

    @property
    def shutdown_requested(self) -> bool:
        return self._shutdown_event.is_set()

    @property
    def is_quarantined(self) -> bool:
        return self._quarantined or self._heavy_quarantined

    @property
    def is_heavy_quarantined(self) -> bool:
        return self._heavy_quarantined

    @property
    def quarantine_info(self) -> dict[str, Any] | None:
        return dict(self._quarantine_info) if self._quarantine_info is not None else None

    def _redact(self, text: str) -> str:
        return redact_secrets(text, self._secrets)

    def _enter_quarantine(
        self,
        *,
        job_id: str,
        reason: str,
        workspace: str,
        terminal_marked: bool = False,
        stop_worker: bool = True,
    ) -> None:
        safe_reason = self._redact(reason)
        self._quarantined = True
        self._heavy_quarantined = True
        self._quarantine_info = {
            "job_id": job_id,
            "worker_id": self._config.worker_id,
            "reason": safe_reason,
            "workspace": workspace,
            "terminal_marked": bool(terminal_marked),
        }
        if stop_worker:
            self._shutdown_event.set()
        self._logger.critical(
            "WORKER QUARANTINED: worker_id=%s job_id=%s terminal_marked=%s workspace=%s reason=%s. "
            "Refusing heavy jobs until manual CEO Clear Quarantine.",
            self._config.worker_id,
            job_id,
            terminal_marked,
            workspace,
            safe_reason,
        )

    def _persist_and_report_quarantine(
        self,
        *,
        source: str,
        reason: str,
        job_id: str | None = None,
        fencing_token: int | None = None,
        use_ai_text_api: bool = False,
    ) -> tuple[bool, QuarantineMarker | None]:
        """Atomically persists a local quarantine marker and reconciles with server.

        Returns `(marker_persisted, marker)`. Never auto-clears any marker.
        """
        safe_reason = self._redact(reason)[:500]
        marker = QuarantineMarker.create(
            reason=safe_reason,
            source=source,
            worker_id=self._config.worker_id,
            job_id=job_id,
            fencing_token=fencing_token,
            reported_to_db=False,
        )
        try:
            self._quarantine_store.write_marker(marker)
        except QuarantinePersistenceError as exc:
            self._logger.critical(
                "Failed to persist local quarantine marker (%s); entering fail-closed shutdown.",
                type(exc).__name__,
            )
            self._heavy_quarantined = True
            self._quarantined = True
            self._shutdown_event.set()
            return False, None

        self._heavy_quarantined = True
        self._quarantined = True

        # Best-effort server report & identity reconciliation (keep local marker intact if offline)
        try:
            if use_ai_text_api:
                if self._ai_text_api_client is None:
                    raise PermanentJobError(
                        "Refusing direct Supabase fallback for ai_text quarantine report: WorkerApiClient is required."
                    )
                resp = self._ai_text_api_client.report_quarantine(
                    worker_id=self._config.worker_id,
                    quarantine_id=marker.local_quarantine_id,
                    reason=safe_reason,
                    fencing_token=fencing_token,
                )
            else:
                resp = self._queue.report_quarantine(
                    worker_id=self._config.worker_id,
                    quarantine_id=marker.local_quarantine_id,
                    reason=safe_reason,
                    fencing_token=fencing_token,
                )
            if isinstance(resp, Mapping):
                srv_id = resp.get("active_quarantine_id")
                srv_epoch = resp.get("active_quarantine_epoch")
                if isinstance(srv_id, str) and srv_id.strip() and isinstance(srv_epoch, int) and not isinstance(srv_epoch, bool):
                    marker = self._quarantine_store.update_server_identity(
                        server_quarantine_id=srv_id.strip(),
                        server_quarantine_epoch=srv_epoch,
                        reported_to_db=True,
                    )
        except Exception as exc:
            self._logger.warning(
                "Could not report quarantine to server (%s); retaining local quarantine marker.",
                type(exc).__name__,
            )

        return True, marker

    def request_shutdown(self) -> None:
        if not self._shutdown_event.is_set():
            self._logger.info(
                "Graceful shutdown requested for worker %s.", self._config.worker_id
            )
            self._shutdown_event.set()

    def install_signal_handlers(self) -> None:
        def _handle(_signum: int, _frame: Any) -> None:
            self.request_shutdown()

        signal.signal(signal.SIGINT, _handle)
        if hasattr(signal, "SIGTERM"):
            signal.signal(signal.SIGTERM, _handle)

    def maybe_recover_stale_jobs(self, force: bool = False) -> dict[str, Any] | None:
        now = time.monotonic()
        if (
            not force
            and (now - self._last_stale_recovery_ts)
            < self._config.stale_recovery_interval_sec
        ):
            return None

        self._last_stale_recovery_ts = now
        try:
            result = self._queue.recover_stale_jobs(self._heavy_lease_ttl_sec)
            requeued = int(result.get("requeued_count", 0))
            failed = int(result.get("failed_count", 0))
            if requeued > 0 or failed > 0:
                self._logger.warning(
                    "Recovered stale jobs: requeued=%d failed=%d", requeued, failed
                )
            return result
        except Exception as exc:
            self._logger.error(
                "Stale job recovery scan failed (%s)", type(exc).__name__
            )
            return None

    def _check_local_quarantine_fail_closed(self) -> bool:
        """Returns True if local quarantine is active or unreadable (blocks heavy polling)."""
        state = self._quarantine_store.read_state()
        if state.is_quarantined:
            self._heavy_quarantined = True
            self._quarantined = True
            self._logger.warning(
                "Heavy polling blocked by persistent local quarantine (corrupted=%s, error=%s).",
                state.corrupted,
                state.error or "active_marker",
            )
            return True
        return False

    def maybe_report_presence(
        self,
        *,
        status: str | None = None,
        force: bool = False,
    ) -> bool:
        """Best-effort periodic telemetry to `POST /api/worker/presence`.

        Invariants (Milestone 3.5D Stage 2C Step 2):
        - Inactive when `_ai_text_api_client` is None.
        - Runs at most once per `presence_interval_sec` (default 30s) unless `force=True`.
        - Never overlaps concurrent presence requests (`_presence_in_flight` guard).
        - Never sends `offline` while an active job is running (`_active_job_count > 0`).
        - Failures are logged and swallowed; NEVER stops Poller or mutates job/lease/quarantine.
        """
        if self._ai_text_api_client is None:
            return False

        if status == "offline" and self._active_job_count > 0:
            return False

        reported_status = (
            status
            if status in ("online", "busy", "offline")
            else ("busy" if self._active_job_count > 0 else "online")
        )

        with self._presence_lock:
            if self._presence_in_flight:
                return False
            now = time.monotonic()
            if (
                not force
                and self._last_presence_ts is not None
                and (now - self._last_presence_ts) < self._presence_interval_sec
            ):
                return False
            self._presence_in_flight = True
            self._last_presence_ts = now

        try:
            self._ai_text_api_client.report_presence(
                worker_id=self._config.worker_id,
                status=reported_status,
                quarantined=self.is_heavy_quarantined,
            )
            return True
        except Exception as exc:
            self._logger.warning(
                "Presence report failed (status=%s, error=%s); continuing worker loop.",
                reported_status,
                type(exc).__name__,
            )
            return False
        finally:
            with self._presence_lock:
                self._presence_in_flight = False

    def _report_offline_on_shutdown(self) -> bool:
        """Single bounded best-effort `offline` presence report on clean shutdown.

        Skips if `_ai_text_api_client` is None or an active job is still running.
        Bounded by `_presence_shutdown_timeout_sec` so shutdown never blocks indefinitely.
        """
        if self._ai_text_api_client is None or self._active_job_count > 0:
            return False

        outcome: list[bool] = [False]

        def _send_offline() -> None:
            outcome[0] = self.maybe_report_presence(status="offline", force=True)

        thread = threading.Thread(
            target=_send_offline,
            name="presence-shutdown",
            daemon=True,
        )
        thread.start()
        thread.join(timeout=self._presence_shutdown_timeout_sec)
        if thread.is_alive():
            self._logger.warning(
                "Shutdown offline presence report exceeded %.2fs timeout; exiting cleanly "
                "(server 90s threshold will mark worker offline).",
                self._presence_shutdown_timeout_sec,
            )
            return False
        return outcome[0]

    def poll_once(self) -> bool:
        """Claims and processes at most one job (heavy gated by mutex+quarantine; light independent)."""
        if self._shutdown_event.is_set():
            return False

        self.maybe_report_presence()
        self.maybe_recover_stale_jobs()

        heavy_types = tuple(t for t in self._config.job_types if t in HEAVY_JOB_TYPES)
        light_types = tuple(t for t in self._config.job_types if t in LIGHT_JOB_TYPES)

        # 1. Heavy path (`ai_text`, `render`): strictly gated by PersistentQuarantineStore + WindowsNamedMutex
        if heavy_types and not self._heavy_quarantined and not self._shutdown_event.is_set():
            if not self._check_local_quarantine_fail_closed():
                processed_heavy = self._poll_heavy_once_on_main_thread(heavy_types)
                if processed_heavy:
                    return True

        # 2. Light path (`audio`, `yt_dlp`): NEVER acquires heavy mutex; runs even while heavy is leased/quarantined
        if light_types and not self._shutdown_event.is_set():
            try:
                light_job = self._queue.claim_light_job(
                    worker_id=self._config.worker_id,
                    job_types=light_types,
                )
            except Exception as exc:
                self._logger.error("Failed to claim light job (%s)", type(exc).__name__)
                return False

            if light_job is not None:
                self._active_job_count += 1
                try:
                    self.maybe_report_presence(status="busy")
                    self._execute_light_job(light_job)
                finally:
                    self._active_job_count = max(0, self._active_job_count - 1)
                return True

        return False

    def _claim_heavy_job_isolated(self, heavy_types: tuple[str, ...]) -> ClaimedJob | None:
        """Claims at most one heavy job with strict API isolation:

        - `ai_text` MUST use `WorkerApiClient.claim_ai_text_job()` (NEVER direct Supabase).
          If `ai_text_api_client` is None, `ai_text` fails closed (skipped without touching Supabase).
        - `render` uses direct Supabase `WorkerQueueClient.claim_heavy_job(("render",))`.
        """
        if "ai_text" in heavy_types:
            if self._ai_text_api_client is None:
                self._logger.warning(
                    "Skipping ai_text claim (fail-closed): WorkerApiClient is not configured "
                    "(direct Supabase fallback is forbidden for ai_text; pending Milestone 3.5C)."
                )
            else:
                raw_resp = self._ai_text_api_client.claim_ai_text_job(
                    worker_id=self._config.worker_id,
                    lease_ttl_seconds=self._heavy_lease_ttl_sec,
                )
                candidate = (
                    raw_resp.get("job")
                    if isinstance(raw_resp, Mapping) and "job" in raw_resp
                    else raw_resp
                )
                claimed_ai = _parse_claimed_job(candidate)
                if claimed_ai is not None:
                    return claimed_ai

        if "render" in heavy_types:
            return self._queue.claim_heavy_job(
                worker_id=self._config.worker_id,
                job_types=("render",),
                lease_ttl_seconds=self._heavy_lease_ttl_sec,
                distriklol_hybrid25d_enabled=bool(
                    self._config.distriklol_hybrid25d_enabled
                ),
            )

        return None

    def _poll_heavy_once_on_main_thread(self, heavy_types: tuple[str, ...]) -> bool:
        """Acquires heavy mutex on main poller thread, re-checks quarantine, claims & runs heavy job.

        FAIL-CLOSED MUTEX INVARIANT:
        `release_mutex_allowed` defaults to `False` and is set to `True` ONLY on explicitly
        proven safe exits (quarantine blocked before claim, no job claimed, or OS process
        confirmed stopped with safe finalization/quarantine). Any unexpected Exception or
        BaseException leaves `release_mutex_allowed = False` so mutex is NEVER released prematurely.
        """
        # Fail-closed before even touching mutex if ONLY ai_text is configured without WorkerApiClient
        if heavy_types == ("ai_text",) and self._ai_text_api_client is None:
            self._logger.warning(
                "Skipping ai_text heavy poll (fail-closed): WorkerApiClient is not configured."
            )
            return False

        try:
            acq = self._heavy_mutex.acquire(timeout_ms=0)
        except Exception as exc:
            self._logger.error(
                "Heavy mutex acquire failed (%s); blocking heavy claim fail-closed.",
                type(exc).__name__,
            )
            return False

        if acq.timed_out:
            # Another owner holds heavy mutex; do NOT claim heavy job; allow light jobs.
            return False

        if acq.abandoned:
            # Main poller thread now owns the abandoned mutex: NEVER run heavy jobs!
            persisted, _marker = self._persist_and_report_quarantine(
                source="wait_abandoned",
                reason="WAIT_ABANDONED detected on Local\\CurioHouseHeavyComputeMutex; previous owner crashed.",
                use_ai_text_api=(self._ai_text_api_client is not None and "ai_text" in heavy_types and "render" not in heavy_types),
            )
            if persisted and self._heavy_mutex.is_held:
                self._heavy_mutex.release()
            # If marker failed to persist, keep mutex held and shutdown fail-closed!
            return False

        # WAIT_OBJECT_0: main poller thread owns heavy mutex (default FAIL-CLOSED: False).
        release_mutex_allowed = False
        try:
            # Mandatory post-acquire quarantine re-read (never rely solely on pre-mutex check)
            if self._check_local_quarantine_fail_closed():
                release_mutex_allowed = True  # No job claimed, no OS process started
                return False

            try:
                job = self._claim_heavy_job_isolated(heavy_types)
            except ResourceQuarantinedError:
                self._heavy_quarantined = True
                self._quarantined = True
                self._logger.warning(
                    "Heavy claim rejected: heavy_compute resource is quarantined on server."
                )
                release_mutex_allowed = True  # No job claimed, no OS process started
                return False
            except Exception as exc:
                self._logger.error("Failed to claim heavy job (%s)", type(exc).__name__)
                release_mutex_allowed = True  # Claim failed before any OS process started
                return False

            if job is None:
                release_mutex_allowed = True  # No job claimed, no OS process started
                return False

            self._active_job_count += 1
            try:
                self.maybe_report_presence(status="busy")
                process_confirmed_stopped, safe_to_release = self._execute_heavy_job(job)
            finally:
                self._active_job_count = max(0, self._active_job_count - 1)
            if process_confirmed_stopped is True and safe_to_release is True:
                release_mutex_allowed = True
            return True
        finally:
            if release_mutex_allowed and self._heavy_mutex.is_held:
                self._heavy_mutex.release()

    # ------------------------------------------------------------------
    # Heavy Job Execution (Main Poller Thread holds `self._heavy_mutex`)
    # ------------------------------------------------------------------

    def _execute_heavy_job(self, job: ClaimedJob) -> tuple[bool, bool]:
        """Executes a claimed heavy job (`render` or `ai_text`).

        Returns `(process_confirmed_stopped, safe_to_release_mutex)`.
        """
        self._logger.info(
            "Claimed heavy job id=%s type=%s episode=%s attempt=%d/%d fencing_token=%s",
            job.id,
            job.job_type,
            job.episode_id,
            job.attempts,
            job.max_attempts,
            job.fencing_token,
        )

        if (
            isinstance(job.fencing_token, bool)
            or not isinstance(job.fencing_token, int)
            or job.fencing_token <= 0
        ):
            self._logger.error(
                "Heavy job id=%s missing valid fencing_token; aborting fail-closed.", job.id
            )
            return True, True

        fencing_token = job.fencing_token
        use_ai_text_api = job.job_type == "ai_text"
        if use_ai_text_api and self._ai_text_api_client is None:
            self._logger.error(
                "Refusing to execute ai_text job id=%s without WorkerApiClient (direct Supabase forbidden).",
                job.id,
            )
            return True, True

        heartbeat_fn = None
        if use_ai_text_api:
            assert self._ai_text_api_client is not None
            api_client = self._ai_text_api_client
            heartbeat_fn = lambda: api_client.heartbeat_ai_text_job(  # noqa: E731
                job_id=job.id,
                worker_id=self._config.worker_id,
                fencing_token=fencing_token,
                lease_ttl_seconds=self._heavy_lease_ttl_sec,
            )

        heartbeat = HeartbeatRunner(
            queue=self._queue,
            job_id=job.id,
            worker_id=self._config.worker_id,
            interval_sec=self._config.heartbeat_interval_sec,
            logger=self._logger,
            max_consecutive_failures=self._config.heartbeat_max_failures,
            stop_timeout_sec=self._heartbeat_stop_timeout_sec,
            job_type=job.job_type,
            fencing_token=fencing_token,
            lease_ttl_seconds=self._heavy_lease_ttl_sec,
            initial_lease_expires_at=job.lease_expires_at,
            heartbeat_fn=heartbeat_fn,
        )
        heartbeat.start()

        handler_result: dict[str, Any] | None = None
        handler_error: Exception | None = None
        heartbeat_stopped = False
        preserve_workspace_event = threading.Event()
        captured_workspace = ""

        try:
            with job_temp_dir(
                self._config.temp_root,
                job.id,
                preserve_event=preserve_workspace_event,
            ) as work_dir:
                captured_workspace = str(work_dir)
                ctx = JobExecutionContext(
                    job=job,
                    work_dir=work_dir,
                    lease_lost_event=heartbeat.lease_lost_event,
                    shutdown_event=self._shutdown_event,
                    log=lambda line: self._safe_log_line(job.id, line),
                    cancel_event=threading.Event(),
                )
                try:
                    handler_result = self._run_with_timeout(
                        ctx,
                        preserve_workspace_event=preserve_workspace_event,
                    )
                except ProcessTerminationError as exc:
                    preserve_workspace_event.set()
                    handler_error = exc
                except Exception as exc:
                    handler_error = exc

            # Unified heartbeat stop BEFORE any DB finalization, fail, or quarantine report.
            heartbeat_stopped = True
            heartbeat_stop_failed = False
            try:
                heartbeat.stop()
            except LeaseLostError:
                heartbeat_stop_failed = True

            lease_valid = (
                not heartbeat_stop_failed
                and not heartbeat.lease_lost_event.is_set()
                and heartbeat.is_lease_confirmed_valid()
            )

            # 1. Fail-closed quarantine on ProcessTerminationError (OS process NOT confirmed stopped)
            if isinstance(handler_error, ProcessTerminationError):
                terminal_marked = False
                if lease_valid:
                    safe_detail = self._redact(str(handler_error))
                    outcome = self._fail_heavy_safely(
                        job=job,
                        fencing_token=fencing_token,
                        error_msg=f"WORKER_QUARANTINED_TERMINATION_FAILED: {safe_detail}",
                        error_code="termination_failed",
                        retryable=False,
                        process_confirmed_stopped=False,
                        use_ai_text_api=use_ai_text_api,
                    )
                    terminal_marked = (
                        isinstance(outcome, Mapping) and outcome.get("status") == "failed"
                    )
                self._persist_and_report_quarantine(
                    source="termination_unverified",
                    reason=str(handler_error),
                    job_id=job.id,
                    fencing_token=fencing_token,
                    use_ai_text_api=use_ai_text_api,
                )
                self._enter_quarantine(
                    job_id=job.id,
                    reason=str(handler_error),
                    workspace=captured_workspace,
                    terminal_marked=terminal_marked,
                    stop_worker=True,
                )
                # NEVER release heavy mutex while OS process is unverified!
                return False, False

            # 2. Lease guard after heartbeat stopped (prevents stale fencing token finalization)
            if not lease_valid or isinstance(handler_error, LeaseLostError):
                self._logger.warning(
                    "Aborted heavy job id=%s because lease/fencing is no longer confirmed valid.",
                    job.id,
                )
                return True, True

            # 3. Handler failure -> fenced `fail_heavy_job` (validation_failed => 0 retry)
            if handler_error is not None:
                safe_to_release = self._report_heavy_handler_error(
                    job=job,
                    fencing_token=fencing_token,
                    exc=handler_error,
                    use_ai_text_api=use_ai_text_api,
                )
                return True, safe_to_release

            # 4. Handler success -> fenced finalization (7-arg render or Worker API ai_text)
            assert handler_result is not None
            safe_to_release = self._finalize_heavy_job(
                job=job,
                fencing_token=fencing_token,
                handler_result=handler_result,
                use_ai_text_api=use_ai_text_api,
            )
            return True, safe_to_release
        finally:
            if not heartbeat_stopped and heartbeat.is_alive:
                try:
                    heartbeat.stop()
                except LeaseLostError:
                    pass

    def _lookup_heavy_finalization_status(
        self,
        *,
        job_id: str,
        fencing_token: int,
        use_ai_text_api: bool,
    ) -> Mapping[str, Any] | None:
        try:
            if use_ai_text_api:
                if self._ai_text_api_client is None:
                    raise PermanentJobError(
                        "Refusing direct Supabase fallback for ai_text finalization lookup: WorkerApiClient is required."
                    )
                return self._ai_text_api_client.get_job_finalization_status(
                    job_id=job_id,
                    worker_id=self._config.worker_id,
                    fencing_token=fencing_token,
                )
            return self._queue.get_job_finalization_status(
                job_id=job_id,
                worker_id=self._config.worker_id,
                fencing_token=fencing_token,
            )
        except Exception as exc:
            self._logger.warning(
                "Finalization status lookup failed for job %s (%s)",
                job_id,
                type(exc).__name__,
            )
            return None

    def _reconcile_finalization_uncertainty(
        self,
        *,
        job: ClaimedJob,
        fencing_token: int,
        use_ai_text_api: bool,
        reason: str,
    ) -> bool:
        """Reconciles unknown finalization outcome without re-running handler.

        Returns `safe_to_release_mutex` (True if verified or local quarantine persisted;
        False if marker persistence failed -> fail-closed hold mutex).
        """
        status_resp = self._lookup_heavy_finalization_status(
            job_id=job.id,
            fencing_token=fencing_token,
            use_ai_text_api=use_ai_text_api,
        )
        if (
            isinstance(status_resp, Mapping)
            and status_resp.get("status") == "finalized_match"
        ):
            self._logger.info(
                "Reconciled heavy job id=%s via finalization status lookup (outcome=%s).",
                job.id,
                status_resp.get("finalized_outcome"),
            )
            return True

        persisted, _marker = self._persist_and_report_quarantine(
            source="finalization_unverified",
            reason=f"FINALIZATION_UNVERIFIED: {reason}",
            job_id=job.id,
            fencing_token=fencing_token,
            use_ai_text_api=use_ai_text_api,
        )
        return persisted

    def _finalize_heavy_job(
        self,
        *,
        job: ClaimedJob,
        fencing_token: int,
        handler_result: dict[str, Any],
        use_ai_text_api: bool,
    ) -> bool:
        try:
            if job.job_type == "render":
                video_url = handler_result.get("videoUrl")
                if not isinstance(video_url, str) or not video_url.strip():
                    raise PermanentJobError(
                        "Render handler did not return a valid videoUrl."
                    )
                self._queue.complete_render_job_fenced(
                    job_id=job.id,
                    worker_id=self._config.worker_id,
                    fencing_token=fencing_token,
                    video_url=video_url.strip(),
                    process_confirmed_stopped=True,
                    result_json=handler_result,
                    log_line=f"Completed by {self._config.worker_id}",
                )
            elif job.job_type == "ai_text":
                if self._ai_text_api_client is None:
                    raise PermanentJobError(
                        "Refusing direct Supabase fallback for ai_text completion: WorkerApiClient is required."
                    )
                output_payload = handler_result.get("output", handler_result)
                provider_used = str(handler_result.get("provider_used") or "antigravity_cli")
                self._ai_text_api_client.complete_ai_text_job(
                    job_id=job.id,
                    worker_id=self._config.worker_id,
                    fencing_token=fencing_token,
                    result_json=output_payload,
                    process_confirmed_stopped=True,
                    provider_used=provider_used,
                    log_line=f"Completed by {self._config.worker_id}",
                )
            else:
                raise UnknownJobTypeError(f"Unsupported heavy job_type: {job.job_type}")

            self._logger.info("Completed heavy job id=%s type=%s", job.id, job.job_type)
            return True
        except LeaseLostError:
            self._logger.warning(
                "Aborted heavy job id=%s because lease/fencing was lost during completion.",
                job.id,
            )
            return True
        except FinalizationConflictError:
            self._logger.error(
                "Cross-outcome finalization conflict on heavy job id=%s; refusing overwrite.",
                job.id,
            )
            return True
        except WorkerApiNotImplementedError:
            self._logger.error(
                "Heavy job id=%s finalization endpoint returned HTTP 501 NOT_IMPLEMENTED; "
                "leaving job state untouched (no retry, no fail_job, no false quarantine).",
                job.id,
            )
            return True
        except TransientNetworkError as exc:
            return self._reconcile_finalization_uncertainty(
                job=job,
                fencing_token=fencing_token,
                use_ai_text_api=use_ai_text_api,
                reason=str(exc),
            )
        except Exception as exc:
            return self._report_heavy_handler_error(
                job=job,
                fencing_token=fencing_token,
                exc=exc,
                use_ai_text_api=use_ai_text_api,
            )

    def _report_heavy_handler_error(
        self,
        *,
        job: ClaimedJob,
        fencing_token: int,
        exc: Exception,
        use_ai_text_api: bool,
    ) -> bool:
        if isinstance(exc, ValidationFailedError):
            error_code = "validation_failed"
            retryable = False
            safe_msg = self._redact(str(exc))
        elif isinstance(exc, (UnknownJobTypeError, RpcCategoryMismatchError, PermanentJobError)):
            error_code = "permanent_error"
            retryable = False
            safe_msg = self._redact(str(exc))
        elif isinstance(exc, (JobTimeoutError, RetryableJobError)):
            error_code = "retryable_error"
            retryable = True
            safe_msg = self._redact(str(exc))
        else:
            error_code = "unexpected_error"
            retryable = True
            safe_msg = self._redact(f"{type(exc).__name__}: {exc}")

        try:
            self._fail_heavy_raw(
                job=job,
                fencing_token=fencing_token,
                error_msg=safe_msg,
                error_code=error_code,
                retryable=retryable,
                process_confirmed_stopped=True,
                use_ai_text_api=use_ai_text_api,
            )
            return True
        except LeaseLostError:
            self._logger.warning(
                "Skipped fail_heavy_job for id=%s because lease was already lost.", job.id
            )
            return True
        except TransientNetworkError as net_exc:
            return self._reconcile_finalization_uncertainty(
                job=job,
                fencing_token=fencing_token,
                use_ai_text_api=use_ai_text_api,
                reason=str(net_exc),
            )
        except Exception as fail_exc:
            self._logger.error(
                "Failed to report heavy job failure for id=%s (%s)",
                job.id,
                type(fail_exc).__name__,
            )
            return self._reconcile_finalization_uncertainty(
                job=job,
                fencing_token=fencing_token,
                use_ai_text_api=use_ai_text_api,
                reason=f"{type(fail_exc).__name__}: {fail_exc}",
            )

    def _fail_heavy_raw(
        self,
        *,
        job: ClaimedJob,
        fencing_token: int,
        error_msg: str,
        error_code: str | None,
        retryable: bool,
        process_confirmed_stopped: bool,
        use_ai_text_api: bool,
    ) -> dict[str, Any]:
        log_line = f"Failed (code={error_code}, retryable={retryable}): {error_msg}"
        if use_ai_text_api:
            if self._ai_text_api_client is None:
                raise PermanentJobError(
                    "Refusing direct Supabase fallback for ai_text failure: WorkerApiClient is required."
                )
            outcome = self._ai_text_api_client.fail_ai_text_job(
                job_id=job.id,
                worker_id=self._config.worker_id,
                fencing_token=fencing_token,
                error=error_msg,
                error_code=error_code,
                retryable=retryable,
                process_confirmed_stopped=process_confirmed_stopped,
                log_line=log_line,
            )
        else:
            outcome = self._queue.fail_heavy_job(
                job_id=job.id,
                worker_id=self._config.worker_id,
                fencing_token=fencing_token,
                error=error_msg,
                error_code=error_code,
                retryable=retryable,
                process_confirmed_stopped=process_confirmed_stopped,
                log_line=log_line,
            )
        self._logger.warning(
            "Heavy job id=%s transitioned to status=%s (error_code=%s, retryable=%s)",
            job.id,
            outcome.get("status", "unknown"),
            error_code,
            retryable,
        )
        return outcome

    def _fail_heavy_safely(
        self,
        *,
        job: ClaimedJob,
        fencing_token: int,
        error_msg: str,
        error_code: str | None,
        retryable: bool,
        process_confirmed_stopped: bool,
        use_ai_text_api: bool,
    ) -> dict[str, Any] | None:
        try:
            return self._fail_heavy_raw(
                job=job,
                fencing_token=fencing_token,
                error_msg=error_msg,
                error_code=error_code,
                retryable=retryable,
                process_confirmed_stopped=process_confirmed_stopped,
                use_ai_text_api=use_ai_text_api,
            )
        except Exception as exc:
            self._logger.error(
                "Could not report heavy failure for id=%s (%s)",
                job.id,
                type(exc).__name__,
            )
            return None

    # ------------------------------------------------------------------
    # Light Job Execution (`audio`, `yt_dlp` — never acquires heavy mutex)
    # ------------------------------------------------------------------

    def _execute_light_job(self, job: ClaimedJob) -> None:
        self._logger.info(
            "Claimed job id=%s type=%s episode=%s attempt=%d/%d",
            job.id,
            job.job_type,
            job.episode_id,
            job.attempts,
            job.max_attempts,
        )

        heartbeat = HeartbeatRunner(
            queue=self._queue,
            job_id=job.id,
            worker_id=self._config.worker_id,
            interval_sec=self._config.heartbeat_interval_sec,
            logger=self._logger,
            max_consecutive_failures=self._config.heartbeat_max_failures,
            stop_timeout_sec=self._heartbeat_stop_timeout_sec,
            job_type=job.job_type,
        )
        heartbeat.start()

        handler_result: dict[str, Any] | None = None
        handler_error: Exception | None = None
        heartbeat_stopped = False
        preserve_workspace_event = threading.Event()
        captured_workspace = ""

        try:
            with job_temp_dir(
                self._config.temp_root,
                job.id,
                preserve_event=preserve_workspace_event,
            ) as work_dir:
                captured_workspace = str(work_dir)
                ctx = JobExecutionContext(
                    job=job,
                    work_dir=work_dir,
                    lease_lost_event=heartbeat.lease_lost_event,
                    shutdown_event=self._shutdown_event,
                    log=lambda line: self._safe_log_line(job.id, line),
                    cancel_event=threading.Event(),
                )
                try:
                    handler_result = self._run_with_timeout(
                        ctx,
                        preserve_workspace_event=preserve_workspace_event,
                    )
                except ProcessTerminationError as exc:
                    preserve_workspace_event.set()
                    handler_error = exc
                except Exception as exc:
                    handler_error = exc

            heartbeat_stopped = True
            try:
                heartbeat.stop()
            except LeaseLostError:
                if isinstance(handler_error, ProcessTerminationError):
                    self._enter_quarantine(
                        job_id=job.id,
                        reason=str(handler_error),
                        workspace=captured_workspace,
                        terminal_marked=False,
                    )
                    return
                self._logger.warning(
                    "Aborted job id=%s because heartbeat did not stop cleanly.", job.id
                )
                return

            if isinstance(handler_error, ProcessTerminationError):
                terminal_marked = False
                if not heartbeat.lease_lost_event.is_set():
                    safe_detail = self._redact(str(handler_error))
                    outcome = self._fail_safely(
                        job.id,
                        f"WORKER_QUARANTINED_TERMINATION_FAILED: {safe_detail}",
                        retryable=False,
                    )
                    terminal_marked = (
                        isinstance(outcome, dict) and outcome.get("status") == "failed"
                    )
                self._enter_quarantine(
                    job_id=job.id,
                    reason=str(handler_error),
                    workspace=captured_workspace,
                    terminal_marked=terminal_marked,
                )
                return

            if heartbeat.lease_lost_event.is_set() or isinstance(
                handler_error, LeaseLostError
            ):
                self._logger.warning(
                    "Aborted job id=%s because lease was lost.", job.id
                )
                return

            if handler_error is not None:
                self._report_handler_error(job.id, handler_error)
                return

            assert handler_result is not None
            try:
                self._queue.complete_job(
                    job_id=job.id,
                    worker_id=self._config.worker_id,
                    result_json=handler_result,
                    log_line=f"Completed by {self._config.worker_id}",
                )
                self._logger.info("Completed job id=%s", job.id)
            except LeaseLostError:
                self._logger.warning(
                    "Aborted job id=%s because lease was lost during completion.",
                    job.id,
                )
            except Exception as exc:
                self._report_handler_error(job.id, exc)
        finally:
            if not heartbeat_stopped and heartbeat.is_alive:
                try:
                    heartbeat.stop()
                except LeaseLostError:
                    pass

    def _report_handler_error(self, job_id: str, exc: Exception) -> None:
        if isinstance(exc, (UnknownJobTypeError, PermanentJobError)):
            safe_msg = self._redact(str(exc))
            self._fail_safely(job_id, safe_msg, retryable=False)
        elif isinstance(exc, (JobTimeoutError, RetryableJobError)):
            safe_msg = self._redact(str(exc))
            self._fail_safely(job_id, safe_msg, retryable=True)
        else:
            safe_msg = self._redact(f"{type(exc).__name__}: {exc}")
            self._fail_safely(job_id, safe_msg, retryable=True)

    def _run_with_timeout(
        self,
        ctx: JobExecutionContext,
        *,
        preserve_workspace_event: threading.Event | None = None,
    ) -> dict[str, Any]:
        executor = concurrent.futures.ThreadPoolExecutor(
            max_workers=1,
            thread_name_prefix=f"job-{ctx.job.id[:8]}",
        )
        future = executor.submit(self._dispatcher.dispatch, ctx)
        timed_out = False
        try:
            return future.result(timeout=self._config.job_timeout_sec)
        except concurrent.futures.TimeoutError as exc:
            timed_out = True
            ctx.cancel_event.set()
            grace_sec = min(15.0, max(2.0, float(self._config.job_timeout_sec)))
            try:
                future.result(timeout=grace_sec)
            except concurrent.futures.TimeoutError as term_exc:
                if preserve_workspace_event is not None:
                    preserve_workspace_event.set()
                raise ProcessTerminationError(
                    f"Job exceeded timeout of {self._config.job_timeout_sec}s and handler did not exit within {grace_sec:.1f}s."
                ) from term_exc
            except ProcessTerminationError:
                if preserve_workspace_event is not None:
                    preserve_workspace_event.set()
                raise
            except Exception:
                pass
            raise JobTimeoutError(
                f"Job exceeded timeout of {self._config.job_timeout_sec}s."
            ) from exc
        finally:
            executor.shutdown(wait=not timed_out, cancel_futures=True)

    def _fail_safely(
        self, job_id: str, error_msg: str, retryable: bool
    ) -> dict[str, Any] | None:
        try:
            outcome = self._queue.fail_job(
                job_id=job_id,
                worker_id=self._config.worker_id,
                error=error_msg,
                retryable=retryable,
                log_line=f"Failed (retryable={retryable}): {error_msg}",
            )
            self._logger.warning(
                "Job id=%s transitioned to status=%s (retryable=%s)",
                job_id,
                outcome.get("status", "unknown"),
                retryable,
            )
            return outcome
        except LeaseLostError:
            self._logger.warning(
                "Skipped fail_job for id=%s because lease was already lost.",
                job_id,
            )
            return None
        except Exception as exc:
            self._logger.error(
                "Failed to report job failure for id=%s (%s)",
                job_id,
                type(exc).__name__,
            )
            return None

    def _safe_log_line(self, job_id: str, line: str) -> None:
        safe = self._redact(line)
        self._logger.info("[job:%s] %s", job_id[:8], safe)

    def run_forever(self, max_iterations: int | None = None) -> None:
        self._logger.info(
            "Starting CurioHouse worker id=%s job_types=%s poll=%.2fs",
            self._config.worker_id,
            ",".join(self._config.job_types),
            self._config.poll_interval_sec,
        )
        iterations = 0
        while not self._shutdown_event.is_set():
            processed = self.poll_once()
            iterations += 1
            if max_iterations is not None and iterations >= max_iterations:
                break
            if not processed:
                self._shutdown_event.wait(self._config.poll_interval_sec)

        self._report_offline_on_shutdown()
        self._logger.info("Worker %s stopped cleanly.", self._config.worker_id)
