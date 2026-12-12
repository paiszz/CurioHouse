"""Offline unit tests for Antigravity Process Runner & Bridge (Milestone 3.4 Step 2C).

Zero `agy` CLI invocations, zero network calls, zero AI credit usage,
and zero modifications to global host or Antigravity configuration.
"""

from __future__ import annotations

import ctypes
import io
import json
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from typing import Any
from unittest import mock

from worker.src.antigravity import (
    AntigravityCliBridge,
    AntigravityGenerateRequest,
    AntigravityProcessRunner,
    AntigravityStreamParser,
    BridgeErrorCode,
    WindowsJobObjectContainment,
    create_isolated_run_dir,
    get_repository_root,
)
from worker.src.errors import ProcessTerminationError


def _make_source_env() -> dict[str, str]:
    return {
        "SystemRoot": r"C:\Windows",
        "PATH": r"C:\Windows\System32",
        "USERPROFILE": r"C:\Users\TestUser",
        "LOCALAPPDATA": r"C:\Users\TestUser\AppData\Local",
        "GEMINI_API_KEY": "AIzaSyDummyGeminiSecretKey1234567890",
        "GROQ_API_KEY": "gsk_DummyGroqSecretKey1234567890",
        "OPENROUTER_API_KEY": "sk-or-DummyOpenRouterSecret1234567890",
        "SUPABASE_SECRET_KEY": "sb_secret_DummySupabaseKey1234567890",
        "ANTIGRAVITY_CONVERSATION_ID": "conv-leak-test",
    }


def _valid_stream_bytes(
    *,
    model_reported: str | None = "gemini-4-hydrogen-low",
    structured_output: Any = ...,
    response: str = "Halo dari mock CLI.",
) -> bytes:
    init_body: dict[str, Any] = {
        "cwd": r"C:\Temp\mock",
        "tools": ["search_web", "read_file"],
        "permission_mode": "strict",
    }
    if model_reported is not None:
        init_body["model"] = model_reported
    lines = [
        json.dumps({"event": "init", "conversation_id": "c-1", "init": init_body}),
        json.dumps(
            {
                "event": "step_update",
                "step_update": {
                    "conversation_id": "c-1",
                    "step_index": 0,
                    "state": "DONE",
                    "step_type": "user_input",
                },
            }
        ),
    ]
    res_body: dict[str, Any] = {
        "conversation_id": "c-1",
        "status": "SUCCESS",
        "response": response,
        "duration_seconds": 1.25,
        "num_turns": 1,
        "usage": {"input_tokens": 100, "output_tokens": 20, "total_tokens": 120},
    }
    if structured_output is not ...:
        res_body["structured_output"] = structured_output
    lines.append(json.dumps({"event": "result", "result": res_body}))
    return ("\n".join(lines) + "\n").encode("utf-8")


def _is_windows_pid_alive(pid: int) -> bool:
    """Checks whether a Windows PID is still active using OpenProcess + GetExitCodeProcess."""
    if os.name != "nt" or pid <= 0:
        return False
    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
    STILL_ACTIVE = 259
    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
    k32.OpenProcess.restype = ctypes.c_void_p
    k32.GetExitCodeProcess.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
    k32.GetExitCodeProcess.restype = ctypes.c_int
    k32.CloseHandle.argtypes = [ctypes.c_void_p]
    k32.CloseHandle.restype = ctypes.c_int

    handle = k32.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid)
    if not handle:
        return False
    try:
        code = ctypes.c_uint32(0)
        ok = k32.GetExitCodeProcess(ctypes.c_void_p(handle), ctypes.byref(code))
        return bool(ok and code.value == STILL_ACTIVE)
    finally:
        k32.CloseHandle(ctypes.c_void_p(handle))


class _ChunkedBlockingPipe:
    """Deterministic in-memory binary pipe supporting staged chunks, errors, and blocking."""

    def __init__(
        self,
        chunks: list[bytes] | None = None,
        *,
        block_until: threading.Event | None = None,
        on_first_chunk: threading.Event | None = None,
        raise_exc: Exception | None = None,
    ) -> None:
        self._chunks = list(chunks or [])
        self._block_until = block_until
        self._on_first_chunk = on_first_chunk
        self._raise_exc = raise_exc
        self._closed = False
        self._lock = threading.Lock()
        self.read_calls = 0

    def read1(self, size: int = 4096) -> bytes:
        return self.read(size)

    def read(self, _size: int = 4096) -> bytes:
        with self._lock:
            if self._closed:
                return b""
            if self._raise_exc is not None:
                exc = self._raise_exc
                self._raise_exc = None
                raise exc
            if self._chunks:
                self.read_calls += 1
                data = self._chunks.pop(0)
                if self._on_first_chunk is not None:
                    self._on_first_chunk.set()
                return data
        if self._block_until is not None and not self._closed:
            self._block_until.wait(timeout=2.0)
        return b""

    def close(self) -> None:
        with self._lock:
            self._closed = True
        if self._block_until is not None:
            self._block_until.set()


class _FakeProcess:
    """Fake Popen object for fast, deterministic offline Runner/Bridge tests."""

    def __init__(
        self,
        *,
        stdout_chunks: list[bytes] | None = None,
        stderr_chunks: list[bytes] | None = None,
        returncode: int = 0,
        block_exit: bool = False,
        block_stdout: bool | None = None,
        refuse_kill: bool = False,
        on_start: threading.Event | None = None,
        on_first_stdout_chunk: threading.Event | None = None,
        stdout_raise: Exception | None = None,
    ) -> None:
        self.pid = 42424
        self._handle = 99999
        self._returncode: int | None = None if block_exit else returncode
        self._exit_event = threading.Event()
        if not block_exit:
            self._exit_event.set()
        self._refuse_kill = refuse_kill
        self.stdin = io.BytesIO()
        self.stdin_captured: bytes = b""
        orig_close = self.stdin.close

        def _capture_and_close() -> None:
            if not self.stdin.closed:
                self.stdin_captured = self.stdin.getvalue()
            orig_close()

        self.stdin.close = _capture_and_close  # type: ignore[method-assign]
        should_block_stdout = block_exit if block_stdout is None else block_stdout
        self.stdout = _ChunkedBlockingPipe(
            stdout_chunks,
            block_until=self._exit_event if should_block_stdout else None,
            on_first_chunk=on_first_stdout_chunk,
            raise_exc=stdout_raise,
        )
        self.stderr = _ChunkedBlockingPipe(
            stderr_chunks,
            block_until=self._exit_event if block_exit else None,
        )
        self.kill_called = False
        if on_start is not None:
            on_start.set()

    def poll(self) -> int | None:
        return self._returncode

    def finish(self, returncode: int = 0) -> None:
        self._returncode = returncode
        self._exit_event.set()
        self.stdout.close()
        self.stderr.close()

    def kill(self) -> None:
        self.kill_called = True
        if not self._refuse_kill:
            self._returncode = 1
            self._exit_event.set()
            self.stdout.close()
            self.stderr.close()

    def wait(self, timeout: float | None = None) -> int:
        self._exit_event.wait(timeout=timeout if timeout is not None else 1.0)
        if self._returncode is None:
            raise TimeoutError("Fake process still running")
        return self._returncode


