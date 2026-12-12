"""Offline unit tests for CurioHouse Milestone 2.1 + 2.1.1 Worker Queue & Poller.

100% offline: uses an in-memory FakeSupabaseRpcClient mirroring the exact
Migration 004 PostgreSQL RPC contracts (enqueue, bounded claim with scoped
agent_states guard & idempotent audio retry, heartbeat, complete, fail, cancel,
and recover_stale_jobs).
Note: Mock tests verify Python worker logic and RPC contract handling;
they do NOT prove PostgreSQL MVCC concurrency (`FOR UPDATE SKIP LOCKED`) on a
live multi-connection database.

Run from repository root:
    worker\\.venv\\Scripts\\python -m unittest discover -s worker/tests -v
"""

from __future__ import annotations

import concurrent.futures
import logging
import tempfile
import threading
import time
import unittest
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from worker.src.config import WorkerConfig
from worker.src.dispatcher import JobDispatcher, JobExecutionContext
from worker.src.errors import (
    LeaseLostError,
    RetryableJobError,
    WorkerError,
)
from worker.src.heartbeat import HeartbeatRunner
from worker.src.logging_utils import redact_secrets
from worker.src.poller import WorkerPoller
from worker.src.supabase_queue import WorkerQueueClient
from worker.src.temp_storage import (
    build_media_storage_key,
    job_temp_dir,
    safe_resolve_child_path,
)

EPISODE_ID = "22222222-2222-4222-8222-222222222222"
EPISODE_2_ID = "22222222-2222-4222-8222-333333333333"


@dataclass
class _FakeResponse:
    data: Any = None
    error: dict[str, str] | None = None


class _FakeRpcCall:
    def __init__(self, fn):
        self._fn = fn

    def execute(self) -> _FakeResponse:
        return self._fn()


