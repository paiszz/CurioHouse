"""Offline unit tests for Submilestone 2.3.2 Step 3 — WorkerConfig Remotion settings & Remotion CLI Runner.

100% offline: mocks subprocess.Popen, process-tree termination, and FFprobe.
Zero Supabase calls, zero Chromium launches, zero network calls.

Run from repository root:
    worker\\.venv\\Scripts\\python -m unittest discover -s worker/tests -v
"""

from __future__ import annotations

import io
import json
import os
import signal
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path
from typing import Any
from unittest import mock

from worker.src.config import WorkerConfig
from worker.src.ekko import remotion_runner as rr_mod
from worker.src.ekko.remotion_runner import (
    DEFAULT_COMPOSITION_ID,
    _default_terminate_process_tree,
    render_remotion_video,
)
from worker.src.errors import (
    JobTimeoutError,
    LeaseLostError,
    PermanentJobError,
    RetryableJobError,
)


class _FakeProcess:
    """Deterministic in-memory mock for `subprocess.Popen`."""

    def __init__(
        self,
        *,
        returncode: int | None = 0,
        polls_before_exit: int = 0,
        on_finish: Any = None,
        pid: int = 42424,
    ) -> None:
        self.pid = pid
        self._target_rc = returncode
        self._polls_left = polls_before_exit
        self._on_finish = on_finish
        self._exited_rc: int | None = None
        self.terminated = False
        self.killed = False
        self.wait_called = False
        self.stdout = io.StringIO("")
        self.stderr = io.StringIO("")

    def poll(self) -> int | None:
        if self._exited_rc is not None:
            return self._exited_rc
        if self._target_rc is None:
            # Never exits on its own (used for timeout / cancellation / lease-loss tests)
            return None
        if self._polls_left > 0:
            self._polls_left -= 1
            return None
        self._exited_rc = self._target_rc
        if self._on_finish is not None:
            self._on_finish()
        return self._exited_rc

    def terminate(self) -> None:
        self.terminated = True
        self._exited_rc = -15

    def kill(self) -> None:
        self.killed = True
        self._exited_rc = -9

    def wait(self, timeout: float | None = None) -> int:
        self.wait_called = True
        return self._exited_rc if self._exited_rc is not None else 0


