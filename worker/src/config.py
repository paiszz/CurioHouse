"""Environment configuration loader for the CurioHouse worker."""

from __future__ import annotations

import os
import socket
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Mapping

ALLOWED_JOB_TYPES = frozenset({"audio", "render", "yt_dlp", "ai_text"})


def _parse_int(
    env: Mapping[str, str],
    key: str,
    default: int,
    minimum: int,
    maximum: int,
) -> int:
    raw = env.get(key, "").strip()
    if not raw:
        return default
    try:
        value = int(raw)
    except ValueError as exc:
        raise ValueError(f"Environment variable {key} must be an integer.") from exc
    if value < minimum or value > maximum:
        raise ValueError(
            f"Environment variable {key} must be between {minimum} and {maximum}."
        )
    return value


def _parse_float(
    env: Mapping[str, str],
    key: str,
    default: float,
    minimum: float,
    maximum: float,
) -> float:
    raw = env.get(key, "").strip()
    if not raw:
        return default
    try:
        value = float(raw)
    except ValueError as exc:
        raise ValueError(f"Environment variable {key} must be a number.") from exc
    if value < minimum or value > maximum:
        raise ValueError(
            f"Environment variable {key} must be between {minimum} and {maximum}."
        )
    return value


def _parse_bool(
    env: Mapping[str, str],
    key: str,
    default: bool,
) -> bool:
    raw = env.get(key, "").strip().lower()
    if not raw:
        return default
    if raw in ("1", "true", "yes", "on"):
        return True
    if raw in ("0", "false", "no", "off"):
        return False
    raise ValueError(
        f"Environment variable {key} must be a boolean ('true' or 'false')."
    )


def _generate_worker_id() -> str:
    host = socket.gethostname().strip().lower() or "local"
    safe_host = "".join(ch if ch.isalnum() or ch in "-_" else "-" for ch in host)[:32]
    return f"curiohouse-{safe_host}-{os.getpid()}-{uuid.uuid4().hex[:8]}"


def _is_same_or_subpath(candidate: Path, parent: Path) -> bool:
    try:
        candidate.resolve().relative_to(parent.resolve())
        return True
    except ValueError:
        return False


def resolve_default_state_dir(
    worker_root: Path,
    *,
    os_name: str | None = None,
    env: Mapping[str, str] | None = None,
) -> Path:
    """Returns the OS-appropriate persistent state directory for Worker markers.

    - Windows: `%LOCALAPPDATA%\\CurioHouse\\worker-state`
    - Non-Windows/development: `<worker_root>/.worker_state`
    """
    target_os = os.name if os_name is None else os_name
    source = os.environ if env is None else env
    if target_os == "nt":
        local_app_data = (source.get("LOCALAPPDATA") or "").strip()
        if local_app_data:
            base = Path(local_app_data)
        else:
            base = Path.home() / "AppData" / "Local"
        return (base / "CurioHouse" / "worker-state").resolve()
    return (worker_root / ".worker_state").resolve()


