"""Subprocess execution and Windows process-tree containment for Antigravity CLI (Step 2C).

Security & honesty notes:
- Always executes with `shell=False` and an argument list (never shell strings).
- Resolves `agy` via explicit path or `shutil.which` (never hardcoded user paths).
- Runs with an isolated temporary `cwd` strictly outside the CurioHouse repository
  and outside global `~/.gemini/`.
- Uses strict allowlist environment built by `env_builder.py` (never `os.environ.copy()`).
- Enforces Windows Job Object containment (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`)
  via suspended process creation (`CREATE_SUSPENDED` -> `AssignProcessToJobObject`
  -> `ResumeThread`), failing closed if containment is unavailable or assignment
  fails. Uses isolated `ctypes.WinDLL("kernel32", use_last_error=True)` with
  explicit 64-bit-safe `argtypes`/`restype` declarations and verifies
  `JobObjectBasicAccountingInformation.ActiveProcesses == 0` before confirming
  termination and cleaning up `run_dir`.
- HONEST LIMITATION: Windows Job Object provides process-tree containment ONLY;
  it does NOT provide a filesystem or network sandbox.
- Retains the temporary run directory and returns `TERMINATION_FAILED` if process
  or descendant termination cannot be confirmed cleanly.
"""

from __future__ import annotations

import ctypes
import logging
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Mapping, Protocol

from worker.src.antigravity.stream_parser import AntigravityStreamParser
from worker.src.antigravity.types import BridgeErrorCode
from worker.src.errors import ProcessTerminationError
from worker.src.logging_utils import redact_secrets

_LOGGER = logging.getLogger("curiohouse.worker")

_URL_PREFIXES = ("http://", "https://", "file://", "storage://", "data:")
_EXTRA_SECRET_PATTERNS = (
    re.compile(r"AIza[0-9A-Za-z_\-]{20,}"),
    re.compile(r"gsk_[0-9A-Za-z_\-]{16,}"),
    re.compile(r"sk-or-[0-9A-Za-z_\-]{16,}"),
    re.compile(r"\bsk-[0-9A-Za-z_\-]{20,}"),
)

# Win32 constants for Job Object + suspended creation + thread resume + accounting
_CREATE_NEW_PROCESS_GROUP = 0x00000200
_CREATE_SUSPENDED = 0x00000004
_JOB_OBJECT_BASIC_ACCOUNTING_INFO_CLASS = 1
_JOB_OBJECT_EXTENDED_LIMIT_INFO_CLASS = 9
_JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000
_TH32CS_SNAPTHREAD = 0x00000004
_THREAD_SUSPEND_RESUME = 0x0002
_INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value
_RESUME_THREAD_ERROR = 0xFFFFFFFF

DEFAULT_MAX_STDERR_BYTES = 65_536
DEFAULT_MAX_STDERR_EXCERPT_CHARS = 2_000
DEFAULT_MAX_RAW_STDOUT_BYTES = 524_288
DEFAULT_POLL_INTERVAL_SEC = 0.02
DEFAULT_TERMINATE_WAIT_SEC = 3.0
DEFAULT_THREAD_JOIN_TIMEOUT_SEC = 2.0
DEFAULT_CLEANUP_MAX_ATTEMPTS = 3
DEFAULT_CLEANUP_RETRY_DELAY_SEC = 0.05

PopenFactory = Callable[..., Any]
WhichFn = Callable[[str], str | None]
ClockFn = Callable[[], float]
SleepFn = Callable[[float], None]
LeaseCheckCallback = Callable[[], bool]
ProcessTreeKiller = Callable[[Any], None]
CleanupFn = Callable[[Path], None]


class AgyExecutableNotFoundError(FileNotFoundError):
    """Raised when the Antigravity CLI executable cannot be resolved."""


class ProcessContainment(Protocol):
    """Protocol for OS-level process-tree containment (e.g. Windows Job Object)."""

    @property
    def mode_name(self) -> str: ...

    @property
    def is_active(self) -> bool: ...

    @property
    def creation_flags(self) -> int: ...

    def assign_process(self, proc: Any) -> bool: ...

    def resume_process(self, proc: Any) -> bool: ...

    def query_active_processes(self) -> int | None: ...

    def terminate_and_close(self) -> bool: ...

    def close(self) -> None: ...


ContainmentFactory = Callable[[], ProcessContainment]


class _IO_COUNTERS(ctypes.Structure):
    _fields_ = [
        ("ReadOperationCount", ctypes.c_uint64),
        ("WriteOperationCount", ctypes.c_uint64),
        ("OtherOperationCount", ctypes.c_uint64),
        ("ReadTransferCount", ctypes.c_uint64),
        ("WriteTransferCount", ctypes.c_uint64),
        ("OtherTransferCount", ctypes.c_uint64),
    ]


class _JOBOBJECT_BASIC_LIMIT_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("PerProcessUserTimeLimit", ctypes.c_int64),
        ("PerJobUserTimeLimit", ctypes.c_int64),
        ("LimitFlags", ctypes.c_uint32),
        ("MinimumWorkingSetSize", ctypes.c_size_t),
        ("MaximumWorkingSetSize", ctypes.c_size_t),
        ("ActiveProcessLimit", ctypes.c_uint32),
        ("Affinity", ctypes.c_size_t),
        ("PriorityClass", ctypes.c_uint32),
        ("SchedulingClass", ctypes.c_uint32),
    ]


