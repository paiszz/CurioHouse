"""Python-to-Remotion CLI bridge for Ekko Video Production Engine (Submilestone 2.3.2).

Security & reliability guarantees:
- Invokes `node` directly on `video/node_modules/@remotion/cli/remotion-cli.js` (never `npx`).
- Strictly uses `subprocess.Popen(args_list, shell=False, cwd=video_dir)` (never shell strings).
- Passes `--props=<render_props.json>` file path (never inline JSON on CLI).
- Enforces strict `Path.resolve()` containment inside `work_dir` & `video_dir` (no traversal/symlink escape).
- Enforces timeout, lease-loss abort (`LeaseLostError`), shutdown cancellation, and clean
  cross-platform process-tree termination (Windows `taskkill /T` + `CREATE_NEW_PROCESS_GROUP`;
  POSIX `start_new_session=True` + `os.killpg`).
- Never performs Supabase Storage uploads or database mutations.
"""

from __future__ import annotations

import ctypes
import json
import logging
import math
import os
import re
import shutil
import signal
import subprocess
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

_LOGGER = logging.getLogger("curiohouse.worker")

from worker.src.ekko.video_probe import SubprocessRunner, VideoProbeMetadata, probe_video
from worker.src.errors import (
    JobTimeoutError,
    LeaseLostError,
    PermanentJobError,
    ProcessTerminationError,
    RetryableJobError,
)

DEFAULT_COMPOSITION_ID = "BaseSmokeComposition"
DEFAULT_ENTRY_POINT = "src/index.ts"
COMPOSITION_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{1,128}$")

PopenFactory = Callable[..., Any]
ProcessTreeKiller = Callable[[Any], None]
LeaseCheckCallback = Callable[[], bool]


@dataclass(frozen=True)
class RemotionRenderResult:
    """Verified local render output returned by `render_remotion_video()`."""

    output_path: Path
    composition_id: str
    exit_code: int
    elapsed_sec: float
    size_bytes: int
    video_metadata: VideoProbeMetadata | None = None


def _reject_url_like(raw_path: Path | str, field_name: str) -> None:
    text = str(raw_path).strip().lower()
    if text.startswith(("http://", "https://", "file://", "storage://", "data:")):
        raise PermanentJobError(
            f"Invalid {field_name}: URLs are forbidden; local filesystem path required."
        )


def _assert_contained_within(candidate: Path, root: Path, label: str) -> Path:
    resolved_root = root.resolve()
    resolved_candidate = candidate.resolve()
    try:
        resolved_candidate.relative_to(resolved_root)
    except ValueError as exc:
        raise PermanentJobError(
            f"Path traversal blocked for {label}: escapes allowed directory."
        ) from exc
    return resolved_candidate


def _resolve_node_executable(node_bin: str) -> str:
    if not isinstance(node_bin, str) or not node_bin.strip():
        raise PermanentJobError("Node executable path must be a non-empty string.")
    cleaned = node_bin.strip()
    _reject_url_like(cleaned, "node_bin")

    exe_name = Path(cleaned).name.lower()
    if exe_name in {"npx", "npx.cmd", "npx.ps1", "npx.exe"}:
        raise PermanentJobError(
            "Using 'npx' is forbidden; invoke the Node.js executable directly."
        )

    candidate_path = Path(cleaned)
    if candidate_path.is_absolute() or any(sep in cleaned for sep in ("/", "\\")):
        if not candidate_path.is_file():
            raise PermanentJobError(f"Node executable not found: {cleaned}")
        return str(candidate_path.resolve())

    resolved = shutil.which(cleaned)
    if not resolved:
        raise PermanentJobError(f"Node executable '{cleaned}' not found in PATH.")
    return resolved


def _is_lease_lost(
    lease_lost_event: threading.Event | None,
    is_lease_valid: LeaseCheckCallback | None,
) -> bool:
    if lease_lost_event is not None and lease_lost_event.is_set():
        return True
    if is_lease_valid is not None and not is_lease_valid():
        return True
    return False


_JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000
_JOB_OBJECT_EXTENDED_LIMIT_INFO_CLASS = 9
_TH32CS_SNAPPROCESS = 0x00000002
_INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value


