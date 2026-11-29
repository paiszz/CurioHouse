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


def _default_terminate_process_tree(proc: Any) -> None:
    """Terminates the Remotion Node process and any Chromium child processes cleanly.

    - Windows: invokes `taskkill /F /T /PID <pid>` FIRST while parent PID is alive
      so child Chromium processes are terminated together; falls back to `terminate()`
      and `kill()` if `taskkill` fails, times out, or the parent remains alive.
    - POSIX: sends `SIGTERM` to the dedicated process group (`os.killpg`), waits briefly,
      and escalates to `SIGKILL` if the process does not exit.
    """
    if proc.poll() is not None:
        return

    pid = getattr(proc, "pid", None)
    if os.name == "nt":
        if isinstance(pid, int) and pid > 0:
            try:
                tk_res = subprocess.run(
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
    else:
        if isinstance(pid, int) and pid > 0:
            try:
                pgid = os.getpgid(pid)
                os.killpg(pgid, signal.SIGTERM)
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
            if isinstance(pid, int) and pid > 0:
                try:
                    os.killpg(os.getpgid(pid), signal.SIGKILL)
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
            else:
                try:
                    proc.kill()
                except Exception:
                    pass

    try:
        proc.wait(timeout=5.0)
    except Exception as exc:
        _LOGGER.warning(
            "Final proc.wait() did not complete cleanly for pid=%s (%s)",
            pid,
            type(exc).__name__,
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
    try:
        proc = popen_factory(cmd, **popen_kwargs)
    except FileNotFoundError as exc:
        raise PermanentJobError(f"Failed to launch Node executable: {cmd[0]}") from exc
    except Exception as exc:
        raise RetryableJobError(
            f"Failed to start Remotion render process ({type(exc).__name__})."
        ) from exc

    sleep_step = max(0.01, min(0.25, float(poll_interval_sec)))
    try:
        while True:
            rc = proc.poll()
            if rc is not None:
                break

            if _is_lease_lost(lease_lost_event, is_lease_valid):
                tree_killer(proc)
                raise LeaseLostError("Lease lost during Remotion render; process terminated.")

            if shutdown_event is not None and shutdown_event.is_set():
                tree_killer(proc)
                raise RetryableJobError(
                    "Remotion render cancelled due to worker shutdown; process terminated."
                )

            if (time.monotonic() - started_at) >= clean_timeout:
                tree_killer(proc)
                raise JobTimeoutError(
                    f"Remotion render timed out after {clean_timeout:.1f}s."
                )

            time.sleep(sleep_step)
    except BaseException:
        if proc.poll() is None:
            tree_killer(proc)
        raise

    elapsed_sec = round(time.monotonic() - started_at, 3)

    # Final lease/shutdown guard before accepting output
    if _is_lease_lost(lease_lost_event, is_lease_valid):
        raise LeaseLostError("Lease lost right after Remotion render completed.")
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
