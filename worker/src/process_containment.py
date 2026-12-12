"""Shared process containment, Windows Named Mutex, and persistent quarantine store.

Milestone 3.5B.1 foundation module shared by Antigravity CLI (`ai_text`) and
Ekko Remotion (`render`) runners.

Security & Operational Boundaries:
- Windows Job Object (`WindowsJobObjectContainment`) provides OS process-tree
  containment ONLY (`CREATE_SUSPENDED` -> `AssignProcessToJobObject` ->
  `ResumeThread` + `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` + `ActiveProcesses == 0`
  verification). It is NOT a filesystem or network sandbox.
- `WindowsNamedMutex` (`Local\\CurioHouseHeavyComputeMutex`) enforces
  single-session mutual exclusion across heavy compute processes on the same
  Windows user session, with strict same-thread acquire/release affinity.
  Namespace `Local\\` does NOT enforce exclusion across separate Windows logon
  sessions.
- `PersistentQuarantineStore` persists `<state_dir>/quarantine_lock.json`
  atomically (`temp file` -> `flush` -> `fsync` -> `os.replace`) and fails
  closed on corrupt, unreadable, symlinked, or unwriteable markers. It never
  stores secrets/tokens and never performs automatic quarantine clearing.
"""

from __future__ import annotations

import ctypes
from ctypes import wintypes
from dataclasses import dataclass
from datetime import datetime, timezone
from enum import Enum
import json
import logging
import os
from pathlib import Path
import tempfile
import threading
import time
from typing import Any, Callable, Mapping, Protocol
import uuid

_LOGGER = logging.getLogger("curiohouse.worker.process_containment")

DEFAULT_TERMINATE_WAIT_SEC = 5.0
DEFAULT_HEAVY_COMPUTE_MUTEX_NAME = r"Local\CurioHouseHeavyComputeMutex"
QUARANTINE_MARKER_FILENAME = "quarantine_lock.json"
QUARANTINE_SCHEMA_VERSION = 1

# Win32 Process & Job Object constants
_CREATE_NEW_PROCESS_GROUP = 0x00000200
_CREATE_SUSPENDED = 0x00000004
_JOB_OBJECT_BASIC_ACCOUNTING_INFO_CLASS = 1
_JOB_OBJECT_EXTENDED_LIMIT_INFO_CLASS = 9
_JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000
_TH32CS_SNAPTHREAD = 0x00000004
_THREAD_SUSPEND_RESUME = 0x0002
_INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value
_RESUME_THREAD_ERROR = 0xFFFFFFFF

# Win32 Mutex wait constants
WAIT_OBJECT_0 = 0x00000000
WAIT_ABANDONED = 0x00000080
WAIT_TIMEOUT = 0x00000102
WAIT_FAILED = 0xFFFFFFFF

_FORBIDDEN_MARKER_SECRET_SUBSTRINGS = (
    "api_key",
    "secret",
    "password",
    "credential",
    "authorization",
    "bearer",
    "worker_api_token",
    "access_token",
    "refresh_token",
)


class ProcessContainment(Protocol):
    """Protocol for OS-level process-tree containment (injectable for tests)."""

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


