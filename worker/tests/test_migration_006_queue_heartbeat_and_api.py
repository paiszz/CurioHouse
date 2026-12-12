"""Tests for Milestone 3.5B.2 — Migration 006 Queue Client, Heavy Heartbeat & Worker API Client.

100% offline / local mock HTTP server: zero production Supabase calls, zero live AI calls.

Run from repository root:
    worker\\.venv\\Scripts\\python -m unittest worker/tests/test_migration_006_queue_heartbeat_and_api.py -v
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import logging
from pathlib import Path
import tempfile
import threading
import time
import unittest
from typing import Any

from worker.src.config import WorkerConfig
from worker.src.errors import (
    FinalizationConflictError,
    LeaseLostError,
    PermanentJobError,
    ResourceQuarantinedError,
    RpcCategoryMismatchError,
    TransientNetworkError,
    ValidationFailedError,
)
from worker.src.heartbeat import HeartbeatRunner
from worker.src.supabase_queue import (
    ClaimedJob,
    DEFAULT_HEAVY_LEASE_TTL_SEC,
    WorkerQueueClient,
)
from worker.src.worker_api_client import (
    PROVISIONAL_WORKER_API_PATHS,
    WorkerApiAuthError,
    WorkerApiClient,
    WorkerApiNotImplementedError,
)


# ---------------------------------------------------------------------------
# Recording Fake Supabase RPC Client
# ---------------------------------------------------------------------------


@dataclass
class _FakeResp:
    data: Any = None
    error: dict[str, str] | None = None


class _FakeExec:
    def __init__(self, fn):
        self._fn = fn

    def execute(self) -> _FakeResp:
        return self._fn()


class _RecordingRpcClient:
    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.next_response: _FakeResp = _FakeResp(data={})
        self.next_exception: Exception | None = None

    def rpc(self, fn_name: str, params: dict[str, Any]) -> _FakeExec:
        self.calls.append((fn_name, dict(params)))

        def _run() -> _FakeResp:
            if self.next_exception is not None:
                exc = self.next_exception
                self.next_exception = None
                raise exc
            return self.next_response

        return _FakeExec(_run)


# ---------------------------------------------------------------------------
# 1. Migration 006 Queue Client, ClaimedJob & Error Mapping Tests
# ---------------------------------------------------------------------------


class TestMigration006QueueClient(unittest.TestCase):
    def test_claim_light_job_parses_defaults_and_is_not_heavy(self) -> None:
        fake = _RecordingRpcClient()
        fake.next_response = _FakeResp(
            data={
                "id": "11111111-1111-4111-8111-111111111111",
                "episode_id": "22222222-2222-4222-8222-222222222222",
                "channel_slug": "distriklol",
                "job_type": "audio",
                "payload_json": {"voice": "default"},
                "status": "running",
                "locked_by": "worker-1",
                "locked_at": "2026-12-12T00:00:00Z",
                "heartbeat_at": "2026-12-12T00:00:00Z",
                "attempts": 1,
                "max_attempts": 3,
            }
        )
        queue = WorkerQueueClient(fake)
        job = queue.claim_light_job("worker-1")
        self.assertIsNotNone(job)
        assert job is not None
        self.assertFalse(job.is_heavy)
        self.assertIsNone(job.fencing_token)
        self.assertIsNone(job.config_snapshot_json)
        self.assertIsNone(job.lease_expires_at)
        self.assertEqual(job.fallback_count, 0)
        self.assertEqual(
            fake.calls[-1],
            ("worker_claim_light_job", {"p_worker_id": "worker-1", "p_job_types": ["audio", "yt_dlp"]}),
        )

    def test_claim_heavy_job_parses_fencing_snapshot_expiry_and_fallback(self) -> None:
        fake = _RecordingRpcClient()
        fake.next_response = _FakeResp(
            data={
                "id": "33333333-3333-4333-8333-333333333333",
                "episode_id": "22222222-2222-4222-8222-222222222222",
                "channel_slug": "lunavault",
                "job_type": "ai_text",
                "payload_json": {"agent_id": "nolan"},
                "config_snapshot_json": {"provider": "antigravity_cli", "model": "DEFAULT"},
                "status": "running",
                "locked_by": "worker-1",
                "locked_at": "2026-12-12T00:00:00Z",
                "heartbeat_at": "2026-12-12T00:00:00Z",
                "fencing_token": 42,
                "lease_expires_at": "2026-12-12T00:01:30Z",
                "attempts": 1,
                "max_attempts": 3,
                "fallback_count": 1,
            }
        )
        queue = WorkerQueueClient(fake)
        job = queue.claim_heavy_job("worker-1", ("ai_text", "render"), lease_ttl_seconds=90)
        assert job is not None
        self.assertTrue(job.is_heavy)
        self.assertEqual(job.fencing_token, 42)
        self.assertEqual(job.config_snapshot_json, {"provider": "antigravity_cli", "model": "DEFAULT"})
        self.assertEqual(job.lease_expires_at, "2026-12-12T00:01:30Z")
        self.assertEqual(job.fallback_count, 1)
        self.assertEqual(
            fake.calls[-1],
            (
                "worker_claim_heavy_job",
                {
                    "p_worker_id": "worker-1",
                    "p_job_types": ["ai_text", "render"],
                    "p_lease_ttl_seconds": 90,
                },
            ),
        )

    def test_exact_migration_006_heavy_and_governance_rpc_signatures(self) -> None:
        fake = _RecordingRpcClient()
        queue = WorkerQueueClient(fake)

        queue.heartbeat_heavy_job("job-1", "worker-1", fencing_token=9, lease_ttl_seconds=90, log_line="hb")
        self.assertEqual(
            fake.calls[-1],
            (
                "worker_heartbeat_heavy_job",
                {
                    "p_job_id": "job-1",
                    "p_worker_id": "worker-1",
                    "p_fencing_token": 9,
                    "p_lease_ttl_seconds": 90,
                    "p_log_line": "hb",
                },
            ),
        )

        queue.complete_render_job_fenced(
            job_id="job-1",
            worker_id="worker-1",
            fencing_token=9,
            video_url="storage://curiohouse-media/distriklol/ep/video/final_video.mp4",
            process_confirmed_stopped=True,
            result_json={"durationSec": 30},
            log_line="done",
        )
        self.assertEqual(
            fake.calls[-1],
            (
                "worker_complete_render_job",
                {
                    "p_job_id": "job-1",
                    "p_worker_id": "worker-1",
                    "p_fencing_token": 9,
                    "p_video_url": "storage://curiohouse-media/distriklol/ep/video/final_video.mp4",
                    "p_process_confirmed_stopped": True,
                    "p_result_json": {"durationSec": 30},
                    "p_log_line": "done",
                },
            ),
        )

        queue.complete_ai_text_job(
            job_id="job-2",
            worker_id="worker-1",
            fencing_token=10,
            result_json={"ideas": []},
            process_confirmed_stopped=True,
            provider_used="antigravity_cli",
            log_line="ok",
        )
        self.assertEqual(
            fake.calls[-1],
            (
                "worker_complete_ai_text_job",
                {
                    "p_job_id": "job-2",
                    "p_worker_id": "worker-1",
                    "p_fencing_token": 10,
                    "p_result_json": {"ideas": []},
                    "p_process_confirmed_stopped": True,
                    "p_provider_used": "antigravity_cli",
                    "p_log_line": "ok",
                },
            ),
        )

        # Policy: validation_failed MUST force p_retryable=False even if caller passes retryable=True
        queue.fail_heavy_job(
            job_id="job-2",
            worker_id="worker-1",
            fencing_token=10,
            error="schema invalid",
            error_code="validation_failed",
            retryable=True,
            process_confirmed_stopped=True,
            log_line="val_err",
        )
        self.assertEqual(
            fake.calls[-1],
            (
                "worker_fail_heavy_job",
                {
                    "p_job_id": "job-2",
                    "p_worker_id": "worker-1",
                    "p_fencing_token": 10,
                    "p_error": "schema invalid",
                    "p_error_code": "validation_failed",
                    "p_retryable": False,
                    "p_process_confirmed_stopped": True,
                    "p_log_line": "val_err",
                },
            ),
        )

        queue.report_quarantine("worker-1", "44444444-4444-4444-8444-444444444444", "WAIT_ABANDONED", fencing_token=10)
        self.assertEqual(
            fake.calls[-1],
            (
                "worker_report_quarantine",
                {
                    "p_worker_id": "worker-1",
                    "p_quarantine_id": "44444444-4444-4444-8444-444444444444",
                    "p_reason": "WAIT_ABANDONED",
                    "p_fencing_token": 10,
                },
            ),
        )

        queue.get_job_finalization_status("job-2", "worker-1", fencing_token=10)
        self.assertEqual(
            fake.calls[-1],
            (
                "worker_get_job_finalization_status",
                {
                    "p_job_id": "job-2",
                    "p_worker_id": "worker-1",
                    "p_fencing_token": 10,
                },
            ),
        )

        queue.recover_stale_jobs()
        self.assertEqual(
            fake.calls[-1],
            ("worker_recover_stale_jobs", {"p_lease_timeout_seconds": DEFAULT_HEAVY_LEASE_TTL_SEC}),
        )

    def test_sqlstate_and_reason_error_mapping(self) -> None:
        cases = [
            ("P0409", "CONFLICT_STALE_FENCING_TOKEN", LeaseLostError),
            ("P0409", "CONFLICT_LEASE_LOST", LeaseLostError),
            ("P0409", "CONFLICT_RESOURCE_QUARANTINED", ResourceQuarantinedError),
            ("P0409", "CONFLICT_ALREADY_CLEARED_QUARANTINE_ID", ResourceQuarantinedError),
            ("P0409", "CONFLICT_USE_HEAVY_CLAIM_RPC", RpcCategoryMismatchError),
            ("P0409", "CONFLICT_USE_HEAVY_HEARTBEAT_RPC", RpcCategoryMismatchError),
            ("P0409", "CONFLICT_USE_HEAVY_COMPLETE_RPC", RpcCategoryMismatchError),
            ("P0409", "CONFLICT_USE_HEAVY_FAIL_RPC", RpcCategoryMismatchError),
            ("P0409", "CONFLICT_ALREADY_FINALIZED", FinalizationConflictError),
            ("22023", "INVALID_HEARTBEAT_ARGS", PermanentJobError),
            ("P0002", "EPISODE_NOT_FOUND", PermanentJobError),
            ("P0001", "AI_TEXT_AGENT_STATE_NOT_FOUND", PermanentJobError),
        ]
        for sqlstate, reason, expected_exc in cases:
            with self.subTest(sqlstate=sqlstate, reason=reason):
                fake = _RecordingRpcClient()
                fake.next_response = _FakeResp(error={"code": sqlstate, "message": reason})
                queue = WorkerQueueClient(fake)
                with self.assertRaises(expected_exc):
                    queue.heartbeat_heavy_job("job-1", "worker-1", fencing_token=1)

    def test_network_timeout_maps_to_transient_network_error(self) -> None:
        fake = _RecordingRpcClient()
        fake.next_exception = TimeoutError("socket timed out")
        queue = WorkerQueueClient(fake)
        with self.assertRaises(TransientNetworkError):
            queue.heartbeat_heavy_job("job-1", "worker-1", fencing_token=1)

    def test_validation_failed_error_is_permanent_zero_retry(self) -> None:
        err = ValidationFailedError("Schema mismatch")
        self.assertIsInstance(err, PermanentJobError)


# ---------------------------------------------------------------------------
# 2. Light vs Heavy HeartbeatRunner Tests
# ---------------------------------------------------------------------------


class TestHeartbeatRunnerLightAndHeavy(unittest.TestCase):
    def setUp(self) -> None:
        self.logger = logging.getLogger("curiohouse.test.heartbeat")
        self.logger.setLevel(logging.CRITICAL)

    def test_heavy_heartbeat_requires_positive_fencing_token(self) -> None:
        queue = WorkerQueueClient(_RecordingRpcClient())
        with self.assertRaises(ValueError):
            HeartbeatRunner(
                queue, "job-1", "worker-1", 0.05, self.logger, job_type="ai_text", fencing_token=None
            )
        with self.assertRaises(ValueError):
            HeartbeatRunner(
                queue, "job-1", "worker-1", 0.05, self.logger, job_type="render", fencing_token=0
            )

    def test_heavy_heartbeat_calls_heavy_rpc_with_90s_ttl_and_updates_confirmed_expiry(self) -> None:
        fake = _RecordingRpcClient()
        t0 = datetime(2026, 12, 12, 0, 0, 0, tzinfo=timezone.utc)
        t_exp = t0 + timedelta(seconds=90)
        fake.next_response = _FakeResp(
            data={
                "job_id": "job-h1",
                "status": "running",
                "fencing_token": 7,
                "lease_expires_at": t_exp.isoformat().replace("+00:00", "Z"),
            }
        )
        queue = WorkerQueueClient(fake)
        runner = HeartbeatRunner(
            queue,
            "job-h1",
            "worker-1",
            interval_sec=0.02,
            logger=self.logger,
            job_type="ai_text",
            fencing_token=7,
            lease_ttl_seconds=90,
            utc_now_fn=lambda: t0,
        )
        runner.start()
        try:
            deadline = time.monotonic() + 2.0
            while runner.successful_heartbeats < 1 and time.monotonic() < deadline:
                time.sleep(0.01)
        finally:
            runner.stop()

        self.assertGreaterEqual(runner.successful_heartbeats, 1)
        self.assertFalse(runner.lease_lost_event.is_set())
        self.assertTrue(runner.is_lease_confirmed_valid())
        self.assertEqual(runner.last_confirmed_lease_expires_at, t_exp)
        fn_name, params = fake.calls[0]
        self.assertEqual(fn_name, "worker_heartbeat_heavy_job")
        self.assertEqual(params["p_fencing_token"], 7)
        self.assertEqual(params["p_lease_ttl_seconds"], 90)

    def test_stale_fencing_token_immediately_stops_heavy_heartbeat(self) -> None:
        fake = _RecordingRpcClient()
        fake.next_response = _FakeResp(
            error={"code": "P0409", "message": "CONFLICT_STALE_FENCING_TOKEN"}
        )
        queue = WorkerQueueClient(fake)
        runner = HeartbeatRunner(
            queue,
            "job-h2",
            "worker-1",
            interval_sec=0.02,
            logger=self.logger,
            max_consecutive_failures=5,
            job_type="render",
            fencing_token=3,
        )
        runner.start()
        self.assertTrue(runner.lease_lost_event.wait(timeout=2.0))
        runner.stop()
        self.assertIsInstance(runner.heartbeat_error, LeaseLostError)
        self.assertEqual(len(fake.calls), 1)

    def test_timeout_does_not_extend_lease_and_fails_closed_when_confirmed_expiry_elapses(self) -> None:
        fake = _RecordingRpcClient()
        fake.next_exception = TimeoutError("network timeout")
        t0 = datetime(2026, 12, 12, 0, 0, 0, tzinfo=timezone.utc)
        now_holder = [t0]
        initial_exp = (t0 + timedelta(seconds=10)).isoformat().replace("+00:00", "Z")

        # Advance virtual clock past confirmed expiry on first timeout
        orig_rpc = fake.rpc

        def _timeout_and_advance(fn_name: str, params: dict[str, Any]) -> _FakeExec:
            fake.next_exception = TimeoutError("network timeout")
            now_holder[0] = t0 + timedelta(seconds=15)
            return orig_rpc(fn_name, params)

        fake.rpc = _timeout_and_advance  # type: ignore[method-assign]
        queue = WorkerQueueClient(fake)
        runner = HeartbeatRunner(
            queue,
            "job-h3",
            "worker-1",
            interval_sec=0.02,
            logger=self.logger,
            max_consecutive_failures=5,
            job_type="ai_text",
            fencing_token=5,
            initial_lease_expires_at=initial_exp,
            utc_now_fn=lambda: now_holder[0],
        )
        runner.start()
        self.assertTrue(runner.lease_lost_event.wait(timeout=2.0))
        runner.stop()
        self.assertFalse(runner.is_lease_confirmed_valid())
        self.assertIsInstance(runner.heartbeat_error, LeaseLostError)
        # Stopped on 1st failure because confirmed expiry elapsed (did NOT wait for 5 failures!)
        self.assertEqual(len(fake.calls), 1)


# ---------------------------------------------------------------------------
# 3. WorkerApiClient + Live Local Mock HTTP Server Tests
# ---------------------------------------------------------------------------


class TestWorkerApiClientWithMockHttpServer(unittest.TestCase):
    def _start_mock_server(self, route_handler: Any) -> tuple[ThreadingHTTPServer, str]:
        class _Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                pass

            def _handle(self, method: str) -> None:
                length = int(self.headers.get("Content-Length", "0"))
                raw_body = self.rfile.read(length) if length > 0 else b""
                body = json.loads(raw_body.decode("utf-8")) if raw_body else None
                status, resp_payload = route_handler(method, self.path, dict(self.headers), body)
                encoded = json.dumps(resp_payload).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(encoded)))
                self.end_headers()
                self.wfile.write(encoded)

            def do_POST(self) -> None:
                self._handle("POST")

            def do_GET(self) -> None:
                self._handle("GET")

        server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        host, port = server.server_address
        return server, f"http://{host}:{port}"

    def test_bearer_auth_and_secret_redaction(self) -> None:
        secret_token = "wrk_super_secret_token_99887766"
        seen_headers: list[dict[str, str]] = []

        def _handler(_method: str, _path: str, headers: dict[str, str], _body: Any) -> tuple[int, dict[str, Any]]:
            seen_headers.append(headers)
            if headers.get("Authorization") != f"Bearer {secret_token}":
                # Intentionally echo token to verify client-side redaction
                return 401, {"error": f"Invalid token {secret_token}"}
            return 200, {"ok": True, "status": "online"}

        server, base_url = self._start_mock_server(_handler)
        try:
            with WorkerApiClient(base_url, secret_token) as client:
                self.assertNotIn(secret_token, repr(client))
                res = client.report_presence(worker_id="worker-1")
                self.assertEqual(res["status"], "online")
                self.assertEqual(seen_headers[0].get("Authorization"), f"Bearer {secret_token}")

            # Bad token -> 401 WorkerApiAuthError, 0 retries, token redacted
            bad_token = "wrk_wrong_secret_11223344"
            with WorkerApiClient(base_url, bad_token) as bad_client:
                with self.assertRaises(WorkerApiAuthError) as ctx:
                    bad_client.report_presence(worker_id="worker-1")
                self.assertNotIn(secret_token, str(ctx.exception))
                self.assertNotIn(bad_token, str(ctx.exception))
        finally:
            server.shutdown()
            server.server_close()

    def test_non_idempotent_claim_has_zero_retries_on_503_and_timeout(self) -> None:
        secret_token = "wrk_token_claim_test_0001"
        request_count = [0]

        def _handler(_method: str, _path: str, _headers: dict[str, str], _body: Any) -> tuple[int, dict[str, Any]]:
            request_count[0] += 1
            return 503, {"error": "temporarily unavailable"}

        server, base_url = self._start_mock_server(_handler)
        try:
            with WorkerApiClient(base_url, secret_token, max_idempotent_retries=2, retry_backoff_sec=0.0) as client:
                with self.assertRaises(TransientNetworkError):
                    client.claim_ai_text_job(worker_id="worker-1")
                self.assertEqual(request_count[0], 1)
        finally:
            server.shutdown()
            server.server_close()

    def test_idempotent_complete_retries_with_exact_same_fencing_token(self) -> None:
        secret_token = "wrk_token_complete_test_0002"
        received_bodies: list[dict[str, Any]] = []

        def _handler(_method: str, _path: str, _headers: dict[str, str], body: Any) -> tuple[int, dict[str, Any]]:
            received_bodies.append(dict(body or {}))
            if len(received_bodies) < 3:
                return 503, {"error": "gateway blip"}
            return 200, {"status": "completed", "idempotent_replay": True}

        server, base_url = self._start_mock_server(_handler)
        try:
            with WorkerApiClient(base_url, secret_token, max_idempotent_retries=2, retry_backoff_sec=0.0) as client:
                res = client.complete_ai_text_job(
                    job_id="job-99",
                    worker_id="worker-1",
                    fencing_token=17,
                    result_json={"ideas": ["a"]},
                    process_confirmed_stopped=True,
                )
                self.assertEqual(res["status"], "completed")
                self.assertEqual(len(received_bodies), 3)
                for body in received_bodies:
                    self.assertEqual(body["job_id"], "job-99")
                    self.assertEqual(body["fencing_token"], 17)
        finally:
            server.shutdown()
            server.server_close()

    def test_http_409_conflict_mappings_and_provisional_paths(self) -> None:
        secret_token = "wrk_token_conflict_test_0003"
        next_code = ["CONFLICT_STALE_FENCING_TOKEN"]

        def _handler(_method: str, _path: str, _headers: dict[str, str], _body: Any) -> tuple[int, dict[str, Any]]:
            return 409, {"code": next_code[0], "error": f"failed: {next_code[0]}"}

        server, base_url = self._start_mock_server(_handler)
        try:
            with WorkerApiClient(base_url, secret_token, retry_backoff_sec=0.0) as client:
                self.assertEqual(client.provisional_paths, PROVISIONAL_WORKER_API_PATHS)

                next_code[0] = "CONFLICT_STALE_FENCING_TOKEN"
                with self.assertRaises(LeaseLostError):
                    client.heartbeat_ai_text_job(job_id="j1", worker_id="w1", fencing_token=2)

                next_code[0] = "CONFLICT_RESOURCE_QUARANTINED"
                with self.assertRaises(ResourceQuarantinedError):
                    client.claim_ai_text_job(worker_id="w1")

                next_code[0] = "CONFLICT_ALREADY_FINALIZED"
                with self.assertRaises(FinalizationConflictError):
                    client.complete_ai_text_job(
                        job_id="j1",
                        worker_id="w1",
                        fencing_token=2,
                        result_json={},
                        process_confirmed_stopped=True,
                    )
        finally:
            server.shutdown()
            server.server_close()

    def test_http_501_not_implemented_has_zero_retries_on_complete_and_presence(self) -> None:
        secret_token = "wrk_token_501_test_0004"
        seen_paths: list[str] = []

        def _handler(_method: str, path: str, _headers: dict[str, str], _body: Any) -> tuple[int, dict[str, Any]]:
            seen_paths.append(path)
            return 501, {"ok": False, "code": "NOT_IMPLEMENTED", "error": "not implemented"}

        server, base_url = self._start_mock_server(_handler)
        try:
            with WorkerApiClient(
                base_url,
                secret_token,
                max_idempotent_retries=2,
                retry_backoff_sec=0.0,
            ) as client:
                with self.assertRaises(WorkerApiNotImplementedError) as ctx_comp:
                    client.complete_ai_text_job(
                        job_id="job-501",
                        worker_id="worker-1",
                        fencing_token=9,
                        result_json={"ideas": ["a"]},
                        process_confirmed_stopped=True,
                    )
                self.assertNotIsInstance(ctx_comp.exception, TransientNetworkError)
                self.assertIsInstance(ctx_comp.exception, PermanentJobError)
                # Strictly 1 HTTP request (0 automatic retries)
                self.assertEqual(seen_paths, ["/api/worker/ai-text/complete"])

                with self.assertRaises(WorkerApiNotImplementedError) as ctx_pres:
                    client.report_presence(worker_id="worker-1", status="online", quarantined=False)
                self.assertNotIsInstance(ctx_pres.exception, TransientNetworkError)
                self.assertEqual(
                    seen_paths,
                    ["/api/worker/ai-text/complete", "/api/worker/presence"],
                )
        finally:
            server.shutdown()
            server.server_close()

    def test_config_optional_web_studio_url_and_redacted_worker_api_token(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            base_env = {
                "SUPABASE_URL": "https://example.supabase.co",
                "SUPABASE_SECRET_KEY": "sb_secret_test_value",
                "WORKER_STATE_DIR": str(root / "state"),
                "WORKER_TEMP_ROOT": str(root / "tmp"),
            }
            cfg_without = WorkerConfig.from_env(env=base_env, worker_root=root)
            self.assertIsNone(cfg_without.web_studio_url)
            self.assertIsNone(cfg_without.worker_api_token)

            secret_tok = "wrk_config_secret_abcdef"
            cfg_with = WorkerConfig.from_env(
                env={
                    **base_env,
                    "WEB_STUDIO_URL": "https://curiohouse.ridwanfaiz.web.id/",
                    "WORKER_API_TOKEN": secret_tok,
                },
                worker_root=root,
            )
            self.assertEqual(cfg_with.web_studio_url, "https://curiohouse.ridwanfaiz.web.id")
            self.assertEqual(cfg_with.worker_api_token, secret_tok)
            self.assertNotIn(secret_tok, repr(cfg_with))

            with self.assertRaises(ValueError):
                WorkerConfig.from_env(
                    env={**base_env, "WEB_STUDIO_URL": "ftp://invalid.example"},
                    worker_root=root,
                )


if __name__ == "__main__":
    unittest.main()
