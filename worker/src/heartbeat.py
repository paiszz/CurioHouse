"""Background heartbeat thread keeping a claimed worker job lease alive."""

from __future__ import annotations

import logging
import threading

from worker.src.errors import LeaseLostError
from worker.src.supabase_queue import WorkerQueueClient


class HeartbeatRunner:
    """Periodically renews a job's lease with resilience against transient network glitches.

    - `LeaseLostError` immediately sets `lease_lost_event` and terminates the loop.
    - Transient exceptions increment `consecutive_failures` and retry on the next tick;
      `lease_lost_event` is only set once `consecutive_failures >= max_consecutive_failures`.
    - Any successful heartbeat resets `consecutive_failures` back to 0.
    """

    def __init__(
        self,
        queue: WorkerQueueClient,
        job_id: str,
        worker_id: str,
        interval_sec: float,
        logger: logging.Logger,
        max_consecutive_failures: int = 3,
        stop_timeout_sec: float = 18.0,
    ) -> None:
        self._queue = queue
        self._job_id = job_id
        self._worker_id = worker_id
        self._interval_sec = max(0.02, float(interval_sec))
        self._logger = logger
        self._max_consecutive_failures = max(1, int(max_consecutive_failures))
        self._stop_timeout_sec = max(0.05, float(stop_timeout_sec))
        self._stop_event = threading.Event()
        self.lease_lost_event = threading.Event()
        self.heartbeat_error: Exception | None = None
        self.consecutive_failures: int = 0
        self.successful_heartbeats: int = 0
        self._thread: threading.Thread | None = None

    @property
    def is_alive(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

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

    def _loop(self) -> None:
        while not self._stop_event.wait(self._interval_sec):
            if self._stop_event.is_set():
                return
            try:
                self._queue.heartbeat_job(self._job_id, self._worker_id)
                self.consecutive_failures = 0
                self.heartbeat_error = None
                self.successful_heartbeats += 1
            except LeaseLostError as exc:
                self.heartbeat_error = exc
                self.lease_lost_event.set()
                self._logger.warning(
                    "Lease lost during heartbeat for job %s", self._job_id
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
                if self.consecutive_failures >= self._max_consecutive_failures:
                    self.lease_lost_event.set()
                    self._logger.error(
                        "Heartbeat exceeded max consecutive failures (%d) for job %s; marking lease lost.",
                        self._max_consecutive_failures,
                        self._job_id,
                    )
                    return