# ---------------------------------------------------------------------------
# Win32 Structures & Isolated kernel32 Binding (64-bit safe)
# ---------------------------------------------------------------------------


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
    """Returns an isolated WinDLL('kernel32') with explicit 64-bit-safe argtypes/restypes."""
    global _KERNEL32_CACHE
    if _KERNEL32_CACHE is not None:
        return _KERNEL32_CACHE
    with _KERNEL32_LOCK:
        if _KERNEL32_CACHE is not None:
            return _KERNEL32_CACHE
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)  # type: ignore[attr-defined]
        # Job Object & Thread APIs
        k32.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
        k32.CreateJobObjectW.restype = ctypes.c_void_p
        k32.SetInformationJobObject.argtypes = [
            ctypes.c_void_p,
            ctypes.c_int,
            ctypes.c_void_p,
            ctypes.c_uint32,
        ]
        k32.SetInformationJobObject.restype = wintypes.BOOL
        k32.QueryInformationJobObject.argtypes = [
            ctypes.c_void_p,
            ctypes.c_int,
            ctypes.c_void_p,
            ctypes.c_uint32,
            ctypes.POINTER(ctypes.c_uint32),
        ]
        k32.QueryInformationJobObject.restype = wintypes.BOOL
        k32.AssignProcessToJobObject.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        k32.AssignProcessToJobObject.restype = wintypes.BOOL
        k32.TerminateJobObject.argtypes = [ctypes.c_void_p, ctypes.c_uint]
        k32.TerminateJobObject.restype = wintypes.BOOL
        k32.CloseHandle.argtypes = [ctypes.c_void_p]
        k32.CloseHandle.restype = wintypes.BOOL
        k32.CreateToolhelp32Snapshot.argtypes = [ctypes.c_uint32, ctypes.c_uint32]
        k32.CreateToolhelp32Snapshot.restype = ctypes.c_void_p
        k32.Thread32First.argtypes = [ctypes.c_void_p, ctypes.POINTER(_THREADENTRY32)]
        k32.Thread32First.restype = wintypes.BOOL
        k32.Thread32Next.argtypes = [ctypes.c_void_p, ctypes.POINTER(_THREADENTRY32)]
        k32.Thread32Next.restype = wintypes.BOOL
        k32.OpenThread.argtypes = [ctypes.c_uint32, wintypes.BOOL, ctypes.c_uint32]
        k32.OpenThread.restype = ctypes.c_void_p
        k32.ResumeThread.argtypes = [ctypes.c_void_p]
        k32.ResumeThread.restype = ctypes.c_uint32
        # Named Mutex APIs
        k32.CreateMutexW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR]
        k32.CreateMutexW.restype = ctypes.c_void_p
        k32.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
        k32.WaitForSingleObject.restype = ctypes.c_uint32
        k32.ReleaseMutex.argtypes = [ctypes.c_void_p]
        k32.ReleaseMutex.restype = wintypes.BOOL
        k32.GetCurrentThreadId.argtypes = []
        k32.GetCurrentThreadId.restype = ctypes.c_uint32
        _KERNEL32_CACHE = k32
        return k32


# ---------------------------------------------------------------------------
# Shared Windows Job Object Containment
# ---------------------------------------------------------------------------


