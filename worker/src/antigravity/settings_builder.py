"""Deterministic per-session settings builder for Antigravity CLI (Step 2A).

Security & honesty notes:
- Produces an isolated session settings JSON object intended for `agy --settings <path>`.
- NEVER reads or modifies global `~/.gemini/antigravity-cli/settings.json` or IDE settings.
- NOT a complete sandbox: prior empirical audit (Tahap 2B.4) proved that `search_web`
  still executes even under `toolPermission: "strict"` and all six wildcard deny rules.
  This configuration is one layer of defense-in-depth alongside fail-closed stream audit.
"""

from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path
from typing import Any

DENIED_PERMISSION_RULES: tuple[str, ...] = (
    "read_file(*)",
    "write_file(*)",
    "command(*)",
    "read_url(*)",
    "execute_url(*)",
    "mcp(*)",
)

DEFAULT_SESSION_SETTINGS_FILENAME = "session_settings.json"


def build_session_settings() -> dict[str, Any]:
    """Returns a fresh, deterministic restrictive session settings dictionary."""
    return {
        "agentMode": "",
        "toolPermission": "strict",
        "allowNonWorkspaceAccess": False,
        "enableTerminalSandbox": True,
        "disableSlashCommands": True,
        "useG1Credits": False,
        "permissions": {
            "allow": [],
            "ask": [],
            "deny": list(DENIED_PERMISSION_RULES),
        },
    }


def serialize_session_settings() -> str:
    """Returns deterministic UTF-8 JSON text for per-session CLI settings."""
    return json.dumps(build_session_settings(), indent=2, ensure_ascii=False) + "\n"


def _is_within_directory(candidate: Path, parent: Path) -> bool:
    try:
        candidate.resolve().relative_to(parent.resolve())
        return True
    except ValueError:
        return False


def write_session_settings(
    run_dir: Path,
    filename: str = DEFAULT_SESSION_SETTINGS_FILENAME,
) -> Path:
    """Atomically writes per-session settings JSON strictly inside `run_dir`.

    Guards against:
    - Empty filenames, NUL characters, Windows drive/ADS `:` specifiers, and path
      traversal escaping `run_dir`.
    - Accidental writes into `~/.gemini` global configuration directories.
    - Symlink targets redirecting writes outside `run_dir`.
    - Partial writes via temp file + `os.replace`, cleaning up on failure.

    Limitation:
    - The symlink check + `os.replace` pattern is defense-in-depth for a private
      per-run directory, not an absolute portable TOCTOU-free guarantee against a
      concurrent adversarial local process with write access to `run_dir`.
    """
    if not isinstance(run_dir, Path):
        raise ValueError("run_dir must be a pathlib.Path.")
    if not run_dir.exists() or not run_dir.is_dir():
        raise ValueError("run_dir must be an existing directory.")
    if not isinstance(filename, str) or not filename.strip():
        raise ValueError("filename must be a non-empty string.")
    if "\x00" in filename:
        raise ValueError("filename must not contain NUL characters.")
    if ":" in filename:
        raise ValueError("filename must not contain ':' (Windows drive/ADS specifier).")
    if filename in (".", "..") or Path(filename).is_absolute() or "/" in filename or "\\" in filename:
        raise ValueError("filename must be a single relative file name without path separators.")

    resolved_run_dir = run_dir.resolve()
    gemini_global_dir = (Path.home() / ".gemini").resolve()
    if _is_within_directory(resolved_run_dir, gemini_global_dir):
        raise ValueError(
            "Refusing to write session settings inside global ~/.gemini directory."
        )

    raw_target = resolved_run_dir / filename
    if raw_target.is_symlink():
        raise ValueError("Target settings path must not be a symlink.")

    target_path = raw_target.resolve()
    if not _is_within_directory(target_path, resolved_run_dir):
        raise ValueError("Target settings path escapes run_dir.")

    payload = serialize_session_settings()
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=str(resolved_run_dir),
            prefix=".session_settings_",
            suffix=".tmp",
            delete=False,
        ) as tmp_file:
            tmp_path = Path(tmp_file.name)
            tmp_file.write(payload)
            tmp_file.flush()
            os.fsync(tmp_file.fileno())
        os.replace(tmp_path, raw_target)
        tmp_path = None
    except Exception:
        if tmp_path is not None:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass
        raise

    return target_path
