"""Regression tests for Milestone 3.5D Stage 2C Step 2:
Periodic Worker presence reporting in `WorkerPoller`.

Covers all 10 mandatory scenarios 100% offline with fake queue, fake mutex,
and fake WorkerApiClient.
"""

from __future__ import annotations

import logging
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest import mock

from worker.src.config import WorkerConfig
from worker.src.dispatcher import JobDispatcher
from worker.src.poller import (
    DEFAULT_PRESENCE_INTERVAL_SEC,
    WorkerPoller,
)
from worker.src.process_containment import (
    MutexAcquireResult,
    MutexAcquireStatus,
    PersistentQuarantineStore,
    QuarantineMarker,
)
from worker.src.supabase_queue import ClaimedJob


class _FakeMutex:
    def __init__(self) -> None:
        self._held = False
        self.acquire_count = 0
        self.release_count = 0

    @property
    def is_held(self) -> bool:
        return self._held

    def acquire(self, timeout_ms: int = 0) -> MutexAcquireResult:
        self.acquire_count += 1
        self._held = True
        return MutexAcquireResult(
            status=MutexAcquireStatus.ACQUIRED,
            mutex_name="Local\\CurioHouseHeavyComputeMutex",
        )

    def release(self) -> None:
        self.release_count += 1
        self._held = False

    def close(self) -> None:
        self._held = False


class _FakeQueue:
    def __init__(self, light_jobs: list[ClaimedJob] | None = None) -> None:
        self.light_jobs = list(light_jobs or [])
        self.completed: list[str] = []

    def recover_stale_jobs(self, _ttl: int) -> dict[str, int]:
        return {"requeued_count": 0, "failed_count": 0}

    def claim_light_job(self, **_kwargs) -> ClaimedJob | None:
        if self.light_jobs:
            return self.light_jobs.pop(0)
        return None

    def claim_heavy_job(self, **_kwargs) -> ClaimedJob | None:
        return None

    def heartbeat_job(self, **_kwargs) -> dict[str, str]:
        return {"status": "running"}

    def complete_job(self, *, job_id: str, **_kwargs) -> dict[str, str]:
        self.completed.append(job_id)
        return {"status": "completed"}

    def fail_job(self, **_kwargs) -> dict[str, str]:
        return {"status": "failed"}


class _FakeApiClient:
    def __init__(
        self,
        *,
        presence_error: Exception | None = None,
        presence_delay_sec: float = 0.0,
        ai_text_jobs: list[dict] | None = None,
    ) -> None:
        self.presence_calls: list[dict] = []
        self.presence_error = presence_error
        self.presence_delay_sec = presence_delay_sec
        self.ai_text_jobs = list(ai_text_jobs or [])
        self.completed_ai_text: list[str] = []
        self._lock = threading.Lock()
        self.active_presence = 0
        self.max_concurrent_presence = 0

    def report_presence(
        self,
        *,
        worker_id: str,
        status: str = "online",
        quarantined: bool = False,
    ) -> dict:
        with self._lock:
            self.active_presence += 1
            self.max_concurrent_presence = max(
                self.max_concurrent_presence, self.active_presence
            )
            self.presence_calls.append(
                {
                    "worker_id": worker_id,
                    "status": status,
                    "quarantined": quarantined,
                }
            )
        try:
            if self.presence_delay_sec > 0:
                time.sleep(self.presence_delay_sec)
            if self.presence_error is not None:
                raise self.presence_error
            return {"ok": True, "worker_id": worker_id, "reported_status": status}
        finally:
            with self._lock:
                self.active_presence -= 1

    def claim_ai_text_job(self, **_kwargs) -> dict:
        if self.ai_text_jobs:
            return {"ok": True, "job": self.ai_text_jobs.pop(0)}
        return {"ok": True, "job": None}

    def heartbeat_ai_text_job(self, **_kwargs) -> dict:
        return {"ok": True, "status": "running"}

    def complete_ai_text_job(self, *, job_id: str, **_kwargs) -> dict:
        self.completed_ai_text.append(job_id)
        return {"ok": True, "job_id": job_id, "status": "completed"}


def _make_config(state_dir: Path, job_types: tuple[str, ...] = ("ai_text", "audio")) -> WorkerConfig:
    return WorkerConfig(
        supabase_url="https://example.supabase.co",
        supabase_secret_key="sb_secret_test_key_0123456789",
        worker_id="worker-presence-test",
        job_types=job_types,
        poll_interval_sec=0.02,
        heartbeat_interval_sec=0.5,
        heartbeat_max_failures=3,
        job_timeout_sec=30.0,
        stale_recovery_interval_sec=600.0,
        temp_root=state_dir / "tmp",
        state_dir=state_dir,
        worker_api_token="worker-api-token-0123456789",
        web_studio_url="http://localhost:3000",
    )