class FakeSupabaseRpcClient:
    """Thread-safe in-memory simulator of Migration 004 PostgreSQL RPCs."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.now = datetime(2026, 11, 28, 12, 0, 0, tzinfo=timezone.utc)
        self.episodes: dict[str, dict[str, Any]] = {
            EPISODE_ID: {
                "id": EPISODE_ID,
                "channel_slug": "distriklol",
                "status": "script_approved",
                "selected_script": "Di distrik ini, Kiko beli es teh...",
                "audio_url": None,
                "error_count": 0,
            },
            EPISODE_2_ID: {
                "id": EPISODE_2_ID,
                "channel_slug": "lunavault",
                "status": "script_approved",
                "selected_script": "Berkas nomor 001 dibuka...",
                "audio_url": None,
                "error_count": 0,
            },
        }
        self.agent_states: dict[str, dict[str, Any]] = {
            "nolan": {"state": "idle", "current_episode_id": None},
            "tifa": {"state": "idle", "current_episode_id": None},
            "rohan": {"state": "idle", "current_episode_id": None},
            "marika": {"state": "idle", "current_episode_id": None},
            "ekko": {"state": "idle", "current_episode_id": None},
            "evelyn": {"state": "idle", "current_episode_id": None},
        }
        self.jobs: list[dict[str, Any]] = []
        self.fail_heartbeat_for_job: set[str] = set()
        self.transient_heartbeat_failures_remaining: dict[str, int] = {}
        self.fencing_counter: int = 0
        self.heavy_lease: dict[str, Any] = {
            "status": "free",
            "fencing_token": 0,
            "holder_worker_id": None,
            "holder_job_id": None,
            "lease_expires_at": None,
            "quarantine_id": None,
            "quarantine_epoch": 0,
        }

    def rpc(self, fn_name: str, params: dict[str, Any]) -> _FakeRpcCall:
        return _FakeRpcCall(lambda: self._dispatch_rpc(fn_name, params))

    def _dispatch_rpc(self, fn_name: str, params: dict[str, Any]) -> _FakeResponse:
        with self._lock:
            handler = getattr(self, f"_rpc_{fn_name}", None)
            if handler is None:
                return _FakeResponse(
                    error={"code": "42883", "message": f"unknown rpc {fn_name}"}
                )
            return handler(params)

    def _rpc_worker_enqueue_job(self, p: dict[str, Any]) -> _FakeResponse:
        ep_id = p.get("p_episode_id")
        jt = (p.get("p_job_type") or "").strip().lower()
        max_att = p.get("p_max_attempts", 3)
        if jt not in {"audio", "render", "yt_dlp"}:
            return _FakeResponse(error={"code": "22023", "message": "INVALID_JOB_TYPE"})
        ep = self.episodes.get(ep_id)
        if not ep:
            return _FakeResponse(error={"code": "P0002", "message": "EPISODE_NOT_FOUND"})
        if p.get("p_channel_slug") and ep["channel_slug"] != p["p_channel_slug"]:
            return _FakeResponse(
                error={"code": "P0002", "message": "EPISODE_CHANNEL_MISMATCH"}
            )
        if jt == "audio":
            if ep["status"] != "script_approved":
                return _FakeResponse(
                    error={"code": "P0409", "message": "CONFLICT_INVALID_AUDIO_STATUS"}
                )
            if not (ep.get("selected_script") or "").strip():
                return _FakeResponse(
                    error={"code": "P0409", "message": "CONFLICT_MISSING_SCRIPT"}
                )
        elif jt == "render":
            if ep["status"] not in {"producing_audio", "rendering"} or not (
                ep.get("audio_url") or ""
            ).strip():
                return _FakeResponse(
                    error={"code": "P0409", "message": "CONFLICT_INVALID_RENDER_STATUS"}
                )
        elif jt == "yt_dlp":
            if ep["status"] not in {"draft", "researching"}:
                return _FakeResponse(
                    error={"code": "P0409", "message": "CONFLICT_INVALID_YTDLP_STATUS"}
                )
        for existing in self.jobs:
            if (
                existing["episode_id"] == ep_id
                and existing["job_type"] == jt
                and existing["status"] in {"queued", "running"}
            ):
                return _FakeResponse(
                    error={"code": "P0409", "message": "CONFLICT_DUPLICATE_ACTIVE_JOB"}
                )
        job = {
            "id": str(uuid.uuid4()),
            "episode_id": ep_id,
            "channel_slug": ep["channel_slug"],
            "job_type": jt,
            "payload_json": dict(p.get("p_payload_json") or {}),
            "status": "queued",
            "locked_by": None,
            "locked_at": None,
            "heartbeat_at": None,
            "attempts": 0,
            "max_attempts": max_att,
            "last_error": None,
            "logs": "",
            "created_at": self.now.isoformat(),
        }
        self.jobs.append(job)
        return _FakeResponse(
            data={
                "job_id": job["id"],
                "episode_id": job["episode_id"],
                "channel_slug": job["channel_slug"],
                "job_type": job["job_type"],
                "status": job["status"],
                "attempts": job["attempts"],
                "max_attempts": job["max_attempts"],
                "created_at": job["created_at"],
            }
        )

    def _rpc_worker_claim_next_job(self, p: dict[str, Any]) -> _FakeResponse:
        worker_id = (p.get("p_worker_id") or "").strip()
        allowed_types = set(p.get("p_job_types") or ["audio", "render", "yt_dlp"])
        candidates = [
            j
            for j in self.jobs
            if j["status"] == "queued"
            and j["attempts"] < j["max_attempts"]
            and j["job_type"] in allowed_types
        ][:20]

        for job in candidates:
            ep = self.episodes.get(job["episode_id"])
            if not ep:
                job["status"] = "cancelled"
                job["last_error"] = "EPISODE_NOT_FOUND"
                continue

            if job["job_type"] == "audio":
                if not (ep.get("selected_script") or "").strip():
                    job["status"] = "failed"
                    job["last_error"] = "CONFLICT_MISSING_SCRIPT"
                    continue
                if (job["attempts"] == 0 and ep["status"] != "script_approved") or (
                    job["attempts"] > 0
                    and ep["status"] not in {"script_approved", "producing_audio"}
                ):
                    job["status"] = "failed"
                    job["last_error"] = "CONFLICT_INVALID_AUDIO_STATUS"
                    continue
            elif job["job_type"] == "render":
                if ep["status"] not in {"producing_audio", "rendering"} or not (
                    ep.get("audio_url") or ""
                ).strip():
                    job["status"] = "failed"
                    job["last_error"] = "CONFLICT_INVALID_RENDER_STATUS"
                    continue
            elif job["job_type"] == "yt_dlp":
                if ep["status"] not in {"draft", "researching"}:
                    job["status"] = "failed"
                    job["last_error"] = "CONFLICT_INVALID_YTDLP_STATUS"
                    continue

            agent = {"audio": "marika", "render": "ekko"}.get(
                job["job_type"], "nolan"
            )
            busy_state = "on_fire" if job["job_type"] == "render" else "working"

            # Conditional agent_states claim (never overwrite active working/on_fire agent)
            if self.agent_states[agent]["state"] not in {
                "idle",
                "done",
                "error",
                "waiting_approval",
            }:
                continue

            self.agent_states[agent] = {
                "state": busy_state,
                "current_episode_id": ep["id"],
            }

            job["status"] = "running"
            job["locked_by"] = worker_id
            job["locked_at"] = self.now.isoformat()
            job["heartbeat_at"] = self.now.isoformat()
            job["attempts"] += 1

            if job["job_type"] == "audio" and ep["status"] == "script_approved":
                ep["status"] = "producing_audio"
            elif job["job_type"] == "render" and ep["status"] in {
                "producing_audio",
                "rendering",
            }:
                ep["status"] = "rendering"

            return _FakeResponse(data=dict(job))

        return _FakeResponse(data=None)

    def _rpc_worker_claim_light_job(self, p: dict[str, Any]) -> _FakeResponse:
        requested = set(p.get("p_job_types") or ["audio", "yt_dlp"])
        if requested - {"audio", "yt_dlp"}:
            return _FakeResponse(
                error={"code": "P0409", "message": "CONFLICT_USE_HEAVY_CLAIM"}
            )
        return self._rpc_worker_claim_next_job(
            {
                "p_worker_id": p.get("p_worker_id"),
                "p_job_types": sorted(requested),
            }
        )

    def _rpc_worker_claim_heavy_job(self, p: dict[str, Any]) -> _FakeResponse:
        requested = set(p.get("p_job_types") or ["render", "ai_text"])
        if requested - {"render", "ai_text"}:
            return _FakeResponse(
                error={"code": "P0409", "message": "CONFLICT_USE_LIGHT_CLAIM"}
            )
        if self.heavy_lease["status"] == "quarantined":
            return _FakeResponse(
                error={"code": "P0409", "message": "CONFLICT_RESOURCE_QUARANTINED"}
            )
        if self.heavy_lease["status"] == "leased":
            return _FakeResponse(data=None)
        resp = self._rpc_worker_claim_next_job(
            {
                "p_worker_id": p.get("p_worker_id"),
                "p_job_types": sorted(requested),
            }
        )
        if resp.error or resp.data is None:
            return resp
        ttl = int(p.get("p_lease_ttl_seconds") or 90)
        self.fencing_counter += 1
        lease_exp = (datetime.now(timezone.utc) + timedelta(seconds=ttl)).isoformat()
        for job in self.jobs:
            if job["id"] == resp.data["id"]:
                job["fencing_token"] = self.fencing_counter
                job["lease_expires_at"] = lease_exp
                resp.data["fencing_token"] = self.fencing_counter
                resp.data["lease_expires_at"] = lease_exp
                break
        self.heavy_lease.update(
            {
                "status": "leased",
                "fencing_token": self.fencing_counter,
                "holder_worker_id": p.get("p_worker_id"),
                "holder_job_id": resp.data["id"],
                "lease_expires_at": lease_exp,
            }
        )
        return resp

    def _rpc_worker_heartbeat_heavy_job(self, p: dict[str, Any]) -> _FakeResponse:
        job_id = p.get("p_job_id")
        worker_id = p.get("p_worker_id")
        token = p.get("p_fencing_token")
        ttl = int(p.get("p_lease_ttl_seconds") or 90)
        if self.transient_heartbeat_failures_remaining.get(job_id, 0) > 0:
            self.transient_heartbeat_failures_remaining[job_id] -= 1
            raise ConnectionError("Simulated transient network timeout")
        if job_id in self.fail_heartbeat_for_job:
            return _FakeResponse(
                error={"code": "P0409", "message": "CONFLICT_STALE_FENCING_TOKEN"}
            )
        if (
            self.heavy_lease["status"] != "leased"
            or self.heavy_lease["holder_job_id"] != job_id
            or self.heavy_lease["holder_worker_id"] != worker_id
            or self.heavy_lease["fencing_token"] != token
        ):
            return _FakeResponse(
                error={"code": "P0409", "message": "CONFLICT_STALE_FENCING_TOKEN"}
            )
        lease_exp = (datetime.now(timezone.utc) + timedelta(seconds=ttl)).isoformat()
        self.heavy_lease["lease_expires_at"] = lease_exp
        base = self._rpc_worker_heartbeat_job(p)
        if base.error is None and isinstance(base.data, dict):
            base.data["fencing_token"] = token
            base.data["lease_expires_at"] = lease_exp
        return base

    def _rpc_worker_complete_render_job(self, p: dict[str, Any]) -> _FakeResponse:
        job_id = p.get("p_job_id")
        worker_id = p.get("p_worker_id")
        token = p.get("p_fencing_token")
        if (
            self.heavy_lease["status"] != "leased"
            or self.heavy_lease["holder_job_id"] != job_id
            or self.heavy_lease["holder_worker_id"] != worker_id
            or self.heavy_lease["fencing_token"] != token
        ):
            return _FakeResponse(
                error={"code": "P0409", "message": "CONFLICT_STALE_FENCING_TOKEN"}
            )
        resp = self._rpc_worker_complete_job(p)
        if resp.error is None:
            self.heavy_lease.update(
                {
                    "status": "free",
                    "holder_worker_id": None,
                    "holder_job_id": None,
                    "lease_expires_at": None,
                }
            )
        return resp

    def _rpc_worker_fail_heavy_job(self, p: dict[str, Any]) -> _FakeResponse:
        job_id = p.get("p_job_id")
        worker_id = p.get("p_worker_id")
        token = p.get("p_fencing_token")
        if (
            self.heavy_lease["status"] != "leased"
            or self.heavy_lease["holder_job_id"] != job_id
            or self.heavy_lease["holder_worker_id"] != worker_id
            or self.heavy_lease["fencing_token"] != token
        ):
            return _FakeResponse(
                error={"code": "P0409", "message": "CONFLICT_STALE_FENCING_TOKEN"}
            )
        resp = self._rpc_worker_fail_job(p)
        if resp.error is None:
            self.heavy_lease.update(
                {
                    "status": "free",
                    "holder_worker_id": None,
                    "holder_job_id": None,
                    "lease_expires_at": None,
                }
            )
        return resp

    def _rpc_worker_report_quarantine(self, p: dict[str, Any]) -> _FakeResponse:
        if self.heavy_lease["status"] != "quarantined":
            self.heavy_lease["quarantine_epoch"] += 1
            self.heavy_lease["quarantine_id"] = p.get("p_quarantine_id")
            self.heavy_lease["status"] = "quarantined"
            self.heavy_lease["holder_job_id"] = None
            self.heavy_lease["holder_worker_id"] = None
        return _FakeResponse(
            data={
                "active_quarantine_id": self.heavy_lease["quarantine_id"],
                "active_quarantine_epoch": self.heavy_lease["quarantine_epoch"],
            }
        )

    def _rpc_worker_get_job_finalization_status(self, p: dict[str, Any]) -> _FakeResponse:
        return _FakeResponse(data={"status": "not_found_or_mismatch"})

    def _rpc_worker_heartbeat_job(self, p: dict[str, Any]) -> _FakeResponse:
        job_id = p.get("p_job_id")
        worker_id = p.get("p_worker_id")
        if self.transient_heartbeat_failures_remaining.get(job_id, 0) > 0:
            self.transient_heartbeat_failures_remaining[job_id] -= 1
            raise ConnectionError("Simulated transient network timeout")
        if job_id in self.fail_heartbeat_for_job:
            return _FakeResponse(
                error={"code": "P0409", "message": "CONFLICT_LEASE_LOST"}
            )
        for job in self.jobs:
            if (
                job["id"] == job_id
                and job["status"] == "running"
                and job["locked_by"] == worker_id
            ):
                job["heartbeat_at"] = self.now.isoformat()
                if p.get("p_log_line"):
                    job["logs"] += f"\n{p['p_log_line']}"
                return _FakeResponse(
                    data={
                        "job_id": job["id"],
                        "status": job["status"],
                        "heartbeat_at": job["heartbeat_at"],
                        "locked_by": job["locked_by"],
                    }
                )
        return _FakeResponse(error={"code": "P0409", "message": "CONFLICT_LEASE_LOST"})

    def _rpc_worker_complete_job(self, p: dict[str, Any]) -> _FakeResponse:
        job_id = p.get("p_job_id")
        worker_id = p.get("p_worker_id")
        for job in self.jobs:
            if (
                job["id"] == job_id
                and job["status"] == "running"
                and job["locked_by"] == worker_id
            ):
                job["status"] = "completed"
                job["locked_by"] = None
                job["locked_at"] = None
                job["payload_json"]["result"] = p.get("p_result_json") or {}
                agent = {"audio": "marika", "render": "ekko"}.get(
                    job["job_type"], "nolan"
                )
                if self.agent_states[agent]["current_episode_id"] == job["episode_id"]:
                    self.agent_states[agent]["state"] = "done"
                return _FakeResponse(
                    data={
                        "job_id": job["id"],
                        "episode_id": job["episode_id"],
                        "job_type": job["job_type"],
                        "status": "completed",
                        "attempts": job["attempts"],
                    }
                )
        return _FakeResponse(error={"code": "P0409", "message": "CONFLICT_LEASE_LOST"})

    def _rpc_worker_fail_job(self, p: dict[str, Any]) -> _FakeResponse:
        job_id = p.get("p_job_id")
        worker_id = p.get("p_worker_id")
        retryable = bool(p.get("p_retryable", True))
        for job in self.jobs:
            if (
                job["id"] == job_id
                and job["status"] == "running"
                and job["locked_by"] == worker_id
            ):
                next_status = (
                    "queued"
                    if (retryable and job["attempts"] < job["max_attempts"])
                    else "failed"
                )
                job["status"] = next_status
                job["locked_by"] = None
                job["locked_at"] = None
                job["heartbeat_at"] = None
                job["last_error"] = p.get("p_error")
                agent = {"audio": "marika", "render": "ekko"}.get(
                    job["job_type"], "nolan"
                )
                ep = self.episodes[job["episode_id"]]
                if job["job_type"] == "audio" and not (ep.get("audio_url") or "").strip():
                    ep["status"] = "script_approved"
                if next_status == "queued":
                    if self.agent_states[agent]["current_episode_id"] == ep["id"]:
                        self.agent_states[agent]["state"] = "idle"
                else:
                    ep["error_count"] += 1
                    if self.agent_states[agent]["current_episode_id"] == ep["id"]:
                        self.agent_states[agent]["state"] = "error"
                return _FakeResponse(
                    data={
                        "job_id": job["id"],
                        "status": next_status,
                        "attempts": job["attempts"],
                        "max_attempts": job["max_attempts"],
                    }
                )
        return _FakeResponse(error={"code": "P0409", "message": "CONFLICT_LEASE_LOST"})

    def _rpc_worker_cancel_job(self, p: dict[str, Any]) -> _FakeResponse:
        job_id = p.get("p_job_id")
        for job in self.jobs:
            if job["id"] == job_id and job["status"] in {"queued", "running"}:
                job["status"] = "cancelled"
                job["locked_by"] = None
                job["locked_at"] = None
                job["heartbeat_at"] = None
                job["last_error"] = p.get("p_reason") or "CANCELLED_BY_OPERATOR"
                agent = {"audio": "marika", "render": "ekko"}.get(
                    job["job_type"], "nolan"
                )
                ep = self.episodes[job["episode_id"]]
                if (
                    job["job_type"] == "audio"
                    and ep["status"] == "producing_audio"
                    and not (ep.get("audio_url") or "").strip()
                ):
                    ep["status"] = "script_approved"
                if (
                    self.agent_states[agent]["current_episode_id"] == ep["id"]
                    and self.agent_states[agent]["state"] in {"working", "on_fire"}
                ):
                    self.agent_states[agent]["state"] = "idle"
                return _FakeResponse(
                    data={
                        "job_id": job["id"],
                        "episode_id": job["episode_id"],
                        "status": "cancelled",
                    }
                )
        return _FakeResponse(
            error={"code": "P0409", "message": "CONFLICT_JOB_NOT_CANCELLABLE"}
        )

    def _rpc_worker_recover_stale_jobs(self, p: dict[str, Any]) -> _FakeResponse:
        timeout_sec = int(p.get("p_lease_timeout_seconds", 300))
        cutoff = self.now - timedelta(seconds=timeout_sec)
        requeued = 0
        failed = 0
        recovered: list[str] = []
        for job in self.jobs:
            if job["status"] != "running":
                continue
            hb = datetime.fromisoformat(job["heartbeat_at"] or job["locked_at"])
            if hb >= cutoff:
                continue
            agent = {"audio": "marika", "render": "ekko"}.get(
                job["job_type"], "nolan"
            )
            ep = self.episodes[job["episode_id"]]
            job["locked_by"] = None
            job["locked_at"] = None
            job["heartbeat_at"] = None
            if job["attempts"] < job["max_attempts"]:
                job["status"] = "queued"
                job["last_error"] = "LEASE_EXPIRED_REQUEUED"
                if job["job_type"] == "audio" and not (ep.get("audio_url") or "").strip():
                    ep["status"] = "script_approved"
                if self.agent_states[agent]["current_episode_id"] == ep["id"]:
                    self.agent_states[agent]["state"] = "idle"
                requeued += 1
            else:
                job["status"] = "failed"
                job["last_error"] = "LEASE_EXPIRED_MAX_ATTEMPTS"
                ep["error_count"] += 1
                if job["job_type"] == "audio" and not (ep.get("audio_url") or "").strip():
                    ep["status"] = "script_approved"
                if self.agent_states[agent]["current_episode_id"] == ep["id"]:
                    self.agent_states[agent]["state"] = "error"
                failed += 1
            recovered.append(job["id"])
        return _FakeResponse(
            data={
                "requeued_count": requeued,
                "failed_count": failed,
                "recovered_job_ids": recovered,
            }
        )


def _make_config(temp_root: Path, **overrides: Any) -> WorkerConfig:
    base = {
        "supabase_url": "https://example.supabase.co",
        "supabase_secret_key": "sb_secret_dummy_test_key_123456",
        "worker_id": "worker-test-1",
        "poll_interval_sec": 0.05,
        "heartbeat_interval_sec": 0.05,
        "heartbeat_max_failures": 3,
        "lease_timeout_sec": 300,
        "job_timeout_sec": 2.0,
        "stale_recovery_interval_sec": 60.0,
        "job_types": ("audio", "render", "yt_dlp"),
        "temp_root": temp_root,
        "state_dir": temp_root / "_state",
    }
    base.update(overrides)
    return WorkerConfig(**base)


class WorkerFoundationTests(unittest.TestCase):
    def test_01_enqueue_validation_and_deduplication(self) -> None:
        fake = FakeSupabaseRpcClient()
        ok = fake.rpc(
            "worker_enqueue_job",
            {"p_episode_id": EPISODE_ID, "p_job_type": "audio"},
        ).execute()
        self.assertIsNone(ok.error)
        self.assertEqual(ok.data["status"], "queued")

        dup = fake.rpc(
            "worker_enqueue_job",
            {"p_episode_id": EPISODE_ID, "p_job_type": "audio"},
        ).execute()
        self.assertEqual(dup.error["code"], "P0409")

        bad_type = fake.rpc(
            "worker_enqueue_job",
            {"p_episode_id": EPISODE_ID, "p_job_type": "unknown"},
        ).execute()
        self.assertEqual(bad_type.error["code"], "22023")

        bad_ep = fake.rpc(
            "worker_enqueue_job",
            {
                "p_episode_id": "99999999-9999-4999-8999-999999999999",
                "p_job_type": "audio",
            },
        ).execute()
        self.assertEqual(bad_ep.error["code"], "P0002")

        bad_render = fake.rpc(
            "worker_enqueue_job",
            {"p_episode_id": EPISODE_ID, "p_job_type": "render"},
        ).execute()
        self.assertEqual(bad_render.error["code"], "P0409")

    def test_02_claim_concurrent_simulation_and_ownership(self) -> None:
        fake = FakeSupabaseRpcClient()
        fake.rpc(
            "worker_enqueue_job",
            {"p_episode_id": EPISODE_ID, "p_job_type": "audio"},
        ).execute()
        q1 = WorkerQueueClient(fake)
        q2 = WorkerQueueClient(fake)

        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            f1 = pool.submit(q1.claim_next_job, "worker-A")
            f2 = pool.submit(q2.claim_next_job, "worker-B")
            claimed = [j for j in (f1.result(), f2.result()) if j is not None]

        self.assertEqual(len(claimed), 1)
        winner = claimed[0]
        loser_id = "worker-B" if winner.locked_by == "worker-A" else "worker-A"
        self.assertEqual(winner.status, "running")
        self.assertEqual(winner.attempts, 1)
        self.assertEqual(fake.episodes[EPISODE_ID]["status"], "producing_audio")
        self.assertEqual(fake.agent_states["marika"]["state"], "working")

        with self.assertRaises(LeaseLostError):
            q1.heartbeat_job(winner.id, loser_id)
        with self.assertRaises(LeaseLostError):
            q1.complete_job(winner.id, loser_id)
        with self.assertRaises(LeaseLostError):
            q1.fail_job(winner.id, loser_id, "hijack")

        hb = q1.heartbeat_job(winner.id, winner.locked_by, "working")
        self.assertEqual(hb["locked_by"], winner.locked_by)
        done = q1.complete_job(winner.id, winner.locked_by, {"ok": True})
        self.assertEqual(done["status"], "completed")
        self.assertEqual(fake.agent_states["marika"]["state"], "done")

    def test_03_retry_max_attempts_and_stale_lease_recovery(self) -> None:
        fake = FakeSupabaseRpcClient()
        fake.agent_states["rohan"] = {
            "state": "working",
            "current_episode_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        }
        fake.rpc(
            "worker_enqueue_job",
            {"p_episode_id": EPISODE_ID, "p_job_type": "audio", "p_max_attempts": 2},
        ).execute()
        q = WorkerQueueClient(fake)

        job1 = q.claim_next_job("worker-crash")
        self.assertIsNotNone(job1)
        res_active = q.recover_stale_jobs(300)
        self.assertEqual(res_active["requeued_count"], 0)
        self.assertEqual(res_active["failed_count"], 0)

        fake.now += timedelta(seconds=360)
        res_stale = q.recover_stale_jobs(300)
        self.assertEqual(res_stale["requeued_count"], 1)
        self.assertEqual(res_stale["failed_count"], 0)
        self.assertEqual(fake.agent_states["marika"]["state"], "idle")
        self.assertEqual(fake.agent_states["rohan"]["state"], "working")
        self.assertEqual(fake.episodes[EPISODE_ID]["status"], "script_approved")

        job2 = q.claim_next_job("worker-crash-2")
        self.assertIsNotNone(job2)
        self.assertEqual(job2.attempts, 2)
        fake.now += timedelta(seconds=360)
        res_max = q.recover_stale_jobs(300)
        self.assertEqual(res_max["requeued_count"], 0)
        self.assertEqual(res_max["failed_count"], 1)
        self.assertEqual(fake.agent_states["marika"]["state"], "error")
        self.assertEqual(fake.episodes[EPISODE_ID]["error_count"], 1)

    def test_04_poller_dispatch_success_and_temp_cleanup(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            fake = FakeSupabaseRpcClient()
            fake.rpc(
                "worker_enqueue_job",
                {"p_episode_id": EPISODE_ID, "p_job_type": "audio"},
            ).execute()
            queue = WorkerQueueClient(fake)
            dispatcher = JobDispatcher(register_default_stubs=False)
            seen_work_dir: list[Path] = []

            def audio_handler(ctx: JobExecutionContext) -> dict[str, Any]:
                seen_work_dir.append(ctx.work_dir)
                marker = safe_resolve_child_path(ctx.work_dir, "temp.txt")
                marker.write_text("ok", encoding="utf-8")
                return {"durationSec": 48}

            dispatcher.register("audio", audio_handler)
            poller = WorkerPoller(_make_config(Path(tmp)), queue, dispatcher)

            processed = poller.poll_once()
            self.assertTrue(processed)
            self.assertEqual(fake.jobs[0]["status"], "completed")
            self.assertEqual(len(seen_work_dir), 1)
            self.assertFalse(seen_work_dir[0].exists())

    def test_05_poller_unknown_job_type_and_handler_exception(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            fake = FakeSupabaseRpcClient()
            fake.rpc(
                "worker_enqueue_job",
                {"p_episode_id": EPISODE_ID, "p_job_type": "audio", "p_max_attempts": 3},
            ).execute()
            queue = WorkerQueueClient(fake)

            empty_dispatcher = JobDispatcher(register_default_stubs=False)
            poller_unknown = WorkerPoller(
                _make_config(Path(tmp)), queue, empty_dispatcher
            )
            poller_unknown.poll_once()
            self.assertEqual(fake.jobs[0]["status"], "failed")

            fake2 = FakeSupabaseRpcClient()
            fake2.rpc(
                "worker_enqueue_job",
                {"p_episode_id": EPISODE_ID, "p_job_type": "audio", "p_max_attempts": 3},
            ).execute()
            dispatcher_err = JobDispatcher(register_default_stubs=False)

            def flaky(_ctx: JobExecutionContext) -> dict[str, Any]:
                raise RetryableJobError("temporary network glitch")

            dispatcher_err.register("audio", flaky)
            poller_err = WorkerPoller(
                _make_config(Path(tmp)), WorkerQueueClient(fake2), dispatcher_err
            )
            poller_err.poll_once()
            self.assertEqual(fake2.jobs[0]["status"], "queued")

    def test_06_poller_timeout_lease_lost_and_graceful_shutdown(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            fake = FakeSupabaseRpcClient()
            fake.rpc(
                "worker_enqueue_job",
                {"p_episode_id": EPISODE_ID, "p_job_type": "audio", "p_max_attempts": 2},
            ).execute()
            dispatcher = JobDispatcher(register_default_stubs=False)

            def slow_handler(_ctx: JobExecutionContext) -> dict[str, Any]:
                time.sleep(0.4)
                return {}

            dispatcher.register("audio", slow_handler)
            poller_to = WorkerPoller(
                _make_config(Path(tmp), job_timeout_sec=0.1),
                WorkerQueueClient(fake),
                dispatcher,
            )
            poller_to.poll_once()
            self.assertEqual(fake.jobs[0]["status"], "queued")
            self.assertIn("timeout", (fake.jobs[0]["last_error"] or "").lower())

            fake_hb = FakeSupabaseRpcClient()
            enq = fake_hb.rpc(
                "worker_enqueue_job",
                {"p_episode_id": EPISODE_ID, "p_job_type": "audio"},
            ).execute()
            job_id = enq.data["job_id"]
            fake_hb.fail_heartbeat_for_job.add(job_id)

            dispatcher_hb = JobDispatcher(register_default_stubs=False)

            def wait_for_lease_loss(ctx: JobExecutionContext) -> dict[str, Any]:
                ctx.lease_lost_event.wait(timeout=0.5)
                return {"done": True}

            dispatcher_hb.register("audio", wait_for_lease_loss)
            poller_hb = WorkerPoller(
                _make_config(Path(tmp), heartbeat_interval_sec=0.03),
                WorkerQueueClient(fake_hb),
                dispatcher_hb,
            )
            poller_hb.poll_once()
            self.assertEqual(fake_hb.jobs[0]["status"], "running")

            fake_sd = FakeSupabaseRpcClient()
            fake_sd.rpc(
                "worker_enqueue_job",
                {"p_episode_id": EPISODE_ID, "p_job_type": "audio"},
            ).execute()
            poller_sd = WorkerPoller(
                _make_config(Path(tmp)),
                WorkerQueueClient(fake_sd),
                JobDispatcher(register_default_stubs=True),
            )
            poller_sd.request_shutdown()
            self.assertFalse(poller_sd.poll_once())
            self.assertEqual(fake_sd.jobs[0]["status"], "queued")

    def test_07_security_storage_keys_path_traversal_and_secret_redaction(self) -> None:
        self.assertEqual(
            build_media_storage_key("distriklol", EPISODE_ID, "final_audio"),
            f"distriklol/{EPISODE_ID}/audio/final_audio.mp3",
        )
        self.assertEqual(
            build_media_storage_key("lunavault", EPISODE_ID, "timestamps"),
            f"lunavault/{EPISODE_ID}/audio/timestamps.json",
        )
        self.assertEqual(
            build_media_storage_key("distriklol", EPISODE_ID, "final_video"),
            f"distriklol/{EPISODE_ID}/video/final_video.mp4",
        )
        with self.assertRaises(ValueError):
            build_media_storage_key("../evil", EPISODE_ID, "final_audio")
        with self.assertRaises(ValueError):
            build_media_storage_key("distriklol", "../bad", "final_video")

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with self.assertRaises(ValueError):
                safe_resolve_child_path(root, "../escape.txt")
            with self.assertRaises(ValueError):
                with job_temp_dir(root, "not-a-uuid"):
                    pass

        cfg = _make_config(Path("tmp"))
        self.assertNotIn("sb_secret_dummy_test_key_123456", repr(cfg))
        scrubbed = redact_secrets(
            "failed with sb_secret_abc123456 and Bearer secret_tok",
            (cfg.supabase_secret_key,),
        )
        self.assertNotIn("sb_secret_abc123456", scrubbed)
        self.assertNotIn("secret_tok", scrubbed)

    # === MILESTONE 2.1.1 HARDENING TESTS (08-12) ===

    def test_08_audio_retry_after_stale_recovery_with_audio_url_preserved_and_render_retry(
        self,
    ) -> None:
        # 8A: Audio worker uploads audio_url then crashes BEFORE complete_job -> stale recovery -> retry claim SUCCEEDS!
        fake = FakeSupabaseRpcClient()
        fake.rpc(
            "worker_enqueue_job",
            {"p_episode_id": EPISODE_ID, "p_job_type": "audio", "p_max_attempts": 3},
        ).execute()
        q = WorkerQueueClient(fake)

        first = q.claim_next_job("worker-1")
        self.assertIsNotNone(first)
        self.assertEqual(fake.episodes[EPISODE_ID]["status"], "producing_audio")
        # Worker uploads audio_url then crashes before calling complete_job
        uploaded_url = f"curiohouse-media/distriklol/{EPISODE_ID}/audio/final_audio.mp3"
        fake.episodes[EPISODE_ID]["audio_url"] = uploaded_url

        fake.now += timedelta(seconds=360)
        rec = q.recover_stale_jobs(300)
        self.assertEqual(rec["requeued_count"], 1)
        # Valid audio_url MUST be preserved and episode remains producing_audio
        self.assertEqual(fake.episodes[EPISODE_ID]["audio_url"], uploaded_url)
        self.assertEqual(fake.episodes[EPISODE_ID]["status"], "producing_audio")
        self.assertEqual(fake.agent_states["marika"]["state"], "idle")

        # New worker re-claims idempotently (attempts=2) without failing!
        retry = q.claim_next_job("worker-2")
        self.assertIsNotNone(retry)
        self.assertEqual(retry.id, first.id)
        self.assertEqual(retry.attempts, 2)
        self.assertEqual(fake.episodes[EPISODE_ID]["audio_url"], uploaded_url)
        q.complete_job(retry.id, "worker-2", {"audioUrl": uploaded_url})
        self.assertEqual(fake.jobs[0]["status"], "completed")

        # 8B: Audio retry after retryable fail_job
        fake_fail = FakeSupabaseRpcClient()
        fake_fail.rpc(
            "worker_enqueue_job",
            {"p_episode_id": EPISODE_ID, "p_job_type": "audio", "p_max_attempts": 3},
        ).execute()
        qf = WorkerQueueClient(fake_fail)
        j1 = qf.claim_next_job("worker-1")
        self.assertIsNotNone(j1)
        qf.fail_job(j1.id, "worker-1", "transient tts error", retryable=True)
        j2 = qf.claim_next_job("worker-2")
        self.assertIsNotNone(j2)
        self.assertEqual(j2.attempts, 2)

        # 8C: Render retry after stale recovery
        fake_r = FakeSupabaseRpcClient()
        fake_r.episodes[EPISODE_ID]["status"] = "producing_audio"
        fake_r.episodes[EPISODE_ID]["audio_url"] = uploaded_url
        fake_r.rpc(
            "worker_enqueue_job",
            {"p_episode_id": EPISODE_ID, "p_job_type": "render", "p_max_attempts": 3},
        ).execute()
        qr = WorkerQueueClient(fake_r)
        r1 = qr.claim_next_job("worker-render-1")
        self.assertIsNotNone(r1)
        self.assertEqual(fake_r.episodes[EPISODE_ID]["status"], "rendering")
        self.assertEqual(fake_r.agent_states["ekko"]["state"], "on_fire")

        fake_r.now += timedelta(seconds=360)
        rec_r = qr.recover_stale_jobs(300)
        self.assertEqual(rec_r["requeued_count"], 1)
        self.assertEqual(fake_r.agent_states["ekko"]["state"], "idle")

        r2 = qr.claim_next_job("worker-render-2")
        self.assertIsNotNone(r2)
        self.assertEqual(r2.attempts, 2)
        self.assertEqual(fake_r.agent_states["ekko"]["state"], "on_fire")

    def test_09_heartbeat_transient_resilience_vs_lease_lost_and_takeover(self) -> None:
        logger = logging.getLogger("curiohouse.test.heartbeat")
        logger.setLevel(logging.CRITICAL)

        # 9A: Single transient network failure followed by success -> does NOT lose lease!
        fake = FakeSupabaseRpcClient()
        fake.rpc(
            "worker_enqueue_job",
            {"p_episode_id": EPISODE_ID, "p_job_type": "audio"},
        ).execute()
        q = WorkerQueueClient(fake)
        job = q.claim_next_job("worker-1")
        assert job is not None
        fake.transient_heartbeat_failures_remaining[job.id] = 1

        hb = HeartbeatRunner(
            queue=q,
            job_id=job.id,
            worker_id="worker-1",
            interval_sec=0.02,
            logger=logger,
            max_consecutive_failures=3,
        )
        hb.start()
        time.sleep(0.12)
        hb.stop()
        self.assertFalse(hb.lease_lost_event.is_set())
        self.assertEqual(hb.consecutive_failures, 0)
        self.assertGreaterEqual(hb.successful_heartbeats, 1)

        # 9B: Consecutive transient failures hitting threshold -> sets lease_lost_event
        fake.transient_heartbeat_failures_remaining[job.id] = 5
        hb2 = HeartbeatRunner(
            queue=q,
            job_id=job.id,
            worker_id="worker-1",
            interval_sec=0.02,
            logger=logger,
            max_consecutive_failures=2,
        )
        hb2.start()
        self.assertTrue(hb2.lease_lost_event.wait(timeout=0.5))
        hb2.stop()
        self.assertEqual(hb2.consecutive_failures, 2)

        # 9C: Lease taken over by worker-2 -> old worker-1 cannot complete or fail!
        fake.now += timedelta(seconds=360)
        q.recover_stale_jobs(300)
        reclaimed = q.claim_next_job("worker-2")
        self.assertIsNotNone(reclaimed)
        self.assertEqual(reclaimed.locked_by, "worker-2")

        with self.assertRaises(LeaseLostError):
            q.complete_job(job.id, "worker-1", {"stale": True})
        with self.assertRaises(LeaseLostError):
            q.fail_job(job.id, "worker-1", "stale error")
        self.assertEqual(fake.jobs[0]["locked_by"], "worker-2")
        self.assertEqual(fake.jobs[0]["status"], "running")

    def test_10_agent_state_overwrite_protection_and_deferred_claim(self) -> None:
        fake = FakeSupabaseRpcClient()
        # Enqueue 2 audio jobs for 2 different episodes
        fake.rpc(
            "worker_enqueue_job",
            {"p_episode_id": EPISODE_ID, "p_job_type": "audio"},
        ).execute()
        fake.rpc(
            "worker_enqueue_job",
            {"p_episode_id": EPISODE_2_ID, "p_job_type": "audio"},
        ).execute()
        q = WorkerQueueClient(fake)

        # Worker 1 claims EPISODE_ID -> marika becomes working on EPISODE_ID
        j1 = q.claim_next_job("worker-1")
        self.assertIsNotNone(j1)
        self.assertEqual(j1.episode_id, EPISODE_ID)
        self.assertEqual(fake.agent_states["marika"]["current_episode_id"], EPISODE_ID)

        # Worker 2 tries to claim while marika is working -> MUST NOT overwrite marika or fail job 2!
        j2_blocked = q.claim_next_job("worker-2")
        self.assertIsNone(j2_blocked)
        self.assertEqual(fake.agent_states["marika"]["current_episode_id"], EPISODE_ID)
        self.assertEqual(fake.jobs[1]["status"], "queued")  # still queued!

        # Once Worker 1 completes, marika becomes done -> Worker 2 can now claim EPISODE_2_ID
        q.complete_job(j1.id, "worker-1", {"ok": True})
        self.assertEqual(fake.agent_states["marika"]["state"], "done")
        j2 = q.claim_next_job("worker-2")
        self.assertIsNotNone(j2)
        self.assertEqual(j2.episode_id, EPISODE_2_ID)
        self.assertEqual(fake.agent_states["marika"]["current_episode_id"], EPISODE_2_ID)

        # Active Ekko (`on_fire`) must NOT be overwritten
        fake.episodes[EPISODE_ID]["status"] = "producing_audio"
        fake.episodes[EPISODE_ID]["audio_url"] = "curiohouse-media/a.mp3"
        fake.agent_states["ekko"] = {
            "state": "on_fire",
            "current_episode_id": EPISODE_2_ID,
        }
        fake.rpc(
            "worker_enqueue_job",
            {"p_episode_id": EPISODE_ID, "p_job_type": "render"},
        ).execute()
        self.assertIsNone(q.claim_next_job("worker-3", ("render",)))
        self.assertEqual(fake.agent_states["ekko"]["current_episode_id"], EPISODE_2_ID)

        # Active Nolan in Next.js (`working`) must NOT be overwritten by yt_dlp worker job
        fake.episodes[EPISODE_ID]["status"] = "draft"
        fake.agent_states["nolan"] = {
            "state": "working",
            "current_episode_id": EPISODE_2_ID,
        }
        fake.rpc(
            "worker_enqueue_job",
            {"p_episode_id": EPISODE_ID, "p_job_type": "yt_dlp"},
        ).execute()
        self.assertIsNone(q.claim_next_job("worker-4", ("yt_dlp",)))
        self.assertEqual(fake.agent_states["nolan"]["current_episode_id"], EPISODE_2_ID)

    def test_11_invalid_head_job_does_not_starve_next_valid_job(self) -> None:
        fake = FakeSupabaseRpcClient()
        # Enqueue 2 audio jobs, then invalidate EPISODE_ID (clear selected_script)
        fake.rpc(
            "worker_enqueue_job",
            {"p_episode_id": EPISODE_ID, "p_job_type": "audio"},
        ).execute()
        fake.rpc(
            "worker_enqueue_job",
            {"p_episode_id": EPISODE_2_ID, "p_job_type": "audio"},
        ).execute()
        fake.episodes[EPISODE_ID]["selected_script"] = "   "

        q = WorkerQueueClient(fake)
        # Single claim call marks invalid head job failed AND claims valid EPISODE_2_ID!
        claimed = q.claim_next_job("worker-1")
        self.assertIsNotNone(claimed)
        self.assertEqual(claimed.episode_id, EPISODE_2_ID)
        self.assertEqual(fake.jobs[0]["status"], "failed")
        self.assertEqual(fake.jobs[0]["last_error"], "CONFLICT_MISSING_SCRIPT")

    def test_12_worker_cancel_job_queued_running_and_not_cancellable(self) -> None:
        fake = FakeSupabaseRpcClient()
        q = WorkerQueueClient(fake)

        # Cancel queued job
        e1 = fake.rpc(
            "worker_enqueue_job",
            {"p_episode_id": EPISODE_ID, "p_job_type": "audio"},
        ).execute()
        c1 = q.cancel_job(e1.data["job_id"], "Cancelled before start")
        self.assertEqual(c1["status"], "cancelled")

        # Cancel already-cancelled job -> raises WorkerError (P0409 CONFLICT_JOB_NOT_CANCELLABLE)
        with self.assertRaises(WorkerError):
            q.cancel_job(e1.data["job_id"])

        # Cancel running job -> releases agent & restores episode status
        e2 = fake.rpc(
            "worker_enqueue_job",
            {"p_episode_id": EPISODE_ID, "p_job_type": "audio"},
        ).execute()
        claimed = q.claim_next_job("worker-1")
        assert claimed is not None
        self.assertEqual(fake.episodes[EPISODE_ID]["status"], "producing_audio")
        c2 = q.cancel_job(e2.data["job_id"], "Operator abort")
        self.assertEqual(c2["status"], "cancelled")
        self.assertEqual(fake.episodes[EPISODE_ID]["status"], "script_approved")
        self.assertEqual(fake.agent_states["marika"]["state"], "idle")


if __name__ == "__main__":
    unittest.main()
