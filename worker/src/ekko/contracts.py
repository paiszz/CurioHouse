"""Data contracts, timeline normalization, and render_props.json builder for Ekko.

Aligned strictly with:
- Rohan storyboard contract (`web/src/lib/ai/contracts/types.ts` -> `RohanSceneItem`)
- Marika timestamps contract (`worker/src/marika/handler.py` & `tts.py`)
- Private Storage key rules (`worker/src/temp_storage.py`)
"""

from __future__ import annotations

import json
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Mapping, Sequence
from urllib.parse import unquote

from worker.src.errors import PermanentJobError
from worker.src.temp_storage import (
    ALLOWED_CHANNELS,
    UUID_PATTERN,
    build_media_storage_key,
)

DEFAULT_STORAGE_BUCKET = "curiohouse-media"
DEFAULT_VIDEO_WIDTH = 1080
DEFAULT_VIDEO_HEIGHT = 1920
DEFAULT_VIDEO_FPS = 30

MIN_SCENE_DURATION_SEC = 0.05
MAX_SCENE_DURATION_SEC = 120.0
MAX_AUDIO_DURATION_SEC = 600.0
MAX_SCENES = 200


def _require_non_empty_str(value: Any, field_name: str, *, max_len: int = 2000) -> str:
    if not isinstance(value, str):
        raise PermanentJobError(f"Invalid {field_name}: expected non-empty string.")
    cleaned = value.strip()
    if not cleaned:
        raise PermanentJobError(f"Invalid {field_name}: string cannot be empty.")
    if len(cleaned) > max_len:
        raise PermanentJobError(
            f"Invalid {field_name}: exceeds maximum length ({max_len})."
        )
    return cleaned


def _require_finite_float(
    value: Any,
    field_name: str,
    *,
    min_value: float = 0.0,
    max_value: float = MAX_AUDIO_DURATION_SEC,
    strict_min: bool = False,
) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise PermanentJobError(f"Invalid {field_name}: expected finite number.")
    num = float(value)
    if not math.isfinite(num):
        raise PermanentJobError(f"Invalid {field_name}: number must be finite.")
    if strict_min:
        if num <= min_value:
            raise PermanentJobError(
                f"Invalid {field_name}: must be greater than {min_value}."
            )
    else:
        if num < min_value:
            raise PermanentJobError(
                f"Invalid {field_name}: must be at least {min_value}."
            )
    if num > max_value:
        raise PermanentJobError(
            f"Invalid {field_name}: exceeds maximum allowed value ({max_value})."
        )
    return num


def _require_non_negative_int(value: Any, field_name: str, *, max_value: int = 10**14) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise PermanentJobError(f"Invalid {field_name}: expected integer.")
    if value < 0 or value > max_value:
        raise PermanentJobError(
            f"Invalid {field_name}: integer out of allowed range [0, {max_value}]."
        )
    return value


def _require_positive_int(value: Any, field_name: str, *, max_value: int = 100_000) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise PermanentJobError(f"Invalid {field_name}: expected positive integer.")
    if value <= 0 or value > max_value:
        raise PermanentJobError(
            f"Invalid {field_name}: integer out of allowed range [1, {max_value}]."
        )
    return value


def _validate_uuid(value: Any, field_name: str) -> str:
    cleaned = _require_non_empty_str(value, field_name, max_len=64).lower()
    if not UUID_PATTERN.match(cleaned):
        raise PermanentJobError(f"Invalid {field_name}: must be a valid UUID.")
    return cleaned


def _validate_channel_slug(value: Any, field_name: str = "channel_slug") -> str:
    cleaned = _require_non_empty_str(value, field_name, max_len=32).lower()
    if cleaned not in ALLOWED_CHANNELS:
        raise PermanentJobError(
            f"Invalid {field_name}: unsupported channel '{cleaned}'."
        )
    return cleaned


