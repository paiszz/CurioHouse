"""Unit tests for CurioHouse worker handler registration (`worker/main.py`).

Verifies:
- `build_worker_dispatcher()` registers `audio` (Marika) and `render` (Ekko) without overwriting each other.
- `yt_dlp` remains the default unimplemented stub raising `PermanentJobError`.
- `WorkerConfig` defaults enforce `render_concurrency == 1`.
"""

from __future__ import annotations

import logging
import shutil
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

import worker.main as worker_main
from worker.src.antigravity.process_runner import (
    _is_within_directory,
    create_isolated_run_dir,
    get_repository_root,
)
from worker.src.config import WorkerConfig
from worker.src.dispatcher import JobDispatcher, JobExecutionContext
from worker.src.errors import LeaseLostError, PermanentJobError
from worker.src.supabase_queue import ClaimedJob
from worker.src.worker_api_client import WorkerApiClient


def _make_config(tmp_dir: Path) -> WorkerConfig:
    return WorkerConfig(
        supabase_url="https://example.supabase.co",
        supabase_secret_key="test-secret-key",
        worker_id="worker-reg-test",
        temp_root=tmp_dir,
    )


def _make_context(job_type: str, work_dir: Path, *, lease_lost: bool = False) -> JobExecutionContext:
    lease_evt = threading.Event()
    if lease_lost:
        lease_evt.set()
    return JobExecutionContext(
        job=ClaimedJob(
            id="11111111-1111-4111-8111-111111111111",
            episode_id="22222222-2222-4222-8222-222222222222",
            channel_slug="distriklol",
            job_type=job_type,
            payload_json={},
            status="running",
            locked_by="worker-reg-test",
            locked_at="2026-11-30T00:00:00Z",
            heartbeat_at="2026-11-30T00:00:00Z",
            attempts=1,
            max_attempts=3,
        ),
        work_dir=work_dir,
        lease_lost_event=lease_evt,
        shutdown_event=threading.Event(),
        log=lambda _msg: None,
        cancel_event=threading.Event(),
    )


