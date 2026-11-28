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
    ) -> None:
        self._queue = queue
        self._job_id = job_id
        self._worker_id = worker_id
        self._interval_sec = max(0.02, float(interval_sec))
        self._logger = logger
        self._max_consecutive_failures = max(1, int(max_consecutive_failures))
        self._stop_event = threading.Event()
        self.lease_lost_event = threading.Event()
        self.heartbeat_error: Exception | None = None
        self.consecutive_failures: int = 0
        self.successful_heartbeats: int = 0
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        self._thread = threading.Thread(
            target=self._loop,
            name=f"heartbeat-{self._job_id[:8]}",
            daemon=True,
        )
        self._thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=2.0)

    def _loop(self) -> None:
        while not self._stop_event.wait(self._interval_sec):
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