def parse_canonical_storage_uri(
    uri: Any,
    *,
    expected_bucket: str = DEFAULT_STORAGE_BUCKET,
    expected_channel_slug: str | None = None,
    expected_episode_id: str | None = None,
    expected_asset_kind: str | None = None,
) -> tuple[str, str]:
    """Parses and validates a canonical `storage://{bucket}/{key}` URI.

    Rejects HTTP(S) public URLs, path traversal, backslashes, and cross-episode/channel URIs.
    Returns `(bucket, storage_key)`.
    """
    raw = _require_non_empty_str(uri, "audio_url", max_len=512)
    lower = raw.lower()
    if lower.startswith(("http://", "https://")):
        raise PermanentJobError(
            "Public HTTP(S) URLs are forbidden; canonical storage:// URI required."
        )
    if not raw.startswith("storage://"):
        raise PermanentJobError(
            "Invalid storage URI scheme: must start with 'storage://'."
        )

    remainder = raw[len("storage://") :]
    decoded_once = unquote(remainder)
    decoded_twice = unquote(decoded_once)
    for candidate in (remainder, decoded_once, decoded_twice):
        if (
            "\\" in candidate
            or ".." in candidate
            or "?" in candidate
            or "#" in candidate
            or any(ch.isspace() or ord(ch) < 32 for ch in candidate)
        ):
            raise PermanentJobError(
                "Storage URI contains forbidden path traversal, query, fragment, or control characters."
            )
    if "%" in remainder:
        raise PermanentJobError(
            "Storage URI must not contain percent-encoded characters."
        )

    if "/" not in remainder:
        raise PermanentJobError("Storage URI is missing object key.")

    bucket, key = remainder.split("/", 1)
    if not bucket or not key or key.startswith("/") or key.endswith("/"):
        raise PermanentJobError("Storage URI contains empty bucket or malformed key.")

    segments = key.split("/")
    if any(not seg or seg in (".", "..") for seg in segments):
        raise PermanentJobError("Storage URI contains invalid path segments.")

    if bucket != expected_bucket:
        raise PermanentJobError(
            f"Storage URI bucket '{bucket}' does not match expected '{expected_bucket}'."
        )

    if expected_channel_slug is not None and expected_episode_id is not None:
        clean_slug = _validate_channel_slug(expected_channel_slug)
        clean_ep = _validate_uuid(expected_episode_id, "episode_id")
        if expected_asset_kind is not None:
            expected_key = build_media_storage_key(
                clean_slug, clean_ep, expected_asset_kind
            )
            if key != expected_key:
                raise PermanentJobError(
                    "Storage URI does not match expected channel/episode media key."
                )
        else:
            expected_prefix = f"{clean_slug}/{clean_ep}/"
            if not key.startswith(expected_prefix):
                raise PermanentJobError(
                    "Storage URI does not belong to the target channel/episode."
                )

    return bucket, key


@dataclass(frozen=True)
class StoryboardScene:
    """Validated scene matching Rohan's `RohanSceneItem` contract."""

    index: int
    time_range: str
    duration_sec: float
    location: str
    character: str
    expression_or_pose: str
    camera: str
    highlight_text: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "index": self.index,
            "timeRange": self.time_range,
            "durationSec": self.duration_sec,
            "location": self.location,
            "character": self.character,
            "expressionOrPose": self.expression_or_pose,
            "camera": self.camera,
            "highlightText": self.highlight_text,
        }


@dataclass(frozen=True)
class WordTimestampItem:
    """Validated word-level timestamp matching Marika's `timestamps.json` words[] item."""

    word: str
    offset_ticks: int
    duration_ticks: int
    start_sec: float
    end_sec: float
    duration_sec: float

    def to_dict(self) -> dict[str, Any]:
        return {
            "word": self.word,
            "offsetTicks": self.offset_ticks,
            "durationTicks": self.duration_ticks,
            "startSec": self.start_sec,
            "endSec": self.end_sec,
            "durationSec": self.duration_sec,
        }


@dataclass(frozen=True)
class MarikaTimestampsDocument:
    """Validated document matching Marika's `timestamps.json` schema."""

    version: int
    episode_id: str
    channel_slug: str
    voice_id: str
    duration_sec: float
    voiceover_duration_sec: float
    word_count: int
    words: tuple[WordTimestampItem, ...]


