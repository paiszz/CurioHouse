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
    ) -> None:
        self._config = config
        self._queue = queue
        self._dispatcher = dispatcher
        self._logger = logger or configure_worker_logger(
            secrets=(config.supabase_secret_key,)
        )
        self._shutdown_event = threading.Event()
        self._last_stale_recovery_ts: float = 0.0

    @property
    def shutdown_requested(self) -> bool:
        return self._shutdown_event.is_set()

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
        if self._shutdown_event.is_set():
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
        )
        heartbeat.start()

        try:
            with job_temp_dir(self._config.temp_root, job.id) as work_dir:
                ctx = JobExecutionContext(
                    job=job,
                    work_dir=work_dir,
                    lease_lost_event=heartbeat.lease_lost_event,
                    shutdown_event=self._shutdown_event,
                    log=lambda line: self._safe_log_line(job.id, line),
                )

                result = self._run_with_timeout(ctx)

                if heartbeat.lease_lost_event.is_set():
                    raise LeaseLostError(
                        "Lease lost or heartbeat failed before completion."
                    )

                self._queue.complete_job(
                    job_id=job.id,
                    worker_id=self._config.worker_id,
                    result_json=result,
                    log_line=f"Completed by {self._config.worker_id}",
                )
                self._logger.info("Completed job id=%s", job.id)
        except LeaseLostError:
            # Do NOT call complete_job or fail_job — another worker may own the lease now
            self._logger.warning(
                "Aborted job id=%s because lease was lost.", job.id
            )
        except (UnknownJobTypeError, PermanentJobError) as exc:
            if heartbeat.lease_lost_event.is_set():
                self._logger.warning(
                    "Aborted fail_job for id=%s because lease was lost.", job.id
                )
                return
            safe_msg = redact_secrets(
                str(exc), (self._config.supabase_secret_key,)
            )
            self._fail_safely(job.id, safe_msg, retryable=False)
        except (JobTimeoutError, RetryableJobError) as exc:
            if heartbeat.lease_lost_event.is_set():
                self._logger.warning(
                    "Aborted fail_job for id=%s because lease was lost.", job.id
                )
                return
            safe_msg = redact_secrets(
                str(exc), (self._config.supabase_secret_key,)
            )
            self._fail_safely(job.id, safe_msg, retryable=True)
        except Exception as exc:
            if heartbeat.lease_lost_event.is_set():
                self._logger.warning(
                    "Aborted fail_job for id=%s because lease was lost.", job.id
                )
                return
            safe_msg = redact_secrets(
                f"{type(exc).__name__}: {exc}", (self._config.supabase_secret_key,)
            )
            self._fail_safely(job.id, safe_msg, retryable=True)
        finally:
            heartbeat.stop()

    def _run_with_timeout(self, ctx: JobExecutionContext) -> dict[str, Any]:
        executor = concurrent.futures.ThreadPoolExecutor(
            max_workers=1,
            thread_name_prefix=f"job-{ctx.job.id[:8]}",
        )
        future = executor.submit(self._dispatcher.dispatch, ctx)
        try:
            return future.result(timeout=self._config.job_timeout_sec)
        except concurrent.futures.TimeoutError as exc:
            future.cancel()
            raise JobTimeoutError(
                f"Job exceeded timeout of {self._config.job_timeout_sec}s."
            ) from exc
        finally:
            executor.shutdown(wait=False, cancel_futures=True)

    def _fail_safely(self, job_id: str, error_msg: str, retryable: bool) -> None:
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
        except LeaseLostError:
            self._logger.warning(
                "Skipped fail_job for id=%s because lease was already lost.",
                job_id,
            )
        except Exception as exc:
            self._logger.error(
                "Failed to report job failure for id=%s (%s)",
                job_id,
                type(exc).__name__,
            )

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
