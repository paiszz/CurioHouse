"""Unit tests for CurioHouse worker handler registration (`worker/main.py`).

Verifies:
- `build_worker_dispatcher()` registers `audio` (Marika) and `render` (Ekko) without overwriting each other.
- `yt_dlp` remains the default unimplemented stub raising `PermanentJobError`.
- `WorkerConfig` defaults enforce `render_concurrency == 1`.
"""

from __future__ import annotations

import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

import worker.main as worker_main
from worker.src.config import WorkerConfig
from worker.src.dispatcher import JobDispatcher, JobExecutionContext
from worker.src.errors import LeaseLostError, PermanentJobError
from worker.src.supabase_queue import ClaimedJob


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


if __name__ == "__main__":
    unittest.main()