@dataclass(frozen=True)
class EpisodeRenderInput:
    """Validated episode input required before hydrating artifacts and rendering."""

    episode_id: str
    channel_id: str
    channel_slug: str
    episode_number: int
    status: str
    audio_uri: str
    audio_storage_key: str
    storyboard: tuple[StoryboardScene, ...]
    style_type: str = ""


@dataclass(frozen=True)
class NormalizedSceneTimelineItem:
    """Scene timeline entry normalized to match exact FFprobe audio duration."""

    scene_index: int
    start_sec: float
    end_sec: float
    duration_sec: float
    original_duration_sec: float
    time_range: str
    location: str
    character: str
    expression_or_pose: str
    camera: str
    highlight_text: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "sceneIndex": self.scene_index,
            "startSec": self.start_sec,
            "endSec": self.end_sec,
            "durationSec": self.duration_sec,
            "originalDurationSec": self.original_duration_sec,
            "timeRange": self.time_range,
            "location": self.location,
            "character": self.character,
            "expressionOrPose": self.expression_or_pose,
            "camera": self.camera,
            "highlightText": self.highlight_text,
        }


def validate_storyboard(raw_storyboard: Any) -> tuple[StoryboardScene, ...]:
    """Validates `episodes.storyboard_json` against Rohan's `RohanSceneItem` contract.

    Accepts either a list of scenes directly (`episodes.storyboard_json` array) or
    an object with `{"scenes": [...]}` (`RohanOutput` wrapper).
    """
    raw_scenes: Any
    if isinstance(raw_storyboard, Mapping):
        raw_scenes = raw_storyboard.get("scenes")
    else:
        raw_scenes = raw_storyboard

    if not isinstance(raw_scenes, list) or len(raw_scenes) == 0:
        raise PermanentJobError("Storyboard must be a non-empty list of scenes.")
    if len(raw_scenes) > MAX_SCENES:
        raise PermanentJobError(
            f"Storyboard exceeds maximum allowed scenes ({MAX_SCENES})."
        )

    validated: list[StoryboardScene] = []
    for idx, item in enumerate(raw_scenes):
        if not isinstance(item, Mapping):
            raise PermanentJobError(
                f"Storyboard scene at index {idx} must be an object."
            )
        time_range = _require_non_empty_str(
            item.get("timeRange"), f"storyboard[{idx}].timeRange", max_len=64
        )
        duration_sec = _require_finite_float(
            item.get("durationSec"),
            f"storyboard[{idx}].durationSec",
            min_value=0.0,
            max_value=MAX_SCENE_DURATION_SEC,
            strict_min=True,
        )
        location = _require_non_empty_str(
            item.get("location"), f"storyboard[{idx}].location", max_len=200
        )
        character = _require_non_empty_str(
            item.get("character"), f"storyboard[{idx}].character", max_len=120
        )
        expression_or_pose = _require_non_empty_str(
            item.get("expressionOrPose"),
            f"storyboard[{idx}].expressionOrPose",
            max_len=160,
        )
        camera = _require_non_empty_str(
            item.get("camera"), f"storyboard[{idx}].camera", max_len=120
        )
        highlight_text = _require_non_empty_str(
            item.get("highlightText"), f"storyboard[{idx}].highlightText", max_len=300
        )
        validated.append(
            StoryboardScene(
                index=idx,
                time_range=time_range,
                duration_sec=round(duration_sec, 4),
                location=location,
                character=character,
                expression_or_pose=expression_or_pose,
                camera=camera,
                highlight_text=highlight_text,
            )
        )

    return tuple(validated)


