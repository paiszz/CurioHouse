"""Supabase DB & Private Storage hydration helpers for Ekko Video Production Engine.

Security guarantees:
- Never generates or uses public Storage URLs.
- Validates canonical `storage://curiohouse-media/...` URIs against channel & episode.
- Enforces path-traversal-safe local paths inside `work_dir`.
- Read-only against Marika artifacts in Storage (never modifies or deletes them).
"""

from __future__ import annotations

import json
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Mapping

from worker.src.ekko.contracts import (
    DEFAULT_STORAGE_BUCKET,
    EpisodeRenderInput,
    MarikaTimestampsDocument,
    validate_episode_render_input,
    validate_timestamps_document,
)
from worker.src.errors import PermanentJobError, RetryableJobError
from worker.src.marika.ffmpeg_audio import (
    AudioProbeMetadata,
    SubprocessRunner,
    probe_audio,
)
from worker.src.temp_storage import build_media_storage_key, safe_resolve_child_path


@dataclass(frozen=True)
class HydratedMarikaArtifacts:
    """Locally hydrated and validated Marika artifacts inside a job's `work_dir`."""

    final_audio_path: Path
    timestamps_path: Path
    voiceover_path: Path | None
    audio_metadata: AudioProbeMetadata
    timestamps: MarikaTimestampsDocument
    final_audio_key: str
    timestamps_key: str
    voiceover_key: str | None = None


def _first_row(response: Any) -> Mapping[str, Any] | None:
    data = getattr(response, "data", None)
    if isinstance(data, list):
        return data[0] if data and isinstance(data[0], Mapping) else None
    if isinstance(data, Mapping):
        return data
    return None


def _check_error(response: Any, context: str) -> None:
    err = getattr(response, "error", None)
    if err:
        code = str(
            getattr(err, "code", None)
            or (err.get("code") if isinstance(err, Mapping) else "")
            or "DB_ERROR"
        )
        raise RetryableJobError(f"Supabase {context} failed ({code}).")


def _validate_storage_key(storage_key: str) -> str:
    if not isinstance(storage_key, str) or not storage_key.strip():
        raise PermanentJobError("Storage key must be a non-empty string.")
    key = storage_key.strip()
    lower = key.lower()
    if lower.startswith(("http://", "https://", "storage://")):
        raise PermanentJobError("Storage key must be a relative bucket path, not a URL.")
    if "\\" in key or ".." in key or key.startswith("/") or key.endswith("/"):
        raise PermanentJobError("Storage key contains forbidden path characters.")
    segments = key.split("/")
    if any(not seg or seg in (".", "..") for seg in segments):
        raise PermanentJobError("Storage key contains invalid path segments.")
    return key


def fetch_episode_render_input(
    supabase: Any,
    episode_id: str,
    *,
    storage_bucket: str = DEFAULT_STORAGE_BUCKET,
) -> EpisodeRenderInput:
    """Loads and validates episode storyboard, audio_url, and channel profile for Ekko."""
    try:
        ep_res = (
            supabase.table("episodes")
            .select("id, channel_id, episode_number, status, audio_url, storyboard_json")
            .eq("id", episode_id)
            .execute()
        )
    except Exception as exc:
        raise RetryableJobError(
            f"Failed to query episode from Supabase ({type(exc).__name__})."
        ) from exc

    _check_error(ep_res, "episodes.select")
    ep = _first_row(ep_res)
    if not ep:
        raise PermanentJobError("Episode not found for Ekko render job.")

    try:
        ch_res = (
            supabase.table("channels")
            .select("id, slug, style_type")
            .eq("id", ep["channel_id"])
            .execute()
        )
    except Exception as exc:
        raise RetryableJobError(
            f"Failed to query channel from Supabase ({type(exc).__name__})."
        ) from exc

    _check_error(ch_res, "channels.select")
    ch = _first_row(ch_res)
    if not ch:
        raise PermanentJobError("Channel not found for Ekko render job.")

    return validate_episode_render_input(
        episode_id=ep.get("id"),
        channel_id=ch.get("id"),
        channel_slug=ch.get("slug"),
        episode_number=ep.get("episode_number", 0),
        status=ep.get("status", ""),
        audio_url=ep.get("audio_url"),
        storyboard_json=ep.get("storyboard_json"),
        style_type=ch.get("style_type", ""),
        storage_bucket=storage_bucket,
    )