class _FakeContainment:
    def __init__(
        self,
        *,
        active: bool = True,
        assign_ok: bool = True,
        resume_ok: bool = True,
        terminate_kills_proc: bool = True,
        active_processes: int | None = 0,
    ) -> None:
        self._active = active
        self._assign_ok = assign_ok
        self._resume_ok = resume_ok
        self._terminate_kills_proc = terminate_kills_proc
        self._active_processes = active_processes
        self.assigned_proc: Any = None
        self.resumed = False
        self.terminated = False
        self.closed = False

    @property
    def mode_name(self) -> str:
        return "fake_job_object_suspended"

    @property
    def is_active(self) -> bool:
        return self._active

    @property
    def creation_flags(self) -> int:
        return 0x00000204

    def assign_process(self, proc: Any) -> bool:
        self.assigned_proc = proc
        return self._assign_ok

    def resume_process(self, proc: Any) -> bool:
        if not self._resume_ok:
            return False
        self.resumed = True
        return True

    def query_active_processes(self) -> int | None:
        return self._active_processes

    def terminate_and_close(self) -> bool:
        self.terminated = True
        self.closed = True
        if self._terminate_kills_proc and self.assigned_proc is not None:
            self.assigned_proc.kill()
            self._active_processes = 0
        return self._terminate_kills_proc

    def close(self) -> None:
        self.closed = True


class _SteppingClock:
    """Deterministic clock advancing on each call to trigger timeouts without sleeping."""

    def __init__(self, step_sec: float = 0.0) -> None:
        self._now = 100.0
        self._step = step_sec
        self._lock = threading.Lock()

    def __call__(self) -> float:
        with self._lock:
            val = self._now
            self._now += self._step
            return val