def validate_timestamps_document(
    raw_doc: Any,
    *,
    expected_episode_id: str | None = None,
    expected_channel_slug: str | None = None,
) -> MarikaTimestampsDocument:
    """Validates Marika's `timestamps.json` output structure and monotonic ordering."""
    if not isinstance(raw_doc, Mapping):
        raise PermanentJobError("Timestamps document must be a JSON object.")

    version = raw_doc.get("version")
    if isinstance(version, bool) or version != 1:
        raise PermanentJobError("Unsupported or missing timestamps document version.")

    episode_id = _validate_uuid(raw_doc.get("episodeId"), "timestamps.episodeId")
    channel_slug = _validate_channel_slug(
        raw_doc.get("channelSlug"), "timestamps.channelSlug"
    )
    if expected_episode_id is not None:
        clean_expected_ep = _validate_uuid(expected_episode_id, "episode_id")
        if episode_id != clean_expected_ep:
            raise PermanentJobError(
                "Timestamps document episodeId does not match target episode."
            )
    if expected_channel_slug is not None:
        clean_expected_ch = _validate_channel_slug(expected_channel_slug)
        if channel_slug != clean_expected_ch:
            raise PermanentJobError(
                "Timestamps document channelSlug does not match target channel."
            )

    voice_id = _require_non_empty_str(
        raw_doc.get("voiceId"), "timestamps.voiceId", max_len=128
    )
    duration_sec = _require_finite_float(
        raw_doc.get("durationSec"),
        "timestamps.durationSec",
        min_value=0.0,
        max_value=MAX_AUDIO_DURATION_SEC,
        strict_min=True,
    )
    voiceover_duration_sec = _require_finite_float(
        raw_doc.get("voiceoverDurationSec"),
        "timestamps.voiceoverDurationSec",
        min_value=0.0,
        max_value=MAX_AUDIO_DURATION_SEC,
        strict_min=True,
    )

    raw_words = raw_doc.get("words")
    if not isinstance(raw_words, list) or len(raw_words) == 0:
        raise PermanentJobError("Timestamps document must contain non-empty words[].")

    raw_word_count = raw_doc.get("wordCount")
    if raw_word_count is not None:
        word_count = _require_non_negative_int(raw_word_count, "timestamps.wordCount")
        if word_count != len(raw_words):
            raise PermanentJobError(
                "Timestamps wordCount does not match length of words[]."
            )

    parsed_words: list[WordTimestampItem] = []
    prev_start = -1.0
    for idx, entry in enumerate(raw_words):
        if not isinstance(entry, Mapping):
            raise PermanentJobError(f"timestamps.words[{idx}] must be an object.")
        word = _require_non_empty_str(
            entry.get("word"), f"timestamps.words[{idx}].word", max_len=200
        )
        offset_ticks = _require_non_negative_int(
            entry.get("offsetTicks"), f"timestamps.words[{idx}].offsetTicks"
        )
        duration_ticks = _require_non_negative_int(
            entry.get("durationTicks"), f"timestamps.words[{idx}].durationTicks"
        )
        start_sec = _require_finite_float(
            entry.get("startSec"),
            f"timestamps.words[{idx}].startSec",
            min_value=0.0,
            max_value=MAX_AUDIO_DURATION_SEC,
            strict_min=False,
        )
        duration_word_sec = _require_finite_float(
            entry.get("durationSec"),
            f"timestamps.words[{idx}].durationSec",
            min_value=0.0,
            max_value=MAX_AUDIO_DURATION_SEC,
            strict_min=False,
        )
        end_sec = _require_finite_float(
            entry.get("endSec"),
            f"timestamps.words[{idx}].endSec",
            min_value=0.0,
            max_value=MAX_AUDIO_DURATION_SEC,
            strict_min=False,
        )
        if end_sec < start_sec:
            raise PermanentJobError(
                f"timestamps.words[{idx}].endSec cannot be less than startSec."
            )
        if prev_start >= 0.0 and start_sec < prev_start:
            raise PermanentJobError(
                f"timestamps.words[{idx}].startSec is out of order ({start_sec} < {prev_start})."
            )
        prev_start = start_sec

        parsed_words.append(
            WordTimestampItem(
                word=word,
                offset_ticks=offset_ticks,
                duration_ticks=duration_ticks,
                start_sec=round(start_sec, 4),
                end_sec=round(end_sec, 4),
                duration_sec=round(duration_word_sec, 4),
            )
        )

    return MarikaTimestampsDocument(
        version=1,
        episode_id=episode_id,
        channel_slug=channel_slug,
        voice_id=voice_id,
        duration_sec=round(duration_sec, 3),
        voiceover_duration_sec=round(voiceover_duration_sec, 3),
        word_count=len(parsed_words),
        words=tuple(parsed_words),
    )


