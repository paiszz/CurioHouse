"""Tests for Milestone 3.5B.1 — Shared Process Containment, Named Mutex & Persistent Quarantine Store.

Includes:
- Cross-platform unit tests (mocked Win32 & filesystem fault injection)
- Live Windows tests (real Job Object suspended->assign->resume, real 2-process
  Named Mutex contention, real WAIT_ABANDONED via TerminateProcess, real
  cross-thread release rejection) marked with `@unittest.skipUnless(os.name == "nt", ...)`

Run from repository root:
    worker\\.venv\\Scripts\\python -m unittest worker/tests/test_process_containment_and_mutex.py -v
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import uuid
from typing import Any
from unittest import mock

from worker.src.antigravity import process_runner as ag_process_runner
from worker.src.config import WorkerConfig, resolve_default_state_dir
from worker.src.ekko.remotion_runner import render_remotion_video
from worker.src.errors import ProcessTerminationError
from worker.src.process_containment import (
    DEFAULT_HEAVY_COMPUTE_MUTEX_NAME,
    QUARANTINE_MARKER_FILENAME,
    WAIT_ABANDONED,
    WAIT_OBJECT_0,
    WAIT_TIMEOUT,
    MutexAcquireStatus,
    MutexError,
    MutexOwnershipError,
    PersistentQuarantineStore,
    QuarantineMarker,
    QuarantineMarkerCorruptError,
    QuarantinePersistenceError,
    WindowsJobObjectContainment,
    WindowsNamedMutex,
    _CREATE_NEW_PROCESS_GROUP,
    _CREATE_SUSPENDED,
)


# ---------------------------------------------------------------------------
# Helpers for deterministic unit tests
# ---------------------------------------------------------------------------


class _FakeKernel32Mutex:
    """In-memory mock of Win32 kernel32 mutex functions."""

    def __init__(self, *, wait_result: int = WAIT_OBJECT_0, release_ok: int = 1) -> None:
        self.wait_result = wait_result
        self.release_ok = release_ok
        self.created_names: list[str] = []
        self.release_calls = 0
        self.close_calls = 0
        self.next_handle = 1001

    def CreateMutexW(self, _sa: Any, _initial_owner: Any, name: str) -> int:
        self.created_names.append(name)
        handle = self.next_handle
        self.next_handle += 1
        return handle

    def WaitForSingleObject(self, _handle: Any, _timeout_ms: int) -> int:
        return self.wait_result

    def ReleaseMutex(self, _handle: Any) -> int:
        self.release_calls += 1
        return self.release_ok

    def CloseHandle(self, _handle: Any) -> int:
        self.close_calls += 1
        return 1


class _RecordingContainment:
    """Fake ProcessContainment recording exact lifecycle call order."""

    def __init__(
        self,
        *,
        is_active: bool = True,
        assign_ok: bool = True,
        resume_ok: bool = True,
        active_processes: int | None = 0,
        terminate_ok: bool = True,
    ) -> None:
        self._is_active = is_active
        self._assign_ok = assign_ok
        self._resume_ok = resume_ok
        self._active_processes = active_processes
        self._terminate_ok = terminate_ok
        self.events: list[str] = []

    @property
    def mode_name(self) -> str:
        return "recording_windows_job_object"

    @property
    def is_active(self) -> bool:
        return self._is_active

    @property
    def creation_flags(self) -> int:
        return _CREATE_NEW_PROCESS_GROUP | _CREATE_SUSPENDED

    def assign_process(self, _proc: Any) -> bool:
        self.events.append("assign")
        return self._assign_ok

    def resume_process(self, _proc: Any) -> bool:
        self.events.append("resume")
        return self._resume_ok

    def query_active_processes(self) -> int | None:
        self.events.append("query_active")
        return self._active_processes

    def terminate_and_close(self) -> bool:
        self.events.append("terminate_and_close")
        self._is_active = False
        return self._terminate_ok

    def close(self) -> None:
        self.events.append("close")
        self._is_active = False


class _FakeRemotionProc:
    def __init__(self, *, exit_code: int = 0, on_poll_exit: Any = None) -> None:
        self.pid = 77777
        self._exit_code = exit_code
        self._on_poll_exit = on_poll_exit
        self._rc: int | None = None
        self.killed = False

    def poll(self) -> int | None:
        if self._rc is None:
            self._rc = self._exit_code
            if self._on_poll_exit is not None:
                self._on_poll_exit()
        return self._rc

    def terminate(self) -> None:
        self._rc = -15

    def kill(self) -> None:
        self.killed = True
        self._rc = -9

    def wait(self, timeout: float | None = None) -> int:
        return self._rc if self._rc is not None else 0


def _build_remotion_workspace(root: Path) -> tuple[Path, Path, Path, Path, Path]:
    video_dir = root / "video"
    cli_script = video_dir / "node_modules" / "@remotion" / "cli" / "remotion-cli.js"
    cli_script.parent.mkdir(parents=True, exist_ok=True)
    cli_script.write_text("// stub", encoding="utf-8")
    entry_file = video_dir / "src" / "index.ts"
    entry_file.parent.mkdir(parents=True, exist_ok=True)
    entry_file.write_text("// entry", encoding="utf-8")

    node_bin = root / "fake-node.exe"
    node_bin.write_text("stub", encoding="utf-8")

    work_dir = root / "work"
    work_dir.mkdir(parents=True, exist_ok=True)
    props_path = work_dir / "render_props.json"
    props_path.write_text(json.dumps({"episode": "test"}), encoding="utf-8")
    output_path = work_dir / "out.mp4"
    return video_dir, work_dir, props_path, output_path, node_bin


# ---------------------------------------------------------------------------
# 1. Shared Job Object & Remotion Containment Tests
# ---------------------------------------------------------------------------


class TestSharedJobObjectContainment(unittest.TestCase):
    def test_antigravity_reexports_shared_windows_job_object(self) -> None:
        self.assertIs(
            ag_process_runner.WindowsJobObjectContainment,
            WindowsJobObjectContainment,
        )

    def test_non_windows_containment_is_inactive_fail_closed(self) -> None:
        containment = WindowsJobObjectContainment(os_name="posix")
        self.assertFalse(containment.is_active)
        self.assertIsNone(containment.query_active_processes())
        self.assertFalse(containment.terminate_and_close())

    def test_remotion_uses_suspended_assign_resume_and_verifies_zero_active(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            video_dir, work_dir, props_path, output_path, node_bin = (
                _build_remotion_workspace(Path(tmp))
            )
            containment = _RecordingContainment(active_processes=0)
            captured_kwargs: dict[str, Any] = {}

            def _fake_popen(_cmd: list[str], **kwargs: Any) -> _FakeRemotionProc:
                captured_kwargs.update(kwargs)
                return _FakeRemotionProc(
                    exit_code=0,
                    on_poll_exit=lambda: output_path.write_bytes(b"fake-mp4-bytes"),
                )

            result = render_remotion_video(
                video_dir=video_dir,
                work_dir=work_dir,
                render_props_path=props_path,
                output_video_path=output_path,
                node_bin=str(node_bin),
                validate_with_ffprobe=False,
                popen_factory=_fake_popen,
                containment_factory=lambda: containment,
            )

            self.assertEqual(result.exit_code, 0)
            self.assertEqual(
                captured_kwargs.get("creationflags"),
                _CREATE_NEW_PROCESS_GROUP | _CREATE_SUSPENDED,
            )
            self.assertEqual(
                containment.events[:3],
                ["assign", "resume", "query_active"],
            )
            self.assertIn("close", containment.events)

    def test_remotion_fails_closed_when_containment_unavailable(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            video_dir, work_dir, props_path, output_path, node_bin = (
                _build_remotion_workspace(Path(tmp))
            )
            popen_called = False

            def _fake_popen(*_args: Any, **_kwargs: Any) -> Any:
                nonlocal popen_called
                popen_called = True
                return _FakeRemotionProc()

            with self.assertRaises(ProcessTerminationError):
                render_remotion_video(
                    video_dir=video_dir,
                    work_dir=work_dir,
                    render_props_path=props_path,
                    output_video_path=output_path,
                    node_bin=str(node_bin),
                    validate_with_ffprobe=False,
                    popen_factory=_fake_popen,
                    containment_factory=lambda: _RecordingContainment(is_active=False),
                )
            self.assertFalse(popen_called)

    def test_remotion_fails_closed_when_assign_fails_never_resumes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            video_dir, work_dir, props_path, output_path, node_bin = (
                _build_remotion_workspace(Path(tmp))
            )
            containment = _RecordingContainment(assign_ok=False)
            killed_procs: list[Any] = []

            def _fake_killer(proc: Any) -> None:
                killed_procs.append(proc)
                proc.kill()

            with self.assertRaises(ProcessTerminationError):
                render_remotion_video(
                    video_dir=video_dir,
                    work_dir=work_dir,
                    render_props_path=props_path,
                    output_video_path=output_path,
                    node_bin=str(node_bin),
                    validate_with_ffprobe=False,
                    popen_factory=lambda _cmd, **_kw: _FakeRemotionProc(),
                    containment_factory=lambda: containment,
                    tree_killer=_fake_killer,
                )
            self.assertIn("assign", containment.events)
            self.assertNotIn("resume", containment.events)
            self.assertEqual(len(killed_procs), 1)

    def test_remotion_fails_closed_when_active_processes_unverified_or_nonzero(self) -> None:
        for active_val in (None, 2):
            with self.subTest(active_processes=active_val):
                with tempfile.TemporaryDirectory() as tmp:
                    video_dir, work_dir, props_path, output_path, node_bin = (
                        _build_remotion_workspace(Path(tmp))
                    )
                    containment = _RecordingContainment(
                        active_processes=active_val,
                        terminate_ok=False,
                    )
                    with self.assertRaises(ProcessTerminationError):
                        render_remotion_video(
                            video_dir=video_dir,
                            work_dir=work_dir,
                            render_props_path=props_path,
                            output_video_path=output_path,
                            node_bin=str(node_bin),
                            validate_with_ffprobe=False,
                            popen_factory=lambda _cmd, **_kw: _FakeRemotionProc(
                                exit_code=0,
                                on_poll_exit=lambda: output_path.write_bytes(b"mp4"),
                            ),
                            containment_factory=lambda: containment,
                        )
                    self.assertIn("terminate_and_close", containment.events)

    @unittest.skipUnless(os.name == "nt", "Windows-only live Job Object test")
    def test_live_windows_job_object_suspended_assign_resume_and_zero_active(self) -> None:
        containment = WindowsJobObjectContainment()
        self.assertTrue(containment.is_active)
        try:
            proc = subprocess.Popen(
                [sys.executable, "-c", "print('ok')"],
                shell=False,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                creationflags=containment.creation_flags,
            )
            self.assertTrue(containment.assign_process(proc))
            self.assertTrue(containment.resume_process(proc))
            stdout, _ = proc.communicate(timeout=10)
            self.assertEqual(proc.returncode, 0)
            self.assertIn(b"ok", stdout)

            deadline = time.monotonic() + 3.0
            active = containment.query_active_processes()
            while active not in (0, None) and time.monotonic() < deadline:
                time.sleep(0.05)
                active = containment.query_active_processes()
            self.assertEqual(active, 0)
        finally:
            containment.close()

    @unittest.skipUnless(os.name == "nt", "Windows-only live Job Object process-tree kill test")
    def test_live_windows_job_object_terminates_parent_and_child_tree(self) -> None:
        containment = WindowsJobObjectContainment(terminate_wait_sec=5.0)
        self.assertTrue(containment.is_active)
        script = (
            "import subprocess, sys, time; "
            "c = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)']); "
            "print(c.pid, flush=True); "
            "time.sleep(60)"
        )
        proc = subprocess.Popen(
            [sys.executable, "-c", script],
            shell=False,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            creationflags=containment.creation_flags,
        )
        try:
            self.assertTrue(containment.assign_process(proc))
            self.assertTrue(containment.resume_process(proc))
            assert proc.stdout is not None
            child_pid_line = proc.stdout.readline().decode("utf-8").strip()
            self.assertTrue(child_pid_line.isdigit(), f"Unexpected child pid line: {child_pid_line!r}")
            # Both parent and child should now be active inside the Job Object.
            active_before = containment.query_active_processes()
            self.assertIsNotNone(active_before)
            self.assertGreaterEqual(active_before or 0, 2)

            self.assertTrue(containment.terminate_and_close())
            proc.wait(timeout=5)
            self.assertIsNotNone(proc.poll())
        finally:
            containment.close()
            if proc.stdout:
                proc.stdout.close()
            if proc.stderr:
                proc.stderr.close()


# ---------------------------------------------------------------------------
# 2. Windows Named Mutex Tests (Mocked Cross-Platform + Live Windows)
# ---------------------------------------------------------------------------


class TestWindowsNamedMutex(unittest.TestCase):
    def test_default_mutex_name_matches_contract(self) -> None:
        self.assertEqual(
            DEFAULT_HEAVY_COMPUTE_MUTEX_NAME,
            r"Local\CurioHouseHeavyComputeMutex",
        )
        mutex = WindowsNamedMutex(os_name="nt", kernel32_provider=_FakeKernel32Mutex)
        self.assertEqual(mutex.name, r"Local\CurioHouseHeavyComputeMutex")

    def test_mocked_acquire_wait_object_0_and_same_thread_release(self) -> None:
        fake_k32 = _FakeKernel32Mutex(wait_result=WAIT_OBJECT_0)
        mutex = WindowsNamedMutex(
            os_name="nt",
            kernel32_provider=lambda: fake_k32,
            thread_id_provider=lambda: 101,
        )
        res = mutex.acquire(timeout_ms=0)
        self.assertEqual(res.status, MutexAcquireStatus.ACQUIRED)
        self.assertTrue(res.acquired)
        self.assertTrue(res.holds_ownership)
        self.assertTrue(mutex.is_held)
        self.assertEqual(mutex.owner_thread_id, 101)

        mutex.release()
        self.assertFalse(mutex.is_held)
        self.assertIsNone(mutex.owner_thread_id)
        self.assertEqual(fake_k32.release_calls, 1)
        mutex.close()
        self.assertEqual(fake_k32.close_calls, 1)

    def test_mocked_wait_timeout_does_not_take_ownership(self) -> None:
        fake_k32 = _FakeKernel32Mutex(wait_result=WAIT_TIMEOUT)
        mutex = WindowsNamedMutex(
            os_name="nt",
            kernel32_provider=lambda: fake_k32,
            thread_id_provider=lambda: 202,
        )
        res = mutex.acquire(timeout_ms=0)
        self.assertEqual(res.status, MutexAcquireStatus.TIMEOUT)
        self.assertTrue(res.timed_out)
        self.assertFalse(res.holds_ownership)
        self.assertFalse(mutex.is_held)
        with self.assertRaises(MutexOwnershipError):
            mutex.release()
        mutex.close()

    def test_mocked_wait_abandoned_marks_ownership_for_quarantine_handling(self) -> None:
        fake_k32 = _FakeKernel32Mutex(wait_result=WAIT_ABANDONED)
        mutex = WindowsNamedMutex(
            os_name="nt",
            kernel32_provider=lambda: fake_k32,
            thread_id_provider=lambda: 303,
        )
        res = mutex.acquire(timeout_ms=0)
        self.assertEqual(res.status, MutexAcquireStatus.ABANDONED)
        self.assertTrue(res.abandoned)
        self.assertTrue(res.holds_ownership)
        self.assertTrue(mutex.is_held)
        # Caller persists quarantine then releases safely on the same thread.
        mutex.release()
        self.assertFalse(mutex.is_held)
        mutex.close()

    def test_mocked_cross_thread_release_and_close_rejected(self) -> None:
        fake_k32 = _FakeKernel32Mutex(wait_result=WAIT_OBJECT_0)
        current_tid = [100]
        mutex = WindowsNamedMutex(
            os_name="nt",
            kernel32_provider=lambda: fake_k32,
            thread_id_provider=lambda: current_tid[0],
        )
        res = mutex.acquire(timeout_ms=0)
        self.assertTrue(res.acquired)

        # Simulate ThreadPoolExecutor / HeartbeatRunner thread attempting release or close
        current_tid[0] = 999
        with self.assertRaises(MutexOwnershipError):
            mutex.release()
        with self.assertRaises(MutexOwnershipError):
            mutex.close()
        self.assertEqual(fake_k32.release_calls, 0)
        self.assertTrue(mutex.is_held)

        # Return to owning thread: release and close succeed cleanly
        current_tid[0] = 100
        mutex.release()
        mutex.close()
        self.assertEqual(fake_k32.release_calls, 1)
        self.assertEqual(fake_k32.close_calls, 1)

    def test_non_windows_mutex_raises_mutex_error(self) -> None:
        mutex = WindowsNamedMutex(os_name="posix")
        with self.assertRaises(MutexError):
            mutex.acquire(timeout_ms=0)

    @unittest.skipUnless(os.name == "nt", "Windows-only live Named Mutex test")
    def test_live_windows_cross_thread_release_rejected(self) -> None:
        mutex_name = f"Local\\CurioHouseTestThread_{uuid.uuid4().hex}"
        mutex = WindowsNamedMutex(name=mutex_name)
        try:
            res = mutex.acquire(timeout_ms=0)
            self.assertEqual(res.status, MutexAcquireStatus.ACQUIRED)

            with ThreadPoolExecutor(max_workers=1) as pool:
                fut = pool.submit(mutex.release)
                with self.assertRaises(MutexOwnershipError):
                    fut.result(timeout=5)

            self.assertTrue(mutex.is_held)
            mutex.release()
            self.assertFalse(mutex.is_held)
        finally:
            mutex.close()

    @unittest.skipUnless(os.name == "nt", "Windows-only live 2-process Named Mutex contention test")
    def test_live_windows_two_process_contention_only_one_holder(self) -> None:
        mutex_name = f"Local\\CurioHouseTestContend_{uuid.uuid4().hex}"
        holder_script = (
            "import sys; "
            "from worker.src.process_containment import WindowsNamedMutex, MutexAcquireStatus; "
            "m = WindowsNamedMutex(name=sys.argv[1]); "
            "r = m.acquire(timeout_ms=0); "
            "assert r.status == MutexAcquireStatus.ACQUIRED, f'expected ACQUIRED got {r.status}'; "
            "print('LOCKED', flush=True); "
            "sys.stdin.readline(); "
            "m.release(); "
            "m.close(); "
            "print('RELEASED', flush=True)"
        )
        proc = subprocess.Popen(
            [sys.executable, "-c", holder_script, mutex_name],
            shell=False,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        local_mutex = WindowsNamedMutex(name=mutex_name)
        try:
            assert proc.stdout is not None and proc.stdin is not None
            ready = proc.stdout.readline().strip()
            self.assertEqual(ready, "LOCKED")

            # While child holds the mutex, parent MUST receive WAIT_TIMEOUT
            contend_res = local_mutex.acquire(timeout_ms=0)
            self.assertEqual(contend_res.status, MutexAcquireStatus.TIMEOUT)
            self.assertFalse(local_mutex.is_held)

            # Signal child to release cleanly
            proc.stdin.write("go\n")
            proc.stdin.flush()
            released = proc.stdout.readline().strip()
            self.assertEqual(released, "RELEASED")
            proc.wait(timeout=5)

            # Parent can now acquire cleanly
            acquired_res = local_mutex.acquire(timeout_ms=1000)
            self.assertEqual(acquired_res.status, MutexAcquireStatus.ACQUIRED)
            local_mutex.release()
        finally:
            local_mutex.close()
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=5)
            for pipe in (proc.stdin, proc.stdout, proc.stderr):
                if pipe is not None:
                    pipe.close()

    @unittest.skipUnless(os.name == "nt", "Windows-only live WAIT_ABANDONED test")
    def test_live_windows_wait_abandoned_on_owner_crash(self) -> None:
        mutex_name = f"Local\\CurioHouseTestAbandon_{uuid.uuid4().hex}"
        crash_script = (
            "import sys, time; "
            "from worker.src.process_containment import WindowsNamedMutex, MutexAcquireStatus; "
            "m = WindowsNamedMutex(name=sys.argv[1]); "
            "r = m.acquire(timeout_ms=0); "
            "assert r.status == MutexAcquireStatus.ACQUIRED; "
            "print('HOLDING', flush=True); "
            "time.sleep(60)"
        )
        proc = subprocess.Popen(
            [sys.executable, "-c", crash_script, mutex_name],
            shell=False,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        observer_mutex = WindowsNamedMutex(name=mutex_name)
        try:
            assert proc.stdout is not None
            self.assertEqual(proc.stdout.readline().strip(), "HOLDING")

            # Forcibly terminate holder without releasing mutex -> triggers WAIT_ABANDONED
            proc.kill()
            proc.wait(timeout=5)

            res = observer_mutex.acquire(timeout_ms=2000)
            self.assertEqual(res.status, MutexAcquireStatus.ABANDONED)
            self.assertTrue(res.abandoned)
            self.assertTrue(res.holds_ownership)
            self.assertTrue(observer_mutex.is_held)

            # Observer can safely release after persisting quarantine
            observer_mutex.release()
            self.assertFalse(observer_mutex.is_held)
        finally:
            observer_mutex.close()
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=5)
            for pipe in (proc.stdout, proc.stderr):
                if pipe is not None:
                    pipe.close()


# ---------------------------------------------------------------------------
# 3. Persistent Quarantine Store Tests
# ---------------------------------------------------------------------------


class TestPersistentQuarantineStore(unittest.TestCase):
    def test_absent_marker_returns_not_quarantined(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            store = PersistentQuarantineStore(Path(tmp) / "state")
            state = store.read_state()
            self.assertFalse(state.is_quarantined)
            self.assertFalse(state.corrupted)
            self.assertIsNone(state.marker)

    def test_atomic_write_readback_and_persistence_across_restart(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            state_dir = Path(tmp) / "worker-state"
            fsync_calls: list[int] = []
            real_fsync = os.fsync

            def _tracking_fsync(fd: int) -> None:
                fsync_calls.append(fd)
                real_fsync(fd)

            store1 = PersistentQuarantineStore(state_dir, fsync_fn=_tracking_fsync)
            marker = QuarantineMarker.create(
                reason="WAIT_ABANDONED detected on heavy compute mutex",
                source="wait_abandoned",
                local_quarantine_id="local-q-111",
                server_quarantine_id=None,
                server_quarantine_epoch=None,
                worker_id="worker-a",
                job_id="job-123",
                fencing_token=7,
                reported_to_db=False,
            )
            written_path = store1.write_marker(marker)
            self.assertEqual(written_path, state_dir / QUARANTINE_MARKER_FILENAME)
            self.assertEqual(len(fsync_calls), 1)
            # Ensure no leftover temp files remain
            self.assertEqual([p.name for p in state_dir.iterdir()], [QUARANTINE_MARKER_FILENAME])

            # Simulate Worker restart with a fresh store instance
            store2 = PersistentQuarantineStore(state_dir)
            state = store2.read_state()
            self.assertTrue(state.is_quarantined)
            self.assertFalse(state.corrupted)
            assert state.marker is not None
            self.assertEqual(state.marker.local_quarantine_id, "local-q-111")
            self.assertIsNone(state.marker.server_quarantine_id)
            self.assertIsNone(state.marker.server_quarantine_epoch)
            self.assertEqual(state.marker.fencing_token, 7)

            # Update server identity without overwriting local_quarantine_id
            updated = store2.update_server_identity(
                server_quarantine_id="srv-q-999",
                server_quarantine_epoch=3,
                reported_to_db=True,
            )
            self.assertEqual(updated.local_quarantine_id, "local-q-111")
            self.assertEqual(updated.server_quarantine_id, "srv-q-999")
            self.assertEqual(updated.server_quarantine_epoch, 3)
            self.assertTrue(updated.reported_to_db)

    def test_corrupt_json_and_invalid_schema_fail_closed_without_deleting(self) -> None:
        cases = [
            ("truncated_json", "{not valid json"),
            ("non_object_root", json.dumps(["array"])),
            ("missing_local_id", json.dumps({"schema_version": 1, "reason": "x", "detected_at": "2026-01-01T00:00:00Z", "reported_to_db": False})),
            ("negative_epoch", json.dumps({"schema_version": 1, "local_quarantine_id": "u1", "server_quarantine_epoch": -1, "reason": "x", "detected_at": "2026-01-01T00:00:00Z", "reported_to_db": False})),
            ("secret_key_present", json.dumps({"schema_version": 1, "local_quarantine_id": "u1", "reason": "x", "detected_at": "2026-01-01T00:00:00Z", "reported_to_db": False, "worker_api_token": "leak"})),
        ]
        for label, payload in cases:
            with self.subTest(case=label):
                with tempfile.TemporaryDirectory() as tmp:
                    store = PersistentQuarantineStore(Path(tmp))
                    store.marker_path.write_text(payload, encoding="utf-8")
                    state = store.read_state()
                    self.assertTrue(state.is_quarantined)
                    self.assertTrue(state.corrupted)
                    self.assertIsNone(state.marker)
                    self.assertTrue(store.marker_path.exists())

    def test_unreadable_or_directory_marker_fails_closed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            store = PersistentQuarantineStore(Path(tmp))
            store.marker_path.mkdir()
            state = store.read_state()
            self.assertTrue(state.is_quarantined)
            self.assertTrue(state.corrupted)
            self.assertIsNone(state.marker)

    def test_fsync_or_replace_failure_raises_fail_closed_and_preserves_existing_marker(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            state_dir = Path(tmp) / "state"
            good_store = PersistentQuarantineStore(state_dir)
            original = QuarantineMarker.create(
                reason="original incident",
                local_quarantine_id="local-orig",
            )
            good_store.write_marker(original)

            # 1. fsync failure
            def _boom_fsync(_fd: int) -> None:
                raise OSError("disk fsync failed")

            bad_fsync_store = PersistentQuarantineStore(state_dir, fsync_fn=_boom_fsync)
            with self.assertRaises(QuarantinePersistenceError):
                bad_fsync_store.write_marker(
                    QuarantineMarker.create(reason="new incident", local_quarantine_id="local-new")
                )

            # 2. os.replace failure
            def _boom_replace(_src: Any, _dst: Any) -> None:
                raise OSError("atomic replace failed")

            bad_replace_store = PersistentQuarantineStore(state_dir, replace_fn=_boom_replace)
            with self.assertRaises(QuarantinePersistenceError):
                bad_replace_store.write_marker(
                    QuarantineMarker.create(reason="new incident 2", local_quarantine_id="local-new-2")
                )

            # Existing marker must remain intact and no temp files left behind
            self.assertEqual([p.name for p in state_dir.iterdir()], [QUARANTINE_MARKER_FILENAME])
            reloaded = good_store.read_state()
            self.assertTrue(reloaded.is_quarantined)
            assert reloaded.marker is not None
            self.assertEqual(reloaded.marker.local_quarantine_id, "local-orig")

    def test_no_auto_clear_or_delete_method_exposed(self) -> None:
        self.assertFalse(hasattr(PersistentQuarantineStore, "clear"))
        self.assertFalse(hasattr(PersistentQuarantineStore, "delete_marker"))
        self.assertFalse(hasattr(PersistentQuarantineStore, "auto_clear"))


# ---------------------------------------------------------------------------
# 4. WorkerConfig state_dir Tests
# ---------------------------------------------------------------------------


class TestWorkerConfigStateDir(unittest.TestCase):
    def _base_env(self) -> dict[str, str]:
        return {
            "SUPABASE_URL": "https://example.supabase.co",
            "SUPABASE_SECRET_KEY": "sb_secret_test_value",
        }

    def test_resolve_default_state_dir_windows_and_non_windows(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            local_app_data = root / "LocalAppData"
            win_path = resolve_default_state_dir(
                root,
                os_name="nt",
                env={"LOCALAPPDATA": str(local_app_data)},
            )
            self.assertEqual(
                win_path,
                (local_app_data / "CurioHouse" / "worker-state").resolve(),
            )

            posix_path = resolve_default_state_dir(root, os_name="posix", env={})
            self.assertEqual(posix_path, (root / ".worker_state").resolve())

    def test_worker_state_dir_override_and_temp_root_overlap_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            custom_state = root / "persistent-state"
            env = {
                **self._base_env(),
                "WORKER_TEMP_ROOT": str(root / "tmp"),
                "WORKER_STATE_DIR": str(custom_state),
            }
            cfg = WorkerConfig.from_env(env=env, worker_root=root)
            self.assertEqual(cfg.state_dir, custom_state.resolve())

            # Inside temp_root -> MUST be rejected
            bad_env = {
                **self._base_env(),
                "WORKER_TEMP_ROOT": str(root / "tmp"),
                "WORKER_STATE_DIR": str(root / "tmp" / "nested-state"),
            }
            with self.assertRaises(ValueError):
                WorkerConfig.from_env(env=bad_env, worker_root=root)

            # Equal to temp_root -> MUST be rejected
            equal_env = {
                **self._base_env(),
                "WORKER_TEMP_ROOT": str(root / "tmp"),
                "WORKER_STATE_DIR": str(root / "tmp"),
            }
            with self.assertRaises(ValueError):
                WorkerConfig.from_env(env=equal_env, worker_root=root)

            # URL-like state_dir -> MUST be rejected
            url_env = {
                **self._base_env(),
                "WORKER_STATE_DIR": "https://evil.example/state",
            }
            with self.assertRaises(ValueError):
                WorkerConfig.from_env(env=url_env, worker_root=root)


if __name__ == "__main__":
    unittest.main()