class _WindowsJobObject:
    """Thin Win32 Job Object wrapper (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) using kernel32."""

    def __init__(self) -> None:
        self._handle: int | None = None
        if os.name != "nt":
            return
        try:
            kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
            kernel32.CreateJobObjectW.restype = ctypes.c_void_p
            kernel32.CreateJobObjectW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p]
            handle = kernel32.CreateJobObjectW(None, None)
            if not handle:
                return

            class _IO_COUNTERS(ctypes.Structure):
                _fields_ = [
                    ("ReadOperationCount", ctypes.c_uint64),
                    ("WriteOperationCount", ctypes.c_uint64),
                    ("OtherOperationCount", ctypes.c_uint64),
                    ("ReadTransferCount", ctypes.c_uint64),
                    ("WriteTransferCount", ctypes.c_uint64),
                    ("OtherTransferCount", ctypes.c_uint64),
                ]

            class _BASIC_LIMIT_INFO(ctypes.Structure):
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

            class _EXTENDED_LIMIT_INFO(ctypes.Structure):
                _fields_ = [
                    ("BasicLimitInformation", _BASIC_LIMIT_INFO),
                    ("IoInfo", _IO_COUNTERS),
                    ("ProcessMemoryLimit", ctypes.c_size_t),
                    ("JobMemoryLimit", ctypes.c_size_t),
                    ("PeakProcessMemoryUsed", ctypes.c_size_t),
                    ("PeakJobMemoryUsed", ctypes.c_size_t),
                ]

            info = _EXTENDED_LIMIT_INFO()
            info.BasicLimitInformation.LimitFlags = _JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            ok = kernel32.SetInformationJobObject(
                ctypes.c_void_p(handle),
                _JOB_OBJECT_EXTENDED_LIMIT_INFO_CLASS,
                ctypes.byref(info),
                ctypes.sizeof(info),
            )
            if not ok:
                kernel32.CloseHandle(ctypes.c_void_p(handle))
                return
            self._handle = int(handle)
        except Exception as exc:
            _LOGGER.warning("Could not create Windows Job Object (%s)", type(exc).__name__)
            self._handle = None

    @property
    def is_active(self) -> bool:
        return self._handle is not None

    def assign_process(self, process_handle: int) -> bool:
        if self._handle is None or not isinstance(process_handle, int) or process_handle <= 0:
            return False
        try:
            kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
            return bool(
                kernel32.AssignProcessToJobObject(
                    ctypes.c_void_p(self._handle),
                    ctypes.c_void_p(process_handle),
                )
            )
        except Exception as exc:
            _LOGGER.warning("AssignProcessToJobObject failed (%s)", type(exc).__name__)
            return False

    def terminate_and_close(self) -> bool:
        if self._handle is None:
            return False
        handle = self._handle
        self._handle = None
        try:
            kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
            terminated = bool(kernel32.TerminateJobObject(ctypes.c_void_p(handle), 1))
            kernel32.CloseHandle(ctypes.c_void_p(handle))
            return terminated
        except Exception as exc:
            _LOGGER.warning("TerminateJobObject failed (%s)", type(exc).__name__)
            try:
                ctypes.windll.kernel32.CloseHandle(ctypes.c_void_p(handle))  # type: ignore[attr-defined]
            except Exception:
                pass
            return False

    def close(self) -> None:
        if self._handle is None:
            return
        handle = self._handle
        self._handle = None
        try:
            ctypes.windll.kernel32.CloseHandle(ctypes.c_void_p(handle))  # type: ignore[attr-defined]
        except Exception:
            pass


_PROCESS_QUERY_LIMITED_INFORMATION = 0x1000


def _get_windows_process_creation_time_from_handle(handle: int) -> int | None:
    """Returns a Windows process creation timestamp (100ns FILETIME ticks), or None."""
    if os.name != "nt" or not isinstance(handle, int) or handle <= 0:
        return None
    try:
        kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
        creation = ctypes.c_uint64(0)
        exit_t = ctypes.c_uint64(0)
        kernel_t = ctypes.c_uint64(0)
        user_t = ctypes.c_uint64(0)
        ok = kernel32.GetProcessTimes(
            ctypes.c_void_p(handle),
            ctypes.byref(creation),
            ctypes.byref(exit_t),
            ctypes.byref(kernel_t),
            ctypes.byref(user_t),
        )
        return int(creation.value) if ok and creation.value > 0 else None
    except Exception:
        return None


