"""Permanent regression tests for Milestone 3.5B.4 Step 2 (and Corrective Patch).

Covers:
A. AI Text API Isolation (strict WorkerApiClient routing, zero direct Supabase fallback, fail-closed)
B. Heavy Mutex Lifecycle (default fail-closed release_mutex_allowed=False, thread affinity,
   WAIT_OBJECT_0 / WAIT_TIMEOUT / WAIT_ABANDONED, BaseException / RuntimeError / ProcessTerminationError,
   finalization uncertainty reconciliation)
C. Process Containment (`terminate_and_verify()` vs `terminate_and_close()`, handle retention,
   timeout/API failure -> False, caller quarantine + mutex hold)
D. Render Governance (claim_heavy_job, heavy heartbeat 90s + fencing_token, 7-arg complete_render_job_fenced,
   zero legacy 5-arg complete_render_job)
E. Light Jobs Independence (`audio` / `yt_dlp` via claim_light_job, unaffected by heavy mutex/quarantine/None API client)
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import logging
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest
from typing import Any
from unittest.mock import patch

from worker.src.config import WorkerConfig
from worker.src.dispatcher import JobDispatcher, JobExecutionContext
from worker.src.errors import (
    PermanentJobError,
    ProcessTerminationError,
    ResourceQuarantinedError,
    TransientNetworkError,
    ValidationFailedError,
)
from worker.src.poller import WorkerPoller
from worker.src.process_containment import (
    DEFAULT_HEAVY_COMPUTE_MUTEX_NAME,
    MutexAcquireResult,
    MutexAcquireStatus,
    PersistentQuarantineStore,
    QuarantineMarker,
    QuarantinePersistenceError,
    WindowsJobObjectContainment,
)
from worker.src.supabase_queue import ClaimedJob, WorkerQueueClient
from worker.src.worker_api_client import WorkerApiNotImplementedError


def _future_iso(seconds: int = 90) -> str:
    return (datetime.now(timezone.utc) + timedelta(seconds=seconds)).isoformat()


def _make_config(
    tmp_dir: Path,
    *,
    job_types: tuple[str, ...] = ("ai_text", "render", "audio", "yt_dlp"),
    worker_id: str = "worker-test-35b4",
) -> WorkerConfig:
    return WorkerConfig(
        supabase_url="https://example.supabase.co",
        supabase_secret_key="sb_secret_test_only_never_real",
        worker_id=worker_id,
        job_types=job_types,
        poll_interval_sec=0.05,
        heartbeat_interval_sec=0.05,
        heartbeat_max_failures=2,
        stale_recovery_interval_sec=3600.0,
        job_timeout_sec=10.0,
        temp_root=tmp_dir / "temp",
        state_dir=tmp_dir / "state",
        worker_api_token="worker_tok_test_redacted_35b4",
        web_studio_url="https://studio.example.test",
    )


def _make_claimed_job(
    *,
    job_id: str = "11111111-1111-4111-8111-111111111111",
    episode_id: str = "22222222-2222-4222-8222-222222222222",
    channel_slug: str = "distriklol",
    job_type: str = "ai_text",
    fencing_token: int | None = 11,
    lease_expires_at: str | None = None,
    payload_json: dict[str, Any] | None = None,
    worker_id: str = "worker-test-35b4",
) -> ClaimedJob:
    now_iso = datetime.now(timezone.utc).isoformat()
    return ClaimedJob(
        id=job_id,
        episode_id=episode_id,
        channel_slug=channel_slug,
        job_type=job_type,
        status="running",
        payload_json=payload_json or {"agent_id": "nolan"},
        attempts=1,
        max_attempts=3,
        locked_by=worker_id,
        locked_at=now_iso,
        heartbeat_at=now_iso,
        fencing_token=fencing_token,
        lease_expires_at=lease_expires_at if lease_expires_at is not None else _future_iso(90),
    )


class RecordingMutex:
    """Thread-affinity-checked fake WindowsNamedMutex for deterministic testing."""

    def __init__(
        self,
        statuses: list[MutexAcquireStatus] | None = None,
        *,
        acquire_error: Exception | None = None,
    ) -> None:
        self._statuses = list(statuses or [MutexAcquireStatus.ACQUIRED])
        self._acquire_error = acquire_error
        self._held = False
        self.acquire_calls: list[tuple[int, int]] = []  # (timeout_ms, thread_id)
        self.release_calls: list[int] = []  # thread_id
        self.owner_tid: int | None = None

    @property
    def is_held(self) -> bool:
        return self._held

    def acquire(self, timeout_ms: int = 0) -> MutexAcquireResult:
        tid = threading.get_ident()
        self.acquire_calls.append((timeout_ms, tid))
        if self._acquire_error is not None:
            raise self._acquire_error
        status = (
            self._statuses.pop(0)
            if self._statuses
            else MutexAcquireStatus.ACQUIRED
        )
        if status in (MutexAcquireStatus.ACQUIRED, MutexAcquireStatus.ABANDONED):
            self._held = True
            self.owner_tid = tid
        return MutexAcquireResult(
            status=status,
            mutex_name=DEFAULT_HEAVY_COMPUTE_MUTEX_NAME,
            owner_thread_id=tid if self._held else None,
        )

    def release(self) -> None:
        tid = threading.get_ident()
        if not self._held:
            raise AssertionError("release() called when mutex is not held")
        if self.owner_tid != tid:
            raise AssertionError(
                f"Thread-affinity violation: acquired on {self.owner_tid}, released on {tid}"
            )
        self._held = False
        self.owner_tid = None
        self.release_calls.append(tid)

    def close(self) -> None:
        pass


class RecordingQueueClient:
    """Fake WorkerQueueClient that records every direct Supabase call."""

    def __init__(
        self,
        *,
        heavy_job: ClaimedJob | None = None,
        light_job: ClaimedJob | None = None,
        heavy_claim_error: Exception | None = None,
        render_complete_error: Exception | None = None,
        finalization_status_response: dict[str, Any] | None = None,
        quarantine_response: dict[str, Any] | None = None,
    ) -> None:
        self.heavy_job = heavy_job
        self.light_job = light_job
        self.heavy_claim_error = heavy_claim_error
        self.render_complete_error = render_complete_error
        self.finalization_status_response = finalization_status_response or {
            "status": "not_found_or_mismatch"
        }
        self.quarantine_response = quarantine_response or {
            "active_quarantine_id": "srv-q-001",
            "active_quarantine_epoch": 1,
        }
        self.calls: list[tuple[str, dict[str, Any]]] = []

    def recover_stale_jobs(self, stale_after_seconds: int = 90) -> dict[str, Any]:
        self.calls.append(("recover_stale_jobs", {"stale_after_seconds": stale_after_seconds}))
        return {"requeued_count": 0, "failed_count": 0}

    def claim_next_job(self, *args: Any, **kwargs: Any) -> Any:
        self.calls.append(("claim_next_job", {"args": args, "kwargs": kwargs}))
        raise AssertionError("Legacy claim_next_job() MUST NOT be called by WorkerPoller")

    def claim_light_job(
        self,
        worker_id: str,
        job_types: tuple[str, ...],
    ) -> ClaimedJob | None:
        self.calls.append(("claim_light_job", {"worker_id": worker_id, "job_types": job_types}))
        job = self.light_job
        self.light_job = None
        return job

    def claim_heavy_job(
        self,
        worker_id: str,
        job_types: tuple[str, ...],
        lease_ttl_seconds: int = 90,
    ) -> ClaimedJob | None:
        self.calls.append(
            (
                "claim_heavy_job",
                {
                    "worker_id": worker_id,
                    "job_types": job_types,
                    "lease_ttl_seconds": lease_ttl_seconds,
                },
            )
        )
        if self.heavy_claim_error is not None:
            raise self.heavy_claim_error
        job = self.heavy_job
        self.heavy_job = None
        return job

    def heartbeat_job(
        self,
        job_id: str,
        worker_id: str,
        log_line: str | None = None,
    ) -> dict[str, Any]:
        self.calls.append(
            ("heartbeat_job", {"job_id": job_id, "worker_id": worker_id, "log_line": log_line})
        )
        return {"ok": True}

    def heartbeat_heavy_job(
        self,
        job_id: str,
        worker_id: str,
        *,
        fencing_token: int,
        lease_ttl_seconds: int = 90,
        log_line: str | None = None,
    ) -> dict[str, Any]:
        self.calls.append(
            (
                "heartbeat_heavy_job",
                {
                    "job_id": job_id,
                    "worker_id": worker_id,
                    "fencing_token": fencing_token,
                    "lease_ttl_seconds": lease_ttl_seconds,
                    "log_line": log_line,
                },
            )
        )
        return {"ok": True, "lease_expires_at": _future_iso(lease_ttl_seconds)}

    def complete_job(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(("complete_job", kwargs))
        return {"status": "completed"}

    def fail_job(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(("fail_job", kwargs))
        return {"status": "failed"}

    def complete_render_job_fenced(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(("complete_render_job_fenced", kwargs))
        if self.render_complete_error is not None:
            raise self.render_complete_error
        return {"status": "completed"}

    def complete_ai_text_job(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(("complete_ai_text_job", kwargs))
        raise AssertionError("Direct Supabase complete_ai_text_job() MUST NOT be called for ai_text")

    def fail_heavy_job(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(("fail_heavy_job", kwargs))
        return {"status": "failed" if not kwargs.get("retryable") else "queued"}

    def report_quarantine(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(("report_quarantine", kwargs))
        return dict(self.quarantine_response)

    def get_job_finalization_status(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(("get_job_finalization_status", kwargs))
        return dict(self.finalization_status_response)


class RecordingAiTextApiClient:
    """Fake WorkerApiClient recording all ai_text Proxy API calls."""

    def __init__(
        self,
        *,
        claim_response: dict[str, Any] | None = None,
        claim_error: Exception | None = None,
        heartbeat_error: Exception | None = None,
        complete_error: Exception | None = None,
        fail_error: Exception | None = None,
        quarantine_error: Exception | None = None,
        finalization_status_response: dict[str, Any] | None = None,
    ) -> None:
        self.claim_response = claim_response
        self.claim_error = claim_error
        self.heartbeat_error = heartbeat_error
        self.complete_error = complete_error
        self.fail_error = fail_error
        self.quarantine_error = quarantine_error
        self.finalization_status_response = finalization_status_response or {
            "status": "not_found_or_mismatch"
        }
        self.calls: list[tuple[str, dict[str, Any]]] = []

    def claim_ai_text_job(
        self,
        *,
        worker_id: str,
        lease_ttl_seconds: int = 90,
    ) -> dict[str, Any]:
        self.calls.append(
            (
                "claim_ai_text_job",
                {"worker_id": worker_id, "lease_ttl_seconds": lease_ttl_seconds},
            )
        )
        if self.claim_error is not None:
            raise self.claim_error
        resp = self.claim_response
        self.claim_response = None
        return resp if resp is not None else {"job": None}

    def heartbeat_ai_text_job(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(("heartbeat_ai_text_job", kwargs))
        if self.heartbeat_error is not None:
            raise self.heartbeat_error
        return {"ok": True, "lease_expires_at": _future_iso(90)}

    def complete_ai_text_job(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(("complete_ai_text_job", kwargs))
        if self.complete_error is not None:
            raise self.complete_error
        return {"status": "completed"}

    def fail_ai_text_job(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(("fail_ai_text_job", kwargs))
        if self.fail_error is not None:
            raise self.fail_error
        return {"status": "failed" if not kwargs.get("retryable") else "queued"}

    def report_quarantine(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(("report_quarantine", kwargs))
        if self.quarantine_error is not None:
            raise self.quarantine_error
        return {"active_quarantine_id": "api-q-100", "active_quarantine_epoch": 3}

    def get_job_finalization_status(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(("get_job_finalization_status", kwargs))
        return dict(self.finalization_status_response)


def _ai_text_claim_payload(
    *,
    job_id: str = "33333333-3333-4333-8333-333333333333",
    fencing_token: int = 21,
) -> dict[str, Any]:
    now_iso = datetime.now(timezone.utc).isoformat()
    return {
        "job": {
            "id": job_id,
            "episode_id": "44444444-4444-4444-8444-444444444444",
            "channel_slug": "distriklol",
            "job_type": "ai_text",
            "status": "running",
            "payload_json": {"agent_id": "nolan"},
            "attempts": 1,
            "max_attempts": 3,
            "locked_by": "worker-test-35b4",
            "locked_at": now_iso,
            "heartbeat_at": now_iso,
            "fencing_token": fencing_token,
            "lease_expires_at": _future_iso(90),
        }
    }


def _null_logger(name: str) -> logging.Logger:
    logger = logging.getLogger(name)
    logger.handlers = [logging.NullHandler()]
    logger.propagate = False
    return logger


# ===========================================================================
# A. AI Text API Isolation
# ===========================================================================


class AiTextApiIsolationTests(unittest.TestCase):
    def test_ai_text_full_success_lifecycle_uses_api_client_only_never_supabase(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            cfg = _make_config(tmp, job_types=("ai_text",))
            queue = RecordingQueueClient()
            api = RecordingAiTextApiClient(claim_response=_ai_text_claim_payload())
            mutex = RecordingMutex()
            dispatcher = JobDispatcher()
            dispatcher.register(
                "ai_text",
                lambda ctx: {
                    "output": {"ideas": ["ide-1"]},
                    "provider_used": "antigravity_cli",
                },
            )
            poller = WorkerPoller(
                config=cfg,
                queue=queue,  # type: ignore[arg-type]
                dispatcher=dispatcher,
                logger=_null_logger("test.ai_iso.success"),
                heavy_mutex=mutex,
                quarantine_store=PersistentQuarantineStore(cfg.state_dir),
                ai_text_api_client=api,  # type: ignore[arg-type]
            )
            poller._last_stale_recovery_ts = 1e18

            processed = poller.poll_once()

            self.assertTrue(processed)
            api_methods = [name for name, _ in api.calls]
            self.assertIn("claim_ai_text_job", api_methods)
            self.assertIn("complete_ai_text_job", api_methods)
            # Zero direct Supabase calls for claim, heartbeat, complete, fail, or quarantine
            self.assertEqual(queue.calls, [])
            complete_kwargs = dict(api.calls)["complete_ai_text_job"]
            self.assertEqual(complete_kwargs["fencing_token"], 21)
            self.assertTrue(complete_kwargs["process_confirmed_stopped"])
            self.assertEqual(complete_kwargs["provider_used"], "antigravity_cli")
            self.assertEqual(len(mutex.release_calls), 1)
            self.assertFalse(mutex.is_held)

    def test_ai_text_api_client_none_fails_closed_without_supabase_or_mutex(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            cfg = _make_config(tmp, job_types=("ai_text",))
            queue = RecordingQueueClient(heavy_job=_make_claimed_job(job_type="ai_text"))
            mutex = RecordingMutex()
            dispatcher = JobDispatcher()
            poller = WorkerPoller(
                config=cfg,
                queue=queue,  # type: ignore[arg-type]
                dispatcher=dispatcher,
                logger=_null_logger("test.ai_iso.none"),
                heavy_mutex=mutex,
                quarantine_store=PersistentQuarantineStore(cfg.state_dir),
                ai_text_api_client=None,
            )
            poller._last_stale_recovery_ts = 1e18

            processed = poller.poll_once()

            self.assertFalse(processed)
            self.assertEqual(mutex.acquire_calls, [])
            self.assertEqual(queue.calls, [])

    def test_ai_text_none_with_render_configured_skips_ai_text_and_claims_only_render(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            cfg = _make_config(tmp, job_types=("ai_text", "render"))
            queue = RecordingQueueClient(heavy_job=None)
            mutex = RecordingMutex()
            poller = WorkerPoller(
                config=cfg,
                queue=queue,  # type: ignore[arg-type]
                dispatcher=JobDispatcher(),
                logger=_null_logger("test.ai_iso.mixed"),
                heavy_mutex=mutex,
                quarantine_store=PersistentQuarantineStore(cfg.state_dir),
                ai_text_api_client=None,
            )
            poller._last_stale_recovery_ts = 1e18

            processed = poller.poll_once()

            self.assertFalse(processed)
            heavy_claims = [kw for name, kw in queue.calls if name == "claim_heavy_job"]
            self.assertEqual(len(heavy_claims), 1)
            self.assertEqual(heavy_claims[0]["job_types"], ("render",))
            self.assertFalse(mutex.is_held)

    def test_ai_text_validation_failed_routes_to_api_fail_with_zero_retry_never_supabase(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            cfg = _make_config(tmp, job_types=("ai_text",))
            queue = RecordingQueueClient()
            api = RecordingAiTextApiClient(claim_response=_ai_text_claim_payload())
            mutex = RecordingMutex()
            dispatcher = JobDispatcher()

            def _fail_validation(ctx: JobExecutionContext) -> dict[str, Any]:
                raise ValidationFailedError("schema mismatch on nolan output")

            dispatcher.register("ai_text", _fail_validation)
            poller = WorkerPoller(
                config=cfg,
                queue=queue,  # type: ignore[arg-type]
                dispatcher=dispatcher,
                logger=_null_logger("test.ai_iso.valfail"),
                heavy_mutex=mutex,
                quarantine_store=PersistentQuarantineStore(cfg.state_dir),
                ai_text_api_client=api,  # type: ignore[arg-type]
            )
            poller._last_stale_recovery_ts = 1e18

            processed = poller.poll_once()

            self.assertTrue(processed)
            self.assertEqual(queue.calls, [])
            fail_calls = [kw for name, kw in api.calls if name == "fail_ai_text_job"]
            self.assertEqual(len(fail_calls), 1)
            self.assertEqual(fail_calls[0]["error_code"], "validation_failed")
            self.assertFalse(fail_calls[0]["retryable"])
            self.assertTrue(fail_calls[0]["process_confirmed_stopped"])
            self.assertFalse(mutex.is_held)

    def test_ai_text_api_claim_exception_never_falls_back_to_direct_supabase(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            cfg = _make_config(tmp, job_types=("ai_text",))
            queue = RecordingQueueClient(heavy_job=_make_claimed_job(job_type="ai_text"))
            api = RecordingAiTextApiClient(claim_error=TransientNetworkError("api down"))
            mutex = RecordingMutex()
            poller = WorkerPoller(
                config=cfg,
                queue=queue,  # type: ignore[arg-type]
                dispatcher=JobDispatcher(),
                logger=_null_logger("test.ai_iso.claim_err"),
                heavy_mutex=mutex,
                quarantine_store=PersistentQuarantineStore(cfg.state_dir),
                ai_text_api_client=api,  # type: ignore[arg-type]
            )
            poller._last_stale_recovery_ts = 1e18

            processed = poller.poll_once()

            self.assertFalse(processed)
            self.assertEqual([n for n, _ in api.calls], ["claim_ai_text_job"])
            self.assertEqual(queue.calls, [])
            self.assertFalse(mutex.is_held)

    def test_ai_text_heartbeat_finalization_reconcile_and_quarantine_use_api_only(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            cfg = _make_config(tmp, job_types=("ai_text",))
            queue = RecordingQueueClient()
            api = RecordingAiTextApiClient(
                claim_response=_ai_text_claim_payload(
                    job_id="33333333-3333-4333-8333-333333333334", fencing_token=33
                ),
                complete_error=TransientNetworkError("connection dropped after POST"),
                finalization_status_response={"status": "not_found_or_mismatch"},
            )
            mutex = RecordingMutex()
            dispatcher = JobDispatcher()
            handler_runs = 0

            hb_seen = threading.Event()
            orig_hb = api.heartbeat_ai_text_job

            def _hb_with_signal(**kwargs: Any) -> dict[str, Any]:
                hb_seen.set()
                return orig_hb(**kwargs)

            api.heartbeat_ai_text_job = _hb_with_signal  # type: ignore[method-assign]

            def _run_once(ctx: JobExecutionContext) -> dict[str, Any]:
                nonlocal handler_runs
                handler_runs += 1
                hb_seen.wait(timeout=2.0)
                return {"output": {"ideas": ["ok"]}, "provider_used": "antigravity_cli"}

            dispatcher.register("ai_text", _run_once)
            poller = WorkerPoller(
                config=cfg,
                queue=queue,  # type: ignore[arg-type]
                dispatcher=dispatcher,
                logger=_null_logger("test.ai_iso.reconcile_q"),
                heavy_mutex=mutex,
                quarantine_store=PersistentQuarantineStore(cfg.state_dir),
                ai_text_api_client=api,  # type: ignore[arg-type]
            )
            poller._last_stale_recovery_ts = 1e18

            processed = poller.poll_once()

            self.assertTrue(processed)
            self.assertEqual(handler_runs, 1)  # Never re-runs OS handler on network error
            api_methods = [name for name, _ in api.calls]
            self.assertIn("claim_ai_text_job", api_methods)
            self.assertIn("heartbeat_ai_text_job", api_methods)
            self.assertIn("complete_ai_text_job", api_methods)
            self.assertIn("get_job_finalization_status", api_methods)
            self.assertIn("report_quarantine", api_methods)
            self.assertEqual(queue.calls, [])
            self.assertTrue(poller.is_heavy_quarantined)
            # Marker persisted locally -> mutex safely released while heavy polling blocked
            self.assertFalse(mutex.is_held)

    def test_execute_heavy_job_direct_call_refuses_ai_text_when_api_client_none(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            cfg = _make_config(tmp, job_types=("ai_text",))
            queue = RecordingQueueClient()
            poller = WorkerPoller(
                config=cfg,
                queue=queue,  # type: ignore[arg-type]
                dispatcher=JobDispatcher(),
                logger=_null_logger("test.ai_iso.direct_guard"),
                heavy_mutex=RecordingMutex(),
                quarantine_store=PersistentQuarantineStore(cfg.state_dir),
                ai_text_api_client=None,
            )

            stopped, safe = poller._execute_heavy_job(
                _make_claimed_job(
                    job_id="33333333-3333-4333-8333-333333333335",
                    job_type="ai_text",
                    fencing_token=9,
                )
            )
            self.assertEqual((stopped, safe), (True, True))
            self.assertEqual(queue.calls, [])

    def test_ai_text_http_501_complete_does_not_rerun_fail_fallback_or_false_quarantine(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            cfg = _make_config(tmp, job_types=("ai_text",))
            queue = RecordingQueueClient()
            api = RecordingAiTextApiClient(
                claim_response=_ai_text_claim_payload(
                    job_id="33333333-3333-4333-8333-333333333339", fencing_token=61
                ),
                complete_error=WorkerApiNotImplementedError(
                    "Worker API endpoint not implemented on /api/worker/ai-text/complete (HTTP 501)"
                ),
            )
            mutex = RecordingMutex()
            dispatcher = JobDispatcher()
            handler_runs = 0

            def _run_once(ctx: JobExecutionContext) -> dict[str, Any]:
                nonlocal handler_runs
                handler_runs += 1
                return {"output": {"ideas": ["ide-501"]}, "provider_used": "antigravity_cli"}

            dispatcher.register("ai_text", _run_once)
            poller = WorkerPoller(
                config=cfg,
                queue=queue,  # type: ignore[arg-type]
                dispatcher=dispatcher,
                logger=_null_logger("test.ai_iso.http501"),
                heavy_mutex=mutex,
                quarantine_store=PersistentQuarantineStore(cfg.state_dir),
                ai_text_api_client=api,  # type: ignore[arg-type]
            )
            poller._last_stale_recovery_ts = 1e18

            processed = poller.poll_once()

            self.assertTrue(processed)
            # Handler ran strictly once (never re-run)
            self.assertEqual(handler_runs, 1)
            api_methods = [name for name, _ in api.calls]
            self.assertEqual(api_methods, ["claim_ai_text_job", "complete_ai_text_job"])
            # No fail_ai_text_job, no reconciliation, no false quarantine, no direct Supabase fallback
            self.assertNotIn("fail_ai_text_job", api_methods)
            self.assertNotIn("get_job_finalization_status", api_methods)
            self.assertNotIn("report_quarantine", api_methods)
            self.assertEqual(queue.calls, [])
            self.assertFalse(poller.is_heavy_quarantined)
            # OS process was already confirmed stopped -> mutex safely released
            self.assertFalse(mutex.is_held)


# ===========================================================================
# B. Heavy Mutex Lifecycle (Fail-Closed & Thread Affinity)
# ===========================================================================


class HeavyMutexLifecycleTests(unittest.TestCase):
    def test_no_job_claimed_releases_mutex_on_main_thread(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            cfg = _make_config(tmp, job_types=("render",))
            queue = RecordingQueueClient(heavy_job=None)
            mutex = RecordingMutex()
            poller = WorkerPoller(
                config=cfg,
                queue=queue,  # type: ignore[arg-type]
                dispatcher=JobDispatcher(),
                logger=_null_logger("test.mutex.nojob"),
                heavy_mutex=mutex,
                quarantine_store=PersistentQuarantineStore(cfg.state_dir),
            )
            poller._last_stale_recovery_ts = 1e18

            main_tid = threading.get_ident()
            self.assertFalse(poller.poll_once())
            self.assertEqual(len(mutex.acquire_calls), 1)
            self.assertEqual(mutex.acquire_calls[0][1], main_tid)
            self.assertEqual(mutex.release_calls, [main_tid])
            self.assertFalse(mutex.is_held)

    def test_post_acquire_local_quarantine_releases_mutex_without_claiming(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            cfg = _make_config(tmp, job_types=("render",))
            store = PersistentQuarantineStore(cfg.state_dir)
            queue = RecordingQueueClient(heavy_job=_make_claimed_job(job_type="render"))
            mutex = RecordingMutex()
            poller = WorkerPoller(
                config=cfg,
                queue=queue,  # type: ignore[arg-type]
                dispatcher=JobDispatcher(),
                logger=_null_logger("test.mutex.post_acq_q"),
                heavy_mutex=mutex,
                quarantine_store=store,
            )
            poller._last_stale_recovery_ts = 1e18

            # Pre-write marker and invoke _poll_heavy_once_on_main_thread directly to test post-acquire re-read
            store.write_marker(
                QuarantineMarker.create(
                    reason="existing quarantine",
                    source="manual_test",
                    worker_id=cfg.worker_id,
                )
            )
            processed = poller._poll_heavy_once_on_main_thread(("render",))

            self.assertFalse(processed)
            self.assertTrue(poller.is_heavy_quarantined)
            self.assertEqual(queue.calls, [])
            self.assertEqual(len(mutex.release_calls), 1)
            self.assertFalse(mutex.is_held)

    def test_server_resource_quarantined_error_on_claim_releases_mutex_safely(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            cfg = _make_config(tmp, job_types=("render",))
            queue = RecordingQueueClient(
                heavy_claim_error=ResourceQuarantinedError("CONFLICT_RESOURCE_QUARANTINED")
            )
            mutex = RecordingMutex()
            poller = WorkerPoller(
                config=cfg,
                queue=queue,  # type: ignore[arg-type]
                dispatcher=JobDispatcher(),
                logger=_null_logger("test.mutex.srv_q"),
                heavy_mutex=mutex,
                quarantine_store=PersistentQuarantineStore(cfg.state_dir),
            )
            poller._last_stale_recovery_ts = 1e18

            self.assertFalse(poller.poll_once())
            self.assertTrue(poller.is_heavy_quarantined)
            self.assertEqual(len(mutex.release_calls), 1)
            self.assertFalse(mutex.is_held)

    def test_unexpected_claim_exception_releases_mutex_without_starting_process(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            cfg = _make_config(tmp, job_types=("render",))
            queue = RecordingQueueClient(heavy_claim_error=RuntimeError("db unreachable"))
            mutex = RecordingMutex()
            poller = WorkerPoller(
                config=cfg,
                queue=queue,  # type: ignore[arg-type]
                dispatcher=JobDispatcher(),
                logger=_null_logger("test.mutex.claim_exc"),
                heavy_mutex=mutex,
                quarantine_store=PersistentQuarantineStore(cfg.state_dir),
            )
            poller._last_stale_recovery_ts = 1e18

            self.assertFalse(poller.poll_once())
            self.assertEqual(len(mutex.release_calls), 1)
            self.assertFalse(mutex.is_held)

    def test_runtime_error_during_heavy_execution_keeps_mutex_held_fail_closed(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            cfg = _make_config(tmp, job_types=("render",))
            queue = RecordingQueueClient(heavy_job=_make_claimed_job(job_type="render"))
            mutex = RecordingMutex()
            poller = WorkerPoller(
                config=cfg,
                queue=queue,  # type: ignore[arg-type]
                dispatcher=JobDispatcher(),
                logger=_null_logger("test.mutex.runtime_err"),
                heavy_mutex=mutex,
                quarantine_store=PersistentQuarantineStore(cfg.state_dir),
            )
            poller._last_stale_recovery_ts = 1e18

            with patch.object(
                poller,
                "_execute_heavy_job",
                side_effect=RuntimeError("unexpected failure mid-execution"),
            ):
                with self.assertRaises(RuntimeError):
                    poller.poll_once()

            self.assertEqual(mutex.release_calls, [])
            self.assertTrue(mutex.is_held)

    def test_base_exception_keyboard_interrupt_keeps_mutex_held_fail_closed(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            cfg = _make_config(tmp, job_types=("render",))
            queue = RecordingQueueClient(heavy_job=_make_claimed_job(job_type="render"))
            mutex = RecordingMutex()
            poller = WorkerPoller(
                config=cfg,
                queue=queue,  # type: ignore[arg-type]
                dispatcher=JobDispatcher(),
                logger=_null_logger("test.mutex.base_exc"),
                heavy_mutex=mutex,
                quarantine_store=PersistentQuarantineStore(cfg.state_dir),
            )
            poller._last_stale_recovery_ts = 1e18

            with patch.object(
                poller,
                "_execute_heavy_job",
                side_effect=KeyboardInterrupt("Ctrl+C during OS process"),
            ):
                with self.assertRaises(KeyboardInterrupt):
                    poller.poll_once()

            self.assertEqual(mutex.release_calls, [])
            self.assertTrue(mutex.is_held)

    def test_process_termination_error_keeps_mutex_held_quarantines_and_preserves_workspace(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            cfg = _make_config(tmp, job_types=("render",))
            store = PersistentQuarantineStore(cfg.state_dir)
            queue = RecordingQueueClient(
                heavy_job=_make_claimed_job(
                    job_id="55555555-5555-4555-8555-555555555551",
                    job_type="render",
                    fencing_token=77,
                )
            )
            mutex = RecordingMutex()
            dispatcher = JobDispatcher()
            created_workspace: Path | None = None

            def _raise_term_error(ctx: JobExecutionContext) -> dict[str, Any]:
                nonlocal created_workspace
                created_workspace = ctx.work_dir
                (ctx.work_dir / "evidence.txt").write_text("alive-pid", encoding="utf-8")
                raise ProcessTerminationError("ActiveProcesses remained 1 after TerminateJobObject")

            dispatcher.register("render", _raise_term_error)
            poller = WorkerPoller(
                config=cfg,
                queue=queue,  # type: ignore[arg-type]
                dispatcher=dispatcher,
                logger=_null_logger("test.mutex.term_err"),
                heavy_mutex=mutex,
                quarantine_store=store,
            )
            poller._last_stale_recovery_ts = 1e18

            processed = poller.poll_once()

            self.assertTrue(processed)
            # Mutex MUST remain held fail-closed
            self.assertTrue(mutex.is_held)
            self.assertEqual(mutex.release_calls, [])
            # Worker quarantined + shutdown triggered + local marker written
            self.assertTrue(poller.is_heavy_quarantined)
            self.assertTrue(poller.shutdown_requested)
            q_state = store.read_state()
            self.assertTrue(q_state.is_quarantined)
            self.assertIsNotNone(q_state.marker)
            assert q_state.marker is not None
            self.assertEqual(q_state.marker.source, "termination_unverified")
            # fail_heavy_job recorded process_confirmed_stopped=False
            fail_calls = [kw for name, kw in queue.calls if name == "fail_heavy_job"]
            self.assertEqual(len(fail_calls), 1)
            self.assertFalse(fail_calls[0]["process_confirmed_stopped"])
            self.assertEqual(fail_calls[0]["error_code"], "termination_failed")
            self.assertFalse(fail_calls[0]["retryable"])
            # Workspace preserved for forensic inspection
            self.assertIsNotNone(created_workspace)
            assert created_workspace is not None
            self.assertTrue((created_workspace / "evidence.txt").exists())

    def test_wait_abandoned_writes_marker_reconciles_server_blocks_heavy_and_releases_mutex(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            cfg = _make_config(tmp, job_types=("render",))
            store = PersistentQuarantineStore(cfg.state_dir)
            queue = RecordingQueueClient(
                heavy_job=_make_claimed_job(job_type="render"),
                quarantine_response={
                    "active_quarantine_id": "srv-abandoned-99",
                    "active_quarantine_epoch": 5,
                },
            )
            mutex = RecordingMutex(statuses=[MutexAcquireStatus.ABANDONED])
            poller = WorkerPoller(
                config=cfg,
                queue=queue,  # type: ignore[arg-type]
                dispatcher=JobDispatcher(),
                logger=_null_logger("test.mutex.abandoned"),
                heavy_mutex=mutex,
                quarantine_store=store,
            )
            poller._last_stale_recovery_ts = 1e18

            processed = poller.poll_once()

            self.assertFalse(processed)
            self.assertTrue(poller.is_heavy_quarantined)
            # Never claimed heavy job after WAIT_ABANDONED
            self.assertNotIn("claim_heavy_job", [n for n, _ in queue.calls])
            self.assertIn("report_quarantine", [n for n, _ in queue.calls])
            # Persistent marker written and reconciled with server identity
            q_state = store.read_state()
            self.assertTrue(q_state.is_quarantined)
            assert q_state.marker is not None
            self.assertEqual(q_state.marker.source, "wait_abandoned")
            self.assertEqual(q_state.marker.server_quarantine_id, "srv-abandoned-99")
            self.assertEqual(q_state.marker.server_quarantine_epoch, 5)
            # Mutex released safely because marker persisted cleanly
            self.assertFalse(mutex.is_held)
            self.assertEqual(len(mutex.release_calls), 1)
            # Next poll_once MUST stay blocked from heavy polling
            self.assertFalse(poller.poll_once())
            self.assertEqual(len(mutex.acquire_calls), 1)

    def test_wait_abandoned_marker_write_failure_holds_mutex_and_shuts_down(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            cfg = _make_config(tmp, job_types=("render",))
            store = PersistentQuarantineStore(cfg.state_dir)
            queue = RecordingQueueClient()
            mutex = RecordingMutex(statuses=[MutexAcquireStatus.ABANDONED])
            poller = WorkerPoller(
                config=cfg,
                queue=queue,  # type: ignore[arg-type]
                dispatcher=JobDispatcher(),
                logger=_null_logger("test.mutex.abandoned_diskfail"),
                heavy_mutex=mutex,
                quarantine_store=store,
            )
            poller._last_stale_recovery_ts = 1e18

            with patch.object(
                store,
                "write_marker",
                side_effect=QuarantinePersistenceError("disk full"),
            ):
                processed = poller.poll_once()

            self.assertFalse(processed)
            self.assertTrue(poller.is_heavy_quarantined)
            self.assertTrue(poller.shutdown_requested)
            self.assertTrue(mutex.is_held)
            self.assertEqual(mutex.release_calls, [])

    def test_finalization_network_uncertainty_reconciled_match_releases_mutex_without_rerun(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            cfg = _make_config(tmp, job_types=("render",))
            queue = RecordingQueueClient(
                heavy_job=_make_claimed_job(
                    job_id="55555555-5555-4555-8555-555555555552",
                    job_type="render",
                    fencing_token=44,
                ),
                render_complete_error=TransientNetworkError("timeout after commit"),
                finalization_status_response={
                    "status": "finalized_match",
                    "finalized_outcome": "completed",
                },
            )
            mutex = RecordingMutex()
            dispatcher = JobDispatcher()
            runs = 0

            def _render(ctx: JobExecutionContext) -> dict[str, Any]:
                nonlocal runs
                runs += 1
                return {"videoUrl": "https://cdn.example/out.mp4"}

            dispatcher.register("render", _render)
            poller = WorkerPoller(
                config=cfg,
                queue=queue,  # type: ignore[arg-type]
                dispatcher=dispatcher,
                logger=_null_logger("test.mutex.reconcile_ok"),
                heavy_mutex=mutex,
                quarantine_store=PersistentQuarantineStore(cfg.state_dir),
            )
            poller._last_stale_recovery_ts = 1e18

            self.assertTrue(poller.poll_once())
            self.assertEqual(runs, 1)
            self.assertFalse(poller.is_heavy_quarantined)
            self.assertIn("get_job_finalization_status", [n for n, _ in queue.calls])
            self.assertNotIn("report_quarantine", [n for n, _ in queue.calls])
            self.assertFalse(mutex.is_held)


# ===========================================================================
# C. Process Containment (`terminate_and_verify` vs `terminate_and_close`)
# ===========================================================================


class _FakeKernel32:
    """Deterministic fake Win32 kernel32 for testing terminate_and_verify/close."""

    def __init__(
        self,
        *,
        terminate_ok: bool = True,
        query_results: list[tuple[bool, int]] | None = None,
        query_exc: Exception | None = None,
    ) -> None:
        self.terminate_ok = terminate_ok
        self.query_results = list(query_results or [(True, 0)])
        self.query_exc = query_exc
        self.terminate_calls = 0
        self.query_calls = 0
        self.close_calls = 0

    def TerminateJobObject(self, handle: Any, exit_code: int) -> int:
        self.terminate_calls += 1
        return 1 if self.terminate_ok else 0

    def QueryInformationJobObject(
        self,
        handle: Any,
        info_class: int,
        info_ptr: Any,
        info_len: int,
        ret_len_ptr: Any,
    ) -> int:
        self.query_calls += 1
        if self.query_exc is not None:
            raise self.query_exc
        ok, active = (
            self.query_results.pop(0)
            if len(self.query_results) > 1
            else self.query_results[0]
        )
        # Write ActiveProcesses into ctypes.byref(acct)
        info_ptr._obj.ActiveProcesses = active
        return 1 if ok else 0

    def CloseHandle(self, handle: Any) -> int:
        self.close_calls += 1
        return 1


class ProcessContainmentVerificationTests(unittest.TestCase):
    def _make_containment_with_fake_handle(
        self, *, terminate_wait_sec: float = 0.06
    ) -> WindowsJobObjectContainment:
        c = WindowsJobObjectContainment(os_name="posix", terminate_wait_sec=terminate_wait_sec)
        c._os_name = "nt"
        c._handle = 0x1234
        return c

    def test_terminate_and_verify_returns_true_only_when_active_zero_and_keeps_handle_open(self) -> None:
        c = self._make_containment_with_fake_handle(terminate_wait_sec=0.2)
        k32 = _FakeKernel32(query_results=[(True, 2), (True, 1), (True, 0)])

        with patch("worker.src.process_containment._get_kernel32", return_value=k32):
            ok = c.terminate_and_verify()
            self.assertTrue(ok)
            # Handle MUST remain open after terminate_and_verify()
            self.assertTrue(c.is_active)
            self.assertEqual(k32.close_calls, 0)
            self.assertEqual(c.query_active_processes(), 0)
            c.close()
            self.assertFalse(c.is_active)
            self.assertEqual(k32.close_calls, 1)

    def test_terminate_and_verify_returns_false_on_timeout_and_keeps_handle_open(self) -> None:
        c = self._make_containment_with_fake_handle(terminate_wait_sec=0.05)
        k32 = _FakeKernel32(query_results=[(True, 1)])

        with patch("worker.src.process_containment._get_kernel32", return_value=k32):
            ok = c.terminate_and_verify()
            self.assertFalse(ok)
            self.assertTrue(c.is_active)
            self.assertEqual(k32.close_calls, 0)
            self.assertGreaterEqual(k32.query_calls, 1)

    def test_terminate_and_verify_returns_false_on_terminate_or_query_api_failure(self) -> None:
        c1 = self._make_containment_with_fake_handle()
        k32_term_fail = _FakeKernel32(terminate_ok=False)
        with patch("worker.src.process_containment._get_kernel32", return_value=k32_term_fail):
            self.assertFalse(c1.terminate_and_verify())
            self.assertEqual(k32_term_fail.query_calls, 0)
            self.assertTrue(c1.is_active)

        c2 = self._make_containment_with_fake_handle(terminate_wait_sec=0.05)
        k32_query_fail = _FakeKernel32(query_results=[(False, 0)])
        with patch("worker.src.process_containment._get_kernel32", return_value=k32_query_fail):
            self.assertFalse(c2.terminate_and_verify())
            self.assertTrue(c2.is_active)

        c3 = self._make_containment_with_fake_handle(terminate_wait_sec=0.05)
        k32_query_exc = _FakeKernel32(query_exc=OSError("win32 failure"))
        with patch("worker.src.process_containment._get_kernel32", return_value=k32_query_exc):
            self.assertFalse(c3.terminate_and_verify())
            self.assertTrue(c3.is_active)

    def test_terminate_and_close_never_turns_false_into_true_and_closes_handle(self) -> None:
        c = self._make_containment_with_fake_handle(terminate_wait_sec=0.05)
        k32 = _FakeKernel32(query_results=[(True, 1)])

        with patch("worker.src.process_containment._get_kernel32", return_value=k32):
            ok = c.terminate_and_close()
            self.assertFalse(ok)
            self.assertFalse(c.is_active)
            self.assertEqual(k32.close_calls, 1)

    @unittest.skipUnless(os.name == "nt", "Live Windows Job Object verification requires Windows")
    def test_windows_live_terminate_and_verify_keeps_handle_open_and_confirms_zero(self) -> None:
        c = WindowsJobObjectContainment(terminate_wait_sec=3.0)
        self.assertTrue(c.is_active)
        proc = subprocess.Popen(
            [sys.executable, "-c", "import time; time.sleep(30)"],
            creationflags=c.creation_flags,
        )
        try:
            self.assertTrue(c.assign_process(proc))
            self.assertTrue(c.resume_process(proc))
            self.assertGreaterEqual(c.query_active_processes() or 0, 1)
            self.assertTrue(c.terminate_and_verify())
            self.assertTrue(c.is_active)
            self.assertEqual(c.query_active_processes(), 0)
        finally:
            c.close()
            try:
                proc.wait(timeout=2.0)
            except Exception:
                proc.kill()


# ===========================================================================
# D. Render Governance
# ===========================================================================


class RenderGovernanceTests(unittest.TestCase):
    def test_legacy_5arg_complete_render_job_removed_from_queue_client(self) -> None:
        self.assertFalse(hasattr(WorkerQueueClient, "complete_render_job"))
        self.assertTrue(hasattr(WorkerQueueClient, "complete_render_job_fenced"))

    def test_render_uses_claim_heavy_job_heavy_heartbeat_90s_and_7arg_fenced_complete(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            cfg = _make_config(tmp, job_types=("render",))
            queue = RecordingQueueClient(
                heavy_job=_make_claimed_job(
                    job_id="66666666-6666-4666-8666-666666666661",
                    job_type="render",
                    fencing_token=55,
                    lease_expires_at=_future_iso(90),
                )
            )
            mutex = RecordingMutex()
            dispatcher = JobDispatcher()

            hb_seen = threading.Event()
            orig_hb = queue.heartbeat_heavy_job

            def _hb_with_signal(*args: Any, **kwargs: Any) -> dict[str, Any]:
                hb_seen.set()
                return orig_hb(*args, **kwargs)

            queue.heartbeat_heavy_job = _hb_with_signal  # type: ignore[method-assign]

            def _render(ctx: JobExecutionContext) -> dict[str, Any]:
                hb_seen.wait(timeout=2.0)
                return {"videoUrl": "https://cdn.example/render-55.mp4", "durationSec": 12.5}

            dispatcher.register("render", _render)
            poller = WorkerPoller(
                config=cfg,
                queue=queue,  # type: ignore[arg-type]
                dispatcher=dispatcher,
                logger=_null_logger("test.render.gov"),
                heavy_mutex=mutex,
                quarantine_store=PersistentQuarantineStore(cfg.state_dir),
            )
            poller._last_stale_recovery_ts = 1e18

            processed = poller.poll_once()

            self.assertTrue(processed)
            methods = [n for n, _ in queue.calls]
            self.assertNotIn("claim_next_job", methods)
            self.assertIn("claim_heavy_job", methods)
            self.assertIn("heartbeat_heavy_job", methods)
            self.assertIn("complete_render_job_fenced", methods)

            claim_kw = dict(queue.calls)["claim_heavy_job"]
            self.assertEqual(claim_kw["job_types"], ("render",))
            self.assertEqual(claim_kw["lease_ttl_seconds"], 90)

            hb_kw = dict(queue.calls)["heartbeat_heavy_job"]
            self.assertEqual(hb_kw["fencing_token"], 55)
            self.assertEqual(hb_kw["lease_ttl_seconds"], 90)

            comp_kw = dict(queue.calls)["complete_render_job_fenced"]
            self.assertEqual(comp_kw["job_id"], "66666666-6666-4666-8666-666666666661")
            self.assertEqual(comp_kw["fencing_token"], 55)
            self.assertTrue(comp_kw["process_confirmed_stopped"])
            self.assertEqual(comp_kw["video_url"], "https://cdn.example/render-55.mp4")
            self.assertFalse(mutex.is_held)


# ===========================================================================
# E. Light Jobs Independence
# ===========================================================================


class LightJobsIndependenceTests(unittest.TestCase):
    def test_light_jobs_use_claim_light_job_and_never_touch_heavy_mutex(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            cfg = _make_config(tmp, job_types=("audio", "yt_dlp"))
            queue = RecordingQueueClient(
                light_job=_make_claimed_job(
                    job_id="77777777-7777-4777-8777-777777777771",
                    job_type="audio",
                    fencing_token=None,
                    lease_expires_at="",
                )
            )
            mutex = RecordingMutex()
            dispatcher = JobDispatcher()
            dispatcher.register("audio", lambda ctx: {"audioUrl": "https://cdn.example/a.mp3"})
            poller = WorkerPoller(
                config=cfg,
                queue=queue,  # type: ignore[arg-type]
                dispatcher=dispatcher,
                logger=_null_logger("test.light.nomutex"),
                heavy_mutex=mutex,
                quarantine_store=PersistentQuarantineStore(cfg.state_dir),
            )
            poller._last_stale_recovery_ts = 1e18

            self.assertTrue(poller.poll_once())
            self.assertEqual(mutex.acquire_calls, [])
            self.assertEqual(mutex.release_calls, [])
            methods = [n for n, _ in queue.calls]
            self.assertIn("claim_light_job", methods)
            self.assertIn("complete_job", methods)
            self.assertNotIn("claim_heavy_job", methods)
            self.assertNotIn("claim_next_job", methods)

    def test_light_job_still_runs_when_ai_text_api_none_and_heavy_mutex_times_out_or_quarantined(self) -> None:
        for scenario in ("ai_none", "wait_timeout", "quarantined"):
            with self.subTest(scenario=scenario):
                with tempfile.TemporaryDirectory() as td:
                    tmp = Path(td)
                    job_types = (
                        ("ai_text", "audio")
                        if scenario == "ai_none"
                        else ("render", "audio")
                    )
                    cfg = _make_config(tmp, job_types=job_types)
                    store = PersistentQuarantineStore(cfg.state_dir)
                    if scenario == "quarantined":
                        store.write_marker(
                            QuarantineMarker.create(
                                reason="heavy quarantined",
                                source="test",
                                worker_id=cfg.worker_id,
                            )
                        )
                    queue = RecordingQueueClient(
                        light_job=_make_claimed_job(
                            job_id="77777777-7777-4777-8777-777777777772",
                            job_type="audio",
                            fencing_token=None,
                            lease_expires_at="",
                        )
                    )
                    mutex = RecordingMutex(
                        statuses=[MutexAcquireStatus.TIMEOUT]
                        if scenario == "wait_timeout"
                        else [MutexAcquireStatus.ACQUIRED]
                    )
                    dispatcher = JobDispatcher()
                    dispatcher.register("audio", lambda ctx: {"ok": True})
                    poller = WorkerPoller(
                        config=cfg,
                        queue=queue,  # type: ignore[arg-type]
                        dispatcher=dispatcher,
                        logger=_null_logger(f"test.light.{scenario}"),
                        heavy_mutex=mutex,
                        quarantine_store=store,
                        ai_text_api_client=None,
                    )
                    poller._last_stale_recovery_ts = 1e18

                    self.assertTrue(poller.poll_once())
                    methods = [n for n, _ in queue.calls]
                    self.assertIn("claim_light_job", methods)
                    self.assertIn("complete_job", methods)
                    self.assertNotIn("claim_heavy_job", methods)
                    self.assertFalse(mutex.is_held)


if __name__ == "__main__":
    unittest.main()