class WindowsJobObjectContainment:
    """Windows Job Object containment with `CREATE_SUSPENDED` -> assign -> `ResumeThread`.

    Guarantees zero race window between process creation and Job Object assignment.
    Verifies `ActiveProcesses == 0` via `QueryInformationJobObject` before confirming
    termination. Fails closed on non-Windows platforms or when Win32 API calls fail.

    LIMITATION: Provides process-tree containment ONLY (not a filesystem or network
    sandbox).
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

    def terminate_and_verify(self) -> bool:
        """Calls `TerminateJobObject` and polls `QueryInformationJobObject` until `ActiveProcesses == 0`.

        Keeps `self._handle` OPEN so callers can re-query `query_active_processes()` or
        decide explicitly when to close the Job Object handle. Never claims termination
        succeeded solely because `TerminateJobObject` returned non-zero.
        """
        if self._handle is None:
            return False
        handle = self._handle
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

    def terminate_and_close(self) -> bool:
        """Terminates all processes in the Job Object, verifies `ActiveProcesses == 0`,
        then closes the Job Object handle.

        Explicit `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` lifecycle:
        1. Runs `terminate_and_verify()` while keeping the handle open for accounting queries.
        2. If `ActiveProcesses == 0` is confirmed, closes the handle and returns `True`.
        3. If `ActiveProcesses == 0` is NOT confirmed before timeout, explicitly closes the
           handle as the final `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` kernel termination trigger,
           logs a warning, and STILL returns `False` (fail-closed — caller MUST treat
           termination as unverified, raise `ProcessTerminationError`, enter quarantine,
           and NOT release `WindowsNamedMutex`).
        """
        if self._handle is None:
            return False
        confirmed_zero = False
        try:
            confirmed_zero = self.terminate_and_verify()
            if not confirmed_zero:
                _LOGGER.warning(
                    "Job Object ActiveProcesses == 0 NOT confirmed before timeout; "
                    "closing handle as final JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE trigger and returning False (fail-closed)."
                )
            return confirmed_zero
        finally:
            self.close()

    def close(self) -> None:
        if self._handle is None:
            return
        handle = self._handle
        self._handle = None
        try:
            _get_kernel32().CloseHandle(ctypes.c_void_p(handle))
        except Exception:
            pass


# ---------------------------------------------------------------------------
# Windows Named Mutex (`Local\CurioHouseHeavyComputeMutex`)
# ---------------------------------------------------------------------------


class MutexError(RuntimeError):
    """Base error for Windows Named Mutex operations."""


class MutexOwnershipError(MutexError):
    """Raised on thread-affinity violation or invalid release state."""


class MutexAcquireStatus(str, Enum):
    """Outcome of a non-blocking or bounded `WaitForSingleObject` mutex acquire."""

    ACQUIRED = "acquired"
    TIMEOUT = "timeout"
    ABANDONED = "abandoned"


@dataclass(frozen=True)
class MutexAcquireResult:
    """Typed result returned by `WindowsNamedMutex.acquire()`."""

    status: MutexAcquireStatus
    mutex_name: str
    owner_thread_id: int | None = None
    win32_error: int | None = None

    @property
    def acquired(self) -> bool:
        return self.status == MutexAcquireStatus.ACQUIRED

    @property
    def timed_out(self) -> bool:
        return self.status == MutexAcquireStatus.TIMEOUT

    @property
    def abandoned(self) -> bool:
        return self.status == MutexAcquireStatus.ABANDONED

    @property
    def holds_ownership(self) -> bool:
        """True for both `WAIT_OBJECT_0` and `WAIT_ABANDONED` (Win32 grants ownership on both)."""
        return self.status in (MutexAcquireStatus.ACQUIRED, MutexAcquireStatus.ABANDONED)


class WindowsNamedMutex:
    """Windows Named Mutex with strict same-thread acquire/release affinity.

    Design guarantees (Milestone 3.5B.1):
    - Uses `Local\\CurioHouseHeavyComputeMutex` by default (single-session scope).
    - `acquire()` and `release()` MUST execute on the exact same OS/Python thread
      (e.g., the main WorkerPoller thread). Calls to `release()` from another
      thread (such as ThreadPoolExecutor or HeartbeatRunner) raise
      `MutexOwnershipError` without corrupting mutex ownership.
    - `WAIT_OBJECT_0`: mutex acquired cleanly.
    - `WAIT_TIMEOUT`: mutex currently held by another owner; caller may proceed
      with light jobs without claiming heavy jobs.
    - `WAIT_ABANDONED`: previous owner terminated abnormally while holding the
      mutex. Windows grants ownership to the calling thread; caller MUST treat
      this as a fail-closed quarantine incident and release only after persisting
      quarantine state.
    """

    def __init__(
        self,
        name: str = DEFAULT_HEAVY_COMPUTE_MUTEX_NAME,
        *,
        os_name: str | None = None,
        kernel32_provider: Callable[[], Any] | None = None,
        thread_id_provider: Callable[[], int] | None = None,
    ) -> None:
        if not isinstance(name, str) or not name.strip() or "\x00" in name:
            raise ValueError("Mutex name must be a non-empty string without NUL characters.")
        self._name = name.strip()
        self._os_name = os.name if os_name is None else os_name
        self._kernel32_provider = kernel32_provider or _get_kernel32
        self._thread_id_provider = thread_id_provider or threading.get_ident
        self._state_lock = threading.Lock()
        self._handle: int | None = None
        self._holds_mutex = False
        self._owner_thread_id: int | None = None
        self._closed = False

    @property
    def name(self) -> str:
        return self._name

    @property
    def is_held(self) -> bool:
        with self._state_lock:
            return self._holds_mutex

    @property
    def owner_thread_id(self) -> int | None:
        with self._state_lock:
            return self._owner_thread_id

    def _ensure_handle_locked(self) -> int:
        if self._closed:
            raise MutexError("Cannot use WindowsNamedMutex after close().")
        if self._os_name != "nt":
            raise MutexError(
                f"WindowsNamedMutex is only supported on Windows (os.name='nt'), got '{self._os_name}'."
            )
        if self._handle is not None:
            return self._handle
        k32 = self._kernel32_provider()
        raw_handle = k32.CreateMutexW(None, False, self._name)
        if not raw_handle:
            err = ctypes.get_last_error() if hasattr(ctypes, "get_last_error") else 0
            raise MutexError(
                f"CreateMutexW failed for '{self._name}' (win32_error={err})."
            )
        self._handle = int(raw_handle)
        return self._handle

    def acquire(self, timeout_ms: int = 0) -> MutexAcquireResult:
        """Attempts to acquire the named mutex with a bounded wait (default 0ms non-blocking)."""
        if isinstance(timeout_ms, bool) or not isinstance(timeout_ms, int) or timeout_ms < 0:
            raise ValueError("timeout_ms must be a non-negative integer.")
        current_tid = int(self._thread_id_provider())

        with self._state_lock:
            if self._holds_mutex:
                raise MutexOwnershipError(
                    f"Mutex '{self._name}' is already held by thread {self._owner_thread_id}; "
                    "re-entrant acquire is forbidden."
                )
            handle = self._ensure_handle_locked()
            k32 = self._kernel32_provider()

        wait_code = int(k32.WaitForSingleObject(ctypes.c_void_p(handle), int(timeout_ms)))

        if wait_code == WAIT_OBJECT_0:
            with self._state_lock:
                self._holds_mutex = True
                self._owner_thread_id = current_tid
            return MutexAcquireResult(
                status=MutexAcquireStatus.ACQUIRED,
                mutex_name=self._name,
                owner_thread_id=current_tid,
            )

        if wait_code == WAIT_TIMEOUT:
            return MutexAcquireResult(
                status=MutexAcquireStatus.TIMEOUT,
                mutex_name=self._name,
                owner_thread_id=None,
            )

        if wait_code == WAIT_ABANDONED:
            # Windows grants ownership to the calling thread on WAIT_ABANDONED.
            with self._state_lock:
                self._holds_mutex = True
                self._owner_thread_id = current_tid
            _LOGGER.warning(
                "WAIT_ABANDONED detected on mutex '%s' by thread %s — previous owner crashed; "
                "caller must fail-closed and enter quarantine.",
                self._name,
                current_tid,
            )
            return MutexAcquireResult(
                status=MutexAcquireStatus.ABANDONED,
                mutex_name=self._name,
                owner_thread_id=current_tid,
            )

        err = ctypes.get_last_error() if hasattr(ctypes, "get_last_error") else 0
        raise MutexError(
            f"WaitForSingleObject failed for '{self._name}' "
            f"(wait_code=0x{wait_code:08X}, win32_error={err})."
        )

    def release(self) -> None:
        """Releases the named mutex; strictly requires the exact same acquiring thread."""
        current_tid = int(self._thread_id_provider())
        with self._state_lock:
            if not self._holds_mutex or self._handle is None:
                raise MutexOwnershipError(
                    f"Cannot release mutex '{self._name}': mutex is not currently held."
                )
            if self._owner_thread_id != current_tid:
                raise MutexOwnershipError(
                    f"Cross-thread mutex release rejected for '{self._name}': "
                    f"owned by thread {self._owner_thread_id}, release attempted by thread {current_tid}."
                )
            handle = self._handle
            k32 = self._kernel32_provider()
            ok = bool(k32.ReleaseMutex(ctypes.c_void_p(handle)))
            if not ok:
                err = ctypes.get_last_error() if hasattr(ctypes, "get_last_error") else 0
                raise MutexError(
                    f"ReleaseMutex failed for '{self._name}' (win32_error={err})."
                )
            self._holds_mutex = False
            self._owner_thread_id = None

    def close(self) -> None:
        """Safely releases (if held by current thread) and closes the Win32 mutex handle.

        Raises `MutexOwnershipError` if the mutex is currently held by a DIFFERENT
        thread, preventing silent ownership corruption during shutdown.
        """
        current_tid = int(self._thread_id_provider())
        with self._state_lock:
            if self._holds_mutex and self._owner_thread_id != current_tid:
                raise MutexOwnershipError(
                    f"Cannot close mutex '{self._name}' from thread {current_tid} while held "
                    f"by thread {self._owner_thread_id}."
                )
            handle = self._handle
            was_held = self._holds_mutex
            k32 = self._kernel32_provider() if handle is not None else None
            release_err: Exception | None = None

            if handle is not None and was_held and k32 is not None:
                try:
                    ok = bool(k32.ReleaseMutex(ctypes.c_void_p(handle)))
                    if not ok:
                        err = ctypes.get_last_error() if hasattr(ctypes, "get_last_error") else 0
                        release_err = MutexError(
                            f"ReleaseMutex failed during close for '{self._name}' (win32_error={err})."
                        )
                except Exception as exc:
                    release_err = exc
                finally:
                    self._holds_mutex = False
                    self._owner_thread_id = None

            self._handle = None
            self._closed = True

            if handle is not None and k32 is not None:
                try:
                    k32.CloseHandle(ctypes.c_void_p(handle))
                except Exception as exc:
                    _LOGGER.warning(
                        "CloseHandle failed for mutex '%s' (%s)", self._name, type(exc).__name__
                    )

            if release_err is not None:
                raise release_err


# ---------------------------------------------------------------------------
# Persistent Local Quarantine Store (`<state_dir>/quarantine_lock.json`)
# ---------------------------------------------------------------------------


class QuarantineStoreError(RuntimeError):
    """Base error for PersistentQuarantineStore."""


class QuarantinePersistenceError(QuarantineStoreError):
    """Raised when persisting a quarantine marker fails (caller MUST fail-closed)."""


class QuarantineMarkerCorruptError(QuarantineStoreError):
    """Raised when an existing quarantine marker is corrupt or unreadable."""


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _validate_no_secret_keys(data: Mapping[str, Any]) -> None:
    for key in data:
        lowered = str(key).strip().lower()
        if lowered == "fencing_token":
            continue
        if any(sub in lowered for sub in _FORBIDDEN_MARKER_SECRET_SUBSTRINGS):
            raise ValueError(f"Refusing to persist potentially sensitive key '{key}' in quarantine marker.")


@dataclass(frozen=True)
class QuarantineMarker:
    """Persistent local quarantine marker stored in `<state_dir>/quarantine_lock.json`.

    Explicitly separates `local_quarantine_id` from `server_quarantine_id` and
    `server_quarantine_epoch` so local incidents and server-assigned quarantine
    identities (e.g., from sweeper) are never conflated.
    """

    local_quarantine_id: str
    reason: str
    detected_at: str
    schema_version: int = QUARANTINE_SCHEMA_VERSION
    server_quarantine_id: str | None = None
    server_quarantine_epoch: int | None = None
    worker_id: str | None = None
    job_id: str | None = None
    fencing_token: int | None = None
    reported_to_db: bool = False
    source: str = "worker_local"

    @classmethod
    def create(
        cls,
        *,
        reason: str,
        source: str = "worker_local",
        local_quarantine_id: str | None = None,
        server_quarantine_id: str | None = None,
        server_quarantine_epoch: int | None = None,
        worker_id: str | None = None,
        job_id: str | None = None,
        fencing_token: int | None = None,
        reported_to_db: bool = False,
        detected_at: str | None = None,
    ) -> "QuarantineMarker":
        return cls(
            schema_version=QUARANTINE_SCHEMA_VERSION,
            local_quarantine_id=(local_quarantine_id or str(uuid.uuid4())).strip(),
            server_quarantine_id=(
                server_quarantine_id.strip()
                if isinstance(server_quarantine_id, str) and server_quarantine_id.strip()
                else None
            ),
            server_quarantine_epoch=server_quarantine_epoch,
            reason=reason.strip(),
            detected_at=(detected_at or _utc_now_iso()).strip(),
            worker_id=worker_id.strip() if isinstance(worker_id, str) and worker_id.strip() else None,
            job_id=job_id.strip() if isinstance(job_id, str) and job_id.strip() else None,
            fencing_token=fencing_token,
            reported_to_db=bool(reported_to_db),
            source=source.strip() or "worker_local",
        )

    def validate(self) -> None:
        if isinstance(self.schema_version, bool) or self.schema_version != QUARANTINE_SCHEMA_VERSION:
            raise ValueError(
                f"Unsupported quarantine marker schema_version: {self.schema_version!r}"
            )
        if not isinstance(self.local_quarantine_id, str) or not self.local_quarantine_id.strip():
            raise ValueError("local_quarantine_id must be a non-empty string.")
        if not isinstance(self.reason, str) or not self.reason.strip():
            raise ValueError("reason must be a non-empty string.")
        if not isinstance(self.detected_at, str) or not self.detected_at.strip():
            raise ValueError("detected_at must be a non-empty ISO-8601 timestamp string.")
        if self.server_quarantine_id is not None and (
            not isinstance(self.server_quarantine_id, str) or not self.server_quarantine_id.strip()
        ):
            raise ValueError("server_quarantine_id must be None or a non-empty string.")
        if self.server_quarantine_epoch is not None and (
            isinstance(self.server_quarantine_epoch, bool)
            or not isinstance(self.server_quarantine_epoch, int)
            or self.server_quarantine_epoch < 0
        ):
            raise ValueError("server_quarantine_epoch must be None or a non-negative integer.")
        if self.fencing_token is not None and (
            isinstance(self.fencing_token, bool)
            or not isinstance(self.fencing_token, int)
            or self.fencing_token < 0
        ):
            raise ValueError("fencing_token must be None or a non-negative integer.")
        if not isinstance(self.reported_to_db, bool):
            raise ValueError("reported_to_db must be a boolean.")
        if not isinstance(self.source, str) or not self.source.strip():
            raise ValueError("source must be a non-empty string.")

    def to_dict(self) -> dict[str, Any]:
        self.validate()
        payload: dict[str, Any] = {
            "schema_version": self.schema_version,
            "local_quarantine_id": self.local_quarantine_id,
            "server_quarantine_id": self.server_quarantine_id,
            "server_quarantine_epoch": self.server_quarantine_epoch,
            "reason": self.reason,
            "detected_at": self.detected_at,
            "worker_id": self.worker_id,
            "job_id": self.job_id,
            "fencing_token": self.fencing_token,
            "reported_to_db": self.reported_to_db,
            "source": self.source,
        }
        _validate_no_secret_keys(payload)
        return payload

    @classmethod
    def from_dict(cls, data: Any) -> "QuarantineMarker":
        if not isinstance(data, dict):
            raise ValueError("Quarantine marker JSON root must be an object.")
        _validate_no_secret_keys(data)
        marker = cls(
            schema_version=data.get("schema_version"),  # type: ignore[arg-type]
            local_quarantine_id=data.get("local_quarantine_id"),  # type: ignore[arg-type]
            server_quarantine_id=data.get("server_quarantine_id"),
            server_quarantine_epoch=data.get("server_quarantine_epoch"),
            reason=data.get("reason"),  # type: ignore[arg-type]
            detected_at=data.get("detected_at"),  # type: ignore[arg-type]
            worker_id=data.get("worker_id"),
            job_id=data.get("job_id"),
            fencing_token=data.get("fencing_token"),
            reported_to_db=data.get("reported_to_db"),  # type: ignore[arg-type]
            source=data.get("source", "worker_local"),
        )
        marker.validate()
        return marker


@dataclass(frozen=True)
class QuarantineReadResult:
    """Fail-closed result of reading `<state_dir>/quarantine_lock.json`."""

    is_quarantined: bool
    marker: QuarantineMarker | None = None
    corrupted: bool = False
    error: str | None = None


class PersistentQuarantineStore:
    """Durable, atomic, fail-closed local quarantine store.

    - Stores marker at `<state_dir>/quarantine_lock.json` (strictly outside
      `temp_root` and per-job directories).
    - Writes atomically via temp file in `state_dir` -> `flush()` -> `fsync()` ->
      `os.replace()`.
    - Fails closed (`is_quarantined=True, corrupted=True`) whenever the marker
      is corrupt, unreadable, a symlink, or has invalid schema.
    - Never deletes the marker automatically and never calls CEO Clear RPCs.
    """

    def __init__(
        self,
        state_dir: Path,
        *,
        fsync_fn: Callable[[int], None] | None = None,
        replace_fn: Callable[[str | os.PathLike[str], str | os.PathLike[str]], None] | None = None,
    ) -> None:
        raw_str = str(state_dir)
        if not raw_str.strip() or "\x00" in raw_str or "://" in raw_str:
            raise ValueError("state_dir must be a valid local filesystem path.")
        self._state_dir = Path(state_dir)
        self._fsync_fn = fsync_fn if fsync_fn is not None else os.fsync
        self._replace_fn = replace_fn if replace_fn is not None else os.replace

    @property
    def state_dir(self) -> Path:
        return self._state_dir

    @property
    def marker_path(self) -> Path:
        return self._state_dir / QUARANTINE_MARKER_FILENAME

    def read_state(self) -> QuarantineReadResult:
        """Reads quarantine state fail-closed.

        Returns `is_quarantined=False` ONLY when the marker file is confirmed absent.
        Any symlink, I/O error, JSON decode error, or schema violation returns
        `is_quarantined=True, corrupted=True` so heavy compute stays blocked.
        """
        path = self.marker_path
        try:
            if path.is_symlink():
                return QuarantineReadResult(
                    is_quarantined=True,
                    marker=None,
                    corrupted=True,
                    error="Quarantine marker must not be a symlink.",
                )
            if not path.exists():
                return QuarantineReadResult(
                    is_quarantined=False,
                    marker=None,
                    corrupted=False,
                    error=None,
                )
            if path.is_dir():
                return QuarantineReadResult(
                    is_quarantined=True,
                    marker=None,
                    corrupted=True,
                    error="Quarantine marker path is a directory.",
                )
            raw_text = path.read_text(encoding="utf-8")
        except Exception as exc:
            return QuarantineReadResult(
                is_quarantined=True,
                marker=None,
                corrupted=True,
                error=f"Failed to read quarantine marker ({type(exc).__name__}).",
            )

        try:
            parsed = json.loads(raw_text)
            marker = QuarantineMarker.from_dict(parsed)
        except Exception as exc:
            return QuarantineReadResult(
                is_quarantined=True,
                marker=None,
                corrupted=True,
                error=f"Corrupt quarantine marker ({type(exc).__name__}): {exc}",
            )

        return QuarantineReadResult(
            is_quarantined=True,
            marker=marker,
            corrupted=False,
            error=None,
        )

    def write_marker(self, marker: QuarantineMarker) -> Path:
        """Atomically writes `marker` to `<state_dir>/quarantine_lock.json`.

        Uses temp file -> write -> flush -> fsync -> os.replace.
        On any failure, removes only the temp file (never the existing marker)
        and raises `QuarantinePersistenceError`.
        """
        try:
            payload = marker.to_dict()
        except Exception as exc:
            raise QuarantinePersistenceError(f"Invalid quarantine marker: {exc}") from exc

        tmp_path: Path | None = None
        try:
            if self._state_dir.is_symlink():
                raise QuarantinePersistenceError("state_dir must not be a symlink.")
            self._state_dir.mkdir(parents=True, exist_ok=True)
            if self.marker_path.is_symlink():
                raise QuarantinePersistenceError("Quarantine marker path must not be a symlink.")

            serialized = json.dumps(payload, indent=2, sort_keys=True) + "\n"
            fd, raw_tmp = tempfile.mkstemp(
                prefix=".quarantine_lock.",
                suffix=".tmp",
                dir=str(self._state_dir),
            )
            tmp_path = Path(raw_tmp)
            with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
                handle.write(serialized)
                handle.flush()
                self._fsync_fn(handle.fileno())

            self._replace_fn(tmp_path, self.marker_path)
            tmp_path = None
            return self.marker_path
        except QuarantinePersistenceError:
            raise
        except Exception as exc:
            raise QuarantinePersistenceError(
                f"Failed to atomically persist quarantine marker ({type(exc).__name__})."
            ) from exc
        finally:
            if tmp_path is not None:
                try:
                    tmp_path.unlink(missing_ok=True)
                except Exception:
                    pass

    def update_server_identity(
        self,
        *,
        server_quarantine_id: str,
        server_quarantine_epoch: int,
        reported_to_db: bool = True,
    ) -> QuarantineMarker:
        """Updates server quarantine identity while preserving `local_quarantine_id`."""
        state = self.read_state()
        if state.corrupted or not state.is_quarantined or state.marker is None:
            raise QuarantineMarkerCorruptError(
                state.error or "Cannot update server identity: no valid local quarantine marker."
            )
        existing = state.marker
        updated = QuarantineMarker(
            schema_version=existing.schema_version,
            local_quarantine_id=existing.local_quarantine_id,
            server_quarantine_id=server_quarantine_id.strip(),
            server_quarantine_epoch=server_quarantine_epoch,
            reason=existing.reason,
            detected_at=existing.detected_at,
            worker_id=existing.worker_id,
            job_id=existing.job_id,
            fencing_token=existing.fencing_token,
            reported_to_db=bool(reported_to_db),
            source=existing.source,
        )
        self.write_marker(updated)
        return updated