def _get_windows_process_creation_time_by_pid(pid: int) -> int | None:
    """Queries creation timestamp for a Windows PID (best-effort PID reuse guard)."""
    if os.name != "nt" or not isinstance(pid, int) or pid <= 0:
        return None
    try:
        kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
        kernel32.OpenProcess.restype = ctypes.c_void_p
        proc_handle = kernel32.OpenProcess(
            _PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid)
        )
        if not proc_handle:
            return None
        try:
            return _get_windows_process_creation_time_from_handle(int(proc_handle))
        finally:
            kernel32.CloseHandle(ctypes.c_void_p(proc_handle))
    except Exception:
        return None


def _snapshot_windows_process_pairs() -> list[tuple[int, int]]:
    """Returns `(pid, ppid)` pairs from a single Toolhelp32 snapshot.

    Fail-closed: raises `ProcessTerminationError` if snapshot creation or
    enumeration fails (never silently returns an empty list).
    """
    if os.name != "nt":
        return []
    try:
        kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]

        class _PROCESSENTRY32W(ctypes.Structure):
            _fields_ = [
                ("dwSize", ctypes.c_uint32),
                ("cntUsage", ctypes.c_uint32),
                ("th32ProcessID", ctypes.c_uint32),
                ("th32DefaultHeapID", ctypes.c_size_t),
                ("th32ModuleID", ctypes.c_uint32),
                ("cntThreads", ctypes.c_uint32),
                ("th32ParentProcessID", ctypes.c_uint32),
                ("pcPriClassBase", ctypes.c_long),
                ("dwFlags", ctypes.c_uint32),
                ("szExeFile", ctypes.c_wchar * 260),
            ]

        kernel32.CreateToolhelp32Snapshot.restype = ctypes.c_void_p
        snap = kernel32.CreateToolhelp32Snapshot(_TH32CS_SNAPPROCESS, 0)
        if not snap or snap == _INVALID_HANDLE_VALUE:
            raise ProcessTerminationError(
                "CreateToolhelp32Snapshot failed; cannot verify Windows descendants."
            )
        try:
            entry = _PROCESSENTRY32W()
            entry.dwSize = ctypes.sizeof(_PROCESSENTRY32W)
            if not kernel32.Process32FirstW(ctypes.c_void_p(snap), ctypes.byref(entry)):
                raise ProcessTerminationError(
                    "Process32FirstW failed; cannot enumerate Windows process snapshot."
                )
            pairs: list[tuple[int, int]] = []
            while True:
                pairs.append((int(entry.th32ProcessID), int(entry.th32ParentProcessID)))
                if not kernel32.Process32NextW(ctypes.c_void_p(snap), ctypes.byref(entry)):
                    break
            return pairs
        finally:
            kernel32.CloseHandle(ctypes.c_void_p(snap))
    except ProcessTerminationError:
        raise
    except Exception as exc:
        raise ProcessTerminationError(
            f"Windows descendant enumeration failed ({type(exc).__name__})."
        ) from exc