def validate_episode_render_input(
    *,
    episode_id: Any,
    channel_id: Any,
    channel_slug: Any,
    episode_number: Any,
    status: Any,
    audio_url: Any,
    storyboard_json: Any,
    style_type: Any = "",
    storage_bucket: str = DEFAULT_STORAGE_BUCKET,
) -> EpisodeRenderInput:
    """Validates all episode fields required for Ekko video rendering."""
    clean_ep_id = _validate_uuid(episode_id, "episode_id")
    clean_ch_id = _validate_uuid(channel_id, "channel_id")
    clean_slug = _validate_channel_slug(channel_slug, "channel_slug")
    clean_ep_num = _require_non_negative_int(
        episode_number, "episode_number", max_value=100_000
    )
    clean_status = _require_non_empty_str(status, "status", max_len=64)
    _, audio_key = parse_canonical_storage_uri(
        audio_url,
        expected_bucket=storage_bucket,
        expected_channel_slug=clean_slug,
        expected_episode_id=clean_ep_id,
        expected_asset_kind="final_audio",
    )
    storyboard = validate_storyboard(storyboard_json)
    clean_style = str(style_type or "").strip()

    return EpisodeRenderInput(
        episode_id=clean_ep_id,
        channel_id=clean_ch_id,
        channel_slug=clean_slug,
        episode_number=clean_ep_num,
        status=clean_status,
        audio_uri=f"storage://{storage_bucket}/{audio_key}",
        audio_storage_key=audio_key,
        storyboard=storyboard,
        style_type=clean_style,
    )


def normalize_scene_timeline(
    storyboard: Sequence[StoryboardScene],
    audio_duration_sec: float,
) -> tuple[NormalizedSceneTimelineItem, ...]:
    """Deterministically normalizes scene durations to match exact FFprobe audio duration.

    Strategy (integer-millisecond proportional scaling):
    1. Converts `audio_duration_sec` into integer milliseconds (`total_ms`).
    2. Scales each scene proportionally (`scene.duration_sec / sum_storyboard_sec * total_ms`),
       enforcing a minimum floor of `MIN_SCENE_DURATION_SEC` (50ms) per scene.
    3. Reconciles any millisecond rounding residual deterministically on the largest
       eligible scene(s) / final scene so `sum(normalized) == total_ms` with zero drift
       and contiguous `[start_sec, end_sec]` intervals.
    4. Never mutates the original `storyboard` sequence or scenes.
    """
    if not storyboard:
        raise PermanentJobError("Cannot normalize an empty storyboard.")

    target_sec = _require_finite_float(
        audio_duration_sec,
        "audio_duration_sec",
        min_value=0.0,
        max_value=MAX_AUDIO_DURATION_SEC,
        strict_min=True,
    )
    total_ms = round(target_sec * 1000)
    min_scene_ms = int(round(MIN_SCENE_DURATION_SEC * 1000))
    if total_ms < len(storyboard) * min_scene_ms:
        raise PermanentJobError(
            "Audio duration is too short to fit all storyboard scenes cleanly."
        )

    original_durations: list[float] = []
    for idx, scene in enumerate(storyboard):
        dur = _require_finite_float(
            scene.duration_sec,
            f"storyboard[{idx}].duration_sec",
            min_value=0.0,
            max_value=MAX_SCENE_DURATION_SEC,
            strict_min=True,
        )
        original_durations.append(dur)

    total_orig = sum(original_durations)
    if not math.isfinite(total_orig) or total_orig <= 0:
        raise PermanentJobError("Storyboard total duration must be positive.")

    # Proportional allocation in integer milliseconds with 50ms minimum floor
    allocated_ms = [
        max(min_scene_ms, int(round((dur / total_orig) * total_ms)))
        for dur in original_durations
    ]

    # Deterministically reconcile millisecond rounding delta so sum(allocated_ms) == total_ms
    delta = total_ms - sum(allocated_ms)
    if delta > 0:
        # Add surplus to the final scene so natural ending holds cleanly
        allocated_ms[-1] += delta
    elif delta < 0:
        excess = -delta
        # Trim excess from the longest scenes (tie-broken from last to first) above min_scene_ms
        while excess > 0:
            trimmable = [
                i for i, ms in enumerate(allocated_ms) if ms > min_scene_ms
            ]
            if not trimmable:
                raise PermanentJobError(
                    "Unable to reconcile timeline durations without violating minimum scene floor."
                )
            # Pick scene with largest duration; break ties deterministically by highest index
            target_idx = max(trimmable, key=lambda i: (allocated_ms[i], i))
            can_trim = min(excess, allocated_ms[target_idx] - min_scene_ms)
            allocated_ms[target_idx] -= can_trim
            excess -= can_trim

    items: list[NormalizedSceneTimelineItem] = []
    cursor_ms = 0
    for scene, dur_ms in zip(storyboard, allocated_ms):
        start_ms = cursor_ms
        end_ms = cursor_ms + dur_ms
        cursor_ms = end_ms
        items.append(
            NormalizedSceneTimelineItem(
                scene_index=scene.index,
                start_sec=round(start_ms / 1000.0, 3),
                end_sec=round(end_ms / 1000.0, 3),
                duration_sec=round(dur_ms / 1000.0, 3),
                original_duration_sec=scene.duration_sec,
                time_range=scene.time_range,
                location=scene.location,
                character=scene.character,
                expression_or_pose=scene.expression_or_pose,
                camera=scene.camera,
                highlight_text=scene.highlight_text,
            )
        )

    return tuple(items)