def _is_storage_not_found_error(exc: Exception) -> bool:
    """Detects definitive Storage 404 / object-not-found errors from storage3 SDK.

    `storage3.exceptions.StorageApiError` exposes `.status` (`int | str`),
    `.code` (`str`), and `.message` (`str`). Network/5xx errors return False.
    """
    if isinstance(exc, FileNotFoundError):
        return True
    status_raw = getattr(exc, "status", None)
    if status_raw is None:
        status_raw = getattr(exc, "status_code", None)
    status_str = str(status_raw).strip() if status_raw is not None else ""
    if status_str == "404":
        return True
    code = str(getattr(exc, "code", "") or "").strip().lower()
    if code in {"not_found", "nosuchkey", "no_such_key", "object_not_found"}:
        return True
    message = str(getattr(exc, "message", "") or "").strip().lower()
    if status_str == "400" and "not found" in message:
        return True
    return False


def download_private_media_file(
    supabase: Any,
    *,
    bucket: str,
    storage_key: str,
    destination_path: Path,
) -> Path:
    """Downloads a single object from the private Supabase Storage bucket.

    Never uses public URLs or modifies remote objects.
    """
    clean_key = _validate_storage_key(storage_key)

    try:
        raw_data = supabase.storage.from_(bucket).download(clean_key)
    except Exception as exc:
        if _is_storage_not_found_error(exc):
            raise PermanentJobError(
                f"Storage artifact not found: {clean_key}"
            ) from exc
        raise RetryableJobError(
            f"Storage download failed for {clean_key} ({type(exc).__name__})."
        ) from exc

    if isinstance(raw_data, bytearray):
        payload = bytes(raw_data)
    elif isinstance(raw_data, bytes):
        payload = raw_data
    else:
        raise RetryableJobError(
            f"Storage download returned unexpected payload type for {clean_key}."
        )

    if len(payload) <= 0:
        raise PermanentJobError(
            f"Downloaded artifact from Storage is empty (0 bytes): {clean_key}"
        )

    destination_path.parent.mkdir(parents=True, exist_ok=True)
    destination_path.write_bytes(payload)
    if not destination_path.is_file() or destination_path.stat().st_size <= 0:
        raise RetryableJobError(
            f"Failed to persist downloaded artifact to disk: {destination_path.name}"
        )
    return destination_path


