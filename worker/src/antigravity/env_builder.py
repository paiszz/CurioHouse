"""Strict allowlist environment builder for Antigravity CLI subprocesses (Step 2A).

Design principles:
- Builds a clean environment dictionary strictly from `{}` (NEVER `os.environ.copy()`).
- Copies ONLY explicitly allowlisted Windows system/profile variables.
- Always overrides `TEMP` and `TMP` to the isolated per-run temporary directory.
- Never mutates the caller's `source_env` or `os.environ`.
- Never includes environment values in error messages.

NOTE (`UNVERIFIED`): Compatibility of this minimal allowlist with Antigravity CLI OAuth
on Windows has not yet been tested against `agy models` (scheduled for Step 2C).
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Iterable, Mapping

WINDOWS_SYSTEM_ALLOWLIST: tuple[str, ...] = (
    "SystemRoot",
    "SystemDrive",
    "windir",
    "ComSpec",
    "OS",
    "PATHEXT",
    "PATH",
    "NUMBER_OF_PROCESSORS",
    "PROCESSOR_ARCHITECTURE",
    "ProgramData",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "CommonProgramFiles",
    "CommonProgramW6432",
    "ALLUSERSPROFILE",
)

WINDOWS_PROFILE_ALLOWLIST: tuple[str, ...] = (
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
    "APPDATA",
    "LOCALAPPDATA",
    "USERNAME",
    "USERDOMAIN",
    "USERDOMAIN_ROAMINGPROFILE",
    "COMPUTERNAME",
    "LOGONSERVER",
    "SESSIONNAME",
)

TEMP_OVERRIDE_KEYS: tuple[str, ...] = ("TEMP", "TMP")

# Combined allowlist of copyable source variables (TEMP/TMP are always overridden).
COPYABLE_ENV_ALLOWLIST: tuple[str, ...] = (
    *WINDOWS_SYSTEM_ALLOWLIST,
    *WINDOWS_PROFILE_ALLOWLIST,
)

# Minimum variables required for Windows process execution (`SystemRoot`, `PATH`)
# and user profile / local AppData resolution (`USERPROFILE`, `LOCALAPPDATA`).
REQUIRED_ENV_KEYS: tuple[str, ...] = (
    "SystemRoot",
    "PATH",
    "USERPROFILE",
    "LOCALAPPDATA",
)

_URL_PREFIXES = ("http://", "https://", "file://", "storage://", "data:")


def build_isolated_cli_env(
    run_temp_dir: Path,
    *,
    source_env: Mapping[str, str] | None = None,
    required_keys: Iterable[str] = REQUIRED_ENV_KEYS,
) -> dict[str, str]:
    """Builds a minimal allowlisted environment dict for a single CLI run.

    Args:
        run_temp_dir: Existing isolated per-run temporary directory used to override
            `TEMP`/`TMP`. Must already exist and be a writable directory (never
            created automatically).
        source_env: Optional injected environment mapping (defaults to `os.environ`).
            Never mutated by this function. Case-insensitive duplicate keys with
            different values are rejected; duplicate keys with identical values are
            deterministically deduplicated.
        required_keys: Subset of allowlisted variable names that must be present and
            non-empty in `source_env`.

    Raises:
        ValueError: If `run_temp_dir` is invalid/missing/not a writable directory,
            `source_env` contains conflicting case-insensitive duplicate keys,
            `required_keys` contains a key outside the allowlist, or any required
            variable is missing/empty in `source_env`.
    """
    if not isinstance(run_temp_dir, Path):
        raise ValueError("run_temp_dir must be a pathlib.Path.")
    raw_temp = str(run_temp_dir).strip()
    if not raw_temp or "\x00" in raw_temp or raw_temp.lower().startswith(_URL_PREFIXES):
        raise ValueError("run_temp_dir must be a valid local filesystem path.")
    if not run_temp_dir.exists():
        raise ValueError("run_temp_dir must be an existing directory.")
    if not run_temp_dir.is_dir():
        raise ValueError("run_temp_dir must point to a directory, not a file.")

    resolved_temp_path = run_temp_dir.resolve()
    if not os.access(resolved_temp_path, os.R_OK | os.W_OK):
        raise ValueError("run_temp_dir is not readable and writable.")
    resolved_temp = str(resolved_temp_path)
    source = os.environ if source_env is None else source_env

    # Case-insensitive lookup map (Windows environment variable names are case-insensitive).
    # Conflicting values for the same case-insensitive key raise ValueError without leaking values;
    # identical values are deterministically deduplicated.
    normalized_source: dict[str, tuple[str, str]] = {}
    for raw_key, raw_val in source.items():
        if not isinstance(raw_key, str) or not isinstance(raw_val, str):
            continue
        lower_key = raw_key.lower()
        if lower_key in normalized_source:
            existing_key, existing_val = normalized_source[lower_key]
            if existing_val != raw_val:
                raise ValueError(
                    f"Conflicting duplicate environment variable name (case-insensitive): "
                    f"{existing_key} vs {raw_key}"
                )
            continue
        normalized_source[lower_key] = (raw_key, raw_val)

    allowlist_lower = {k.lower(): k for k in COPYABLE_ENV_ALLOWLIST}
    req_list = tuple(required_keys)
    for req_key in req_list:
        if req_key.lower() not in allowlist_lower:
            raise ValueError(
                f"Required key '{req_key}' is not part of the approved environment allowlist."
            )

    # Start strictly from an empty environment.
    isolated: dict[str, str] = {}
    for canonical_key in COPYABLE_ENV_ALLOWLIST:
        entry = normalized_source.get(canonical_key.lower())
        if entry is not None and entry[1].strip() != "":
            isolated[canonical_key] = entry[1]

    missing_required = [
        allowlist_lower[req_key.lower()]
        for req_key in req_list
        if allowlist_lower[req_key.lower()] not in isolated
    ]
    if missing_required:
        missing_str = ", ".join(missing_required)
        raise ValueError(
            f"Missing required Windows environment variable(s): {missing_str}"
        )

    # Always override TEMP and TMP to the isolated run directory.
    for temp_key in TEMP_OVERRIDE_KEYS:
        isolated[temp_key] = resolved_temp

    return isolated