def _fake_ffprobe_valid_video(cmd: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
    assert kwargs.get("shell") is False
    payload = json.dumps(
        {
            "streams": [
                {
                    "codec_type": "video",
                    "codec_name": "h264",
                    "width": 1080,
                    "height": 1920,
                    "pix_fmt": "yuv420p",
                    "avg_frame_rate": "30/1",
                    "r_frame_rate": "30/1",
                },
                {"codec_type": "audio", "codec_name": "aac"},
            ],
            "format": {
                "duration": "4.512",
                "size": "123456",
                "bit_rate": "2100000",
            },
        }
    )
    return subprocess.CompletedProcess(cmd, 0, payload, "")


def _prepare_mock_workspace(root: Path) -> tuple[Path, Path, Path, Path, Path]:
    """Creates mock video workspace, fake node executable, work_dir, render_props.json, and output path."""
    video_dir = root / "video"
    cli_path = video_dir / "node_modules" / "@remotion" / "cli" / "remotion-cli.js"
    cli_path.parent.mkdir(parents=True, exist_ok=True)
    cli_path.write_text("// fake remotion cli\n", encoding="utf-8")

    entry_path = video_dir / "src" / "index.ts"
    entry_path.parent.mkdir(parents=True, exist_ok=True)
    entry_path.write_text("// fake entry\n", encoding="utf-8")

    fake_node = root / "bin" / "node.exe"
    fake_node.parent.mkdir(parents=True, exist_ok=True)
    fake_node.write_bytes(b"FAKE-NODE-BIN")

    work_dir = root / "work"
    work_dir.mkdir(parents=True, exist_ok=True)

    props_path = work_dir / "render_props.json"
    props_path.write_text(
        json.dumps({"schemaVersion": 1, "video": {"width": 1080, "height": 1920, "fps": 30, "totalFrames": 90}}),
        encoding="utf-8",
    )

    output_path = work_dir / "final_video.mp4"
    return video_dir, work_dir, props_path, output_path, fake_node


class EkkoRemotionRunnerTests(unittest.TestCase):
    # =========================================================================
    # 1. WorkerConfig Remotion Settings Tests
    # =========================================================================

    def test_01_worker_config_remotion_defaults_and_deterministic_video_dir(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            fake_worker_root = Path(tmp) / "project" / "worker"
            fake_worker_root.mkdir(parents=True, exist_ok=True)

            cfg = WorkerConfig.from_env(
                env={
                    "SUPABASE_URL": "https://example.supabase.co",
                    "SUPABASE_SECRET_KEY": "sb_secret_dummy_key_for_unit_test",
                },
                worker_root=fake_worker_root,
            )
            self.assertEqual(cfg.node_bin, "node")
            self.assertEqual(cfg.video_dir, (fake_worker_root / "../video").resolve())
            self.assertEqual(cfg.render_concurrency, 1)
            self.assertEqual(cfg.render_timeout_sec, 300)

            # Custom valid values
            cfg2 = WorkerConfig.from_env(
                env={
                    "SUPABASE_URL": "https://example.supabase.co",
                    "SUPABASE_SECRET_KEY": "sb_secret_dummy_key_for_unit_test",
                    "WORKER_NODE_BIN": "C:\\Program Files\\nodejs\\node.exe",
                    "WORKER_VIDEO_DIR": "../custom-video",
                    "WORKER_RENDER_CONCURRENCY": "4",
                    "WORKER_RENDER_TIMEOUT_SEC": "600",
                },
                worker_root=fake_worker_root,
            )
            self.assertEqual(cfg2.node_bin, "C:\\Program Files\\nodejs\\node.exe")
            self.assertEqual(cfg2.video_dir, (fake_worker_root / "../custom-video").resolve())
            self.assertEqual(cfg2.render_concurrency, 4)
            self.assertEqual(cfg2.render_timeout_sec, 600)

            # Invalid concurrency / timeout rejected
            with self.assertRaises(ValueError):
                WorkerConfig.from_env(
                    env={
                        "SUPABASE_URL": "https://example.supabase.co",
                        "SUPABASE_SECRET_KEY": "sb_secret_dummy_key_for_unit_test",
                        "WORKER_RENDER_CONCURRENCY": "0",
                    },
                    worker_root=fake_worker_root,
                )
            with self.assertRaises(ValueError):
                WorkerConfig.from_env(
                    env={
                        "SUPABASE_URL": "https://example.supabase.co",
                        "SUPABASE_SECRET_KEY": "sb_secret_dummy_key_for_unit_test",
                        "WORKER_RENDER_TIMEOUT_SEC": "5",
                    },
                    worker_root=fake_worker_root,
                )

    # =========================================================================
    # 2. Successful Invocation & Argument List / Security Assertions
    # =========================================================================

    def test_02_render_command_args_direct_node_shell_false_cwd_and_ffprobe(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            video_dir, work_dir, props_path, output_path, fake_node = (
                _prepare_mock_workspace(Path(tmp))
            )

            captured_cmd: list[str] = []
            captured_kwargs: dict[str, Any] = {}

            def fake_popen(cmd: list[str], **kwargs: Any) -> _FakeProcess:
                captured_cmd.extend(cmd)
                captured_kwargs.update(kwargs)
                return _FakeProcess(
                    returncode=0,
                    on_finish=lambda: output_path.write_bytes(b"FAKE-H264-MP4-BYTES"),
                )

            result = render_remotion_video(
                video_dir=video_dir,
                work_dir=work_dir,
                render_props_path=props_path,
                output_video_path=output_path,
                node_bin=str(fake_node),
                concurrency=2,
                timeout_sec=30.0,
                popen_factory=fake_popen,
                ffprobe_runner=_fake_ffprobe_valid_video,
            )

            # Direct node executable, NOT npx
            self.assertEqual(captured_cmd[0], str(fake_node.resolve()))
            self.assertNotIn("npx", captured_cmd[0].lower())
            self.assertEqual(
                captured_cmd[1],
                str((video_dir / "node_modules" / "@remotion" / "cli" / "remotion-cli.js").resolve()),
            )
            self.assertEqual(captured_cmd[2], "render")
            self.assertEqual(captured_cmd[3], "src/index.ts")
            self.assertEqual(captured_cmd[4], DEFAULT_COMPOSITION_ID)
            self.assertEqual(captured_cmd[5], str(output_path.resolve()))
            self.assertIn(f"--props={props_path.resolve()}", captured_cmd)
            self.assertIn(f"--public-dir={work_dir.resolve()}", captured_cmd)
            self.assertIn("--codec=h264", captured_cmd)
            self.assertIn("--pixel-format=yuv420p", captured_cmd)
            self.assertIn("--color-space=bt709", captured_cmd)
            self.assertIn("--concurrency=2", captured_cmd)
            self.assertIn("--log=error", captured_cmd)

            # Security: shell=False, DEVNULL (no unread PIPE deadlock), & cwd=video_dir
            self.assertIs(captured_kwargs["shell"], False)
            self.assertEqual(captured_kwargs["stdout"], subprocess.DEVNULL)
            self.assertEqual(captured_kwargs["stderr"], subprocess.DEVNULL)
            self.assertEqual(captured_kwargs["cwd"], str(video_dir.resolve()))

            # Verified output & FFprobe metadata
            self.assertEqual(result.exit_code, 0)
            self.assertEqual(result.output_path, output_path.resolve())
            self.assertGreater(result.size_bytes, 0)
            self.assertIsNotNone(result.video_metadata)
            assert result.video_metadata is not None
            self.assertEqual(result.video_metadata.width, 1080)
            self.assertEqual(result.video_metadata.height, 1920)
            self.assertEqual(result.video_metadata.video_codec, "h264")

    # =========================================================================
    # 3. Pre-Flight Path, Binary, Props & Traversal Validation Tests
    # =========================================================================

    def test_03_preflight_validation_rejects_missing_workspace_node_cli_and_npx(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            video_dir, work_dir, props_path, output_path, fake_node = (
                _prepare_mock_workspace(root)
            )

            # Missing video workspace
            with self.assertRaises(PermanentJobError):
                render_remotion_video(
                    video_dir=root / "nonexistent-video",
                    work_dir=work_dir,
                    render_props_path=props_path,
                    output_video_path=output_path,
                    node_bin=str(fake_node),
                )

            # Missing Node executable
            with self.assertRaises(PermanentJobError):
                render_remotion_video(
                    video_dir=video_dir,
                    work_dir=work_dir,
                    render_props_path=props_path,
                    output_video_path=output_path,
                    node_bin=str(root / "bin" / "missing_node.exe"),
                )

            # Explicitly forbids npx
            with self.assertRaises(PermanentJobError):
                render_remotion_video(
                    video_dir=video_dir,
                    work_dir=work_dir,
                    render_props_path=props_path,
                    output_video_path=output_path,
                    node_bin="npx",
                )

            # Missing Remotion CLI script
            (video_dir / "node_modules" / "@remotion" / "cli" / "remotion-cli.js").unlink()
            with self.assertRaises(PermanentJobError):
                render_remotion_video(
                    video_dir=video_dir,
                    work_dir=work_dir,
                    render_props_path=props_path,
                    output_video_path=output_path,
                    node_bin=str(fake_node),
                )

    def test_04_preflight_rejects_missing_corrupt_props_traversal_and_same_output(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            video_dir, work_dir, props_path, output_path, fake_node = (
                _prepare_mock_workspace(root)
            )

            # Missing props file
            with self.assertRaises(PermanentJobError):
                render_remotion_video(
                    video_dir=video_dir,
                    work_dir=work_dir,
                    render_props_path=work_dir / "missing_props.json",
                    output_video_path=output_path,
                    node_bin=str(fake_node),
                )

            # Invalid JSON in props file
            bad_props = work_dir / "bad_props.json"
            bad_props.write_text("{invalid-json", encoding="utf-8")
            with self.assertRaises(PermanentJobError):
                render_remotion_video(
                    video_dir=video_dir,
                    work_dir=work_dir,
                    render_props_path=bad_props,
                    output_video_path=output_path,
                    node_bin=str(fake_node),
                )

            # Output path traversal escaping work_dir
            with self.assertRaises(PermanentJobError):
                render_remotion_video(
                    video_dir=video_dir,
                    work_dir=work_dir,
                    render_props_path=props_path,
                    output_video_path=work_dir / ".." / "escaped.mp4",
                    node_bin=str(fake_node),
                )

            # Output path outside work_dir (absolute sibling)
            with self.assertRaises(PermanentJobError):
                render_remotion_video(
                    video_dir=video_dir,
                    work_dir=work_dir,
                    render_props_path=props_path,
                    output_video_path=root / "outside.mp4",
                    node_bin=str(fake_node),
                )

            # Output path equal to render_props.json
            with self.assertRaises(PermanentJobError):
                render_remotion_video(
                    video_dir=video_dir,
                    work_dir=work_dir,
                    render_props_path=props_path,
                    output_video_path=props_path,
                    node_bin=str(fake_node),
                )

            # URL rejected as path
            with self.assertRaises(PermanentJobError):
                render_remotion_video(
                    video_dir=video_dir,
                    work_dir=work_dir,
                    render_props_path=Path("https://evil.example/props.json"),
                    output_video_path=output_path,
                    node_bin=str(fake_node),
                )

    # =========================================================================
    # 4. Exit Code, Missing Output & Empty Output Tests
    # =========================================================================

    def test_05_nonzero_exit_missing_output_and_empty_output(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            video_dir, work_dir, props_path, output_path, fake_node = (
                _prepare_mock_workspace(Path(tmp))
            )

            # Non-zero exit code -> RetryableJobError
            with self.assertRaises(RetryableJobError):
                render_remotion_video(
                    video_dir=video_dir,
                    work_dir=work_dir,
                    render_props_path=props_path,
                    output_video_path=output_path,
                    node_bin=str(fake_node),
                    popen_factory=lambda _cmd, **_kw: _FakeProcess(returncode=1),
                )

            # Exit 0 but output file missing -> RetryableJobError
            with self.assertRaises(RetryableJobError):
                render_remotion_video(
                    video_dir=video_dir,
                    work_dir=work_dir,
                    render_props_path=props_path,
                    output_video_path=output_path,
                    node_bin=str(fake_node),
                    popen_factory=lambda _cmd, **_kw: _FakeProcess(returncode=0),
                )

            # Exit 0 but 0-byte empty output -> RetryableJobError
            with self.assertRaises(RetryableJobError):
                render_remotion_video(
                    video_dir=video_dir,
                    work_dir=work_dir,
                    render_props_path=props_path,
                    output_video_path=output_path,
                    node_bin=str(fake_node),
                    popen_factory=lambda _cmd, **_kw: _FakeProcess(
                        returncode=0,
                        on_finish=lambda: output_path.write_bytes(b""),
                    ),
                )

    # =========================================================================
    # 5. Timeout, Cancellation, Lease Loss & Process-Tree Cleanup Tests
    # =========================================================================

    def test_06_timeout_cancellation_and_lease_loss_terminate_process_tree(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            video_dir, work_dir, props_path, output_path, fake_node = (
                _prepare_mock_workspace(Path(tmp))
            )

            # 6A. Timeout -> terminates process tree & raises JobTimeoutError
            timeout_proc = _FakeProcess(returncode=None)
            killed_procs: list[_FakeProcess] = []

            def fake_killer(proc: _FakeProcess) -> None:
                killed_procs.append(proc)
                proc.terminate()
                proc.wait()

            with self.assertRaises(JobTimeoutError):
                render_remotion_video(
                    video_dir=video_dir,
                    work_dir=work_dir,
                    render_props_path=props_path,
                    output_video_path=output_path,
                    node_bin=str(fake_node),
                    timeout_sec=0.05,
                    poll_interval_sec=0.01,
                    popen_factory=lambda _cmd, **_kw: timeout_proc,
                    tree_killer=fake_killer,
                )
            self.assertEqual(len(killed_procs), 1)
            self.assertTrue(timeout_proc.terminated)
            self.assertTrue(timeout_proc.wait_called)

            # 6B. Shutdown / cancellation -> terminates process tree & raises RetryableJobError
            cancel_proc = _FakeProcess(returncode=None)
            shutdown_event = threading.Event()
            killed_cancel: list[_FakeProcess] = []

            def cancel_killer(proc: _FakeProcess) -> None:
                killed_cancel.append(proc)
                proc.terminate()
                proc.wait()

            def trigger_shutdown() -> None:
                threading.Timer(0.03, shutdown_event.set).start()

            trigger_shutdown()
            with self.assertRaises(RetryableJobError):
                render_remotion_video(
                    video_dir=video_dir,
                    work_dir=work_dir,
                    render_props_path=props_path,
                    output_video_path=output_path,
                    node_bin=str(fake_node),
                    timeout_sec=5.0,
                    poll_interval_sec=0.01,
                    shutdown_event=shutdown_event,
                    popen_factory=lambda _cmd, **_kw: cancel_proc,
                    tree_killer=cancel_killer,
                )
            self.assertEqual(len(killed_cancel), 1)
            self.assertTrue(cancel_proc.terminated)

            # 6C. Lease loss during render -> terminates process tree & raises LeaseLostError
            lease_proc = _FakeProcess(returncode=None)
            lease_lost_event = threading.Event()
            killed_lease: list[_FakeProcess] = []

            def lease_killer(proc: _FakeProcess) -> None:
                killed_lease.append(proc)
                proc.terminate()
                proc.wait()

            threading.Timer(0.03, lease_lost_event.set).start()
            with self.assertRaises(LeaseLostError):
                render_remotion_video(
                    video_dir=video_dir,
                    work_dir=work_dir,
                    render_props_path=props_path,
                    output_video_path=output_path,
                    node_bin=str(fake_node),
                    timeout_sec=5.0,
                    poll_interval_sec=0.01,
                    lease_lost_event=lease_lost_event,
                    popen_factory=lambda _cmd, **_kw: lease_proc,
                    tree_killer=lease_killer,
                )
            self.assertEqual(len(killed_lease), 1)
            self.assertTrue(lease_proc.terminated)

            # 6D. Lease lost via callback right after exit 0 -> NEVER returns success
            lease_ok = {"valid": True}

            def finish_and_drop_lease() -> None:
                output_path.write_bytes(b"FAKE-MP4")
                lease_ok["valid"] = False

            with self.assertRaises(LeaseLostError):
                render_remotion_video(
                    video_dir=video_dir,
                    work_dir=work_dir,
                    render_props_path=props_path,
                    output_video_path=output_path,
                    node_bin=str(fake_node),
                    is_lease_valid=lambda: lease_ok["valid"],
                    popen_factory=lambda _cmd, **_kw: _FakeProcess(
                        returncode=0,
                        on_finish=finish_and_drop_lease,
                    ),
                    ffprobe_runner=_fake_ffprobe_valid_video,
                )

    # =========================================================================
    # 6. Hardening Tests: Process Tree Cleanup (Windows & POSIX) — MINOR-2
    # =========================================================================

    def test_07_default_terminate_process_tree_windows_ordering_and_fallbacks(self) -> None:
        # 7A. Windows: taskkill /F /T /PID runs FIRST with shell=False; when it succeeds, terminate/kill NOT called
        events: list[str] = []

        class _WinProcSuccess(_FakeProcess):
            def terminate(self) -> None:
                events.append("terminate")
                super().terminate()

            def kill(self) -> None:
                events.append("kill")
                super().kill()

        proc_ok = _WinProcSuccess(returncode=None, pid=9001)

        def fake_taskkill_ok(cmd: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
            events.append("taskkill")
            self.assertEqual(cmd, ["taskkill", "/F", "/T", "/PID", "9001"])
            self.assertIs(kwargs.get("shell"), False)
            proc_ok._exited_rc = 1
            return subprocess.CompletedProcess(cmd, 0, "", "")

        with mock.patch.object(rr_mod.os, "name", "nt"), mock.patch.object(
            rr_mod.subprocess, "run", side_effect=fake_taskkill_ok
        ):
            _default_terminate_process_tree(proc_ok)

        self.assertEqual(events, ["taskkill"])
        self.assertFalse(proc_ok.terminated)
        self.assertFalse(proc_ok.killed)

        # 7B. Windows: taskkill fails (rc=1) and process still alive -> fallback terminate() runs AFTER taskkill
        events_fail: list[str] = []

        class _WinProcFallback(_FakeProcess):
            def terminate(self) -> None:
                events_fail.append("terminate")
                super().terminate()

            def kill(self) -> None:
                events_fail.append("kill")
                super().kill()

        proc_fail = _WinProcFallback(returncode=None, pid=9002)

        def fake_taskkill_fail(cmd: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
            events_fail.append("taskkill")
            self.assertIs(kwargs.get("shell"), False)
            return subprocess.CompletedProcess(cmd, 1, "", "error")

        with mock.patch.object(rr_mod.os, "name", "nt"), mock.patch.object(
            rr_mod.subprocess, "run", side_effect=fake_taskkill_fail
        ):
            _default_terminate_process_tree(proc_fail)

        self.assertEqual(events_fail, ["taskkill", "terminate"])
        self.assertTrue(proc_fail.terminated)

        # 7C. Windows: taskkill times out AND terminate doesn't stop process -> fallback kill() runs last
        events_to: list[str] = []

        class _WinProcStubborn(_FakeProcess):
            def terminate(self) -> None:
                events_to.append("terminate")
                self.terminated = True
                # Remains alive until kill()

            def kill(self) -> None:
                events_to.append("kill")
                super().kill()

        proc_to = _WinProcStubborn(returncode=None, pid=9003)

        def fake_taskkill_timeout(cmd: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
            events_to.append("taskkill")
            raise subprocess.TimeoutExpired(cmd=cmd, timeout=5.0)

        with mock.patch.object(rr_mod.os, "name", "nt"), mock.patch.object(
            rr_mod.subprocess, "run", side_effect=fake_taskkill_timeout
        ):
            _default_terminate_process_tree(proc_to)

        self.assertEqual(events_to, ["taskkill", "terminate", "kill"])
        self.assertTrue(proc_to.killed)

    def test_08_default_terminate_process_tree_posix_sigterm_timeout_sigkill(self) -> None:
        sigkill_val = getattr(signal, "SIGKILL", 9)
        sigterm_val = getattr(signal, "SIGTERM", 15)
        killpg_calls: list[tuple[int, int]] = []

        class _PosixStubbornProc(_FakeProcess):
            def __init__(self, pid: int) -> None:
                super().__init__(returncode=None, pid=pid)
                self._wait_calls = 0

            def wait(self, timeout: float | None = None) -> int:
                self._wait_calls += 1
                self.wait_called = True
                if self._wait_calls == 1:
                    raise subprocess.TimeoutExpired(cmd="node", timeout=3.0)
                return -9

        proc_posix = _PosixStubbornProc(pid=5555)

        def fake_getpgid(pid: int) -> int:
            self.assertEqual(pid, 5555)
            return 7777

        def fake_killpg(pgid: int, sig: int) -> None:
            if sig == 0:
                if proc_posix._exited_rc is not None:
                    raise ProcessLookupError()
                return
            killpg_calls.append((pgid, sig))
            if sig == sigkill_val:
                proc_posix._exited_rc = -9

        with (
            mock.patch.object(rr_mod.os, "name", "posix"),
            mock.patch.object(rr_mod.os, "getpgid", side_effect=fake_getpgid, create=True),
            mock.patch.object(rr_mod.os, "killpg", side_effect=fake_killpg, create=True),
            mock.patch.object(rr_mod.signal, "SIGTERM", sigterm_val, create=True),
            mock.patch.object(rr_mod.signal, "SIGKILL", sigkill_val, create=True),
        ):
            _default_terminate_process_tree(proc_posix)

        self.assertEqual(killpg_calls, [(7777, sigterm_val), (7777, sigkill_val)])
        self.assertTrue(proc_posix.wait_called)

    # =========================================================================
    # 7. Hardening Tests: FFprobe Failure, Pre-Start Events, Dir & Props Containment — MINOR-1 & MINOR-3
    # =========================================================================

    def test_09_ffprobe_failure_prestart_events_output_dir_and_props_containment(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            video_dir, work_dir, props_path, output_path, fake_node = (
                _prepare_mock_workspace(root)
            )

            # 9A. probe_video() fails after Remotion exit 0 -> PermanentJobError propagated, NOT success
            with self.assertRaises(PermanentJobError):
                render_remotion_video(
                    video_dir=video_dir,
                    work_dir=work_dir,
                    render_props_path=props_path,
                    output_video_path=output_path,
                    node_bin=str(fake_node),
                    popen_factory=lambda _cmd, **_kw: _FakeProcess(
                        returncode=0,
                        on_finish=lambda: output_path.write_bytes(b"CORRUPT-MP4-BYTES"),
                    ),
                    ffprobe_runner=lambda cmd, **_kw: subprocess.CompletedProcess(
                        cmd, 1, "", "Invalid data found when processing input"
                    ),
                )

            # 9B. lease_lost_event already set before start -> Popen MUST NOT be called
            popen_calls = {"count": 0}

            def counting_popen(cmd: list[str], **kwargs: Any) -> _FakeProcess:
                popen_calls["count"] += 1
                return _FakeProcess(returncode=0)

            pre_lost = threading.Event()
            pre_lost.set()
            with self.assertRaises(LeaseLostError):
                render_remotion_video(
                    video_dir=video_dir,
                    work_dir=work_dir,
                    render_props_path=props_path,
                    output_video_path=output_path,
                    node_bin=str(fake_node),
                    lease_lost_event=pre_lost,
                    popen_factory=counting_popen,
                )
            self.assertEqual(popen_calls["count"], 0)

            # 9C. shutdown_event already set before start -> Popen MUST NOT be called
            pre_shutdown = threading.Event()
            pre_shutdown.set()
            with self.assertRaises(RetryableJobError):
                render_remotion_video(
                    video_dir=video_dir,
                    work_dir=work_dir,
                    render_props_path=props_path,
                    output_video_path=output_path,
                    node_bin=str(fake_node),
                    shutdown_event=pre_shutdown,
                    popen_factory=counting_popen,
                )
            self.assertEqual(popen_calls["count"], 0)

            # 9D. output_video_path is an existing directory -> PermanentJobError
            existing_dir = work_dir / "already_a_dir"
            existing_dir.mkdir(parents=True, exist_ok=True)
            with self.assertRaises(PermanentJobError):
                render_remotion_video(
                    video_dir=video_dir,
                    work_dir=work_dir,
                    render_props_path=props_path,
                    output_video_path=existing_dir,
                    node_bin=str(fake_node),
                )

            # 9E. render_props_path outside work_dir -> PermanentJobError
            outside_props = root / "outside_props.json"
            outside_props.write_text(json.dumps({"schemaVersion": 1}), encoding="utf-8")
            with self.assertRaises(PermanentJobError):
                render_remotion_video(
                    video_dir=video_dir,
                    work_dir=work_dir,
                    render_props_path=outside_props,
                    output_video_path=output_path,
                    node_bin=str(fake_node),
                )

            # 9F. render_props_path with `..` traversal -> PermanentJobError
            with self.assertRaises(PermanentJobError):
                render_remotion_video(
                    video_dir=video_dir,
                    work_dir=work_dir,
                    render_props_path=work_dir / ".." / "outside_props.json",
                    output_video_path=output_path,
                    node_bin=str(fake_node),
                )


if __name__ == "__main__":
    unittest.main()
