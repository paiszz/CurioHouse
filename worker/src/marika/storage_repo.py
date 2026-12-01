"""Supabase DB & Private Storage repository helpers for Marika Audio Engine."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any, Mapping

from worker.src.errors import PermanentJobError, RetryableJobError
from worker.src.marika.voice_profiles import (
    DEFAULT_VOICE_ID,
    validate_marika_channel_slug,
)


@dataclass(frozen=True)
class EpisodeAudioInput:
    episode_id: str
    channel_id: str
    channel_slug: str
    episode_number: int
    status: str
    selected_script: str
    voice_id: str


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


def fetch_episode_audio_input(
    supabase: Any,
    episode_id: str,
) -> EpisodeAudioInput:
    """Loads episode script & channel voice DNA for Marika audio production."""
    try:
        ep_res = (
            supabase.table("episodes")
            .select("id, channel_id, episode_number, status, selected_script")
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
        raise PermanentJobError("Episode not found for Marika audio job.")

    try:
        ch_res = (
            supabase.table("channels")
            .select("id, slug, voice_id")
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
        raise PermanentJobError("Channel not found for Marika audio job.")

    script = str(ep.get("selected_script") or "").strip()
    if not script:
        raise PermanentJobError(
            "Episode selected_script is empty; cannot produce audio."
        )

    clean_slug = validate_marika_channel_slug(ch.get("slug"))

    return EpisodeAudioInput(
        episode_id=str(ep["id"]),
        channel_id=str(ch["id"]),
        channel_slug=clean_slug,
        episode_number=int(ep.get("episode_number", 0)),
        status=str(ep.get("status", "")),
        selected_script=script,
        voice_id=str(ch.get("voice_id") or DEFAULT_VOICE_ID).strip(),
    )


def upload_private_media_file(
    supabase: Any,
    *,
    bucket: str,
    storage_key: str,
    local_path: Path,
    content_type: str,
) -> str:
    """Uploads an artifact to the private `curiohouse-media` bucket using upsert.

    Never creates or returns a public URL. Returns canonical `storage://{bucket}/{key}`.
    """
    if not local_path.exists() or local_path.stat().st_size <= 0:
        raise PermanentJobError(f"Cannot upload missing/empty artifact: {local_path.name}")

    payload_bytes = local_path.read_bytes()
    try:
        res = supabase.storage.from_(bucket).upload(
            path=storage_key,
            file=payload_bytes,
            file_options={
                "content-type": content_type,
                "upsert": "true",
            },
        )
    except Exception as exc:
        raise RetryableJobError(
            f"Storage upload failed for {storage_key} ({type(exc).__name__})."
        ) from exc

    if isinstance(res, Mapping) and res.get("error"):
        raise RetryableJobError(f"Storage upload returned error for {storage_key}.")
    if getattr(res, "error", None):
        raise RetryableJobError(f"Storage upload returned error for {storage_key}.")

    return f"storage://{bucket}/{storage_key}"


def update_episode_audio_url(
    supabase: Any,
    *,
    episode_id: str,
    audio_uri: str,
) -> None:
    """Conditionally updates `episodes.audio_url` only while episode is in audio production."""
    try:
        res = (
            supabase.table("episodes")
            .update({"audio_url": audio_uri})
            .eq("id", episode_id)
            .in_("status", ["producing_audio", "script_approved"])
            .execute()
        )
    except Exception as exc:
        raise RetryableJobError(
            f"Failed to update episodes.audio_url ({type(exc).__name__})."
        ) from exc

    _check_error(res, "episodes.update(audio_url)")
    updated_rows = getattr(res, "data", None)
    if isinstance(updated_rows, list) and len(updated_rows) != 1:
        raise PermanentJobError(
            "Episode status changed externally before audio_url could be saved."
        )