class _JOBOBJECT_EXTENDED_LIMIT_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("BasicLimitInformation", _JOBOBJECT_BASIC_LIMIT_INFORMATION),
        ("IoInfo", _IO_COUNTERS),
        ("ProcessMemoryLimit", ctypes.c_size_t),
        ("JobMemoryLimit", ctypes.c_size_t),
        ("PeakProcessMemoryUsed", ctypes.c_size_t),
        ("PeakJobMemoryUsed", ctypes.c_size_t),
    ]


class _JOBOBJECT_BASIC_ACCOUNTING_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("TotalUserTime", ctypes.c_int64),
        ("TotalKernelTime", ctypes.c_int64),
        ("ThisPeriodTotalUserTime", ctypes.c_int64),
        ("ThisPeriodTotalKernelTime", ctypes.c_int64),
        ("TotalPageFaultCount", ctypes.c_uint32),
        ("TotalProcesses", ctypes.c_uint32),
        ("ActiveProcesses", ctypes.c_uint32),
        ("TotalTerminatedProcesses", ctypes.c_uint32),
    ]


class _THREADENTRY32(ctypes.Structure):
    _fields_ = [
        ("dwSize", ctypes.c_uint32),
        ("cntUsage", ctypes.c_uint32),
        ("th32ThreadID", ctypes.c_uint32),
        ("th32OwnerProcessID", ctypes.c_uint32),
        ("tpBasePri", ctypes.c_long),
        ("tpDeltaPri", ctypes.c_long),
        ("dwFlags", ctypes.c_uint32),
    ]


_KERNEL32_CACHE: Any = None
_KERNEL32_LOCK = threading.Lock()


def _get_kernel32() -> Any:
    """Returns an isolated `WinDLL('kernel32', use_last_error=True)` with explicit
    64-bit-safe `argtypes` and `restype` for every Win32 API used by containment.
    """
    global _KERNEL32_CACHE
    with _KERNEL32_LOCK:
        if _KERNEL32_CACHE is not None:
            return _KERNEL32_CACHE

        k32 = ctypes.WinDLL("kernel32", use_last_error=True)

        k32.CreateJobObjectW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p]
        k32.CreateJobObjectW.restype = ctypes.c_void_p

        k32.SetInformationJobObject.argtypes = [
            ctypes.c_void_p,
            ctypes.c_int,
            ctypes.c_void_p,
            ctypes.c_uint32,
        ]
        k32.SetInformationJobObject.restype = ctypes.c_int

        k32.QueryInformationJobObject.argtypes = [
            ctypes.c_void_p,
            ctypes.c_int,
            ctypes.c_void_p,
            ctypes.c_uint32,
            ctypes.c_void_p,
        ]
        k32.QueryInformationJobObject.restype = ctypes.c_int

        k32.AssignProcessToJobObject.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        k32.AssignProcessToJobObject.restype = ctypes.c_int

        k32.TerminateJobObject.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
        k32.TerminateJobObject.restype = ctypes.c_int

        k32.CloseHandle.argtypes = [ctypes.c_void_p]
        k32.CloseHandle.restype = ctypes.c_int

        k32.CreateToolhelp32Snapshot.argtypes = [ctypes.c_uint32, ctypes.c_uint32]
        k32.CreateToolhelp32Snapshot.restype = ctypes.c_void_p

        k32.Thread32First.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        k32.Thread32First.restype = ctypes.c_int

        k32.Thread32Next.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        k32.Thread32Next.restype = ctypes.c_int

        k32.OpenThread.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
        k32.OpenThread.restype = ctypes.c_void_p

        k32.ResumeThread.argtypes = [ctypes.c_void_p]
        k32.ResumeThread.restype = ctypes.c_uint32

        _KERNEL32_CACHE = k32
        return k32


def redact_bridge_text(text: str, extra_secrets: tuple[str, ...] = ()) -> str:
    """Redacts Worker/provider secret patterns from stderr or diagnostic text."""
    sanitized = redact_secrets(text, extra_secrets)
    for pattern in _EXTRA_SECRET_PATTERNS:
        sanitized = pattern.sub("[REDACTED]", sanitized)
    return sanitized


def _is_within_directory(candidate: Path, parent: Path) -> bool:
    try:
        candidate.resolve().relative_to(parent.resolve())
        return True
    except ValueError:
        return False


def get_repository_root() -> Path:
    """Returns the resolved CurioHouse repository root."""
    return Path(__file__).resolve().parents[3]


def resolve_agy_executable(
    executable: str = "agy",
    *,
    which_fn: WhichFn | None = None,
) -> str:
    """Resolves `agy` executable via explicit path or `shutil.which` (never hardcoded)."""
    if not isinstance(executable, str) or not executable.strip():
        raise AgyExecutableNotFoundError("Antigravity CLI executable must be a non-empty string.")
    cleaned = executable.strip()
    if "\x00" in cleaned or cleaned.lower().startswith(_URL_PREFIXES):
        raise AgyExecutableNotFoundError("Invalid Antigravity CLI executable path.")

    candidate = Path(cleaned)
    if candidate.is_absolute() or "/" in cleaned or "\\" in cleaned:
        if not candidate.is_file():
            raise AgyExecutableNotFoundError(
                f"Antigravity CLI executable not found at configured path: {cleaned}"
            )
        return str(candidate.resolve())

    resolver = shutil.which if which_fn is None else which_fn
    resolved = resolver(cleaned)
    if not resolved:
        raise AgyExecutableNotFoundError(
            f"Antigravity CLI executable '{cleaned}' not found in PATH."
        )
    return str(Path(resolved).resolve()) if Path(resolved).exists() else str(resolved)