class AntigravityRunnerAndBridgeTests(unittest.TestCase):
    def _make_bridge(
        self,
        *,
        popen_factory: Any = None,
        containment_factory: Any = None,
        process_tree_killer: Any = None,
        cleanup_fn: Any = None,
        which_fn: Any = None,
        clock: Any = None,
        sleep_fn: Any = None,
        max_stderr_bytes: int = 65_536,
        max_raw_stdout_bytes: int = 524_288,
        shutdown_event: threading.Event | None = None,
    ) -> AntigravityCliBridge:
        clk = clock or _SteppingClock(0.01)
        runner = AntigravityProcessRunner(
            popen_factory=popen_factory or (lambda *a, **kw: _FakeProcess()),
            containment_factory=containment_factory or (lambda: _FakeContainment()),
            process_tree_killer=process_tree_killer,
            cleanup_fn=cleanup_fn,
            clock=clk,
            sleep_fn=sleep_fn or time.sleep,
            poll_interval_sec=0.002,
            max_stderr_bytes=max_stderr_bytes,
            max_raw_stdout_bytes=max_raw_stdout_bytes,
        )
        return AntigravityCliBridge(
            executable="agy",
            process_runner=runner,
            source_env=_make_source_env(),
            which_fn=which_fn if which_fn is not None else (lambda _name: r"C:\MockTools\agy.exe"),
            clock=clk,
            shutdown_event=shutdown_event,
        )

    # 1. Executable not found
    def test_01_executable_not_found(self) -> None:
        bridge = self._make_bridge(which_fn=lambda _name: None)
        req = AntigravityGenerateRequest(prompt="Halo", model="gemini-4-hydrogen-low")
        res = bridge.generate(req)
        self.assertFalse(res.success)
        self.assertEqual(res.error_code, BridgeErrorCode.CLI_NOT_FOUND)

        models_res = bridge.list_models()
        self.assertFalse(models_res.success)
        self.assertEqual(models_res.error_code, BridgeErrorCode.CLI_NOT_FOUND)

    # 2, 3, 4, 15, 16. Args, isolated env, cwd outside repo, valid result, cleanup after exit
    def test_02_03_04_15_16_valid_generate_args_env_cwd_and_cleanup(self) -> None:
        captured: dict[str, Any] = {}
        schema = {
            "type": "object",
            "required": ["headline"],
            "additionalProperties": False,
            "properties": {"headline": {"type": "string"}},
        }
        proc_holder: dict[str, _FakeProcess] = {}

        def _fake_popen(args: list[str], **kwargs: Any) -> _FakeProcess:
            captured["args"] = list(args)
            captured["kwargs"] = dict(kwargs)
            captured["cwd_exists_during_run"] = Path(kwargs["cwd"]).is_dir()
            captured["settings_exists"] = (Path(kwargs["cwd"]) / "session_settings.json").is_file()
            captured["schema_exists"] = (Path(kwargs["cwd"]) / "schema.json").is_file()
            proc = _FakeProcess(
                stdout_chunks=[
                    _valid_stream_bytes(structured_output={"headline": "Judul Komedi"})
                ],
                returncode=0,
            )
            proc_holder["proc"] = proc
            return proc

        bridge = self._make_bridge(popen_factory=_fake_popen)
        req = AntigravityGenerateRequest(
            prompt="Buat 1 judul komedi.",
            model="gemini-4-hydrogen-low",
            effort="medium",
            json_schema=schema,
            generation_timeout_sec=45,
        )
        res = bridge.generate(req)

        self.assertTrue(res.success)
        self.assertEqual(res.content, {"headline": "Judul Komedi"})
        self.assertEqual(res.model_requested, "gemini-4-hydrogen-low")
        self.assertEqual(res.model_reported, "gemini-4-hydrogen-low")
        self.assertEqual(res.cli_duration_ms, 1250)
        self.assertTrue(res.trace_metadata["cleanup_completed"])
        self.assertFalse(res.trace_metadata["run_dir_retained"])

        args = captured["args"]
        kwargs = captured["kwargs"]
        self.assertIsInstance(args, list)
        self.assertFalse(kwargs["shell"])
        self.assertIn("--settings", args)
        self.assertIn("--model", args)
        self.assertIn("gemini-4-hydrogen-low", args)
        self.assertIn("--input-format", args)
        self.assertIn("--output-format", args)
        self.assertIn("--print-timeout", args)
        self.assertIn("45s", args)
        self.assertIn("--disable-slash-commands", args)
        self.assertIn("--sandbox", args)
        self.assertIn("--effort", args)
        self.assertIn("medium", args)
        self.assertIn("--json-schema", args)
        self.assertNotIn("-p", args)
        self.assertNotIn("Buat 1 judul komedi.", args)

        stdin_obj = json.loads(proc_holder["proc"].stdin_captured.decode("utf-8"))
        self.assertEqual(
            stdin_obj,
            {"event": "user", "message": {"content": "Buat 1 judul komedi."}},
        )

        env = kwargs["env"]
        for forbidden in (
            "GEMINI_API_KEY",
            "GROQ_API_KEY",
            "OPENROUTER_API_KEY",
            "SUPABASE_SECRET_KEY",
            "ANTIGRAVITY_CONVERSATION_ID",
        ):
            self.assertNotIn(forbidden, env)
        self.assertEqual(env["TEMP"], kwargs["cwd"])
        self.assertEqual(env["TMP"], kwargs["cwd"])

        run_dir = Path(kwargs["cwd"])
        repo_root = get_repository_root()
        with self.assertRaises(ValueError):
            run_dir.resolve().relative_to(repo_root.resolve())
        self.assertTrue(captured["cwd_exists_during_run"])
        self.assertTrue(captured["settings_exists"])
        self.assertTrue(captured["schema_exists"])
        self.assertFalse(run_dir.exists())

    def test_04b_rejects_temp_base_dir_inside_repository(self) -> None:
        repo_tmp = get_repository_root() / "worker" / "tmp"
        with self.assertRaises(ValueError):
            create_isolated_run_dir(temp_base_dir=repo_tmp)

        bridge = self._make_bridge()
        req = AntigravityGenerateRequest(
            prompt="Halo",
            model="gemini-4-hydrogen-low",
            temp_base_dir=repo_tmp,
        )
        res = bridge.generate(req)
        self.assertFalse(res.success)
        self.assertEqual(res.error_code, BridgeErrorCode.INVALID_REQUEST)

    def test_15b_model_reported_remains_none_when_cli_omits_it(self) -> None:
        bridge = self._make_bridge(
            popen_factory=lambda *a, **kw: _FakeProcess(
                stdout_chunks=[_valid_stream_bytes(model_reported=None, response="Teks OK")],
                returncode=0,
            )
        )
        req = AntigravityGenerateRequest(prompt="Halo", model="gemini-4-hydrogen-low")
        res = bridge.generate(req)
        self.assertTrue(res.success)
        self.assertEqual(res.model_requested, "gemini-4-hydrogen-low")
        self.assertIsNone(res.model_reported)

    # 5. Incremental stdout streaming into parser
    def test_05_incremental_stdout_streaming_to_parser(self) -> None:
        full_bytes = _valid_stream_bytes(response="Stream bertahap berhasil.")
        staged_chunks = [full_bytes[i : i + 11] for i in range(0, len(full_bytes), 11)]
        feed_calls = 0
        orig_feed = AntigravityStreamParser.feed_chunk

        def _counting_feed(self_parser: AntigravityStreamParser, chunk: bytes) -> None:
            nonlocal feed_calls
            feed_calls += 1
            orig_feed(self_parser, chunk)

        with mock.patch.object(AntigravityStreamParser, "feed_chunk", _counting_feed):
            bridge = self._make_bridge(
                popen_factory=lambda *a, **kw: _FakeProcess(
                    stdout_chunks=staged_chunks,
                    returncode=0,
                )
            )
            req = AntigravityGenerateRequest(prompt="Halo", model="gemini-4-hydrogen-low")
            res = bridge.generate(req)

        self.assertTrue(res.success)
        self.assertEqual(res.content, "Stream bertahap berhasil.")
        self.assertGreater(feed_calls, 5)

    # 6. Bounded and redacted stderr
    def test_06_stderr_bounded_and_redacted(self) -> None:
        secret_stderr = (
            b"WARN: GEMINI_API_KEY=AIzaSySecretKeyValue123456789012345 "
            b"Bearer supersecrettoken999 sb_secret_abcdefgh123456 "
            + (b"X" * 500)
        )
        bridge = self._make_bridge(
            popen_factory=lambda *a, **kw: _FakeProcess(
                stdout_chunks=[_valid_stream_bytes(response="OK")],
                stderr_chunks=[secret_stderr],
                returncode=0,
            ),
            max_stderr_bytes=160,
        )
        req = AntigravityGenerateRequest(prompt="Halo", model="gemini-4-hydrogen-low")
        res = bridge.generate(req)
        self.assertTrue(res.success)
        self.assertTrue(res.trace_metadata["stderr_truncated"])
        excerpt = res.trace_metadata["stderr_excerpt"]
        self.assertNotIn("AIzaSySecretKeyValue", excerpt)
        self.assertNotIn("supersecrettoken999", excerpt)
        self.assertNotIn("sb_secret_abcdefgh", excerpt)
        self.assertIn("[REDACTED]", excerpt)

    # 7. Startup timeout
    def test_07_startup_timeout(self) -> None:
        clock = _SteppingClock(step_sec=2.0)
        containment = _FakeContainment()
        bridge = self._make_bridge(
            popen_factory=lambda *a, **kw: _FakeProcess(block_exit=True),
            containment_factory=lambda: containment,
            clock=clock,
        )
        req = AntigravityGenerateRequest(
            prompt="Halo",
            model="gemini-4-hydrogen-low",
            startup_timeout_sec=3.0,
            generation_timeout_sec=20,
            outer_timeout_sec=30.0,
        )
        res = bridge.generate(req)
        self.assertFalse(res.success)
        self.assertEqual(res.error_code, BridgeErrorCode.STARTUP_TIMEOUT)
        self.assertTrue(containment.terminated)
        self.assertTrue(res.trace_metadata["cleanup_completed"])

    # 8 (L01 fixed). Deterministic execution / outer timeout using synchronization primitive
    def test_08_execution_outer_timeout(self) -> None:
        first_chunk_delivered = threading.Event()
        now = [100.0]

        def _sync_clock() -> float:
            # Stay below startup_timeout_sec until first stdout chunk is actually delivered.
            if first_chunk_delivered.is_set():
                now[0] += 6.0
            return now[0]

        init_line = (
            json.dumps(
                {
                    "event": "init",
                    "conversation_id": "c-1",
                    "init": {"model": "gemini-4-hydrogen-low", "permission_mode": "strict"},
                }
            )
            + "\n"
        ).encode("utf-8")
        containment = _FakeContainment()
        bridge = self._make_bridge(
            popen_factory=lambda *a, **kw: _FakeProcess(
                stdout_chunks=[init_line],
                block_exit=True,
                on_first_stdout_chunk=first_chunk_delivered,
            ),
            containment_factory=lambda: containment,
            clock=_sync_clock,
        )
        req = AntigravityGenerateRequest(
            prompt="Halo",
            model="gemini-4-hydrogen-low",
            startup_timeout_sec=5.0,
            generation_timeout_sec=8,
            outer_timeout_sec=10.0,
        )
        res = bridge.generate(req)
        self.assertTrue(first_chunk_delivered.is_set())
        self.assertFalse(res.success)
        self.assertEqual(res.error_code, BridgeErrorCode.OUTER_TIMEOUT)
        self.assertTrue(containment.terminated)
        self.assertTrue(res.trace_metadata["cleanup_completed"])

    # 9 (T02). Mid-flight cancellation while process is actively running
    def test_09_midflight_cancellation(self) -> None:
        started = threading.Event()
        cancel_evt = threading.Event()
        containment = _FakeContainment()

        def _trigger_cancel() -> None:
            started.wait(timeout=2.0)
            cancel_evt.set()

        trigger_thread = threading.Thread(target=_trigger_cancel, daemon=True)
        trigger_thread.start()

        bridge = self._make_bridge(
            popen_factory=lambda *a, **kw: _FakeProcess(block_exit=True, on_start=started),
            containment_factory=lambda: containment,
        )
        req = AntigravityGenerateRequest(
            prompt="Halo",
            model="gemini-4-hydrogen-low",
            cancel_event=cancel_evt,
        )
        res = bridge.generate(req)
        trigger_thread.join(timeout=1.0)
        self.assertTrue(started.is_set())
        self.assertFalse(res.success)
        self.assertEqual(res.error_code, BridgeErrorCode.CANCELLED)
        self.assertEqual(res.trace_metadata["abort_reason"], "cancelled")
        self.assertTrue(containment.terminated)

    # 10 (T02). Mid-flight lease loss (event and callback)
    def test_10_midflight_lease_loss(self) -> None:
        started = threading.Event()
        lease_evt = threading.Event()

        def _trigger_lease_loss() -> None:
            started.wait(timeout=2.0)
            lease_evt.set()

        t = threading.Thread(target=_trigger_lease_loss, daemon=True)
        t.start()

        bridge = self._make_bridge(
            popen_factory=lambda *a, **kw: _FakeProcess(block_exit=True, on_start=started),
        )
        req = AntigravityGenerateRequest(
            prompt="Halo",
            model="gemini-4-hydrogen-low",
            lease_lost_event=lease_evt,
        )
        res = bridge.generate(req)
        t.join(timeout=1.0)
        self.assertTrue(started.is_set())
        self.assertFalse(res.success)
        self.assertEqual(res.error_code, BridgeErrorCode.LEASE_LOST)

        # Also via callback flipping from True -> False after process starts
        started2 = threading.Event()
        lease_ok = [True]

        def _flip_lease() -> None:
            started2.wait(timeout=2.0)
            lease_ok[0] = False

        t2 = threading.Thread(target=_flip_lease, daemon=True)
        t2.start()

        bridge2 = self._make_bridge(
            popen_factory=lambda *a, **kw: _FakeProcess(block_exit=True, on_start=started2),
        )
        req2 = AntigravityGenerateRequest(prompt="Halo", model="gemini-4-hydrogen-low")
        res2 = bridge2.generate(req2, is_lease_valid=lambda: lease_ok[0])
        t2.join(timeout=1.0)
        self.assertTrue(started2.is_set())
        self.assertFalse(res2.success)
        self.assertEqual(res2.error_code, BridgeErrorCode.LEASE_LOST)

    # 11 (T02). Mid-flight shutdown
    def test_11_midflight_shutdown(self) -> None:
        started = threading.Event()
        shutdown_evt = threading.Event()

        def _trigger_shutdown() -> None:
            started.wait(timeout=2.0)
            shutdown_evt.set()

        t = threading.Thread(target=_trigger_shutdown, daemon=True)
        t.start()

        bridge = self._make_bridge(
            popen_factory=lambda *a, **kw: _FakeProcess(block_exit=True, on_start=started),
            shutdown_event=shutdown_evt,
        )
        req = AntigravityGenerateRequest(prompt="Halo", model="gemini-4-hydrogen-low")
        res = bridge.generate(req)
        t.join(timeout=1.0)
        self.assertTrue(started.is_set())
        self.assertFalse(res.success)
        self.assertEqual(res.error_code, BridgeErrorCode.CANCELLED)
        self.assertEqual(res.trace_metadata["abort_reason"], "shutdown")

    # M01. Pre-set cancel/shutdown/lease-loss NEVER spawns a process or creates containment
    def test_m01_preset_abort_conditions_never_spawn_process(self) -> None:
        popen_called = False
        containment_called = False

        def _no_popen(*a: Any, **kw: Any) -> _FakeProcess:
            nonlocal popen_called
            popen_called = True
            return _FakeProcess()

        def _no_containment() -> _FakeContainment:
            nonlocal containment_called
            containment_called = True
            return _FakeContainment()

        # Pre-set cancel
        cancel_evt = threading.Event()
        cancel_evt.set()
        b1 = self._make_bridge(popen_factory=_no_popen, containment_factory=_no_containment)
        r1 = b1.generate(
            AntigravityGenerateRequest(
                prompt="Halo", model="gemini-4-hydrogen-low", cancel_event=cancel_evt
            )
        )
        self.assertEqual(r1.error_code, BridgeErrorCode.CANCELLED)
        self.assertTrue(r1.trace_metadata["cleanup_completed"])

        # Pre-set shutdown
        shutdown_evt = threading.Event()
        shutdown_evt.set()
        b2 = self._make_bridge(
            popen_factory=_no_popen,
            containment_factory=_no_containment,
            shutdown_event=shutdown_evt,
        )
        r2 = b2.generate(AntigravityGenerateRequest(prompt="Halo", model="gemini-4-hydrogen-low"))
        self.assertEqual(r2.error_code, BridgeErrorCode.CANCELLED)
        self.assertEqual(r2.trace_metadata["abort_reason"], "shutdown")

        # Pre-set lease loss
        lease_evt = threading.Event()
        lease_evt.set()
        b3 = self._make_bridge(popen_factory=_no_popen, containment_factory=_no_containment)
        r3 = b3.generate(
            AntigravityGenerateRequest(
                prompt="Halo", model="gemini-4-hydrogen-low", lease_lost_event=lease_evt
            )
        )
        self.assertEqual(r3.error_code, BridgeErrorCode.LEASE_LOST)

        self.assertFalse(popen_called)
        self.assertFalse(containment_called)

    # 12. Exit code non-zero
    def test_12_exit_code_nonzero(self) -> None:
        bridge = self._make_bridge(
            popen_factory=lambda *a, **kw: _FakeProcess(
                stdout_chunks=[_valid_stream_bytes(response="OK")],
                returncode=2,
            )
        )
        req = AntigravityGenerateRequest(prompt="Halo", model="gemini-4-hydrogen-low")
        res = bridge.generate(req)
        self.assertFalse(res.success)
        self.assertEqual(res.error_code, BridgeErrorCode.CLI_ERROR)
        self.assertEqual(res.exit_code, 2)

    # 13. Parser reports malformed stream
    def test_13_malformed_stream(self) -> None:
        bridge = self._make_bridge(
            popen_factory=lambda *a, **kw: _FakeProcess(
                stdout_chunks=[b'{"event": invalid}\n'],
                returncode=0,
            )
        )
        req = AntigravityGenerateRequest(prompt="Halo", model="gemini-4-hydrogen-low")
        res = bridge.generate(req)
        self.assertFalse(res.success)
        self.assertEqual(res.error_code, BridgeErrorCode.MALFORMED_STREAM_JSON)

    # 14. Parser reports guardrail violation
    def test_14_guardrail_violation(self) -> None:
        stream = (
            "\n".join(
                [
                    json.dumps(
                        {
                            "event": "init",
                            "init": {"model": "gemini-4-hydrogen-low", "permission_mode": "strict"},
                        }
                    ),
                    json.dumps(
                        {
                            "event": "step_update",
                            "step_update": {
                                "step_index": 2,
                                "step_type": "tool",
                                "state": "DONE",
                                "tool_name": "search_web",
                            },
                        }
                    ),
                    json.dumps({"event": "result", "result": {"status": "SUCCESS", "response": "ok"}}),
                ]
            )
            + "\n"
        ).encode("utf-8")
        bridge = self._make_bridge(
            popen_factory=lambda *a, **kw: _FakeProcess(stdout_chunks=[stream], returncode=0)
        )
        req = AntigravityGenerateRequest(prompt="Halo", model="gemini-4-hydrogen-low")
        res = bridge.generate(req)
        self.assertFalse(res.success)
        self.assertEqual(res.error_code, BridgeErrorCode.GUARDRAIL_VIOLATION)
        self.assertEqual(res.tool_executed_done, ("search_web",))
        self.assertFalse(res.trace_metadata["fallback_eligible"])

    # H01. No busy-spin after stdout EOF while process is still alive
    def test_h01_no_busy_spin_after_stdout_eof_while_process_alive(self) -> None:
        sleep_calls: list[float] = []
        cancel_evt = threading.Event()

        def _counting_sleep(sec: float) -> None:
            sleep_calls.append(sec)
            if len(sleep_calls) >= 3:
                cancel_evt.set()

        # stdout closes immediately (block_stdout=False), while process stays alive (block_exit=True)
        bridge = self._make_bridge(
            popen_factory=lambda *a, **kw: _FakeProcess(
                stdout_chunks=[b""],
                block_exit=True,
                block_stdout=False,
            ),
            sleep_fn=_counting_sleep,
        )
        req = AntigravityGenerateRequest(
            prompt="Halo",
            model="gemini-4-hydrogen-low",
            cancel_event=cancel_evt,
        )
        res = bridge.generate(req)
        self.assertFalse(res.success)
        self.assertEqual(res.error_code, BridgeErrorCode.CANCELLED)
        self.assertGreaterEqual(len(sleep_calls), 3)
        self.assertTrue(all(s > 0 for s in sleep_calls))

    # H02. Guardrail violation takes priority over OUTER_TIMEOUT, CANCELLED, LEASE_LOST
    def test_h02_guardrail_violation_overrides_timeout_cancel_and_lease_lost(self) -> None:
        guardrail_streams = [
            (
                "tool_done",
                (
                    json.dumps({"event": "init", "init": {"permission_mode": "strict"}})
                    + "\n"
                    + json.dumps(
                        {
                            "event": "step_update",
                            "step_update": {
                                "step_index": 2,
                                "step_type": "tool",
                                "state": "DONE",
                                "tool_name": "search_web",
                            },
                        }
                    )
                    + "\n"
                ).encode("utf-8"),
            ),
            (
                "tool_error",
                (
                    json.dumps({"event": "init", "init": {"permission_mode": "strict"}})
                    + "\n"
                    + json.dumps(
                        {
                            "event": "step_update",
                            "step_update": {
                                "step_index": 2,
                                "step_type": "tool",
                                "state": "ERROR",
                                "tool_name": "write_file",
                                "tool_info": {
                                    "name": "write_file",
                                    "error": {"type": "TOOL_ERROR", "message": "denied"},
                                },
                            },
                        }
                    )
                    + "\n"
                ).encode("utf-8"),
            ),
            (
                "non_strict_perm",
                (
                    json.dumps({"event": "init", "init": {"permission_mode": "auto"}}) + "\n"
                ).encode("utf-8"),
            ),
        ]

        for label, payload in guardrail_streams:
            for abort_kind in ("outer_timeout", "cancelled", "lease_lost"):
                with self.subTest(guardrail=label, abort=abort_kind):
                    chunk_read = threading.Event()
                    cancel_evt = threading.Event()
                    lease_evt = threading.Event()
                    now = [100.0]

                    def _clk(
                        _kind: str = abort_kind,
                        _evt: threading.Event = chunk_read,
                        _now: list[float] = now,
                    ) -> float:
                        if _kind == "outer_timeout" and _evt.is_set():
                            _now[0] += 6.0
                        return _now[0]

                    def _trigger(
                        _kind: str = abort_kind,
                        _ready: threading.Event = chunk_read,
                        _c: threading.Event = cancel_evt,
                        _l: threading.Event = lease_evt,
                    ) -> None:
                        _ready.wait(timeout=2.0)
                        # Yield briefly so parser processes the delivered chunk before abort
                        time.sleep(0.01)
                        if _kind == "cancelled":
                            _c.set()
                        elif _kind == "lease_lost":
                            _l.set()

                    t = threading.Thread(target=_trigger, daemon=True)
                    t.start()

                    bridge = self._make_bridge(
                        popen_factory=lambda *a, _p=payload, _r=chunk_read, **kw: _FakeProcess(
                            stdout_chunks=[_p],
                            block_exit=True,
                            on_first_stdout_chunk=_r,
                        ),
                        clock=_clk,
                    )
                    req = AntigravityGenerateRequest(
                        prompt="Halo",
                        model="gemini-4-hydrogen-low",
                        startup_timeout_sec=5.0,
                        generation_timeout_sec=8,
                        outer_timeout_sec=10.0,
                        cancel_event=cancel_evt,
                        lease_lost_event=lease_evt,
                    )
                    res = bridge.generate(req)
                    t.join(timeout=1.0)
                    self.assertFalse(res.success)
                    self.assertEqual(res.error_code, BridgeErrorCode.GUARDRAIL_VIOLATION)
                    self.assertEqual(res.trace_metadata["original_abort_code"], abort_kind)
                    self.assertFalse(res.trace_metadata["fallback_eligible"])

        # Exception: TERMINATION_FAILED still takes precedence over GUARDRAIL_VIOLATION
        captured_cwd: list[Path] = []
        chunk_read = threading.Event()
        cancel_evt = threading.Event()

        def _cancel_after_read() -> None:
            chunk_read.wait(timeout=2.0)
            time.sleep(0.01)
            cancel_evt.set()

        t_term = threading.Thread(target=_cancel_after_read, daemon=True)
        t_term.start()

        def _stubborn_popen(args: list[str], **kwargs: Any) -> _FakeProcess:
            captured_cwd.append(Path(kwargs["cwd"]))
            return _FakeProcess(
                stdout_chunks=[guardrail_streams[0][1]],
                block_exit=True,
                refuse_kill=True,
                on_first_stdout_chunk=chunk_read,
            )

        bridge_term = self._make_bridge(
            popen_factory=_stubborn_popen,
            containment_factory=lambda: _FakeContainment(terminate_kills_proc=False),
            process_tree_killer=lambda _p: (_ for _ in ()).throw(
                ProcessTerminationError("stubborn")
            ),
        )
        res_term = bridge_term.generate(
            AntigravityGenerateRequest(
                prompt="Halo", model="gemini-4-hydrogen-low", cancel_event=cancel_evt
            )
        )
        t_term.join(timeout=1.0)
        self.assertEqual(res_term.error_code, BridgeErrorCode.TERMINATION_FAILED)
        self.assertFalse(res_term.trace_metadata["fallback_eligible"])
        if captured_cwd:
            shutil.rmtree(captured_cwd[0], ignore_errors=True)

    # M02. Unexpected stdout reader exception fails closed even when exit code is 0
    def test_m02_stdout_reader_exception_fails_closed(self) -> None:
        bridge = self._make_bridge(
            popen_factory=lambda *a, **kw: _FakeProcess(
                returncode=0,
                stdout_raise=OSError("simulated pipe read failure"),
            )
        )
        req = AntigravityGenerateRequest(prompt="Halo", model="gemini-4-hydrogen-low")
        res = bridge.generate(req)
        self.assertFalse(res.success)
        self.assertEqual(res.error_code, BridgeErrorCode.CLI_ERROR)
        self.assertEqual(res.trace_metadata["abort_reason"], "stdout_reader_error")

    # 17 (T01). Cleanup occurs strictly AFTER process has actually exited
    def test_17_cleanup_occurs_strictly_after_process_exits(self) -> None:
        timeline: list[str] = []
        started = threading.Event()
        proc_ref: list[_FakeProcess] = []

        def _fake_popen(args: list[str], **kwargs: Any) -> _FakeProcess:
            p = _FakeProcess(
                stdout_chunks=[_valid_stream_bytes(response="Selesai tertunda")],
                block_exit=True,
                on_start=started,
            )
            proc_ref.append(p)
            return p

        def _ordered_cleanup(path: Path) -> None:
            self.assertIsNotNone(proc_ref[0].poll())
            timeline.append("cleanup_called")
            shutil.rmtree(path, ignore_errors=False)

        def _delayed_finish() -> None:
            started.wait(timeout=2.0)
            time.sleep(0.02)
            timeline.append("process_exited")
            proc_ref[0].finish(0)

        t = threading.Thread(target=_delayed_finish, daemon=True)
        t.start()

        bridge = self._make_bridge(popen_factory=_fake_popen, cleanup_fn=_ordered_cleanup)
        req = AntigravityGenerateRequest(prompt="Halo", model="gemini-4-hydrogen-low")
        res = bridge.generate(req)
        t.join(timeout=1.0)

        self.assertTrue(res.success)
        self.assertEqual(timeline, ["process_exited", "cleanup_called"])

    # 18. Process tree termination failure retains run_dir and returns TERMINATION_FAILED
    def test_18_termination_failure_retains_run_dir_and_returns_termination_failed(self) -> None:
        captured_cwd: list[Path] = []
        cleanup_called = False
        started = threading.Event()
        cancel_evt = threading.Event()

        def _track_cleanup(path: Path) -> None:
            nonlocal cleanup_called
            cleanup_called = True
            shutil.rmtree(path, ignore_errors=False)

        def _fake_popen(args: list[str], **kwargs: Any) -> _FakeProcess:
            captured_cwd.append(Path(kwargs["cwd"]))
            return _FakeProcess(block_exit=True, refuse_kill=True, on_start=started)

        def _trigger() -> None:
            started.wait(timeout=2.0)
            cancel_evt.set()

        t = threading.Thread(target=_trigger, daemon=True)
        t.start()

        bridge = self._make_bridge(
            popen_factory=_fake_popen,
            containment_factory=lambda: _FakeContainment(terminate_kills_proc=False),
            process_tree_killer=lambda _p: (_ for _ in ()).throw(
                ProcessTerminationError("Simulated stubborn process tree")
            ),
            cleanup_fn=_track_cleanup,
        )
        req = AntigravityGenerateRequest(
            prompt="Halo",
            model="gemini-4-hydrogen-low",
            cancel_event=cancel_evt,
        )
        res = bridge.generate(req)
        t.join(timeout=1.0)
        self.assertFalse(res.success)
        self.assertEqual(res.error_code, BridgeErrorCode.TERMINATION_FAILED)
        self.assertFalse(cleanup_called)
        self.assertFalse(res.trace_metadata["cleanup_completed"])
        self.assertTrue(res.trace_metadata["run_dir_retained"])
        self.assertEqual(len(captured_cwd), 1)
        self.assertTrue(captured_cwd[0].exists())
        shutil.rmtree(captured_cwd[0], ignore_errors=True)

    # 19. No process resumed when Job Object assignment fails (fail-closed)
    def test_19_job_object_assignment_failure_aborts_without_resuming(self) -> None:
        proc_holder: list[_FakeProcess] = []
        containment = _FakeContainment(active=True, assign_ok=False)

        def _fake_popen(args: list[str], **kwargs: Any) -> _FakeProcess:
            proc = _FakeProcess(block_exit=True)
            proc_holder.append(proc)
            return proc

        bridge = self._make_bridge(
            popen_factory=_fake_popen,
            containment_factory=lambda: containment,
        )
        req = AntigravityGenerateRequest(prompt="Halo", model="gemini-4-hydrogen-low")
        res = bridge.generate(req)

        self.assertFalse(res.success)
        self.assertEqual(res.error_code, BridgeErrorCode.JOB_ASSIGN_FAILED)
        self.assertFalse(containment.resumed)
        self.assertTrue(containment.terminated)
        self.assertTrue(proc_holder[0].kill_called)
        self.assertTrue(res.trace_metadata["cleanup_completed"])

    # T03. Resume failure aborts fail-closed
    def test_19b_resume_process_failure_aborts_fail_closed(self) -> None:
        proc_holder: list[_FakeProcess] = []
        containment = _FakeContainment(active=True, assign_ok=True, resume_ok=False)

        def _fake_popen(args: list[str], **kwargs: Any) -> _FakeProcess:
            proc = _FakeProcess(block_exit=True)
            proc_holder.append(proc)
            return proc

        bridge = self._make_bridge(
            popen_factory=_fake_popen,
            containment_factory=lambda: containment,
        )
        req = AntigravityGenerateRequest(prompt="Halo", model="gemini-4-hydrogen-low")
        res = bridge.generate(req)

        self.assertFalse(res.success)
        self.assertEqual(res.error_code, BridgeErrorCode.JOB_ASSIGN_FAILED)
        self.assertEqual(res.trace_metadata["abort_reason"], "resume_failed")
        self.assertFalse(containment.resumed)
        self.assertTrue(containment.terminated)
        self.assertTrue(proc_holder[0].kill_called)
        self.assertTrue(res.trace_metadata["cleanup_completed"])

    # 20. No process launched when containment is unavailable (fail-closed)
    def test_20_no_process_launched_when_containment_unavailable(self) -> None:
        popen_called = False

        def _should_not_run(*args: Any, **kwargs: Any) -> _FakeProcess:
            nonlocal popen_called
            popen_called = True
            return _FakeProcess()

        bridge_a = self._make_bridge(
            popen_factory=_should_not_run,
            containment_factory=lambda: _FakeContainment(active=False),
        )
        req = AntigravityGenerateRequest(prompt="Halo", model="gemini-4-hydrogen-low")
        res_a = bridge_a.generate(req)
        self.assertFalse(res_a.success)
        self.assertEqual(res_a.error_code, BridgeErrorCode.JOB_ASSIGN_FAILED)
        self.assertFalse(popen_called)
        self.assertTrue(res_a.trace_metadata["cleanup_completed"])

        bridge_b = self._make_bridge(
            popen_factory=_should_not_run,
            containment_factory=lambda: WindowsJobObjectContainment(os_name="posix"),
        )
        res_b = bridge_b.generate(req)
        self.assertFalse(res_b.success)
        self.assertEqual(res_b.error_code, BridgeErrorCode.JOB_ASSIGN_FAILED)
        self.assertFalse(popen_called)

    # T03. list_models() happy path AND all error paths
    def test_list_models_parses_tsv_and_handles_all_error_paths(self) -> None:
        # Happy path
        tsv = (
            b"gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)\n"
            b"gemini-4-carbon-low\tGemini 4 Carbon (Low)\n"
        )
        bridge_ok = self._make_bridge(
            popen_factory=lambda *a, **kw: _FakeProcess(stdout_chunks=[tsv], returncode=0)
        )
        res_ok = bridge_ok.list_models()
        self.assertTrue(res_ok.success)
        self.assertEqual(len(res_ok.models), 2)
        self.assertEqual(res_ok.models[0].slug, "gemini-4-hydrogen-low")

        # Invalid timeout_sec
        for bad_t in (0, -5, True):
            res_bad_t = bridge_ok.list_models(timeout_sec=bad_t)  # type: ignore[arg-type]
            self.assertFalse(res_bad_t.success)
            self.assertEqual(res_bad_t.error_code, BridgeErrorCode.INVALID_REQUEST)

        # Non-zero exit code
        bridge_err = self._make_bridge(
            popen_factory=lambda *a, **kw: _FakeProcess(stdout_chunks=[tsv], returncode=1)
        )
        res_err = bridge_err.list_models()
        self.assertFalse(res_err.success)
        self.assertEqual(res_err.error_code, BridgeErrorCode.CLI_ERROR)

        # Empty stdout
        bridge_empty = self._make_bridge(
            popen_factory=lambda *a, **kw: _FakeProcess(stdout_chunks=[b"\n  \n"], returncode=0)
        )
        res_empty = bridge_empty.list_models()
        self.assertFalse(res_empty.success)
        self.assertEqual(res_empty.error_code, BridgeErrorCode.CLI_ERROR)

        # Truncated stdout -> OUTPUT_TOO_LARGE
        bridge_trunc = self._make_bridge(
            popen_factory=lambda *a, **kw: _FakeProcess(
                stdout_chunks=[b"gemini-4-hydrogen-low\t" + b"X" * 200],
                returncode=0,
            ),
            max_raw_stdout_bytes=64,
        )
        res_trunc = bridge_trunc.list_models()
        self.assertFalse(res_trunc.success)
        self.assertEqual(res_trunc.error_code, BridgeErrorCode.OUTPUT_TOO_LARGE)

    @unittest.skipUnless(os.name == "nt", "Real Windows Job Object smoke test runs only on Windows")
    def test_windows_job_object_suspended_assign_resume_with_python_dummy(self) -> None:
        """Verifies real Win32 CREATE_SUSPENDED -> AssignProcessToJobObject -> ResumeThread
        using a tiny Python dummy subprocess (ZERO `agy`, ZERO AI credits).
        """
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "dummy_run"
            run_dir.mkdir()
            runner = AntigravityProcessRunner()
            outcome = runner.run(
                [sys.executable, "-c", "import sys; sys.stdout.write('ok\\n')"],
                cwd=run_dir,
                env=dict(os.environ),
                startup_timeout_sec=10.0,
                outer_timeout_sec=15.0,
                cleanup_run_dir=True,
            )
            self.assertIsNone(outcome.abort_code)
            self.assertEqual(outcome.exit_code, 0)
            self.assertEqual(outcome.raw_stdout_bytes.strip(), b"ok")
            self.assertEqual(outcome.containment_mode, "windows_job_object_suspended")
            self.assertTrue(outcome.cleanup_completed)
            self.assertFalse(run_dir.exists())

    @unittest.skipUnless(os.name == "nt", "Real Windows Job Object descendant test runs only on Windows")
    def test_h03_windows_job_object_terminates_parent_and_child_before_cleanup(self) -> None:
        """Verifies real Windows Job Object kills BOTH dummy Python parent AND child
        before `run_dir` is cleaned up (ZERO `agy`, ZERO AI credits).
        """
        parent_script = (
            "import os, subprocess, sys, time; "
            "c = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)']); "
            "sys.stdout.write(f'{os.getpid()},{c.pid}\\n'); "
            "sys.stdout.flush(); "
            "time.sleep(30)"
        )
        pids_seen: list[tuple[int, int]] = []
        cancel_evt = threading.Event()
        cleanup_verified_dead: list[bool] = []

        class _PidTriggerParser(AntigravityStreamParser):
            def feed_chunk(self, chunk: bytes) -> None:
                text = chunk.decode("utf-8", errors="replace").strip()
                if "," in text and not pids_seen:
                    p_str, c_str = text.splitlines()[0].split(",", 1)
                    pids_seen.append((int(p_str), int(c_str)))
                    cancel_evt.set()

        def _verify_dead_then_cleanup(path: Path) -> None:
            if pids_seen:
                parent_pid, child_pid = pids_seen[0]
                cleanup_verified_dead.append(
                    (not _is_windows_pid_alive(parent_pid))
                    and (not _is_windows_pid_alive(child_pid))
                )
            shutil.rmtree(path, ignore_errors=False)

        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "tree_kill_run"
            run_dir.mkdir()
            runner = AntigravityProcessRunner(cleanup_fn=_verify_dead_then_cleanup)
            outcome = runner.run(
                [sys.executable, "-c", parent_script],
                cwd=run_dir,
                env=dict(os.environ),
                stream_parser=_PidTriggerParser(),
                startup_timeout_sec=10.0,
                outer_timeout_sec=15.0,
                cancel_event=cancel_evt,
                cleanup_run_dir=True,
            )

            self.assertEqual(outcome.abort_code, BridgeErrorCode.CANCELLED)
            self.assertEqual(len(pids_seen), 1)
            self.assertEqual(cleanup_verified_dead, [True])
            self.assertTrue(outcome.cleanup_completed)
            self.assertFalse(run_dir.exists())