def build_render_props(
    *,
    episode_input: EpisodeRenderInput,
    normalized_timeline: Sequence[NormalizedSceneTimelineItem],
    final_audio_local_path: Path,
    timestamps_local_path: Path,
    audio_duration_sec: float,
    timestamps: MarikaTimestampsDocument,
    width: int = DEFAULT_VIDEO_WIDTH,
    height: int = DEFAULT_VIDEO_HEIGHT,
    fps: int = DEFAULT_VIDEO_FPS,
) -> dict[str, Any]:
    """Builds a secret-free, deterministic `render_props.json` dictionary for Remotion."""
    if not normalized_timeline:
        raise PermanentJobError("Normalized timeline cannot be empty.")
    if len(normalized_timeline) != len(episode_input.storyboard):
        raise PermanentJobError(
            "Normalized timeline length must match storyboard scene count."
        )

    clean_duration = _require_finite_float(
        audio_duration_sec,
        "audio_duration_sec",
        min_value=0.0,
        max_value=MAX_AUDIO_DURATION_SEC,
        strict_min=True,
    )
    clean_width = _require_positive_int(width, "video.width", max_value=7680)
    clean_height = _require_positive_int(height, "video.height", max_value=7680)
    clean_fps = _require_positive_int(fps, "video.fps", max_value=240)

    total_frames = max(1, math.ceil(clean_duration * clean_fps))

    return {
        "schemaVersion": 1,
        "episode": {
            "id": episode_input.episode_id,
            "channelSlug": episode_input.channel_slug,
            "episodeNumber": episode_input.episode_number,
            "styleType": episode_input.style_type,
        },
        "video": {
            "width": clean_width,
            "height": clean_height,
            "fps": clean_fps,
            "durationSec": round(clean_duration, 3),
            "totalFrames": total_frames,
        },
        "audio": {
            "localPath": str(final_audio_local_path),
            "timestampsPath": str(timestamps_local_path),
            "durationSec": round(clean_duration, 3),
            "voiceId": timestamps.voice_id,
            "wordCount": timestamps.word_count,
        },
        "storyboard": [scene.to_dict() for scene in episode_input.storyboard],
        "timeline": [item.to_dict() for item in normalized_timeline],
        "words": [word.to_dict() for word in timestamps.words],
    }


def serialize_render_props(render_props: Mapping[str, Any]) -> str:
    """Serializes `render_props` deterministically as UTF-8 JSON (rejects NaN/Infinity)."""
    return json.dumps(
        render_props,
        ensure_ascii=False,
        indent=2,
        sort_keys=True,
        allow_nan=False,
    )


def write_render_props_json(
    render_props: Mapping[str, Any],
    output_path: Path,
) -> Path:
    """Writes validated `render_props.json` deterministically to disk."""
    serialized = serialize_render_props(render_props)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(serialized, encoding="utf-8")
    return output_path