def create_isolated_run_dir(
    *,
    temp_base_dir: Path | None = None,
    repo_root: Path | None = None,
) -> Path:
    """Creates a unique per-run temporary directory strictly outside repo and `~/.gemini`."""
    resolved_repo = (repo_root or get_repository_root()).resolve()
    resolved_gemini = (Path.home() / ".gemini").resolve()

    if temp_base_dir is not None:
        if not isinstance(temp_base_dir, Path):
            raise ValueError("temp_base_dir must be a pathlib.Path or None.")
        raw = str(temp_base_dir).strip()
        if not raw or "\x00" in raw or raw.lower().startswith(_URL_PREFIXES):
            raise ValueError("temp_base_dir must be a valid local filesystem path.")
        base = temp_base_dir.resolve()
    else:
        base = (Path(tempfile.gettempdir()) / "curiohouse-agy-runs").resolve()

    if _is_within_directory(base, resolved_repo):
        raise ValueError(
            "Isolated run directory base must reside strictly outside the CurioHouse repository."
        )
    if _is_within_directory(base, resolved_gemini):
        raise ValueError(
            "Isolated run directory base must reside strictly outside ~/.gemini."
        )

    base.mkdir(parents=True, exist_ok=True)
    run_dir = Path(tempfile.mkdtemp(prefix="agy_run_", dir=str(base))).resolve()

    if _is_within_directory(run_dir, resolved_repo) or _is_within_directory(
        run_dir, resolved_gemini
    ):
        try:
            shutil.rmtree(run_dir, ignore_errors=True)
        except Exception:
            pass
        raise ValueError("Created run directory escaped into a forbidden root.")

    return run_dir


class WindowsJobObjectContainment:
    """Windows Job Object containment with `CREATE_SUSPENDED` -> assign -> `ResumeThread`.

    Guarantees zero race window between process creation and Job Object assignment.
    Verifies `ActiveProcesses == 0` via `QueryInformationJobObject` before confirming
    termination. Fails closed on non-Windows platforms or when Win32 API calls fail.
    NOTE: Provides process-tree containment ONLY (not a filesystem or network sandbox).
    """

    def __init__(
        self,
        *,
        os_name: str | None = None,
        terminate_wait_sec: float = DEFAULT_TERMINATE_WAIT_SEC,
    ) -> None:
        self._os_name = os.name if os_name is None else os_name
        self._terminate_wait_sec = max(0.05, float(terminate_wait_sec))
        self._handle: int | None = None
        if self._os_name != "nt":
            return
        self._handle = self._create_job_object()

    @staticmethod
    def _create_job_object() -> int | None:
        handle: int | None = None
        try:
            k32 = _get_kernel32()
            raw_handle = k32.CreateJobObjectW(None, None)
            if not raw_handle:
                return None
            handle = int(raw_handle)

            info = _JOBOBJECT_EXTENDED_LIMIT_INFORMATION()
            info.BasicLimitInformation.LimitFlags = _JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            ok = k32.SetInformationJobObject(
                ctypes.c_void_p(handle),
                _JOB_OBJECT_EXTENDED_LIMIT_INFO_CLASS,
                ctypes.byref(info),
                ctypes.sizeof(info),
            )
            if not ok:
                k32.CloseHandle(ctypes.c_void_p(handle))
                return None
            return handle
        except Exception as exc:
            _LOGGER.warning("Windows Job Object creation failed (%s)", type(exc).__name__)
            if handle is not None:
                try:
                    _get_kernel32().CloseHandle(ctypes.c_void_p(handle))
                except Exception:
                    pass
            return None

    @property
    def mode_name(self) -> str:
        return "windows_job_object_suspended"

    @property
    def is_active(self) -> bool:
        return self._handle is not None

    @property
    def creation_flags(self) -> int:
        return _CREATE_NEW_PROCESS_GROUP | _CREATE_SUSPENDED

    def assign_process(self, proc: Any) -> bool:
        if self._handle is None:
            return False
        raw_handle = getattr(proc, "_handle", None)
        if raw_handle is None:
            return False
        try:
            proc_handle = int(raw_handle)
        except (TypeError, ValueError):
            return False
        if proc_handle <= 0:
            return False
        try:
            k32 = _get_kernel32()
            return bool(
                k32.AssignProcessToJobObject(
                    ctypes.c_void_p(self._handle),
                    ctypes.c_void_p(proc_handle),
                )
            )
        except Exception as exc:
            _LOGGER.warning("AssignProcessToJobObject failed (%s)", type(exc).__name__)
            return False

    def resume_process(self, proc: Any) -> bool:
        """Resumes suspended thread(s) belonging to `proc.pid` after Job assignment."""
        if self._os_name != "nt":
            return False
        pid = getattr(proc, "pid", None)
        if not isinstance(pid, int) or pid <= 0:
            return False
        snap: int | None = None
        try:
            k32 = _get_kernel32()
            raw_snap = k32.CreateToolhelp32Snapshot(_TH32CS_SNAPTHREAD, 0)
            if not raw_snap or int(raw_snap) == int(_INVALID_HANDLE_VALUE):
                return False
            snap = int(raw_snap)

            resumed_any = False
            entry = _THREADENTRY32()
            entry.dwSize = ctypes.sizeof(_THREADENTRY32)
            if not k32.Thread32First(ctypes.c_void_p(snap), ctypes.byref(entry)):
                return False
            while True:
                if int(entry.th32OwnerProcessID) == pid:
                    raw_thread = k32.OpenThread(
                        _THREAD_SUSPEND_RESUME,
                        0,
                        int(entry.th32ThreadID),
                    )
                    if raw_thread:
                        t_handle = int(raw_thread)
                        try:
                            prev_count = int(k32.ResumeThread(ctypes.c_void_p(t_handle)))
                            if prev_count != _RESUME_THREAD_ERROR:
                                resumed_any = True
                        finally:
                            k32.CloseHandle(ctypes.c_void_p(t_handle))
                if not k32.Thread32Next(ctypes.c_void_p(snap), ctypes.byref(entry)):
                    break
            return resumed_any
        except Exception as exc:
            _LOGGER.warning("ResumeThread failed (%s)", type(exc).__name__)
            return False
        finally:
            if snap is not None:
                try:
                    _get_kernel32().CloseHandle(ctypes.c_void_p(snap))
                except Exception:
                    pass

    def query_active_processes(self) -> int | None:
        """Queries `JobObjectBasicAccountingInformation.ActiveProcesses`."""
        if self._handle is None or self._os_name != "nt":
            return None
        try:
            k32 = _get_kernel32()
            acct = _JOBOBJECT_BASIC_ACCOUNTING_INFORMATION()
            ret_len = ctypes.c_uint32(0)
            ok = k32.QueryInformationJobObject(
                ctypes.c_void_p(self._handle),
                _JOB_OBJECT_BASIC_ACCOUNTING_INFO_CLASS,
                ctypes.byref(acct),
                ctypes.sizeof(acct),
                ctypes.byref(ret_len),
            )
            if not ok:
                return None
            return int(acct.ActiveProcesses)
        except Exception as exc:
            _LOGGER.warning("QueryInformationJobObject failed (%s)", type(exc).__name__)
            return None

    def terminate_and_close(self) -> bool:
        """Terminates all processes in the Job Object, waits until `ActiveProcesses == 0`,
        and always closes the Job Object handle.
        """
        if self._handle is None:
            return False
        handle = self._handle
        self._handle = None
        k32 = _get_kernel32()
        try:
            ok = bool(k32.TerminateJobObject(ctypes.c_void_p(handle), 1))
            if not ok:
                return False

            deadline = time.monotonic() + self._terminate_wait_sec
            while True:
                acct = _JOBOBJECT_BASIC_ACCOUNTING_INFORMATION()
                ret_len = ctypes.c_uint32(0)
                q_ok = k32.QueryInformationJobObject(
                    ctypes.c_void_p(handle),
                    _JOB_OBJECT_BASIC_ACCOUNTING_INFO_CLASS,
                    ctypes.byref(acct),
                    ctypes.sizeof(acct),
                    ctypes.byref(ret_len),
                )
                if q_ok and int(acct.ActiveProcesses) == 0:
                    return True
                if time.monotonic() >= deadline:
                    return False
                time.sleep(0.02)
        except Exception as exc:
            _LOGGER.warning("TerminateJobObject failed (%s)", type(exc).__name__)
            return False
        finally:
            try:
                k32.CloseHandle(ctypes.c_void_p(handle))
            except Exception:
                pass

    def close(self) -> None:
        if self._handle is None:
            return
        handle = self._handle
        self._handle = None
        try:
            _get_kernel32().CloseHandle(ctypes.c_void_p(handle))
        except Exception:
            pass


