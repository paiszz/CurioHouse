"""Ekko Video Production Engine foundation (Submilestone 2.3.1).

Provides:
- Input & storyboard/timestamps contract validation (`contracts.py`)
- Deterministic scene timeline normalization & `render_props.json` builder (`contracts.py`)
- Private Supabase Storage hydration for Marika artifacts (`storage_repo.py`)
- FFprobe MP4 video validator (`video_probe.py`)
"""

from worker.src.ekko.asset_resolver import (
    AssetFileSpec,
    AssetManifest,
    AssetResolver,
    ChannelManifestEntry,
    CharacterManifestEntry,
    ResolvedSceneAssets,
    StagedAssetsResult,
    load_asset_manifest,
    normalize_lookup_token,
)
from worker.src.ekko.contracts import (
    DEFAULT_STORAGE_BUCKET,
    DEFAULT_VIDEO_FPS,
    DEFAULT_VIDEO_HEIGHT,
    DEFAULT_VIDEO_WIDTH,
    EpisodeRenderInput,
    MarikaTimestampsDocument,
    NormalizedSceneTimelineItem,
    StoryboardScene,
    WordTimestampItem,
    build_render_props,
    normalize_scene_timeline,
    parse_canonical_storage_uri,
    serialize_render_props,
    validate_episode_render_input,
    validate_storyboard,
    validate_timestamps_document,
    write_render_props_json,
)
from worker.src.ekko.remotion_runner import (
    DEFAULT_COMPOSITION_ID,
    DEFAULT_ENTRY_POINT,
    RemotionRenderResult,
    render_remotion_video,
)
from worker.src.ekko.render_prep import (
    PreparedRenderWorkspace,
    prepare_render_workspace,
)
from worker.src.ekko.storage_repo import (
    HydratedMarikaArtifacts,
    download_private_media_file,
    fetch_episode_render_input,
    hydrate_marika_artifacts,
)
from worker.src.ekko.video_probe import VideoProbeMetadata, probe_video

__all__ = [
    "AssetFileSpec",
    "AssetManifest",
    "AssetResolver",
    "ChannelManifestEntry",
    "CharacterManifestEntry",
    "DEFAULT_COMPOSITION_ID",
    "DEFAULT_ENTRY_POINT",
    "DEFAULT_STORAGE_BUCKET",
    "DEFAULT_VIDEO_FPS",
    "DEFAULT_VIDEO_HEIGHT",
    "DEFAULT_VIDEO_WIDTH",
    "EpisodeRenderInput",
    "HydratedMarikaArtifacts",
    "MarikaTimestampsDocument",
    "NormalizedSceneTimelineItem",
    "PreparedRenderWorkspace",
    "RemotionRenderResult",
    "ResolvedSceneAssets",
    "StagedAssetsResult",
    "StoryboardScene",
    "VideoProbeMetadata",
    "WordTimestampItem",
    "build_render_props",
    "download_private_media_file",
    "fetch_episode_render_input",
    "hydrate_marika_artifacts",
    "load_asset_manifest",
    "normalize_lookup_token",
    "normalize_scene_timeline",
    "parse_canonical_storage_uri",
    "prepare_render_workspace",
    "probe_video",
    "render_remotion_video",
    "serialize_render_props",
    "validate_episode_render_input",
    "validate_storyboard",
    "validate_timestamps_document",
    "write_render_props_json",
]