def hydrate_marika_artifacts(
    supabase: Any,
    *,
    episode_input: EpisodeRenderInput,
    work_dir: Path,
    storage_bucket: str = DEFAULT_STORAGE_BUCKET,
    include_voiceover: bool = False,
    audio_filename: str = "final_audio.mp3",
    timestamps_filename: str = "timestamps.json",
    voiceover_filename: str = "voiceover.mp3",
    ffprobe_bin: str = "ffprobe",
    subprocess_runner: SubprocessRunner = subprocess.run,
) -> HydratedMarikaArtifacts:
    """Downloads and validates Marika's private Storage artifacts into `work_dir`.

    Required artifacts:
    - `final_audio.mp3` (validated via Marika's `probe_audio`)
    - `timestamps.json` (parsed & validated via `validate_timestamps_document`)

    Optional artifact:
    - `voiceover.mp3` (validated via `probe_audio` when `include_voiceover=True`)
    """
    expected_final_key = build_media_storage_key(
        episode_input.channel_slug, episode_input.episode_id, "final_audio"
    )
    if episode_input.audio_storage_key != expected_final_key:
        raise PermanentJobError(
            "Episode audio_storage_key does not match canonical final_audio key."
        )

    timestamps_key = build_media_storage_key(
        episode_input.channel_slug, episode_input.episode_id, "timestamps"
    )

    try:
        local_final_audio = safe_resolve_child_path(work_dir, audio_filename)
        local_timestamps = safe_resolve_child_path(work_dir, timestamps_filename)
        local_voiceover = (
            safe_resolve_child_path(work_dir, voiceover_filename)
            if include_voiceover
            else None
        )
    except ValueError as exc:
        raise PermanentJobError(
            "Path traversal blocked while preparing Ekko artifact paths."
        ) from exc

    # 1. Download & validate final_audio.mp3 via Marika's probe_audio
    download_private_media_file(
        supabase,
        bucket=storage_bucket,
        storage_key=expected_final_key,
        destination_path=local_final_audio,
    )
    audio_meta = probe_audio(
        local_final_audio,
        ffprobe_bin=ffprobe_bin,
        runner=subprocess_runner,
    )

    # 2. Download, parse & validate timestamps.json
    download_private_media_file(
        supabase,
        bucket=storage_bucket,
        storage_key=timestamps_key,
        destination_path=local_timestamps,
    )
    try:
        raw_ts = json.loads(local_timestamps.read_text(encoding="utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise PermanentJobError(
            "Downloaded timestamps.json is not valid UTF-8 JSON."
        ) from exc

    timestamps_doc = validate_timestamps_document(
        raw_ts,
        expected_episode_id=episode_input.episode_id,
        expected_channel_slug=episode_input.channel_slug,
    )

    # 3. Optionally download & validate voiceover.mp3
    voiceover_key: str | None = None
    if include_voiceover and local_voiceover is not None:
        voiceover_key = build_media_storage_key(
            episode_input.channel_slug, episode_input.episode_id, "voiceover"
        )
        download_private_media_file(
            supabase,
            bucket=storage_bucket,
            storage_key=voiceover_key,
            destination_path=local_voiceover,
        )
        probe_audio(
            local_voiceover,
            ffprobe_bin=ffprobe_bin,
            runner=subprocess_runner,
        )

    return HydratedMarikaArtifacts(
        final_audio_path=local_final_audio,
        timestamps_path=local_timestamps,
        voiceover_path=local_voiceover,
        audio_metadata=audio_meta,
        timestamps=timestamps_doc,
        final_audio_key=expected_final_key,
        timestamps_key=timestamps_key,
        voiceover_key=voiceover_key,
    )


MAX_VIDEO_UPLOAD_BYTES = 104_857_600


def upload_private_video_file(
    supabase: Any,
    *,
    bucket: str,
    storage_key: str,
    local_path: Path,
    content_type: str = "video/mp4",
    max_size_bytes: int = MAX_VIDEO_UPLOAD_BYTES,
) -> str:
    """Uploads a validated MP4 to the private `curiohouse-media` bucket using upsert.

    Never creates or returns a public URL. Returns canonical `storage://{bucket}/{key}`.
    """
    clean_key = _validate_storage_key(storage_key)
    if not isinstance(local_path, Path) or local_path.is_symlink():
        raise PermanentJobError("Invalid local video path: symlink or non-Path rejected.")
    if not local_path.exists() or not local_path.is_file():
        raise PermanentJobError(f"Cannot upload missing video artifact: {local_path.name}")

    size_bytes = local_path.stat().st_size
    if size_bytes <= 0:
        raise PermanentJobError(f"Cannot upload empty (0-byte) video artifact: {local_path.name}")
    if size_bytes > max_size_bytes:
        raise PermanentJobError(
            f"Video artifact exceeds bucket limit ({size_bytes} > {max_size_bytes} bytes)."
        )

    payload_bytes = local_path.read_bytes()
    try:
        res = supabase.storage.from_(bucket).upload(
            path=clean_key,
            file=payload_bytes,
            file_options={
                "content-type": content_type,
                "upsert": "true",
            },
        )
    except Exception as exc:
        raise RetryableJobError(
            f"Private video upload failed for {clean_key} ({type(exc).__name__})."
        ) from exc

    if isinstance(res, Mapping) and res.get("error"):
        raise RetryableJobError(f"Private video upload returned error for {clean_key}.")
    if getattr(res, "error", None):
        raise RetryableJobError(f"Private video upload returned error for {clean_key}.")

    return f"storage://{bucket}/{clean_key}"