@dataclass(frozen=True)
class ProcessRunOutcome:
    """Result of executing a single isolated Antigravity CLI subprocess."""

    exit_code: int | None
    duration_ms: int
    abort_code: BridgeErrorCode | None = None
    abort_message: str | None = None
    abort_reason: str | None = None
    stderr_redacted: str = ""
    stderr_bytes_read: int = 0
    stderr_truncated: bool = False
    raw_stdout_bytes: bytes = b""
    stdout_truncated: bool = False
    containment_mode: str = ""
    cleanup_completed: bool = False
    run_dir_retained: bool = False
    cleanup_error: str | None = None
    trace_metadata: Mapping[str, Any] = field(default_factory=dict)


def _default_process_tree_killer(proc: Any) -> None:
    """Terminates a Windows process tree using `taskkill /F /T /PID` + `kill()` fallback."""
    pid = getattr(proc, "pid", None)
    if os.name == "nt" and isinstance(pid, int) and pid > 0 and proc.poll() is None:
        try:
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(pid)],
                shell=False,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=5.0,
                check=False,
            )
        except Exception as exc:
            _LOGGER.warning("taskkill /F /T failed for pid=%s (%s)", pid, type(exc).__name__)

    if proc.poll() is None:
        try:
            proc.kill()
        except Exception:
            pass

    try:
        proc.wait(timeout=DEFAULT_TERMINATE_WAIT_SEC)
    except Exception:
        pass

    if proc.poll() is None:
        raise ProcessTerminationError(
            f"Process pid={pid} could not be confirmed terminated."
        )


def _read_pipe_chunk(pipe: Any, size: int = 4096) -> bytes:
    if pipe is None:
        return b""
    read1 = getattr(pipe, "read1", None)
    if callable(read1):
        data = read1(size)
    else:
        data = pipe.read(size)
    if not data:
        return b""
    if isinstance(data, str):
        return data.encode("utf-8", errors="replace")
    return bytes(data)


