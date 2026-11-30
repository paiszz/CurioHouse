"""Path-traversal-safe temporary workspace & Storage key helpers."""

from __future__ import annotations

import re
import shutil
import tempfile
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

UUID_PATTERN = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
    re.IGNORECASE,
)
ALLOWED_CHANNELS = frozenset({"distriklol", "lunavault"})
MEDIA_ASSET_PATHS = {
    "voiceover": "audio/voiceover.mp3",
    "final_audio": "audio/final_audio.mp3",
    "timestamps": "audio/timestamps.json",
    "final_video": "video/final_video.mp4",
}


def build_media_storage_key(
    channel_slug: str,
    episode_id: str,
    asset_kind: str,
) -> str:
    """Returns canonical private Storage object key without path traversal."""
    clean_slug = channel_slug.strip().lower()
    clean_ep = episode_id.strip().lower()
    if clean_slug not in ALLOWED_CHANNELS:
        raise ValueError("Invalid channel_slug for storage key.")
    if not UUID_PATTERN.match(clean_ep):
        raise ValueError("Invalid episode_id UUID for storage key.")
    if asset_kind not in MEDIA_ASSET_PATHS:
        raise ValueError(f"Unsupported asset_kind: {asset_kind}")
    return f"{clean_slug}/{clean_ep}/{MEDIA_ASSET_PATHS[asset_kind]}"


def safe_resolve_child_path(root: Path, relative_name: str) -> Path:
    """Resolves a child path inside `root` and rejects any path traversal."""
    if not relative_name or Path(relative_name).is_absolute():
        raise ValueError("Relative child path required.")
    resolved_root = root.resolve()
    candidate = (resolved_root / relative_name).resolve()
    try:
        candidate.relative_to(resolved_root)
    except ValueError as exc:
        raise ValueError("Path traversal outside worker temp directory blocked.") from exc
    return candidate


@contextmanager
def job_temp_dir(
    temp_root: Path,
    job_id: str,
    *,
    preserve_event: threading.Event | None = None,
) -> Iterator[Path]:
    """Creates an isolated per-job temporary directory and cleans it up safely.

    If `preserve_event` is set (e.g. fail-closed when a child process could not be
    confirmed terminated), skips deletion so an active process never loses its workspace.
    """
    clean_job_id = job_id.strip().lower()
    if not UUID_PATTERN.match(clean_job_id):
        raise ValueError("Invalid job_id UUID for temp directory.")

    resolved_root = temp_root.resolve()
    resolved_root.mkdir(parents=True, exist_ok=True)
    work_dir = Path(
        tempfile.mkdtemp(prefix=f"job-{clean_job_id[:8]}-", dir=str(resolved_root))
    )
    try:
        yield work_dir
    finally:
        if preserve_event is None or not preserve_event.is_set():
            shutil.rmtree(work_dir, ignore_errors=True)
