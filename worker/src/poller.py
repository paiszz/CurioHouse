"""Main polling loop, lease management, timeout enforcement, and graceful shutdown."""

from __future__ import annotations

import concurrent.futures
import logging
import signal
import threading
import time
from typing import Any

from worker.src.config import WorkerConfig
from worker.src.dispatcher import JobDispatcher, JobExecutionContext
from worker.src.errors import (
    JobTimeoutError,
    LeaseLostError,
    PermanentJobError,
    ProcessTerminationError,
    RetryableJobError,
    UnknownJobTypeError,
)
from worker.src.heartbeat import HeartbeatRunner
from worker.src.logging_utils import configure_worker_logger, redact_secrets
from worker.src.supabase_queue import ClaimedJob, WorkerQueueClient
from worker.src.temp_storage import job_temp_dir


class WorkerPoller:
    """Polls `public.worker_jobs`, claims jobs atomically, and executes handlers safely."""

    def __init__(
        self,
        config: WorkerConfig,
        queue: WorkerQueueClient,
        dispatcher: JobDispatcher,
        logger: logging.Logger | None = None,
        heartbeat_stop_timeout_sec: float = 18.0,
    ) -> None:
        self._config = config
        self._queue = queue
        self._dispatcher = dispatcher
        self._logger = logger or configure_worker_logger(
            secrets=(config.supabase_secret_key,)
        )
        self._heartbeat_stop_timeout_sec = max(0.05, float(heartbeat_stop_timeout_sec))
        self._shutdown_event = threading.Event()
        self._quarantined: bool = False
        self._quarantine_info: dict[str, Any] | None = None
        self._last_stale_recovery_ts: float = 0.0

    @property
    def shutdown_requested(self) -> bool:
        return self._shutdown_event.is_set()

    @property
    def is_quarantined(self) -> bool:
        return self._quarantined

    @property
    def quarantine_info(self) -> dict[str, Any] | None:
        return dict(self._quarantine_info) if self._quarantine_info is not None else None

    def _enter_quarantine(
        self,
        *,
        job_id: str,
        reason: str,
        workspace: str,
        terminal_marked: bool = False,
    ) -> None:
        safe_reason = redact_secrets(reason, (self._config.supabase_secret_key,))
        self._quarantined = True
        self._quarantine_info = {
            "job_id": job_id,
            "worker_id": self._config.worker_id,
            "reason": safe_reason,
            "workspace": workspace,
            "terminal_marked": bool(terminal_marked),
        }
        self._shutdown_event.set()
        self._logger.critical(
            "WORKER QUARANTINED: worker_id=%s job_id=%s terminal_marked=%s workspace=%s reason=%s. "
            "Refusing new jobs and preserving workspace until hung process is confirmed stopped.",
            self._config.worker_id,
            job_id,
            terminal_marked,
            workspace,
            safe_reason,
        )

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
            result = self._queue.recover_stale_jobs(self._config.lease_timeout_sec)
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

    def poll_once(self) -> bool:
        """Claims and processes at most one job. Returns True if a job was processed."""
        if self._quarantined or self._shutdown_event.is_set():
            return False

        self.maybe_recover_stale_jobs()

        try:
            job = self._queue.claim_next_job(
                worker_id=self._config.worker_id,
                job_types=self._config.job_types,
            )
        except Exception as exc:
            self._logger.error("Failed to claim next job (%s)", type(exc).__name__)
            return False

        if job is None:
            return False

        self._execute_claimed_job(job)
        return True

    def _execute_claimed_job(self, job: ClaimedJob) -> None:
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
        )
        heartbeat.start()

        handler_result: dict[str, Any] | None = None
        handler_error: Exception | None = None
        heartbeat_stopped = False
        preserve_workspace_event = threading.Event()
        captured_workspace = ""

        try:
            # 1. Execute handler inside isolated per-job workspace.
            #    `_run_with_timeout()` waits for the handler thread & subprocesses to exit
            #    on timeout before `job_temp_dir` cleans up `work_dir`.
            #    Fail-closed: if process termination cannot be confirmed, `preserve_workspace_event`
            #    prevents `job_temp_dir` from deleting a workspace still in use.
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

            # 2. Unified single-point heartbeat shutdown BEFORE ANY completion, fail_job, or quarantine.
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

            # 3. Fail-closed terminal quarantine on ProcessTerminationError:
            #    - If lease is still owned after heartbeat stopped, mark job terminally failed
            #      (`retryable=False`) via Migration 004 `worker_fail_job` so `worker_recover_stale_jobs`
            #      cannot requeue it for another worker while an orphan process may still be alive.
            #    - If lease was lost or the RPC fails, NEVER force DB mutations or assume terminal;
            #      still quarantine this worker and preserve workspace.
            if isinstance(handler_error, ProcessTerminationError):
                terminal_marked = False
                if not heartbeat.lease_lost_event.is_set():
                    safe_detail = redact_secrets(
                        str(handler_error), (self._config.supabase_secret_key,)
                    )
                    outcome = self._fail_safely(
                        job.id,
                        f"WORKER_QUARANTINED_TERMINATION_FAILED: {safe_detail}",
                        retryable=False,
                    )
                    terminal_marked = (
                        isinstance(outcome, dict) and outcome.get("status") == "failed"
                    )
                    if not terminal_marked:
                        self._logger.error(
                            "Could not confirm terminal failure in DB for quarantined job id=%s.",
                            job.id,
                        )
                else:
                    self._logger.warning(
                        "Skipping terminal fail_job for quarantined job id=%s because lease was lost.",
                        job.id,
                    )
                self._enter_quarantine(
                    job_id=job.id,
                    reason=str(handler_error),
                    workspace=captured_workspace,
                    terminal_marked=terminal_marked,
                )
                return

            # 4. Re-verify lease ownership AFTER heartbeat thread has completely exited.
            if heartbeat.lease_lost_event.is_set() or isinstance(
                handler_error, LeaseLostError
            ):
                self._logger.warning(
                    "Aborted job id=%s because lease was lost.", job.id
                )
                return

            # 5. Report handler failure (heartbeat is guaranteed stopped & lease still owned).
            if handler_error is not None:
                self._report_handler_error(job.id, handler_error)
                return

            # 5. Finalize successful job (atomic RPC for render; complete_job for audio/yt_dlp).
            assert handler_result is not None
            try:
                if job.job_type == "render":
                    video_url = handler_result.get("videoUrl")
                    if not isinstance(video_url, str) or not video_url.strip():
                        raise PermanentJobError(
                            "Render handler did not return a valid videoUrl."
                        )
                    self._queue.complete_render_job(
                        job_id=job.id,
                        worker_id=self._config.worker_id,
                        video_url=video_url.strip(),
                        result_json=handler_result,
                        log_line=f"Completed by {self._config.worker_id}",
                    )
                else:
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
            safe_msg = redact_secrets(
                str(exc), (self._config.supabase_secret_key,)
            )
            self._fail_safely(job_id, safe_msg, retryable=False)
        elif isinstance(exc, (JobTimeoutError, RetryableJobError)):
            safe_msg = redact_secrets(
                str(exc), (self._config.supabase_secret_key,)
            )
            self._fail_safely(job_id, safe_msg, retryable=True)
        else:
            safe_msg = redact_secrets(
                f"{type(exc).__name__}: {exc}", (self._config.supabase_secret_key,)
            )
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
            # Wait for the running handler thread to observe `cancel_event`, terminate
            # any child subprocesses (e.g. Remotion/Chromium), and release `work_dir`
            # BEFORE `job_temp_dir` cleans up the workspace.
            grace_sec = min(15.0, max(2.0, float(self._config.job_timeout_sec)))
            try:
                future.result(timeout=grace_sec)
            except concurrent.futures.TimeoutError as term_exc:
                # Fail-closed: handler thread did not stop within grace period;
                # preserve workspace so an active render process is not disrupted.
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
        safe = redact_secrets(line, (self._config.supabase_secret_key,))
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

        self._logger.info("Worker %s stopped cleanly.", self._config.worker_id)