class CleanupRetryAndActiveProcessesTests(unittest.TestCase):
    """Dedicated offline tests for Step 2D Revision Perbaikan B (`_safe_cleanup` retry & ActiveProcesses)."""

    def test_01_first_permission_error_retries_and_succeeds_on_second(self) -> None:
        attempts = 0
        sleeps: list[float] = []

        def _flaky_cleanup(path: Path) -> None:
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise PermissionError("transient lock")
            shutil.rmtree(path, ignore_errors=False)

        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run_1"
            run_dir.mkdir()
            runner = AntigravityProcessRunner(
                popen_factory=lambda *a, **kw: _FakeProcess(
                    stdout_chunks=[_valid_stream_bytes()], returncode=0
                ),
                containment_factory=lambda: _FakeContainment(active_processes=0),
                cleanup_fn=_flaky_cleanup,
                sleep_fn=sleeps.append,
            )
            outcome = runner.run(
                ["agy", "models"],
                cwd=run_dir,
                env=_make_source_env(),
                cleanup_run_dir=True,
            )
            self.assertTrue(outcome.cleanup_completed)
            self.assertFalse(outcome.run_dir_retained)
            self.assertIsNone(outcome.cleanup_error)
            self.assertEqual(attempts, 2)
            self.assertEqual(sleeps, [0.05])
            self.assertFalse(run_dir.exists())

    def test_02_two_permission_errors_succeed_on_third_attempt(self) -> None:
        attempts = 0
        sleeps: list[float] = []

        def _flaky_cleanup(path: Path) -> None:
            nonlocal attempts
            attempts += 1
            if attempts < 3:
                raise PermissionError("transient lock")
            shutil.rmtree(path, ignore_errors=False)

        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run_2"
            run_dir.mkdir()
            runner = AntigravityProcessRunner(
                popen_factory=lambda *a, **kw: _FakeProcess(
                    stdout_chunks=[_valid_stream_bytes()], returncode=0
                ),
                containment_factory=lambda: _FakeContainment(active_processes=0),
                cleanup_fn=_flaky_cleanup,
                sleep_fn=sleeps.append,
            )
            outcome = runner.run(
                ["agy", "models"],
                cwd=run_dir,
                env=_make_source_env(),
                cleanup_run_dir=True,
            )
            self.assertTrue(outcome.cleanup_completed)
            self.assertFalse(outcome.run_dir_retained)
            self.assertEqual(attempts, 3)
            self.assertEqual(sleeps, [0.05, 0.05])
            self.assertFalse(run_dir.exists())

    def test_03_all_three_permission_errors_fail_and_retain_directory(self) -> None:
        attempts = 0
        sleeps: list[float] = []

        def _always_perm_err(_path: Path) -> None:
            nonlocal attempts
            attempts += 1
            raise PermissionError("persistent lock")

        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run_3"
            run_dir.mkdir()
            runner = AntigravityProcessRunner(
                popen_factory=lambda *a, **kw: _FakeProcess(
                    stdout_chunks=[_valid_stream_bytes()], returncode=0
                ),
                containment_factory=lambda: _FakeContainment(active_processes=0),
                cleanup_fn=_always_perm_err,
                sleep_fn=sleeps.append,
            )
            outcome = runner.run(
                ["agy", "models"],
                cwd=run_dir,
                env=_make_source_env(),
                cleanup_run_dir=True,
            )
            self.assertFalse(outcome.cleanup_completed)
            self.assertTrue(outcome.run_dir_retained)
            self.assertIsNotNone(outcome.cleanup_error)
            self.assertIn("PermissionError", outcome.cleanup_error or "")
            self.assertEqual(attempts, 3)
            self.assertEqual(sleeps, [0.05, 0.05])
            self.assertTrue(run_dir.exists())

    def test_04_non_permission_error_is_not_retried(self) -> None:
        attempts = 0
        sleeps: list[float] = []

        def _io_error(_path: Path) -> None:
            nonlocal attempts
            attempts += 1
            raise OSError("non-permission disk failure")

        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run_4"
            run_dir.mkdir()
            runner = AntigravityProcessRunner(
                popen_factory=lambda *a, **kw: _FakeProcess(
                    stdout_chunks=[_valid_stream_bytes()], returncode=0
                ),
                containment_factory=lambda: _FakeContainment(active_processes=0),
                cleanup_fn=_io_error,
                sleep_fn=sleeps.append,
            )
            outcome = runner.run(
                ["agy", "models"],
                cwd=run_dir,
                env=_make_source_env(),
                cleanup_run_dir=True,
            )
            self.assertFalse(outcome.cleanup_completed)
            self.assertTrue(outcome.run_dir_retained)
            self.assertEqual(attempts, 1)
            self.assertEqual(sleeps, [])
            self.assertTrue(run_dir.exists())

    def test_05_can_delete_false_skips_deletion(self) -> None:
        called = False

        def _should_not_run(_path: Path) -> None:
            nonlocal called
            called = True

        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run_5"
            run_dir.mkdir()
            runner = AntigravityProcessRunner(cleanup_fn=_should_not_run)
            done, retained, err = runner._safe_cleanup(
                run_dir, can_delete=False, should_cleanup=True
            )
            self.assertFalse(called)
            self.assertFalse(done)
            self.assertTrue(retained)
            self.assertIsNone(err)
            self.assertTrue(run_dir.exists())

    def test_06_process_still_alive_skips_cleanup(self) -> None:
        cleanup_calls = 0
        started = threading.Event()
        cancel_evt = threading.Event()

        def _track(_path: Path) -> None:
            nonlocal cleanup_calls
            cleanup_calls += 1

        def _trigger() -> None:
            started.wait(timeout=2.0)
            cancel_evt.set()

        t = threading.Thread(target=_trigger, daemon=True)
        t.start()

        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run_6"
            run_dir.mkdir()
            runner = AntigravityProcessRunner(
                popen_factory=lambda *a, **kw: _FakeProcess(
                    block_exit=True, refuse_kill=True, on_start=started
                ),
                containment_factory=lambda: _FakeContainment(terminate_kills_proc=False),
                process_tree_killer=lambda _p: (_ for _ in ()).throw(
                    ProcessTerminationError("still alive")
                ),
                cleanup_fn=_track,
            )
            outcome = runner.run(
                ["agy", "models"],
                cwd=run_dir,
                env=_make_source_env(),
                cancel_event=cancel_evt,
                cleanup_run_dir=True,
            )
            t.join(timeout=1.0)
            self.assertEqual(outcome.abort_code, BridgeErrorCode.TERMINATION_FAILED)
            self.assertEqual(cleanup_calls, 0)
            self.assertFalse(outcome.cleanup_completed)
            self.assertTrue(outcome.run_dir_retained)
            self.assertTrue(run_dir.exists())

    def test_07_active_or_unverified_descendants_skip_cleanup(self) -> None:
        for active_val in (1, None):
            with self.subTest(active_processes=active_val):
                cleanup_calls = 0

                def _track(_path: Path) -> None:
                    nonlocal cleanup_calls
                    cleanup_calls += 1

                with tempfile.TemporaryDirectory() as tmp:
                    run_dir = Path(tmp) / f"run_7_{active_val}"
                    run_dir.mkdir()
                    runner = AntigravityProcessRunner(
                        popen_factory=lambda *a, **kw: _FakeProcess(
                            stdout_chunks=[_valid_stream_bytes()], returncode=0
                        ),
                        containment_factory=lambda _a=active_val: _FakeContainment(
                            active_processes=_a, terminate_kills_proc=False
                        ),
                        process_tree_killer=lambda _p: (_ for _ in ()).throw(
                            ProcessTerminationError("descendant unverified")
                        ),
                        cleanup_fn=_track,
                    )
                    outcome = runner.run(
                        ["agy", "models"],
                        cwd=run_dir,
                        env=_make_source_env(),
                        cleanup_run_dir=True,
                    )
                    self.assertEqual(outcome.abort_code, BridgeErrorCode.TERMINATION_FAILED)
                    self.assertEqual(cleanup_calls, 0)
                    self.assertFalse(outcome.cleanup_completed)
                    self.assertTrue(outcome.run_dir_retained)
                    self.assertTrue(run_dir.exists())

    def test_08_cleanup_runs_strictly_after_process_and_descendant_verified_stopped(self) -> None:
        timeline: list[str] = []
        started = threading.Event()
        proc_holder: list[_FakeProcess] = []

        class _OrderedContainment(_FakeContainment):
            def query_active_processes(self) -> int | None:
                timeline.append("descendants_verified_zero")
                return 0

        def _fake_popen(*a: Any, **kw: Any) -> _FakeProcess:
            p = _FakeProcess(
                stdout_chunks=[_valid_stream_bytes()],
                block_exit=True,
                on_start=started,
            )
            proc_holder.append(p)
            return p

        def _ordered_cleanup(path: Path) -> None:
            self.assertIsNotNone(proc_holder[0].poll())
            timeline.append("cleanup_called")
            shutil.rmtree(path, ignore_errors=False)

        def _finish_soon() -> None:
            started.wait(timeout=2.0)
            time.sleep(0.01)
            timeline.append("process_exited")
            proc_holder[0].finish(0)

        t = threading.Thread(target=_finish_soon, daemon=True)
        t.start()

        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp) / "run_8"
            run_dir.mkdir()
            runner = AntigravityProcessRunner(
                popen_factory=_fake_popen,
                containment_factory=lambda: _OrderedContainment(),
                cleanup_fn=_ordered_cleanup,
            )
            outcome = runner.run(
                ["agy", "models"],
                cwd=run_dir,
                env=_make_source_env(),
                cleanup_run_dir=True,
            )
            t.join(timeout=1.0)
            self.assertIsNone(outcome.abort_code)
            self.assertTrue(outcome.cleanup_completed)
            self.assertEqual(
                timeline,
                ["process_exited", "descendants_verified_zero", "cleanup_called"],
            )


