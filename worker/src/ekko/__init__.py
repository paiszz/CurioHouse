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
    ResolvedActorAsset,
    ResolvedSceneAssets,
    StagedAssetsResult,
    load_asset_manifest,
    normalize_lookup_token,
)
from worker.src.ekko.contracts import (
    ALLOWED_COMPOSITION_IDS,
    CHANNEL_ALLOWED_COMPOSITIONS,
    CHANNEL_COMPOSITION_MAP,
    DEFAULT_STORAGE_BUCKET,
    DEFAULT_VIDEO_FPS,
    DEFAULT_VIDEO_HEIGHT,
    DEFAULT_VIDEO_WIDTH,
    DISTRIKLOL_HYBRID25D_COMPOSITION_ID,
    EpisodeRenderInput,
    MarikaTimestampsDocument,
    NormalizedSceneTimelineItem,
    StoryboardScene,
    WordTimestampItem,
    build_render_props,
    normalize_scene_timeline,
    parse_canonical_storage_uri,
    resolve_composition_id_for_channel,
    serialize_render_props,
    validate_episode_render_input,
    validate_pinned_composition_for_channel,
    validate_storyboard,
    validate_timestamps_document,
    write_render_props_json,
)
from worker.src.ekko.handler import create_ekko_render_handler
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
    MAX_VIDEO_UPLOAD_BYTES,
    HydratedMarikaArtifacts,
    download_private_media_file,
    fetch_episode_render_input,
    hydrate_marika_artifacts,
    upload_private_video_file,
)
from worker.src.ekko.video_probe import (
    MAX_PRODUCTION_VIDEO_BYTES,
    VideoProbeMetadata,
    probe_video,
    validate_production_video_metadata,
)

__all__ = [
    "ALLOWED_COMPOSITION_IDS",
    "AssetFileSpec",
    "AssetManifest",
    "AssetResolver",
    "CHANNEL_ALLOWED_COMPOSITIONS",
    "CHANNEL_COMPOSITION_MAP",
    "ChannelManifestEntry",
    "CharacterManifestEntry",
    "DEFAULT_COMPOSITION_ID",
    "DEFAULT_ENTRY_POINT",
    "DEFAULT_STORAGE_BUCKET",
    "DEFAULT_VIDEO_FPS",
    "DEFAULT_VIDEO_HEIGHT",
    "DEFAULT_VIDEO_WIDTH",
    "DISTRIKLOL_HYBRID25D_COMPOSITION_ID",
    "EpisodeRenderInput",
    "HydratedMarikaArtifacts",
    "MAX_PRODUCTION_VIDEO_BYTES",
    "MAX_VIDEO_UPLOAD_BYTES",
    "MarikaTimestampsDocument",
    "NormalizedSceneTimelineItem",
    "PreparedRenderWorkspace",
    "RemotionRenderResult",
    "ResolvedActorAsset",
    "ResolvedSceneAssets",
    "StagedAssetsResult",
    "StoryboardScene",
    "VideoProbeMetadata",
    "WordTimestampItem",
    "build_render_props",
    "create_ekko_render_handler",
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
    "resolve_composition_id_for_channel",
    "serialize_render_props",
    "upload_private_video_file",
    "validate_episode_render_input",
    "validate_pinned_composition_for_channel",
    "validate_production_video_metadata",
    "validate_storyboard",
    "validate_timestamps_document",
    "write_render_props_json",
]