class AntigravityProcessRunner:
    """Isolated, bounded, fail-closed subprocess runner for Antigravity CLI."""

    def __init__(
        self,
        *,
        popen_factory: PopenFactory = subprocess.Popen,
        containment_factory: ContainmentFactory | None = None,
        process_tree_killer: ProcessTreeKiller | None = None,
        cleanup_fn: CleanupFn | None = None,
        clock: ClockFn = time.monotonic,
        sleep_fn: SleepFn = time.sleep,
        poll_interval_sec: float = DEFAULT_POLL_INTERVAL_SEC,
        cleanup_max_attempts: int = DEFAULT_CLEANUP_MAX_ATTEMPTS,
        cleanup_retry_delay_sec: float = DEFAULT_CLEANUP_RETRY_DELAY_SEC,
        max_stderr_bytes: int = DEFAULT_MAX_STDERR_BYTES,
        max_stderr_excerpt_chars: int = DEFAULT_MAX_STDERR_EXCERPT_CHARS,
        max_raw_stdout_bytes: int = DEFAULT_MAX_RAW_STDOUT_BYTES,
    ) -> None:
        self._popen_factory = popen_factory
        self._containment_factory = (
            containment_factory
            if containment_factory is not None
            else WindowsJobObjectContainment
        )
        self._process_tree_killer = (
            process_tree_killer
            if process_tree_killer is not None
            else _default_process_tree_killer
        )
        self._cleanup_fn = (
            cleanup_fn
            if cleanup_fn is not None
            else (lambda path: shutil.rmtree(path, ignore_errors=False))
        )
        self._clock = clock
        self._sleep_fn = sleep_fn
        self._poll_interval_sec = max(0.001, float(poll_interval_sec))
        self._cleanup_max_attempts = max(1, int(cleanup_max_attempts))
        self._cleanup_retry_delay_sec = max(0.0, float(cleanup_retry_delay_sec))
        self._max_stderr_bytes = max(1, int(max_stderr_bytes))
        self._max_stderr_excerpt_chars = max(1, int(max_stderr_excerpt_chars))
        self._max_raw_stdout_bytes = max(1, int(max_raw_stdout_bytes))

    def run(
        self,
        args: list[str],
        *,
        cwd: Path,
        env: Mapping[str, str],
        stdin_bytes: bytes | None = None,
        stream_parser: AntigravityStreamParser | None = None,
        startup_timeout_sec: float = 20.0,
        outer_timeout_sec: float = 120.0,
        cancel_event: threading.Event | None = None,
        shutdown_event: threading.Event | None = None,
        lease_lost_event: threading.Event | None = None,
        is_lease_valid: LeaseCheckCallback | None = None,
        cleanup_run_dir: bool = True,
    ) -> ProcessRunOutcome:
        """Executes a subprocess under mandatory containment with incremental streaming."""
        if not isinstance(args, list) or not args or any(not isinstance(a, str) for a in args):
            raise ValueError("args must be a non-empty list of strings.")

        start_ts = self._clock()
        containment: ProcessContainment | None = None
        proc: Any = None
        process_confirmed_stopped = False

        def _early_outcome(
            *,
            exit_code: int | None,
            abort_code: BridgeErrorCode,
            abort_message: str,
            abort_reason: str,
            mode: str,
            cleanup_done: bool,
            retained: bool,
            cleanup_err: str | None,
        ) -> ProcessRunOutcome:
            return ProcessRunOutcome(
                exit_code=exit_code,
                duration_ms=self._elapsed_ms(start_ts),
                abort_code=abort_code,
                abort_message=abort_message,
                abort_reason=abort_reason,
                containment_mode=mode,
                cleanup_completed=cleanup_done,
                run_dir_retained=retained,
                cleanup_error=cleanup_err,
                trace_metadata={
                    "containment_mode": mode,
                    "cleanup_completed": cleanup_done,
                    "run_dir_retained": retained,
                    "abort_reason": abort_reason,
                    **({"cleanup_error": cleanup_err} if cleanup_err else {}),
                },
            )

        # Step 0 (M01): Pre-spawn check for shutdown, cancellation, or lease loss.
        if shutdown_event is not None and shutdown_event.is_set():
            cleanup_done, retained, cleanup_err = self._safe_cleanup(
                cwd, can_delete=True, should_cleanup=cleanup_run_dir
            )
            return _early_outcome(
                exit_code=None,
                abort_code=BridgeErrorCode.CANCELLED,
                abort_message="Antigravity CLI execution skipped due to worker shutdown.",
                abort_reason="shutdown",
                mode="none",
                cleanup_done=cleanup_done,
                retained=retained,
                cleanup_err=cleanup_err,
            )
        if cancel_event is not None and cancel_event.is_set():
            cleanup_done, retained, cleanup_err = self._safe_cleanup(
                cwd, can_delete=True, should_cleanup=cleanup_run_dir
            )
            return _early_outcome(
                exit_code=None,
                abort_code=BridgeErrorCode.CANCELLED,
                abort_message="Antigravity CLI execution skipped because request was already cancelled.",
                abort_reason="cancelled",
                mode="none",
                cleanup_done=cleanup_done,
                retained=retained,
                cleanup_err=cleanup_err,
            )
        if (lease_lost_event is not None and lease_lost_event.is_set()) or (
            is_lease_valid is not None and not is_lease_valid()
        ):
            cleanup_done, retained, cleanup_err = self._safe_cleanup(
                cwd, can_delete=True, should_cleanup=cleanup_run_dir
            )
            return _early_outcome(
                exit_code=None,
                abort_code=BridgeErrorCode.LEASE_LOST,
                abort_message="Antigravity CLI execution skipped because worker lease was already lost.",
                abort_reason="lease_lost",
                mode="none",
                cleanup_done=cleanup_done,
                retained=retained,
                cleanup_err=cleanup_err,
            )

        # Step 1: Establish mandatory containment BEFORE spawning any process (fail-closed).
        try:
            containment = self._containment_factory()
        except Exception as exc:
            cleanup_done, retained, cleanup_err = self._safe_cleanup(
                cwd, can_delete=True, should_cleanup=cleanup_run_dir
            )
            return _early_outcome(
                exit_code=None,
                abort_code=BridgeErrorCode.JOB_ASSIGN_FAILED,
                abort_message=f"Process containment initialization failed ({type(exc).__name__}).",
                abort_reason="containment_init_failed",
                mode="none",
                cleanup_done=cleanup_done,
                retained=retained,
                cleanup_err=cleanup_err,
            )

        if containment is None or not containment.is_active:
            mode = containment.mode_name if containment is not None else "none"
            if containment is not None:
                containment.close()
            cleanup_done, retained, cleanup_err = self._safe_cleanup(
                cwd, can_delete=True, should_cleanup=cleanup_run_dir
            )
            return _early_outcome(
                exit_code=None,
                abort_code=BridgeErrorCode.JOB_ASSIGN_FAILED,
                abort_message=(
                    "Process containment is unavailable on this platform/environment; "
                    "refusing to launch process without containment."
                ),
                abort_reason="containment_unavailable",
                mode=mode,
                cleanup_done=cleanup_done,
                retained=retained,
                cleanup_err=cleanup_err,
            )

        containment_mode = containment.mode_name

        # Step 2: Spawn suspended process (`shell=False`, argument list, isolated cwd & env).
        try:
            popen_kwargs: dict[str, Any] = {
                "stdin": subprocess.PIPE if stdin_bytes is not None else subprocess.DEVNULL,
                "stdout": subprocess.PIPE,
                "stderr": subprocess.PIPE,
                "cwd": str(cwd),
                "env": dict(env),
                "shell": False,
                "bufsize": 0,
            }
            if containment.creation_flags:
                popen_kwargs["creationflags"] = containment.creation_flags
            proc = self._popen_factory(list(args), **popen_kwargs)
        except FileNotFoundError as exc:
            containment.close()
            cleanup_done, retained, cleanup_err = self._safe_cleanup(
                cwd, can_delete=True, should_cleanup=cleanup_run_dir
            )
            return _early_outcome(
                exit_code=None,
                abort_code=BridgeErrorCode.CLI_NOT_FOUND,
                abort_message=redact_bridge_text(str(exc)),
                abort_reason="executable_not_found",
                mode=containment_mode,
                cleanup_done=cleanup_done,
                retained=retained,
                cleanup_err=cleanup_err,
            )
        except Exception as exc:
            containment.close()
            cleanup_done, retained, cleanup_err = self._safe_cleanup(
                cwd, can_delete=True, should_cleanup=cleanup_run_dir
            )
            return _early_outcome(
                exit_code=None,
                abort_code=BridgeErrorCode.CLI_ERROR,
                abort_message=f"Failed to spawn Antigravity CLI ({type(exc).__name__}).",
                abort_reason="spawn_failed",
                mode=containment_mode,
                cleanup_done=cleanup_done,
                retained=retained,
                cleanup_err=cleanup_err,
            )

        # Step 3: Assign suspended process to containment, then resume (fail-closed on error).
        assigned = False
        try:
            assigned = bool(containment.assign_process(proc))
        except Exception:
            assigned = False

        if not assigned:
            term_ok = self._terminate_tree_safe(proc, containment)
            self._close_pipes_safe(proc)
            process_confirmed_stopped = term_ok
            cleanup_done, retained, cleanup_err = self._safe_cleanup(
                cwd, can_delete=process_confirmed_stopped, should_cleanup=cleanup_run_dir
            )
            return _early_outcome(
                exit_code=proc.poll(),
                abort_code=(
                    BridgeErrorCode.JOB_ASSIGN_FAILED
                    if term_ok
                    else BridgeErrorCode.TERMINATION_FAILED
                ),
                abort_message=(
                    "Failed to assign suspended process to containment Job Object; aborted fail-closed."
                    if term_ok
                    else "Failed to assign process to containment AND failed to confirm termination."
                ),
                abort_reason="job_assign_failed" if term_ok else "termination_failed",
                mode=containment_mode,
                cleanup_done=cleanup_done,
                retained=retained,
                cleanup_err=cleanup_err,
            )

        resumed = False
        try:
            resumed = bool(containment.resume_process(proc))
        except Exception:
            resumed = False

        if not resumed:
            term_ok = self._terminate_tree_safe(proc, containment)
            self._close_pipes_safe(proc)
            process_confirmed_stopped = term_ok
            cleanup_done, retained, cleanup_err = self._safe_cleanup(
                cwd, can_delete=process_confirmed_stopped, should_cleanup=cleanup_run_dir
            )
            return _early_outcome(
                exit_code=proc.poll(),
                abort_code=(
                    BridgeErrorCode.JOB_ASSIGN_FAILED
                    if term_ok
                    else BridgeErrorCode.TERMINATION_FAILED
                ),
                abort_message=(
                    "Failed to resume suspended process after containment assignment; aborted."
                    if term_ok
                    else "Failed to resume process AND failed to confirm termination."
                ),
                abort_reason="resume_failed" if term_ok else "termination_failed",
                mode=containment_mode,
                cleanup_done=cleanup_done,
                retained=retained,
                cleanup_err=cleanup_err,
            )

        # Step 4: Start bounded I/O reader/writer threads.
        first_stdout_event = threading.Event()
        stdout_done_event = threading.Event()
        stdout_error_event = threading.Event()
        stdout_error_lock = threading.Lock()
        stdout_error_msg: list[str] = []

        raw_stdout_buf = bytearray()
        stdout_truncated = False

        stderr_buf = bytearray()
        stderr_bytes_read = 0
        stderr_truncated = False

        def _stdin_writer() -> None:
            if stdin_bytes is None or getattr(proc, "stdin", None) is None:
                return
            try:
                proc.stdin.write(stdin_bytes)
                proc.stdin.flush()
            except (BrokenPipeError, OSError, ValueError):
                pass
            finally:
                try:
                    proc.stdin.close()
                except Exception:
                    pass

        def _stdout_reader() -> None:
            nonlocal stdout_truncated
            pipe = getattr(proc, "stdout", None)
            try:
                while True:
                    chunk = _read_pipe_chunk(pipe)
                    if not chunk:
                        break
                    first_stdout_event.set()
                    if stream_parser is not None:
                        stream_parser.feed_chunk(chunk)
                    else:
                        remaining = self._max_raw_stdout_bytes - len(raw_stdout_buf)
                        if remaining > 0:
                            raw_stdout_buf.extend(chunk[:remaining])
                        if len(chunk) > remaining:
                            stdout_truncated = True
            except Exception as exc:
                _LOGGER.warning("stdout reader stopped with %s", type(exc).__name__)
                with stdout_error_lock:
                    stdout_error_msg.append(
                        f"stdout reader failed ({type(exc).__name__})."
                    )
                stdout_error_event.set()
            finally:
                stdout_done_event.set()
                try:
                    if pipe is not None:
                        pipe.close()
                except Exception:
                    pass

        def _stderr_reader() -> None:
            nonlocal stderr_bytes_read, stderr_truncated
            pipe = getattr(proc, "stderr", None)
            try:
                while True:
                    chunk = _read_pipe_chunk(pipe)
                    if not chunk:
                        break
                    stderr_bytes_read += len(chunk)
                    remaining = self._max_stderr_bytes - len(stderr_buf)
                    if remaining > 0:
                        stderr_buf.extend(chunk[:remaining])
                    if len(chunk) > remaining:
                        stderr_truncated = True
            except Exception as exc:
                _LOGGER.warning("stderr reader stopped with %s", type(exc).__name__)
            finally:
                try:
                    if pipe is not None:
                        pipe.close()
                except Exception:
                    pass

        stdin_thread = threading.Thread(target=_stdin_writer, daemon=True)
        stdout_thread = threading.Thread(target=_stdout_reader, daemon=True)
        stderr_thread = threading.Thread(target=_stderr_reader, daemon=True)
        stdout_thread.start()
        stderr_thread.start()
        stdin_thread.start()

        # Step 5: Monitor process lifecycle for shutdown, cancel, lease loss, reader error, and timeouts.
        abort_code: BridgeErrorCode | None = None
        abort_message: str | None = None
        abort_reason: str | None = None

        while proc.poll() is None:
            if shutdown_event is not None and shutdown_event.is_set():
                abort_code = BridgeErrorCode.CANCELLED
                abort_reason = "shutdown"
                abort_message = "Antigravity CLI execution aborted due to worker shutdown."
                break
            if cancel_event is not None and cancel_event.is_set():
                abort_code = BridgeErrorCode.CANCELLED
                abort_reason = "cancelled"
                abort_message = "Antigravity CLI execution cancelled by caller."
                break
            if (lease_lost_event is not None and lease_lost_event.is_set()) or (
                is_lease_valid is not None and not is_lease_valid()
            ):
                abort_code = BridgeErrorCode.LEASE_LOST
                abort_reason = "lease_lost"
                abort_message = "Antigravity CLI execution aborted because worker lease was lost."
                break
            if stdout_error_event.is_set():
                with stdout_error_lock:
                    detail = stdout_error_msg[0] if stdout_error_msg else "stdout reader error."
                abort_code = BridgeErrorCode.CLI_ERROR
                abort_reason = "stdout_reader_error"
                abort_message = detail
                break

            elapsed = self._clock() - start_ts
            if not first_stdout_event.is_set() and elapsed >= startup_timeout_sec:
                abort_code = BridgeErrorCode.STARTUP_TIMEOUT
                abort_reason = "startup_timeout"
                abort_message = (
                    f"Antigravity CLI produced no stdout within startup_timeout_sec ({startup_timeout_sec}s)."
                )
                break
            if elapsed >= outer_timeout_sec:
                abort_code = BridgeErrorCode.OUTER_TIMEOUT
                abort_reason = "outer_timeout"
                abort_message = (
                    f"Antigravity CLI exceeded outer_timeout_sec ({outer_timeout_sec}s)."
                )
                break

            # H01: Avoid busy-spin once stdout_done_event is already set while process is still alive.
            if not stdout_done_event.is_set():
                stdout_done_event.wait(timeout=self._poll_interval_sec)
            else:
                self._sleep_fn(self._poll_interval_sec)

        # Step 6: Terminate tree on abort, or verify no active descendants remain on normal exit.
        if abort_code is not None:
            term_ok = self._terminate_tree_safe(proc, containment)
            process_confirmed_stopped = term_ok
            if not term_ok:
                abort_code = BridgeErrorCode.TERMINATION_FAILED
                abort_reason = "termination_failed"
                abort_message = (
                    "Failed to confirm termination of Antigravity CLI process tree; "
                    "run directory retained for safety."
                )
        else:
            active_in_job = containment.query_active_processes()
            if active_in_job is None or active_in_job > 0:
                # Parent exited but descendant(s) remain active OR ActiveProcesses could not be verified:
                # fail-closed by terminating containment and confirming 0 active before allowing cleanup.
                term_ok = self._terminate_tree_safe(proc, containment)
                process_confirmed_stopped = term_ok
                if not term_ok:
                    abort_code = BridgeErrorCode.TERMINATION_FAILED
                    abort_reason = (
                        "active_processes_unverified"
                        if active_in_job is None
                        else "descendant_termination_failed"
                    )
                    abort_message = (
                        "Could not verify ActiveProcesses == 0 in Job Object after parent exit; "
                        "run directory retained."
                        if active_in_job is None
                        else "Descendant process(es) remained active in Job Object after parent exit; "
                        "run directory retained."
                    )
            else:
                containment.close()
                process_confirmed_stopped = proc.poll() is not None

        # Step 7: Join I/O threads with bounded timeouts and close pipes.
        stdout_thread.join(timeout=DEFAULT_THREAD_JOIN_TIMEOUT_SEC)
        stderr_thread.join(timeout=DEFAULT_THREAD_JOIN_TIMEOUT_SEC)
        stdin_thread.join(timeout=DEFAULT_THREAD_JOIN_TIMEOUT_SEC)
        self._close_pipes_safe(proc)

        # M02: Fail closed if stdout reader threw an exception even when process exited 0.
        if stdout_error_event.is_set() and abort_code is None:
            with stdout_error_lock:
                detail = stdout_error_msg[0] if stdout_error_msg else "stdout reader error."
            abort_code = BridgeErrorCode.CLI_ERROR
            abort_reason = "stdout_reader_error"
            abort_message = detail

        # Re-check exit state before cleanup (never delete run_dir while process is still alive).
        if proc.poll() is None:
            process_confirmed_stopped = False
            if abort_code != BridgeErrorCode.TERMINATION_FAILED:
                abort_code = BridgeErrorCode.TERMINATION_FAILED
                abort_reason = "process_still_alive"
                abort_message = "Process remained alive after execution; run directory retained."

        cleanup_done, retained, cleanup_err = self._safe_cleanup(
            cwd,
            can_delete=process_confirmed_stopped,
            should_cleanup=cleanup_run_dir,
        )

        raw_stderr_text = stderr_buf.decode("utf-8", errors="replace")
        redacted_stderr = redact_bridge_text(raw_stderr_text)
        if len(redacted_stderr) > self._max_stderr_excerpt_chars:
            redacted_stderr = redacted_stderr[: self._max_stderr_excerpt_chars - 3] + "..."

        return ProcessRunOutcome(
            exit_code=proc.poll(),
            duration_ms=self._elapsed_ms(start_ts),
            abort_code=abort_code,
            abort_message=abort_message,
            abort_reason=abort_reason,
            stderr_redacted=redacted_stderr,
            stderr_bytes_read=stderr_bytes_read,
            stderr_truncated=stderr_truncated,
            raw_stdout_bytes=bytes(raw_stdout_buf),
            stdout_truncated=stdout_truncated,
            containment_mode=containment_mode,
            cleanup_completed=cleanup_done,
            run_dir_retained=retained,
            cleanup_error=cleanup_err,
            trace_metadata={
                "containment_mode": containment_mode,
                "stderr_bytes_read": stderr_bytes_read,
                "stderr_truncated": stderr_truncated,
                "cleanup_completed": cleanup_done,
                "run_dir_retained": retained,
                **({"cleanup_error": cleanup_err} if cleanup_err else {}),
                **({"abort_reason": abort_reason} if abort_reason else {}),
            },
        )

    def _elapsed_ms(self, start_ts: float) -> int:
        return max(0, int(round((self._clock() - start_ts) * 1000)))

    def _terminate_tree_safe(self, proc: Any, containment: ProcessContainment) -> bool:
        job_confirmed_zero = False
        try:
            job_confirmed_zero = bool(containment.terminate_and_close())
        except Exception as exc:
            _LOGGER.warning("Containment terminate_and_close error (%s)", type(exc).__name__)
            job_confirmed_zero = False

        # Reap parent handle if not yet reaped.
        if proc.poll() is None:
            try:
                proc.wait(timeout=DEFAULT_TERMINATE_WAIT_SEC)
            except Exception:
                pass

        if job_confirmed_zero and proc.poll() is not None:
            return True

        try:
            self._process_tree_killer(proc)
        except ProcessTerminationError:
            return False
        except Exception as exc:
            _LOGGER.warning("process_tree_killer error (%s)", type(exc).__name__)
            return False

        return proc.poll() is not None

    @staticmethod
    def _close_pipes_safe(proc: Any) -> None:
        for attr in ("stdin", "stdout", "stderr"):
            pipe = getattr(proc, attr, None)
            if pipe is not None:
                try:
                    pipe.close()
                except Exception:
                    pass

    def _safe_cleanup(
        self,
        run_dir: Path,
        *,
        can_delete: bool,
        should_cleanup: bool,
    ) -> tuple[bool, bool, str | None]:
        """Safely deletes `run_dir` with bounded retry strictly for transient `PermissionError`.

        - Never deletes when `can_delete=False` (process or descendants not confirmed stopped).
        - Retries ONLY `PermissionError` up to `self._cleanup_max_attempts` (default 3) with
          `self._cleanup_retry_delay_sec` (default 0.05s) pause between attempts.
        - Non-PermissionError exceptions fail immediately without retry.
        """
        if not should_cleanup:
            return False, run_dir.exists(), None
        if not can_delete:
            return False, True, None
        if not run_dir.exists():
            return True, False, None

        last_exc: Exception | None = None
        for attempt in range(1, self._cleanup_max_attempts + 1):
            try:
                self._cleanup_fn(run_dir)
                return True, False, None
            except PermissionError as exc:
                last_exc = exc
                if attempt < self._cleanup_max_attempts:
                    self._sleep_fn(self._cleanup_retry_delay_sec)
                    continue
            except Exception as exc:
                return False, True, redact_bridge_text(
                    f"Failed to clean up run directory ({type(exc).__name__})."
                )

        return False, True, redact_bridge_text(
            f"Failed to clean up run directory after {self._cleanup_max_attempts} attempts "
            f"({type(last_exc).__name__ if last_exc is not None else 'PermissionError'})."
        )