def _list_windows_child_pids(
    parent_pid: int,
    *,
    min_creation_time: int | None = None,
    snapshot_provider: Callable[[], list[tuple[int, int]]] | None = None,
    creation_time_provider: Callable[[int], int | None] | None = None,
) -> list[int]:
    """Collects ALL descendant PIDs of `parent_pid` via BFS over one Toolhelp32 snapshot.

    - Walks children, grandchildren, and deeper descendants.
    - Mitigates PID reuse when `min_creation_time` is provided by excluding candidates
      verified to have started strictly BEFORE `parent_pid`; conservatively retains
      any candidate whose creation time cannot be verified.
    - Fail-closed: raises `ProcessTerminationError` if snapshot or enumeration fails.
    """
    if not isinstance(parent_pid, int) or parent_pid <= 0:
        return []
    if snapshot_provider is None and os.name != "nt":
        return []

    snap_fn = snapshot_provider if snapshot_provider is not None else _snapshot_windows_process_pairs
    try:
        pairs = snap_fn()
    except ProcessTerminationError:
        raise
    except Exception as exc:
        raise ProcessTerminationError(
            f"Failed to read Windows process snapshot ({type(exc).__name__})."
        ) from exc

    children_by_parent: dict[int, list[int]] = {}
    for pid, ppid in pairs:
        if pid > 0 and ppid > 0 and pid != ppid:
            children_by_parent.setdefault(ppid, []).append(pid)

    descendants: list[int] = []
    visited: set[int] = {parent_pid}
    queue: list[int] = [parent_pid]
    while queue:
        current = queue.pop(0)
        for child in children_by_parent.get(current, ()):
            if child not in visited:
                visited.add(child)
                descendants.append(child)
                queue.append(child)

    if min_creation_time is None or not descendants:
        return descendants

    ctime_fn = (
        creation_time_provider
        if creation_time_provider is not None
        else _get_windows_process_creation_time_by_pid
    )
    filtered: list[int] = []
    for dpid in descendants:
        ctime = ctime_fn(dpid)
        if ctime is not None and ctime < min_creation_time:
            # Verified to predate parent_pid -> PID reuse, not our descendant
            continue
        # Conservatively keep if creation time >= min_creation_time or unverifiable
        filtered.append(dpid)
    return filtered