@dataclass(frozen=True)
class WorkerConfig:
    supabase_url: str
    supabase_secret_key: str = field(repr=False)
    worker_id: str
    poll_interval_sec: float = 5.0
    heartbeat_interval_sec: float = 30.0
    heartbeat_max_failures: int = 3
    lease_timeout_sec: int = 300
    job_timeout_sec: float = 600.0
    stale_recovery_interval_sec: float = 60.0
    job_types: tuple[str, ...] = ("audio", "render", "yt_dlp")
    temp_root: Path = Path("tmp")
    state_dir: Path = Path(".worker_state")
    storage_bucket: str = "curiohouse-media"
    ffmpeg_bin: str = "ffmpeg"
    ffprobe_bin: str = "ffprobe"
    sfx_assets_dir: Path | None = None
    node_bin: str = "node"
    video_dir: Path = Path("../video")
    assets_dir: Path = Path("../assets")
    render_concurrency: int = 1
    render_timeout_sec: int = 300
    voice_direction_enabled: bool = False
    speaker_aware_synthesis_enabled: bool = False
    distriklol_hybrid25d_enabled: bool = False
    web_studio_url: str | None = None
    worker_api_token: str | None = field(default=None, repr=False)

    @classmethod
    def from_env(
        cls,
        env: Mapping[str, str] | None = None,
        worker_root: Path | None = None,
    ) -> "WorkerConfig":
        source = env if env is not None else os.environ
        base_dir = worker_root or Path(__file__).resolve().parent.parent

        supabase_url = (
            source.get("SUPABASE_URL") or source.get("NEXT_PUBLIC_SUPABASE_URL") or ""
        ).strip()
        secret_key = (
            source.get("SUPABASE_SECRET_KEY")
            or source.get("SUPABASE_SERVICE_ROLE_KEY")
            or ""
        ).strip()

        if not supabase_url or not supabase_url.startswith(("https://", "http://")):
            raise ValueError(
                "SUPABASE_URL is required and must start with http:// or https://."
            )
        if not secret_key:
            raise ValueError(
                "SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY) is required."
            )

        worker_id = source.get("WORKER_ID", "").strip() or _generate_worker_id()
        if len(worker_id) > 120:
            raise ValueError("WORKER_ID must be at most 120 characters.")

        poll_interval = _parse_float(
            source, "WORKER_POLL_INTERVAL_SEC", 5.0, 0.05, 300.0
        )
        heartbeat_interval = _parse_float(
            source, "WORKER_HEARTBEAT_INTERVAL_SEC", 30.0, 0.05, 300.0
        )
        heartbeat_max_failures = _parse_int(
            source, "WORKER_HEARTBEAT_MAX_FAILURES", 3, 1, 20
        )
        lease_timeout = _parse_int(
            source, "WORKER_LEASE_TIMEOUT_SEC", 300, 30, 86400
        )
        job_timeout = _parse_float(
            source, "WORKER_JOB_TIMEOUT_SEC", 600.0, 1.0, 7200.0
        )
        stale_interval = _parse_float(
            source, "WORKER_STALE_RECOVERY_INTERVAL_SEC", 60.0, 1.0, 3600.0
        )

        if heartbeat_interval >= lease_timeout:
            raise ValueError(
                "WORKER_HEARTBEAT_INTERVAL_SEC must be strictly less than WORKER_LEASE_TIMEOUT_SEC."
            )

        raw_types = source.get("WORKER_JOB_TYPES", "audio,render,yt_dlp").strip()
        parsed_types = tuple(
            t.strip().lower() for t in raw_types.split(",") if t.strip()
        )
        if not parsed_types or any(t not in ALLOWED_JOB_TYPES for t in parsed_types):
            raise ValueError(
                "WORKER_JOB_TYPES must contain only: audio, render, yt_dlp, ai_text."
            )

        raw_temp = source.get("WORKER_TEMP_ROOT", "tmp").strip() or "tmp"
        temp_path = Path(raw_temp)
        if not temp_path.is_absolute():
            temp_path = (base_dir / temp_path).resolve()
        else:
            temp_path = temp_path.resolve()

        raw_state_dir = source.get("WORKER_STATE_DIR", "").strip()
        if raw_state_dir:
            if "\x00" in raw_state_dir or "://" in raw_state_dir:
                raise ValueError(
                    "WORKER_STATE_DIR must be a valid local filesystem path."
                )
            state_path = Path(raw_state_dir)
            if not state_path.is_absolute():
                state_path = (base_dir / state_path).resolve()
            else:
                state_path = state_path.resolve()
        else:
            state_path = resolve_default_state_dir(base_dir, env=source)

        if _is_same_or_subpath(state_path, temp_path) or _is_same_or_subpath(
            temp_path, state_path
        ):
            raise ValueError(
                "WORKER_STATE_DIR must be strictly outside WORKER_TEMP_ROOT."
            )

        ffmpeg_bin = source.get("WORKER_FFMPEG_BIN", "ffmpeg").strip() or "ffmpeg"
        ffprobe_bin = source.get("WORKER_FFPROBE_BIN", "ffprobe").strip() or "ffprobe"
        raw_sfx_dir = source.get("WORKER_SFX_DIR", "").strip()
        sfx_assets_dir: Path | None = None
        if raw_sfx_dir:
            sfx_path = Path(raw_sfx_dir)
            sfx_assets_dir = (
                sfx_path if sfx_path.is_absolute() else (base_dir / sfx_path).resolve()
            )

        node_bin = source.get("WORKER_NODE_BIN", "node").strip() or "node"
        raw_video_dir = source.get("WORKER_VIDEO_DIR", "../video").strip() or "../video"
        video_path = Path(raw_video_dir)
        if not video_path.is_absolute():
            video_path = (base_dir / video_path).resolve()
        else:
            video_path = video_path.resolve()

        raw_assets_dir = source.get("WORKER_ASSETS_DIR", "../assets").strip() or "../assets"
        assets_path = Path(raw_assets_dir)
        if not assets_path.is_absolute():
            assets_path = (base_dir / assets_path).resolve()
        else:
            assets_path = assets_path.resolve()

        render_concurrency = _parse_int(
            source, "WORKER_RENDER_CONCURRENCY", 1, 1, 16
        )
        render_timeout_sec = _parse_int(
            source, "WORKER_RENDER_TIMEOUT_SEC", 300, 10, 7200
        )
        voice_direction_enabled = _parse_bool(
            source, "WORKER_VOICE_DIRECTION_ENABLED", False
        )
        speaker_aware_synthesis_enabled = _parse_bool(
            source, "WORKER_SPEAKER_AWARE_SYNTHESIS_ENABLED", False
        )
        distriklol_hybrid25d_enabled = _parse_bool(
            source, "WORKER_DISTRIKLOL_HYBRID25D_ENABLED", False
        )

        raw_web_studio_url = source.get("WEB_STUDIO_URL", "").strip()
        web_studio_url: str | None = None
        if raw_web_studio_url:
            if not raw_web_studio_url.startswith(("https://", "http://")):
                raise ValueError(
                    "WEB_STUDIO_URL must start with http:// or https://."
                )
            web_studio_url = raw_web_studio_url.rstrip("/")

        raw_worker_api_token = source.get("WORKER_API_TOKEN", "").strip()
        worker_api_token: str | None = raw_worker_api_token or None

        return cls(
            supabase_url=supabase_url,
            supabase_secret_key=secret_key,
            worker_id=worker_id,
            poll_interval_sec=poll_interval,
            heartbeat_interval_sec=heartbeat_interval,
            heartbeat_max_failures=heartbeat_max_failures,
            lease_timeout_sec=lease_timeout,
            job_timeout_sec=job_timeout,
            stale_recovery_interval_sec=stale_interval,
            job_types=parsed_types,
            temp_root=temp_path,
            state_dir=state_path,
            ffmpeg_bin=ffmpeg_bin,
            ffprobe_bin=ffprobe_bin,
            sfx_assets_dir=sfx_assets_dir,
            node_bin=node_bin,
            video_dir=video_path,
            assets_dir=assets_path,
            render_concurrency=render_concurrency,
            render_timeout_sec=render_timeout_sec,
            voice_direction_enabled=voice_direction_enabled,
            speaker_aware_synthesis_enabled=speaker_aware_synthesis_enabled,
            distriklol_hybrid25d_enabled=distriklol_hybrid25d_enabled,
            web_studio_url=web_studio_url,
            worker_api_token=worker_api_token,
        )