class DefaultModelBridgeTests(unittest.TestCase):
    """Milestone 3.5B.3 Option A tests: DEFAULT model omits `--model` CLI flag."""

    def test_default_model_omits_model_flag_case_insensitively(self) -> None:
        from worker.src.antigravity.bridge import build_generate_cli_args

        settings_path = Path("C:/tmp/settings.json")
        for raw_model in ("DEFAULT", "default", "Default"):
            with self.subTest(model=raw_model):
                req = AntigravityGenerateRequest(prompt="Halo", model=raw_model)
                args = build_generate_cli_args("agy", settings_path=settings_path, request=req)
                self.assertNotIn("--model", args)
                self.assertIn("--settings", args)
                self.assertIn("--input-format", args)
                self.assertIn("--output-format", args)
                self.assertIn("--print-timeout", args)
                self.assertIn("--disable-slash-commands", args)
                self.assertIn("--sandbox", args)

    def test_explicit_model_preserves_model_flag_and_all_other_args(self) -> None:
        from worker.src.antigravity.bridge import build_generate_cli_args

        settings_path = Path("C:/tmp/settings.json")
        req = AntigravityGenerateRequest(
            prompt="Halo", model="gemini-4-hydrogen-low", effort="medium"
        )
        args = build_generate_cli_args("agy", settings_path=settings_path, request=req)
        idx = args.index("--model")
        self.assertEqual(args[idx + 1], "gemini-4-hydrogen-low")
        self.assertIn("--effort", args)
        self.assertIn("--sandbox", args)

    def test_bridge_generate_default_model_preserves_model_requested_without_fabricating_reported(
        self,
    ) -> None:
        captured_args: list[list[str]] = []

        def _fake_popen(args: list[str], **_kw: Any) -> _FakeProcess:
            captured_args.append(list(args))
            # init event intentionally omits `model` to verify model_reported stays None
            stream = (
                json.dumps({"event": "init", "init": {"permission_mode": "strict"}})
                + "\n"
                + json.dumps(
                    {
                        "event": "result",
                        "result": {"status": "SUCCESS", "response": "ok"},
                    }
                )
                + "\n"
            ).encode("utf-8")
            return _FakeProcess(stdout_chunks=[stream], returncode=0)

        with tempfile.TemporaryDirectory() as tmp:
            bridge = AntigravityCliBridge(
                executable="agy",
                process_runner=AntigravityProcessRunner(
                    popen_factory=_fake_popen,
                    containment_factory=lambda: _FakeContainment(),
                ),
                source_env=_make_source_env(),
                temp_base_dir=Path(tmp),
                which_fn=lambda name: "C:\\Tools\\agy.exe" if name == "agy" else None,
            )
            req = AntigravityGenerateRequest(prompt="Halo", model="DEFAULT")
            res = bridge.generate(req)
            self.assertTrue(res.success)
            self.assertEqual(res.model_requested, "DEFAULT")
            self.assertIsNone(res.model_reported)
            self.assertEqual(len(captured_args), 1)
            self.assertNotIn("--model", captured_args[0])


if __name__ == "__main__":
    unittest.main()