def _default_terminate_process_tree(
    proc: Any,
    *,
    job_object: _WindowsJobObject | None = None,
    parent_creation_time: int | None = None,
    known_pgid: int | None = None,
    os_name: str | None = None,
    subprocess_runner: SubprocessRunner | None = None,
    child_pids_provider: Callable[[int], list[int]] | None = None,
    posix_getpgid: Callable[[int], int] | None = None,
    posix_killpg: Callable[[int, int], None] | None = None,
) -> None:
    """Fail-closed process tree termination for Windows and POSIX.

    - Windows: terminates attached Win32 Job Object (`TerminateJobObject` + `CloseHandle`)
      and invokes `taskkill /F /T /PID <pid>` + `terminate()`/`kill()` fallbacks, then
      verifies BOTH parent and ALL descendant PIDs (BFS) are dead.
    - POSIX: uses `known_pgid` (equal to `proc.pid` under `start_new_session=True`) if
      `getpgid(pid)` fails because parent already exited, sends `SIGTERM`, escalates to
      `SIGKILL`, and conservatively treats permission/unknown errors on `killpg(pgid, 0)`
      as still alive.
    - Fail-closed: raises `ProcessTerminationError` if parent or any descendant/group
      cannot be confirmed dead or if verification fails.
    """
    target_os = os.name if os_name is None else os_name
    runner = subprocess_runner if subprocess_runner is not None else subprocess.run
    pid = getattr(proc, "pid", None)
    children_fn = (
        child_pids_provider
        if child_pids_provider is not None
        else (
            (lambda p: _list_windows_child_pids(p, min_creation_time=parent_creation_time))
            if target_os == "nt"
            else (lambda _p: [])
        )
    )

    if target_os == "nt":
        if job_object is not None and job_object.is_active:
            job_object.terminate_and_close()

        if proc.poll() is None and isinstance(pid, int) and pid > 0:
            try:
                tk_res = runner(
                    ["taskkill", "/F", "/T", "/PID", str(pid)],
                    shell=False,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=5.0,
                    check=False,
                )
                if tk_res.returncode != 0:
                    _LOGGER.warning(
                        "taskkill /F /T exited with code %s for pid=%s",
                        tk_res.returncode,
                        pid,
                    )
            except subprocess.TimeoutExpired:
                _LOGGER.warning("taskkill /F /T timed out for pid=%s", pid)
            except Exception as exc:
                _LOGGER.warning(
                    "taskkill /F /T failed for pid=%s (%s)", pid, type(exc).__name__
                )

            try:
                proc.wait(timeout=2.0)
            except Exception:
                pass

        if proc.poll() is None:
            try:
                proc.terminate()
            except Exception as exc:
                _LOGGER.warning(
                    "Fallback proc.terminate() failed for pid=%s (%s)",
                    pid,
                    type(exc).__name__,
                )
            try:
                proc.wait(timeout=2.0)
            except Exception:
                pass

        if proc.poll() is None:
            try:
                proc.kill()
            except Exception as exc:
                _LOGGER.warning(
                    "Fallback proc.kill() failed for pid=%s (%s)",
                    pid,
                    type(exc).__name__,
                )
            try:
                proc.wait(timeout=5.0)
            except Exception as exc:
                _LOGGER.warning(
                    "Final proc.wait() timed out for pid=%s (%s)",
                    pid,
                    type(exc).__name__,
                )

        if proc.poll() is None:
            raise ProcessTerminationError(
                f"Failed to confirm termination of Windows parent process pid={pid}."
            )

        # Fail-closed verification of ALL descendants after parent exit
        if isinstance(pid, int) and pid > 0:
            try:
                surviving_descendants = children_fn(pid)
            except ProcessTerminationError:
                raise
            except Exception as exc:
                raise ProcessTerminationError(
                    f"Windows descendant verification failed for pid={pid} ({type(exc).__name__})."
                ) from exc

            if surviving_descendants:
                for desc_pid in surviving_descendants:
                    try:
                        runner(
                            ["taskkill", "/F", "/T", "/PID", str(desc_pid)],
                            shell=False,
                            stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL,
                            timeout=5.0,
                            check=False,
                        )
                    except Exception:
                        pass
                try:
                    remaining = children_fn(pid)
                except ProcessTerminationError:
                    raise
                except Exception as exc:
                    raise ProcessTerminationError(
                        f"Windows descendant re-verification failed for pid={pid} ({type(exc).__name__})."
                    ) from exc
                if remaining:
                    raise ProcessTerminationError(
                        f"Windows descendant process(es) still alive for pid={pid}: {remaining}"
                    )
        return

    # POSIX process-group termination + conservative liveness verification
    getpgid_fn = posix_getpgid or getattr(os, "getpgid", None)
    killpg_fn = posix_killpg or getattr(os, "killpg", None)
    sigterm = getattr(signal, "SIGTERM", 15)
    sigkill = getattr(signal, "SIGKILL", 9)

    pgid: int | None = known_pgid if isinstance(known_pgid, int) and known_pgid > 0 else None
    if isinstance(pid, int) and pid > 0:
        if getpgid_fn is not None:
            try:
                pgid = int(getpgid_fn(pid))
            except ProcessLookupError:
                # Parent already exited; keep known_pgid (or pid from start_new_session=True)
                pgid = pgid if pgid is not None else pid
            except Exception:
                pgid = pgid if pgid is not None else pid
        elif pgid is None:
            pgid = pid

    def _is_posix_group_alive() -> bool:
        if pgid is None or killpg_fn is None:
            return False
        try:
            killpg_fn(pgid, 0)
            return True
        except ProcessLookupError:
            return False
        except PermissionError:
            return True
        except Exception:
            # Conservative fail-closed: unknown verification error != confirmed dead
            return True

    if proc.poll() is None or _is_posix_group_alive():
        if pgid is not None and killpg_fn is not None:
            try:
                killpg_fn(pgid, sigterm)
            except ProcessLookupError:
                pass
            except Exception as exc:
                _LOGGER.warning(
                    "POSIX SIGTERM killpg failed for pid=%s (%s); falling back to terminate()",
                    pid,
                    type(exc).__name__,
                )
                try:
                    proc.terminate()
                except Exception:
                    pass
        else:
            try:
                proc.terminate()
            except Exception:
                pass

        try:
            proc.wait(timeout=3.0)
        except Exception:
            pass

    if proc.poll() is None or _is_posix_group_alive():
        if pgid is not None and killpg_fn is not None:
            try:
                killpg_fn(pgid, sigkill)
            except ProcessLookupError:
                pass
            except Exception as exc:
                _LOGGER.warning(
                    "POSIX SIGKILL killpg failed for pid=%s (%s); falling back to kill()",
                    pid,
                    type(exc).__name__,
                )
                try:
                    proc.kill()
                except Exception:
                    pass
        if proc.poll() is None:
            try:
                proc.kill()
            except Exception:
                pass
        try:
            proc.wait(timeout=5.0)
        except Exception as exc:
            _LOGGER.warning(
                "Final POSIX proc.wait() timed out for pid=%s (%s)",
                pid,
                type(exc).__name__,
            )

    if proc.poll() is None or _is_posix_group_alive():
        raise ProcessTerminationError(
            f"Failed to confirm termination of POSIX process group for pid={pid} (pgid={pgid})."
        )


