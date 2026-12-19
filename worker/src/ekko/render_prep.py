"""Render workspace preparation helper for Ekko (Milestone 2.3.3 Step 3).

Coordinates the local, deterministic preparation pipeline after episode input
validation and Marika artifact hydration:

    EpisodeRenderInput + HydratedMarikaArtifacts
      -> normalize_scene_timeline()
      -> AssetResolver.stage_for_render()
      -> build_render_props(..., staged_assets=...)
      -> write_render_props_json()

Design notes:
- Keeps Supabase DB/Storage hydration in `storage_repo.py` (caller responsibility)
  so local workspace preparation remains decoupled from network I/O and easy to
  test deterministically offline.
- Guarantees `render_props.json` is NEVER written if timeline normalization,
  asset resolution, staging, or file verification fails.
- Never activates or registers a production render handler.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

from worker.src.ekko.asset_resolver import AssetResolver, StagedAssetsResult
from worker.src.ekko.contracts import (
    DEFAULT_VIDEO_FPS,
    DEFAULT_VIDEO_HEIGHT,
    DEFAULT_VIDEO_WIDTH,
    EpisodeRenderInput,
    NormalizedSceneTimelineItem,
    _assert_no_symlink_in_tree,
    _validate_safe_relative_posix_path,
    build_render_props,
    normalize_scene_timeline,
    write_render_props_json,
)
from worker.src.ekko.storage_repo import HydratedMarikaArtifacts
from worker.src.errors import PermanentJobError


@dataclass(frozen=True)
class PreparedRenderWorkspace:
    """Validated, fully staged workspace output ready for `render_remotion_video()`."""

    episode_input: EpisodeRenderInput
    hydrated_artifacts: HydratedMarikaArtifacts
    normalized_timeline: tuple[NormalizedSceneTimelineItem, ...]
    staged_assets: StagedAssetsResult
    render_props: dict[str, Any]
    render_props_path: Path
    work_dir: Path


def _validate_hydrated_file(
    file_path: Path,
    *,
    resolved_work_dir: Path,
    label: str,
) -> Path:
    if not isinstance(file_path, Path):
        raise PermanentJobError(f"Invalid {label}: expected Path.")
    resolved = _assert_no_symlink_in_tree(file_path, resolved_work_dir, label)
    if not resolved.exists() or not resolved.is_file():
        raise PermanentJobError(f"Hydrated artifact missing or not a file: {label}")
    if resolved.stat().st_size <= 0:
        raise PermanentJobError(f"Hydrated artifact is empty (0 bytes): {label}")
    return resolved


def prepare_render_workspace(
    *,
    episode_input: EpisodeRenderInput,
    hydrated_artifacts: HydratedMarikaArtifacts,
    work_dir: Path,
    assets_dir: Path | None = None,
    asset_resolver: AssetResolver | None = None,
    render_props_filename: str = "render_props.json",
    staging_subdir: str = "assets",
    include_channel_elements: bool = True,
    width: int = DEFAULT_VIDEO_WIDTH,
    height: int = DEFAULT_VIDEO_HEIGHT,
    fps: int = DEFAULT_VIDEO_FPS,
) -> PreparedRenderWorkspace:
    """Prepares a job's `work_dir` with staged visual assets and `render_props.json`.

    Sequence:
    1. Validate `work_dir`, output `render_props.json` path, and hydrated Marika files.
    2. Normalize storyboard timeline against verified FFprobe audio duration.
    3. Initialize `AssetResolver` (from `asset_resolver` or `assets_dir`).
    4. Selectively stage needed visual assets into `<work_dir>/<staging_subdir>/`.
    5. Build & validate `render_props` (schemaVersion 1, Option A) with relative POSIX paths.
    6. Write `render_props.json` only after every validation succeeds.
    """
    if not isinstance(episode_input, EpisodeRenderInput):
        raise PermanentJobError("Invalid episode_input: expected EpisodeRenderInput.")
    if not isinstance(hydrated_artifacts, HydratedMarikaArtifacts):
        raise PermanentJobError(
            "Invalid hydrated_artifacts: expected HydratedMarikaArtifacts."
        )

    if not isinstance(work_dir, Path):
        raise PermanentJobError("Invalid work_dir: expected Path.")
    if work_dir.is_symlink() or not work_dir.exists() or not work_dir.is_dir():
        raise PermanentJobError(f"Worker work_dir must be an existing real directory: {work_dir}")
    resolved_work_dir = work_dir.resolve()

    # Cross-episode/channel consistency guard on hydrated timestamps
    if hydrated_artifacts.timestamps.episode_id != episode_input.episode_id:
        raise PermanentJobError(
            "Hydrated timestamps episode_id does not match EpisodeRenderInput."
        )
    if hydrated_artifacts.timestamps.channel_slug != episode_input.channel_slug:
        raise PermanentJobError(
            "Hydrated timestamps channel_slug does not match EpisodeRenderInput."
        )

    # Validate hydrated audio & timestamps files live safely inside work_dir
    resolved_audio = _validate_hydrated_file(
        hydrated_artifacts.final_audio_path,
        resolved_work_dir=resolved_work_dir,
        label="hydrated_artifacts.final_audio_path",
    )
    resolved_timestamps = _validate_hydrated_file(
        hydrated_artifacts.timestamps_path,
        resolved_work_dir=resolved_work_dir,
        label="hydrated_artifacts.timestamps_path",
    )

    # Validate render_props destination path before touching disk
    clean_props_name = _validate_safe_relative_posix_path(
        render_props_filename, "render_props_filename"
    )
    if "/" in clean_props_name:
        raise PermanentJobError(
            "render_props_filename must be a filename directly inside work_dir."
        )
    props_candidate = resolved_work_dir / clean_props_name
    resolved_props_path = _assert_no_symlink_in_tree(
        props_candidate, resolved_work_dir, "render_props_path"
    )
    if resolved_props_path.exists() and resolved_props_path.is_dir():
        raise PermanentJobError("render_props_path cannot be a directory.")
    if resolved_props_path in (resolved_audio, resolved_timestamps):
        raise PermanentJobError(
            "render_props_path cannot overwrite hydrated audio or timestamps files."
        )

    # 1. Normalize timeline without mutating original storyboard
    normalized_timeline = normalize_scene_timeline(
        episode_input.storyboard,
        hydrated_artifacts.audio_metadata.duration_sec,
    )

    # 2. Initialize AssetResolver
    if asset_resolver is not None:
        resolver = asset_resolver
    elif assets_dir is not None:
        resolver = AssetResolver.from_assets_dir(assets_dir)
    else:
        raise PermanentJobError(
            "Either assets_dir or asset_resolver must be provided to prepare_render_workspace()."
        )

    # 3. Selectively stage needed visual assets into `<work_dir>/<staging_subdir>/`
    staged_assets = resolver.stage_for_render(
        channel_slug=episode_input.channel_slug,
        storyboard=episode_input.storyboard,
        work_dir=resolved_work_dir,
        staging_subdir=staging_subdir,
        include_channel_elements=include_channel_elements,
    )

    # 4. Build & strictly validate render_props (schemaVersion 1, Option A)
    render_props = build_render_props(
        episode_input=episode_input,
        normalized_timeline=normalized_timeline,
        final_audio_local_path=resolved_audio,
        timestamps_local_path=resolved_timestamps,
        audio_duration_sec=hydrated_artifacts.audio_metadata.duration_sec,
        timestamps=hydrated_artifacts.timestamps,
        width=width,
        height=height,
        fps=fps,
        staged_assets=staged_assets,
        speaker_timeline=hydrated_artifacts.timestamps.speaker_segments,
    )

    # 5. Write render_props.json ONLY after all staging and contract validations succeed
    written_props_path = write_render_props_json(render_props, resolved_props_path)

    return PreparedRenderWorkspace(
        episode_input=episode_input,
        hydrated_artifacts=hydrated_artifacts,
        normalized_timeline=normalized_timeline,
        staged_assets=staged_assets,
        render_props=render_props,
        render_props_path=written_props_path,
        work_dir=resolved_work_dir,
    )