class TestPollerPresenceReporting(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.state_dir = Path(self._tmp.name)
        self.logger = logging.getLogger("test.poller.presence")
        self.logger.disabled = True

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_01_and_02_presence_reported_when_active_and_rate_limited_to_30s_interval(self) -> None:
        self.assertEqual(DEFAULT_PRESENCE_INTERVAL_SEC, 30.0)
        api = _FakeApiClient()
        poller = WorkerPoller(
            config=_make_config(self.state_dir),
            queue=_FakeQueue(),
            dispatcher=JobDispatcher(),
            logger=self.logger,
            heavy_mutex=_FakeMutex(),
            quarantine_store=PersistentQuarantineStore(self.state_dir),
            ai_text_api_client=api,
        )

        fake_now = [1000.0]
        with mock.patch("worker.src.poller.time.monotonic", side_effect=lambda: fake_now[0]):
            poller.poll_once()
            # Multiple polls inside 30s window must NOT re-send presence
            fake_now[0] = 1010.0
            poller.poll_once()
            fake_now[0] = 1029.9
            poller.poll_once()
            self.assertEqual(len(api.presence_calls), 1)
            self.assertEqual(
                api.presence_calls[0],
                {
                    "worker_id": "worker-presence-test",
                    "status": "online",
                    "quarantined": False,
                },
            )

            # Advancing past 30s triggers the second periodic report
            fake_now[0] = 1030.1
            poller.poll_once()
            self.assertEqual(len(api.presence_calls), 2)

    def test_03_inactive_when_api_client_is_none(self) -> None:
        poller = WorkerPoller(
            config=_make_config(self.state_dir, job_types=("audio",)),
            queue=_FakeQueue(),
            dispatcher=JobDispatcher(),
            logger=self.logger,
            heavy_mutex=_FakeMutex(),
            quarantine_store=PersistentQuarantineStore(self.state_dir),
            ai_text_api_client=None,
        )
        self.assertFalse(poller.maybe_report_presence(force=True))
        self.assertFalse(poller._report_offline_on_shutdown())
        self.assertFalse(poller.poll_once())

    def test_04_api_failure_never_stops_polling_or_quarantines_worker(self) -> None:
        api = _FakeApiClient(presence_error=RuntimeError("API 503 down"))
        poller = WorkerPoller(
            config=_make_config(self.state_dir),
            queue=_FakeQueue(),
            dispatcher=JobDispatcher(),
            logger=self.logger,
            heavy_mutex=_FakeMutex(),
            quarantine_store=PersistentQuarantineStore(self.state_dir),
            ai_text_api_client=api,
        )
        poller.poll_once()
        poller.poll_once()
        self.assertFalse(poller.shutdown_requested)
        self.assertFalse(poller.is_quarantined)
        self.assertFalse(poller.is_heavy_quarantined)
        # Failure must NOT trigger aggressive retry storm on immediate next tick
        self.assertEqual(len(api.presence_calls), 1)

    def test_05_quarantined_flag_reflects_actual_heavy_quarantine_state(self) -> None:
        store = PersistentQuarantineStore(self.state_dir)
        store.write_marker(
            QuarantineMarker.create(
                reason="Process termination failed",
                source="process_termination",
                worker_id="worker-presence-test",
            )
        )
        api = _FakeApiClient()
        poller = WorkerPoller(
            config=_make_config(self.state_dir),
            queue=_FakeQueue(),
            dispatcher=JobDispatcher(),
            logger=self.logger,
            heavy_mutex=_FakeMutex(),
            quarantine_store=store,
            ai_text_api_client=api,
        )
        # First poll triggers local quarantine check -> sets is_heavy_quarantined=True
        poller.poll_once()
        self.assertTrue(poller.is_heavy_quarantined)
        # Next periodic presence report must reflect quarantined=True
        poller.maybe_report_presence(force=True)
        self.assertTrue(api.presence_calls[-1]["quarantined"])

    def test_06_busy_status_and_offline_blocked_during_active_job(self) -> None:
        job = ClaimedJob(
            id="11111111-1111-4111-8111-111111111111",
            episode_id="22222222-2222-4222-8222-222222222222",
            job_type="audio",
            channel_slug="distriklol",
            payload_json={},
            status="running",
            locked_by="worker-presence-test",
            locked_at="2026-12-12T15:00:00Z",
            heartbeat_at="2026-12-12T15:00:00Z",
            attempts=1,
            max_attempts=3,
        )
        queue = _FakeQueue(light_jobs=[job])
        api = _FakeApiClient()
        dispatcher = JobDispatcher()
        offline_during_job: list[bool] = []
        busy_sent: list[bool] = []

        poller = WorkerPoller(
            config=_make_config(self.state_dir, job_types=("audio",)),
            queue=queue,
            dispatcher=dispatcher,
            logger=self.logger,
            heavy_mutex=_FakeMutex(),
            quarantine_store=PersistentQuarantineStore(self.state_dir),
            ai_text_api_client=api,
        )

        def _audio_handler(_ctx):
            offline_during_job.append(poller.maybe_report_presence(status="offline", force=True))
            busy_sent.append(poller.maybe_report_presence(force=True))
            return {"audioUrl": "https://example.supabase.co/audio.mp3"}

        dispatcher.register("audio", _audio_handler)

        processed = poller.poll_once()
        self.assertTrue(processed)
        self.assertEqual(queue.completed, [job.id])
        self.assertEqual(offline_during_job, [False], "Must NEVER send offline while job is active")
        self.assertEqual(busy_sent, [True])
        self.assertEqual(api.presence_calls[-1]["status"], "busy")

    def test_07_and_08_shutdown_sends_offline_best_effort_and_never_blocks_indefinitely(self) -> None:
        # Part A: Clean shutdown sends exactly one `offline` report
        api_ok = _FakeApiClient()
        poller_ok = WorkerPoller(
            config=_make_config(self.state_dir),
            queue=_FakeQueue(),
            dispatcher=JobDispatcher(),
            logger=self.logger,
            heavy_mutex=_FakeMutex(),
            quarantine_store=PersistentQuarantineStore(self.state_dir),
            ai_text_api_client=api_ok,
        )
        poller_ok.run_forever(max_iterations=1)
        self.assertGreaterEqual(len(api_ok.presence_calls), 2)
        self.assertEqual(api_ok.presence_calls[0]["status"], "online")
        self.assertEqual(api_ok.presence_calls[-1]["status"], "offline")

        # Part B: Hanging offline API call does NOT block shutdown beyond timeout
        api_slow = _FakeApiClient(presence_delay_sec=2.0)
        poller_slow = WorkerPoller(
            config=_make_config(self.state_dir),
            queue=_FakeQueue(),
            dispatcher=JobDispatcher(),
            logger=self.logger,
            heavy_mutex=_FakeMutex(),
            quarantine_store=PersistentQuarantineStore(self.state_dir),
            ai_text_api_client=api_slow,
            presence_shutdown_timeout_sec=0.1,
        )
        # Skip initial online call by pre-marking shutdown so only shutdown offline runs
        poller_slow.request_shutdown()
        start = time.monotonic()
        poller_slow.run_forever(max_iterations=1)
        elapsed = time.monotonic() - start
        self.assertLess(elapsed, 0.8, f"Shutdown blocked too long: {elapsed:.2f}s")

    def test_09_no_overlapping_presence_requests(self) -> None:
        api = _FakeApiClient(presence_delay_sec=0.12)
        poller = WorkerPoller(
            config=_make_config(self.state_dir),
            queue=_FakeQueue(),
            dispatcher=JobDispatcher(),
            logger=self.logger,
            heavy_mutex=_FakeMutex(),
            quarantine_store=PersistentQuarantineStore(self.state_dir),
            ai_text_api_client=api,
        )

        results: list[bool] = []
        barrier = threading.Barrier(3)

        def _worker() -> None:
            barrier.wait()
            results.append(poller.maybe_report_presence(force=True))

        threads = [threading.Thread(target=_worker) for _ in range(3)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=2.0)

        self.assertEqual(api.max_concurrent_presence, 1)
        self.assertEqual(results.count(True), 1)
        self.assertEqual(results.count(False), 2)

    def test_10_presence_failure_does_not_alter_heavy_claim_complete_or_mutex_release(self) -> None:
        ai_job = {
            "id": "33333333-3333-4333-8333-333333333333",
            "episode_id": "44444444-4444-4444-8444-444444444444",
            "job_type": "ai_text",
            "channel_slug": "distriklol",
            "payload_json": {"agent_id": "rohan"},
            "status": "running",
            "locked_by": "worker-presence-test",
            "locked_at": "2026-12-12T15:00:00Z",
            "heartbeat_at": "2026-12-12T15:00:00Z",
            "attempts": 1,
            "max_attempts": 3,
            "fencing_token": 7,
            "lease_expires_at": "2099-01-01T00:00:00Z",
        }
        api = _FakeApiClient(
            presence_error=ConnectionError("Presence endpoint unreachable"),
            ai_text_jobs=[ai_job],
        )
        mutex = _FakeMutex()
        dispatcher = JobDispatcher()
        dispatcher.register(
            "ai_text",
            lambda _ctx: {"provider_used": "antigravity_cli", "output": {"scenes": []}},
        )

        poller = WorkerPoller(
            config=_make_config(self.state_dir, job_types=("ai_text",)),
            queue=_FakeQueue(),
            dispatcher=dispatcher,
            logger=self.logger,
            heavy_mutex=mutex,
            quarantine_store=PersistentQuarantineStore(self.state_dir),
            ai_text_api_client=api,
        )

        processed = poller.poll_once()
        self.assertTrue(processed)
        self.assertEqual(api.completed_ai_text, [ai_job["id"]])
        self.assertEqual(mutex.acquire_count, 1)
        self.assertEqual(mutex.release_count, 1)
        self.assertFalse(mutex.is_held)
        self.assertFalse(poller.is_quarantined)


if __name__ == "__main__":
    unittest.main()