def _validate_and_build_render_command(
    *,
    video_dir: Path,
    work_dir: Path,
    render_props_path: Path,
    output_video_path: Path,
    composition_id: str,
    entry_point: str,
    node_bin: str,
    concurrency: int,
) -> tuple[list[str], Path, Path, Path]:
    """Validates all paths & parameters and builds the shell-free Remotion CLI command."""
    if not isinstance(composition_id, str) or not COMPOSITION_ID_PATTERN.match(
        composition_id.strip()
    ):
        raise PermanentJobError("Invalid Remotion composition_id.")
    clean_comp_id = composition_id.strip()

    if isinstance(concurrency, bool) or not isinstance(concurrency, int) or not (1 <= concurrency <= 16):
        raise PermanentJobError("Render concurrency must be an integer between 1 and 16.")

    _reject_url_like(video_dir, "video_dir")
    _reject_url_like(work_dir, "work_dir")
    _reject_url_like(render_props_path, "render_props_path")
    _reject_url_like(output_video_path, "output_video_path")

    if not video_dir.exists() or not video_dir.is_dir():
        raise PermanentJobError(f"Remotion workspace directory not found: {video_dir}")
    resolved_video_dir = video_dir.resolve()

    if not work_dir.exists() or not work_dir.is_dir():
        raise PermanentJobError(f"Worker work_dir not found: {work_dir}")
    resolved_work_dir = work_dir.resolve()

    resolved_node = _resolve_node_executable(node_bin)

    cli_script = resolved_video_dir / "node_modules" / "@remotion" / "cli" / "remotion-cli.js"
    if not cli_script.is_file():
        raise PermanentJobError(
            "Remotion CLI script not found in video/node_modules/@remotion/cli/remotion-cli.js."
        )
    resolved_cli = _assert_contained_within(cli_script, resolved_video_dir, "remotion-cli")

    if not isinstance(entry_point, str) or not entry_point.strip():
        raise PermanentJobError("Remotion entry_point must be a non-empty relative path.")
    entry_path = Path(entry_point.strip())
    if entry_path.is_absolute():
        raise PermanentJobError("Remotion entry_point must be relative to video_dir.")
    resolved_entry = _assert_contained_within(
        resolved_video_dir / entry_path, resolved_video_dir, "entry_point"
    )
    if not resolved_entry.is_file():
        raise PermanentJobError(f"Remotion entry point not found: {entry_point}")
    entry_rel_posix = resolved_entry.relative_to(resolved_video_dir).as_posix()

    # Validate render_props.json is safely contained inside work_dir, not a symlink, and valid JSON
    if render_props_path.is_symlink():
        raise PermanentJobError("render_props.json must not be a symlink.")
    if ".." in render_props_path.parts:
        raise PermanentJobError(
            "render_props_path must not contain '..' traversal segments."
        )
    resolved_props = _assert_contained_within(
        render_props_path, resolved_work_dir, "render_props_path"
    )
    if not resolved_props.exists() or not resolved_props.is_file():
        raise PermanentJobError(f"render_props.json not found: {render_props_path.name}")
    try:
        parsed_props = json.loads(resolved_props.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise PermanentJobError("render_props.json is unreadable or invalid JSON.") from exc
    if not isinstance(parsed_props, dict):
        raise PermanentJobError("render_props.json must contain a JSON object.")

    # Validate output_video_path is safely contained inside work_dir and not a symlink/dir/props
    if output_video_path.is_symlink():
        raise PermanentJobError("Output video path must not be a symlink.")
    if output_video_path.exists() and output_video_path.is_dir():
        raise PermanentJobError("Output video path cannot be a directory.")
    # Reject raw `..` segments before resolve as an extra guard
    if ".." in output_video_path.parts:
        raise PermanentJobError("Output video path must not contain '..' traversal segments.")
    resolved_output = _assert_contained_within(
        output_video_path, resolved_work_dir, "output_video_path"
    )
    if resolved_output == resolved_props:
        raise PermanentJobError("Output video path cannot be the same as render_props.json.")

    cmd = [
        resolved_node,
        str(resolved_cli),
        "render",
        entry_rel_posix,
        clean_comp_id,
        str(resolved_output),
        f"--props={resolved_props}",
        f"--public-dir={resolved_work_dir}",
        "--codec=h264",
        "--pixel-format=yuv420p",
        "--color-space=bt709",
        f"--concurrency={concurrency}",
        "--overwrite",
        "--log=error",
    ]
    return cmd, resolved_video_dir, resolved_work_dir, resolved_output


def render_remotion_video(
    *,
    video_dir: Path,
    work_dir: Path,
    render_props_path: Path,
    output_video_path: Path,
    composition_id: str = DEFAULT_COMPOSITION_ID,
    entry_point: str = DEFAULT_ENTRY_POINT,
    node_bin: str = "node",
    concurrency: int = 2,
    timeout_sec: float = 300.0,
    lease_lost_event: threading.Event | None = None,
    shutdown_event: threading.Event | None = None,
    cancel_event: threading.Event | None = None,
    is_lease_valid: LeaseCheckCallback | None = None,
    validate_with_ffprobe: bool = True,
    ffprobe_bin: str = "ffprobe",
    strict_resolution: bool = True,
    require_audio: bool = True,
    poll_interval_sec: float = 0.1,
    popen_factory: PopenFactory = subprocess.Popen,
    tree_killer: ProcessTreeKiller = _default_terminate_process_tree,
    ffprobe_runner: SubprocessRunner = subprocess.run,
) -> RemotionRenderResult:
    """Executes Remotion CLI via Node.js (`shell=False`) and validates the rendered MP4.

    Integrates with Worker lease/shutdown events without creating a new heartbeat loop,
    and performs zero Storage uploads or database updates.
    """
    if isinstance(timeout_sec, bool) or not isinstance(timeout_sec, (int, float)):
        raise PermanentJobError("Render timeout_sec must be a positive finite number.")
    clean_timeout = float(timeout_sec)
    if not math.isfinite(clean_timeout) or clean_timeout <= 0:
        raise PermanentJobError("Render timeout_sec must be a positive finite number.")

    if _is_lease_lost(lease_lost_event, is_lease_valid):
        raise LeaseLostError("Lease lost before starting Remotion render.")
    if cancel_event is not None and cancel_event.is_set():
        raise JobTimeoutError("Remotion render aborted before start due to job timeout.")
    if shutdown_event is not None and shutdown_event.is_set():
        raise RetryableJobError("Remotion render cancelled before start due to worker shutdown.")

    cmd, resolved_video_dir, resolved_work_dir, resolved_output = (
        _validate_and_build_render_command(
            video_dir=video_dir,
            work_dir=work_dir,
            render_props_path=render_props_path,
            output_video_path=output_video_path,
            composition_id=composition_id,
            entry_point=entry_point,
            node_bin=node_bin,
            concurrency=concurrency,
        )
    )

    resolved_output.parent.mkdir(parents=True, exist_ok=True)
    # Re-verify parent wasn't redirected via symlink
    _assert_contained_within(resolved_output.parent, resolved_work_dir, "output_video_parent")

    popen_kwargs: dict[str, Any] = {
        "cwd": str(resolved_video_dir),
        "shell": False,
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
    }
    if os.name == "nt":
        popen_kwargs["creationflags"] = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
    else:
        popen_kwargs["start_new_session"] = True

    started_at = time.monotonic()
    job_object: _WindowsJobObject | None = None
    try:
        proc = popen_factory(cmd, **popen_kwargs)
    except FileNotFoundError as exc:
        raise PermanentJobError(f"Failed to launch Node executable: {cmd[0]}") from exc
    except Exception as exc:
        raise RetryableJobError(
            f"Failed to start Remotion render process ({type(exc).__name__})."
        ) from exc

    # On Windows with a real subprocess.Popen, attach immediately to a Job Object
    # configured with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE and record parent creation time
    # for PID-reuse mitigation during descendant verification.
    parent_creation_time: int | None = None
    known_pgid: int | None = (
        int(proc.pid) if os.name != "nt" and isinstance(getattr(proc, "pid", None), int) else None
    )
    if os.name == "nt" and isinstance(proc, subprocess.Popen):
        raw_handle = getattr(proc, "_handle", None)
        if isinstance(raw_handle, int) and raw_handle > 0:
            parent_creation_time = _get_windows_process_creation_time_from_handle(raw_handle)
            candidate_job = _WindowsJobObject()
            if candidate_job.is_active and candidate_job.assign_process(raw_handle):
                job_object = candidate_job
            else:
                candidate_job.close()

    def _terminate_fail_closed() -> None:
        if tree_killer is _default_terminate_process_tree:
            _default_terminate_process_tree(
                proc,
                job_object=job_object,
                parent_creation_time=parent_creation_time,
                known_pgid=known_pgid,
            )
        else:
            tree_killer(proc)
            if proc.poll() is None:
                raise ProcessTerminationError(
                    f"Custom tree_killer did not terminate process pid={getattr(proc, 'pid', None)}."
                )

    sleep_step = max(0.01, min(0.25, float(poll_interval_sec)))
    try:
        while True:
            rc = proc.poll()
            if rc is not None:
                break

            if _is_lease_lost(lease_lost_event, is_lease_valid):
                _terminate_fail_closed()
                raise LeaseLostError("Lease lost during Remotion render; process terminated.")

            if cancel_event is not None and cancel_event.is_set():
                _terminate_fail_closed()
                raise JobTimeoutError(
                    "Remotion render aborted due to job timeout; process terminated."
                )

            if shutdown_event is not None and shutdown_event.is_set():
                _terminate_fail_closed()
                raise RetryableJobError(
                    "Remotion render cancelled due to worker shutdown; process terminated."
                )

            if (time.monotonic() - started_at) >= clean_timeout:
                _terminate_fail_closed()
                raise JobTimeoutError(
                    f"Remotion render timed out after {clean_timeout:.1f}s."
                )

            time.sleep(sleep_step)
    except BaseException:
        if proc.poll() is None:
            _terminate_fail_closed()
        raise
    finally:
        if job_object is not None:
            job_object.close()

    elapsed_sec = round(time.monotonic() - started_at, 3)

    # Final lease/cancel/shutdown guard before accepting output
    if _is_lease_lost(lease_lost_event, is_lease_valid):
        raise LeaseLostError("Lease lost right after Remotion render completed.")
    if cancel_event is not None and cancel_event.is_set():
        raise JobTimeoutError("Job timeout triggered right after Remotion render completed.")
    if shutdown_event is not None and shutdown_event.is_set():
        raise RetryableJobError("Worker shutdown requested after Remotion render.")

    if rc != 0:
        raise RetryableJobError(f"Remotion render failed with exit code {rc}.")

    # Output file validation
    if resolved_output.is_symlink():
        raise PermanentJobError("Rendered output video is a symlink; rejected.")
    if not resolved_output.exists() or not resolved_output.is_file():
        raise RetryableJobError("Remotion exited 0 but output video file is missing.")
    _assert_contained_within(resolved_output, resolved_work_dir, "output_video_path")

    size_bytes = resolved_output.stat().st_size
    if size_bytes <= 0:
        raise RetryableJobError("Remotion exited 0 but produced an empty (0-byte) video file.")

    video_meta: VideoProbeMetadata | None = None
    if validate_with_ffprobe:
        video_meta = probe_video(
            resolved_output,
            ffprobe_bin=ffprobe_bin,
            strict_resolution=strict_resolution,
            require_audio=require_audio,
            runner=ffprobe_runner,
        )

    return RemotionRenderResult(
        output_path=resolved_output,
        composition_id=composition_id.strip(),
        exit_code=rc,
        elapsed_sec=elapsed_sec,
        size_bytes=size_bytes,
        video_metadata=video_meta,
    )