class WorkerRegistrationTests(unittest.TestCase):
    def test_build_worker_dispatcher_wires_marika_ekko_and_ytdlp_stub(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            cfg = _make_config(tmp_path)
            fake_supabase = object()

            dispatcher = worker_main.build_worker_dispatcher(fake_supabase, cfg)
            self.assertIsInstance(dispatcher, JobDispatcher)

            # All 3 expected job types are registered with distinct handlers
            audio_handler = dispatcher._handlers.get("audio")
            render_handler = dispatcher._handlers.get("render")
            yt_dlp_handler = dispatcher._handlers.get("yt_dlp")
            self.assertIsNotNone(audio_handler)
            self.assertIsNotNone(render_handler)
            self.assertIsNotNone(yt_dlp_handler)
            self.assertIsNot(audio_handler, render_handler)
            self.assertIsNot(audio_handler, yt_dlp_handler)
            self.assertIsNot(render_handler, yt_dlp_handler)

            # Behavioral proof without live Supabase:
            # With lease_lost=True, real Marika & Ekko handlers immediately raise LeaseLostError
            # with their respective pipeline messages (never the unimplemented stub PermanentJobError).
            with self.assertRaises(LeaseLostError) as audio_exc:
                dispatcher.dispatch(_make_context("audio", tmp_path, lease_lost=True))
            self.assertIn("Marika", str(audio_exc.exception))

            with self.assertRaises(LeaseLostError) as render_exc:
                dispatcher.dispatch(_make_context("render", tmp_path, lease_lost=True))
            self.assertIn("Ekko", str(render_exc.exception))

            # `yt_dlp` remains the default unimplemented stub raising PermanentJobError
            with self.assertRaises(PermanentJobError) as ytdlp_exc:
                dispatcher.dispatch(_make_context("yt_dlp", tmp_path))
            self.assertIn("yt_dlp", str(ytdlp_exc.exception))
            self.assertIn("not implemented", str(ytdlp_exc.exception).lower())

    def test_build_worker_dispatcher_calls_both_factories_with_same_dependencies(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cfg = _make_config(Path(tmp))
            fake_supabase = object()
            audio_sentinel = mock.MagicMock(return_value={"stage": "audio"})
            render_sentinel = mock.MagicMock(return_value={"stage": "render"})

            with (
                mock.patch.object(
                    worker_main,
                    "create_marika_audio_handler",
                    return_value=audio_sentinel,
                ) as mock_marika,
                mock.patch.object(
                    worker_main,
                    "create_ekko_render_handler",
                    return_value=render_sentinel,
                ) as mock_ekko,
            ):
                dispatcher = worker_main.build_worker_dispatcher(fake_supabase, cfg)

            mock_marika.assert_called_once_with(fake_supabase, cfg)
            mock_ekko.assert_called_once_with(fake_supabase, cfg)
            self.assertIs(dispatcher._handlers["audio"], audio_sentinel)
            self.assertIs(dispatcher._handlers["render"], render_sentinel)

    def test_default_render_concurrency_is_one(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            cfg_direct = _make_config(tmp_path)
            self.assertEqual(cfg_direct.render_concurrency, 1)

            cfg_env = WorkerConfig.from_env(
                env={
                    "SUPABASE_URL": "https://example.supabase.co",
                    "SUPABASE_SECRET_KEY": "test-secret-key",
                },
                worker_root=tmp_path,
            )
            self.assertEqual(cfg_env.render_concurrency, 1)

    def test_build_worker_dispatcher_uses_os_temp_dir_for_ai_text_even_when_temp_root_inside_repo(
        self,
    ) -> None:
        repo_root = get_repository_root()
        in_repo_temp_root = (repo_root / "worker" / "tmp").resolve()
        self.assertTrue(_is_within_directory(in_repo_temp_root, repo_root))

        cfg = _make_config(in_repo_temp_root)
        fake_supabase = object()

        with mock.patch.object(
            worker_main, "AiTextHandler", wraps=worker_main.AiTextHandler
        ) as spy_handler:
            dispatcher = worker_main.build_worker_dispatcher(fake_supabase, cfg)

        spy_handler.assert_called_once_with(bridge=None, temp_base_dir=None)
        ai_text_bound = dispatcher._handlers.get("ai_text")
        self.assertIsNotNone(ai_text_bound)
        handler_instance = getattr(ai_text_bound, "__self__", None)
        self.assertIsNotNone(handler_instance)
        self.assertIsNone(handler_instance._temp_base_dir)

        run_dir = create_isolated_run_dir(temp_base_dir=handler_instance._temp_base_dir)
        try:
            self.assertTrue(run_dir.is_dir())
            self.assertFalse(_is_within_directory(run_dir, repo_root))
            self.assertFalse(_is_within_directory(run_dir, (Path.home() / ".gemini").resolve()))
        finally:
            shutil.rmtree(run_dir, ignore_errors=False)
        self.assertFalse(run_dir.exists())


class WorkerMainApiClientWiringTests(unittest.TestCase):
    def _make_cfg(
        self,
        tmp_dir: Path,
        *,
        web_studio_url: str | None = None,
        worker_api_token: str | None = None,
        job_types: tuple[str, ...] = ("audio", "render", "yt_dlp", "ai_text"),
    ) -> WorkerConfig:
        return WorkerConfig(
            supabase_url="https://example.supabase.co",
            supabase_secret_key="sb-secret-should-never-appear-in-logs",
            worker_id="worker-wiring-test",
            job_types=job_types,
            temp_root=tmp_dir,
            web_studio_url=web_studio_url,
            worker_api_token=worker_api_token,
        )

    def test_main_wires_exact_worker_api_client_instance_and_closes_after_run(self) -> None:
        secret_token = "wk-super-secret-token-value-1234567890abcdef"
        call_order: list[str] = []
        captured_kwargs: dict[str, object] = {}

        with tempfile.TemporaryDirectory() as tmp:
            cfg = self._make_cfg(
                Path(tmp),
                web_studio_url="https://curiohouse.ridwanfaiz.web.id/",
                worker_api_token=secret_token,
            )

            class _FakePoller:
                def __init__(self, **kwargs: object) -> None:
                    captured_kwargs.update(kwargs)

                def install_signal_handlers(self) -> None:
                    call_order.append("install_signal_handlers")

                def run_forever(self) -> None:
                    call_order.append("run_forever")
                    client = captured_kwargs.get("ai_text_api_client")
                    assert isinstance(client, WorkerApiClient)
                    # Client must still be open while poller runs
                    assert client._client.is_closed is False

            with (
                mock.patch.object(worker_main.WorkerConfig, "from_env", return_value=cfg),
                mock.patch.object(worker_main, "create_supabase_worker_client", return_value=object()),
                mock.patch.object(worker_main, "WorkerQueueClient", return_value=object()),
                mock.patch.object(worker_main, "build_worker_dispatcher", return_value=object()),
                mock.patch.object(worker_main, "WorkerPoller", side_effect=lambda **kw: _FakePoller(**kw)),
            ):
                rc = worker_main.main()

            self.assertEqual(rc, 0)
            self.assertEqual(call_order, ["install_signal_handlers", "run_forever"])

            client = captured_kwargs.get("ai_text_api_client")
            self.assertIsInstance(client, WorkerApiClient)
            assert isinstance(client, WorkerApiClient)
            self.assertEqual(client.base_url, "https://curiohouse.ridwanfaiz.web.id")
            self.assertEqual(client._api_token, secret_token)
            self.assertNotIn(secret_token, repr(client))
            # Resource closed cleanly after run_forever()
            self.assertTrue(client._client.is_closed)

    def test_main_missing_web_studio_url_does_not_create_partial_client_or_leak_token(self) -> None:
        secret_token = "wk-orphan-secret-token-9876543210abcdef"
        captured_kwargs: dict[str, object] = {}

        with tempfile.TemporaryDirectory() as tmp:
            cfg = self._make_cfg(
                Path(tmp),
                web_studio_url=None,
                worker_api_token=secret_token,
            )

            class _FakePoller:
                def __init__(self, **kwargs: object) -> None:
                    captured_kwargs.update(kwargs)

                def install_signal_handlers(self) -> None:
                    pass

                def run_forever(self) -> None:
                    pass

            with (
                mock.patch.object(worker_main.WorkerConfig, "from_env", return_value=cfg),
                mock.patch.object(worker_main, "create_supabase_worker_client", return_value=object()),
                mock.patch.object(worker_main, "WorkerQueueClient", return_value=object()),
                mock.patch.object(worker_main, "build_worker_dispatcher", return_value=object()),
                mock.patch.object(worker_main, "WorkerPoller", side_effect=lambda **kw: _FakePoller(**kw)),
                self.assertLogs("curiohouse.worker", level=logging.WARNING) as log_cm,
            ):
                rc = worker_main.main()

            self.assertEqual(rc, 0)
            self.assertIsNone(captured_kwargs.get("ai_text_api_client"))
            joined_logs = "\n".join(log_cm.output)
            self.assertNotIn(secret_token, joined_logs)
            self.assertNotIn(cfg.supabase_secret_key, joined_logs)

    def test_main_missing_worker_api_token_does_not_create_partial_client(self) -> None:
        captured_kwargs: dict[str, object] = {}

        with tempfile.TemporaryDirectory() as tmp:
            cfg = self._make_cfg(
                Path(tmp),
                web_studio_url="https://curiohouse.ridwanfaiz.web.id",
                worker_api_token=None,
            )

            class _FakePoller:
                def __init__(self, **kwargs: object) -> None:
                    captured_kwargs.update(kwargs)

                def install_signal_handlers(self) -> None:
                    pass

                def run_forever(self) -> None:
                    pass

            with (
                mock.patch.object(worker_main.WorkerConfig, "from_env", return_value=cfg),
                mock.patch.object(worker_main, "create_supabase_worker_client", return_value=object()),
                mock.patch.object(worker_main, "WorkerQueueClient", return_value=object()),
                mock.patch.object(worker_main, "build_worker_dispatcher", return_value=object()),
                mock.patch.object(worker_main, "WorkerPoller", side_effect=lambda **kw: _FakePoller(**kw)),
                self.assertLogs("curiohouse.worker", level=logging.WARNING) as log_cm,
            ):
                rc = worker_main.main()

            self.assertEqual(rc, 0)
            self.assertIsNone(captured_kwargs.get("ai_text_api_client"))
            self.assertTrue(any("fail-closed" in line for line in log_cm.output))

    def test_build_worker_api_client_rejects_multiline_token_fail_closed_without_leak(self) -> None:
        bad_token = "wk-secret-line1\nwk-secret-line2"
        with tempfile.TemporaryDirectory() as tmp:
            cfg = self._make_cfg(
                Path(tmp),
                web_studio_url="https://curiohouse.ridwanfaiz.web.id",
                worker_api_token=bad_token,
            )
            test_logger = logging.getLogger("curiohouse.worker.test_bad_token")
            with self.assertLogs(test_logger, level=logging.WARNING) as log_cm:
                client = worker_main.build_worker_api_client(cfg, logger=test_logger)

            self.assertIsNone(client)
            joined_logs = "\n".join(log_cm.output)
            self.assertNotIn("wk-secret-line1", joined_logs)
            self.assertNotIn("wk-secret-line2", joined_logs)

    def test_main_closes_worker_api_client_even_when_run_forever_raises(self) -> None:
        captured_kwargs: dict[str, object] = {}

        with tempfile.TemporaryDirectory() as tmp:
            cfg = self._make_cfg(
                Path(tmp),
                web_studio_url="https://curiohouse.ridwanfaiz.web.id",
                worker_api_token="wk-test-close-on-error-token-1234567890",
            )

            class _ExplodingPoller:
                def __init__(self, **kwargs: object) -> None:
                    captured_kwargs.update(kwargs)

                def install_signal_handlers(self) -> None:
                    pass

                def run_forever(self) -> None:
                    raise RuntimeError("simulated poller failure")

            with (
                mock.patch.object(worker_main.WorkerConfig, "from_env", return_value=cfg),
                mock.patch.object(worker_main, "create_supabase_worker_client", return_value=object()),
                mock.patch.object(worker_main, "WorkerQueueClient", return_value=object()),
                mock.patch.object(worker_main, "build_worker_dispatcher", return_value=object()),
                mock.patch.object(worker_main, "WorkerPoller", side_effect=lambda **kw: _ExplodingPoller(**kw)),
            ):
                with self.assertRaises(RuntimeError):
                    worker_main.main()

            client = captured_kwargs.get("ai_text_api_client")
            self.assertIsInstance(client, WorkerApiClient)
            assert isinstance(client, WorkerApiClient)
            self.assertTrue(client._client.is_closed)


if __name__ == "__main__":
    unittest.main()
