"""Data contracts, timeline normalization, and render_props.json builder for Ekko.

Aligned strictly with:
- Rohan storyboard contract (`web/src/lib/ai/contracts/types.ts` -> `RohanSceneItem`)
- Marika timestamps contract (`worker/src/marika/handler.py` & `tts.py`)
- Private Storage key rules (`worker/src/temp_storage.py`)
"""

from __future__ import annotations

import json
import math
import re
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any, Mapping, Sequence
from urllib.parse import unquote

from worker.src.errors import PermanentJobError
from worker.src.temp_storage import (
    ALLOWED_CHANNELS,
    UUID_PATTERN,
    build_media_storage_key,
)

if TYPE_CHECKING:
    from worker.src.ekko.asset_resolver import (
        AssetFileSpec,
        ResolvedSceneAssets,
        StagedAssetsResult,
    )

DEFAULT_STORAGE_BUCKET = "curiohouse-media"
DEFAULT_VIDEO_WIDTH = 1080
DEFAULT_VIDEO_HEIGHT = 1920
DEFAULT_VIDEO_FPS = 30

CHANNEL_COMPOSITION_MAP: dict[str, str] = {
    "distriklol": "Distriklol",
    "lunavault": "LunaVaultComposition",
}

DISTRIKLOL_HYBRID25D_COMPOSITION_ID = "DistriklolHybrid25D"

ALLOWED_COMPOSITION_IDS: frozenset[str] = frozenset(
    {"Distriklol", DISTRIKLOL_HYBRID25D_COMPOSITION_ID, "LunaVaultComposition"}
)

CHANNEL_ALLOWED_COMPOSITIONS: dict[str, frozenset[str]] = {
    "distriklol": frozenset({"Distriklol", DISTRIKLOL_HYBRID25D_COMPOSITION_ID}),
    "lunavault": frozenset({"LunaVaultComposition"}),
}


def validate_pinned_composition_for_channel(
    channel_slug: str,
    pinned_composition_id: Any,
) -> str:
    """Validates a durably pinned `composition_id` against the trusted channel allowlist.

    Fail-closed: rejects non-string, unknown, empty, or channel-mismatched
    composition IDs with `PermanentJobError`. Never falls back silently.
    """
    if not isinstance(channel_slug, str) or not channel_slug.strip():
        raise PermanentJobError("Invalid channel_slug: expected non-empty string.")
    clean_channel = channel_slug.strip().lower()
    allowed_for_channel = CHANNEL_ALLOWED_COMPOSITIONS.get(clean_channel)
    if allowed_for_channel is None:
        raise PermanentJobError(
            f"Unsupported channel_slug for Remotion composition mapping: '{clean_channel}'."
        )
    if not isinstance(pinned_composition_id, str) or not pinned_composition_id.strip():
        raise PermanentJobError(
            "Invalid pinned composition_id: expected non-empty string."
        )
    clean_comp = pinned_composition_id.strip()
    if clean_comp not in ALLOWED_COMPOSITION_IDS:
        raise PermanentJobError(
            f"Unknown pinned composition_id '{clean_comp}' (fail-closed)."
        )
    if clean_comp not in allowed_for_channel:
        raise PermanentJobError(
            f"Pinned composition_id '{clean_comp}' is not allowed for channel '{clean_channel}'."
        )
    return clean_comp


def resolve_composition_id_for_channel(
    channel_slug: str,
    *,
    distriklol_hybrid25d_enabled: bool = False,
) -> str:
    """Maps a validated CurioHouse channel slug to its Remotion composition ID.

    Default routing always returns the legacy production composition from
    ``CHANNEL_COMPOSITION_MAP``. Only ``distriklol`` with
    ``distriklol_hybrid25d_enabled=True`` routes to ``DistriklolHybrid25D``.
    ``lunavault`` is never routed to Hybrid 2.5D, and unknown channels fail closed.
    """
    if not isinstance(channel_slug, str) or not channel_slug.strip():
        raise PermanentJobError("Invalid channel_slug: expected non-empty string.")
    if not isinstance(distriklol_hybrid25d_enabled, bool):
        raise PermanentJobError(
            "Invalid distriklol_hybrid25d_enabled flag: expected boolean."
        )
    clean = channel_slug.strip().lower()
    comp_id = CHANNEL_COMPOSITION_MAP.get(clean)
    if comp_id is None:
        raise PermanentJobError(
            f"Unsupported channel_slug for Remotion composition mapping: '{clean}'."
        )
    if clean == "distriklol" and distriklol_hybrid25d_enabled:
        return DISTRIKLOL_HYBRID25D_COMPOSITION_ID
    return comp_id

MIN_SCENE_DURATION_SEC = 0.05
MAX_SCENE_DURATION_SEC = 120.0
MAX_AUDIO_DURATION_SEC = 600.0
MAX_SCENES = 200

# Canonical Distriklol cameraPlan contract allowlists (mirroring
# `video/src/distriklol/camera/types.ts` & `docs/BLUEPRINT.md` §10.4).
_ALLOWED_CAMERA_PRESETS = frozenset(
    {
        "static",
        "wide_shot",
        "medium_shot",
        "close_up",
        "slow_zoom_in",
        "slow_zoom_out",
        "pan_left",
        "pan_right",
        "snap_zoom_in",
        "reaction_shake",
        "off_center_left",
        "off_center_right",
    }
)
_ALLOWED_CAMERA_SHOT_TYPES = frozenset({"wide", "medium", "close_up", "reaction"})
_ALLOWED_CAMERA_TARGETS = frozenset(
    {
        "character_center",
        "character_face",
        "environment_wide",
        "left_third",
        "right_third",
    }
)
_ALLOWED_CAMERA_EASINGS = frozenset(
    {"linear", "ease_out_cubic", "ease_in_out_sine", "snap_out"}
)
_ALLOWED_CHARACTER_FRAMINGS = frozenset({"center", "left", "right"})
_ALLOWED_CAMERA_TRANSITIONS = frozenset({"hard_cut", "punch_cut"})
MAX_CAMERA_MOVEMENT_DURATION_SEC = 10.0
MAX_CAMERA_SUB_BEATS = 2

# Canonical Distriklol Hybrid 2.5D actor IDs & deterministic allowlist aliases
# (synchronized across `web/`, `worker/`, and `video/src/contracts.ts`).
DISTRIKLOL_VISIBLE_ACTOR_IDS: tuple[str, ...] = ("kiko", "pak_kumis", "bara")
_DISTRIKLOL_ACTOR_ALIASES: dict[str, str] = {
    "kiko": "kiko",
    "pak kumis": "pak_kumis",
    "pakkumis": "pak_kumis",
    "bara": "bara",
}
_ACTOR_SEP_RE = re.compile(r"[_-]+")
_WHITESPACE_RE = re.compile(r"\s+")


def normalize_distriklol_actor_id(raw: Any) -> str | None:
    """Deterministically normalizes a Distriklol actor ID using a strict allowlist.

    Returns canonical `"kiko" | "pak_kumis" | "bara"`, or `None` for narrator,
    unknown, compound, empty, or non-string inputs (never falls back to Kiko).
    """
    if not isinstance(raw, str):
        return None
    cleaned = _WHITESPACE_RE.sub(" ", _ACTOR_SEP_RE.sub(" ", raw.strip().lower())).strip()
    if not cleaned:
        return None
    return _DISTRIKLOL_ACTOR_ALIASES.get(cleaned)


def _validate_visible_actors(raw: Any, field_name: str) -> tuple[str, ...]:
    """Strictly validates optional per-scene `visibleActors` for Distriklol.

    - Preserves explicit `[]` as empty tuple `()`.
    - Normalizes allowlisted aliases and deduplicates while preserving order.
    - Rejects non-lists and unknown/malformed actor IDs with `PermanentJobError`
      (never silently drops invalid IDs or injects fallback actors).
    """
    if not isinstance(raw, list):
        raise PermanentJobError(
            f"Invalid {field_name}: expected a list of canonical actor IDs."
        )
    deduped: list[str] = []
    seen: set[str] = set()
    for idx, entry in enumerate(raw):
        canonical = normalize_distriklol_actor_id(entry)
        if canonical is None:
            raise PermanentJobError(
                f"Invalid {field_name}[{idx}]: unsupported or malformed actor ID '{entry}'."
            )
        if canonical not in seen:
            seen.add(canonical)
            deduped.append(canonical)
    return tuple(deduped)


def _read_optional_finite_number(value: Any) -> float | None:
    """Returns a finite float for real int/float values; rejects booleans, NaN, and Infinity."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    num = float(value)
    if not math.isfinite(num):
        return None
    return num


def _clone_camera_plan(plan: Mapping[str, Any]) -> dict[str, Any]:
    """Creates a defensive plain-dict copy of a sanitized `cameraPlan`."""
    cloned: dict[str, Any] = {}
    for key, val in plan.items():
        if key == "subBeats" and isinstance(val, list):
            cloned[key] = [dict(item) for item in val if isinstance(item, Mapping)]
        else:
            cloned[key] = val
    return cloned


def _sanitize_camera_plan(raw: Any) -> dict[str, Any] | None:
    """Soft-sanitizes optional Distriklol `cameraPlan` without ever failing a valid storyboard.

    Rules:
    - Only plain Mapping objects are accepted at root (`None`, primitives, bool, list -> `None`).
    - Whitelist fields strictly matching `DistriklolCameraPlan`; unknown keys are dropped.
    - Unknown enum values are dropped per field rather than rejecting the scene.
    - Numbers reject booleans, `NaN`, and `±Infinity`.
    - `movementDurationSec` and `subBeats[i].durationSec`: finite, `0 < v <= 10.0`.
    - `holdRatio` and `subBeats[i].atProgress`: finite, clamped to `[0.0, 1.0]`.
    - `subBeats`: keeps up to `MAX_CAMERA_SUB_BEATS` (2) valid items, skipping malformed items.
    - Returns `None` if empty after sanitization. Never raises `PermanentJobError`.
    """
    if not isinstance(raw, Mapping):
        return None

    sanitized: dict[str, Any] = {}

    enum_fields: tuple[tuple[str, frozenset[str]], ...] = (
        ("preset", _ALLOWED_CAMERA_PRESETS),
        ("shotType", _ALLOWED_CAMERA_SHOT_TYPES),
        ("target", _ALLOWED_CAMERA_TARGETS),
        ("easing", _ALLOWED_CAMERA_EASINGS),
        ("characterFraming", _ALLOWED_CHARACTER_FRAMINGS),
        ("transition", _ALLOWED_CAMERA_TRANSITIONS),
    )
    for field_name, allowed in enum_fields:
        val = raw.get(field_name)
        if isinstance(val, str) and val in allowed:
            sanitized[field_name] = val

    move_dur = _read_optional_finite_number(raw.get("movementDurationSec"))
    if move_dur is not None and 0.0 < move_dur <= MAX_CAMERA_MOVEMENT_DURATION_SEC:
        sanitized["movementDurationSec"] = round(move_dur, 4)

    hold_ratio = _read_optional_finite_number(raw.get("holdRatio"))
    if hold_ratio is not None:
        clamped_hold = min(1.0, max(0.0, hold_ratio))
        sanitized["holdRatio"] = round(clamped_hold, 4)

    raw_sub_beats = raw.get("subBeats")
    if isinstance(raw_sub_beats, list):
        valid_beats: list[dict[str, Any]] = []
        for item in raw_sub_beats:
            if len(valid_beats) >= MAX_CAMERA_SUB_BEATS:
                break
            if not isinstance(item, Mapping):
                continue
            sb_preset = item.get("preset")
            if not isinstance(sb_preset, str) or sb_preset not in _ALLOWED_CAMERA_PRESETS:
                continue
            sb_at = _read_optional_finite_number(item.get("atProgress"))
            if sb_at is None:
                continue
            clamped_at = round(min(1.0, max(0.0, sb_at)), 4)
            beat: dict[str, Any] = {
                "atProgress": clamped_at,
                "preset": sb_preset,
            }
            sb_dur = _read_optional_finite_number(item.get("durationSec"))
            if sb_dur is not None and 0.0 < sb_dur <= MAX_CAMERA_MOVEMENT_DURATION_SEC:
                beat["durationSec"] = round(sb_dur, 4)
            valid_beats.append(beat)
        if valid_beats:
            sanitized["subBeats"] = valid_beats

    return sanitized if sanitized else None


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
    camera_plan: Mapping[str, Any] | None = None
    visible_actors: tuple[str, ...] | None = None

    def to_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "index": self.index,
            "timeRange": self.time_range,
            "durationSec": self.duration_sec,
            "location": self.location,
            "character": self.character,
            "expressionOrPose": self.expression_or_pose,
            "camera": self.camera,
            "highlightText": self.highlight_text,
        }
        if self.camera_plan is not None:
            payload["cameraPlan"] = _clone_camera_plan(self.camera_plan)
        if self.visible_actors is not None:
            payload["visibleActors"] = list(self.visible_actors)
        return payload


@dataclass(frozen=True)
class SpeakerTimelineSegment:
    """Validated speaker attribution segment in audio composition time (seconds)."""

    speaker: str
    start_sec: float
    end_sec: float
    verified: bool

    def to_dict(self) -> dict[str, Any]:
        return {
            "speaker": self.speaker,
            "startSec": self.start_sec,
            "endSec": self.end_sec,
            "verified": self.verified,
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
    speaker_segments: tuple[SpeakerTimelineSegment, ...] | None = None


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
    camera_plan: Mapping[str, Any] | None = None
    visible_actors: tuple[str, ...] | None = None

    def to_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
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
        if self.camera_plan is not None:
            payload["cameraPlan"] = _clone_camera_plan(self.camera_plan)
        if self.visible_actors is not None:
            payload["visibleActors"] = list(self.visible_actors)
        return payload


def validate_storyboard(
    raw_storyboard: Any,
    *,
    channel_slug: str | None = None,
) -> tuple[StoryboardScene, ...]:
    """Validates `episodes.storyboard_json` against Rohan's `RohanSceneItem` contract.

    Accepts either a list of scenes directly (`episodes.storyboard_json` array) or
    an object with `{"scenes": [...]}` (`RohanOutput` wrapper).

    Channel isolation for optional `cameraPlan`:
    - Production paths MUST pass `channel_slug` explicitly (enforced by
      `validate_episode_render_input()`): only `"distriklol"` retains sanitized
      `cameraPlan`; all other channels (e.g. `"lunavault"`) drop it.
    - Direct unit-test/legacy calls omitting `channel_slug` (`None`) retain
      sanitized `cameraPlan` for backward compatibility.
    """
    clean_slug = (
        _validate_channel_slug(channel_slug, "channel_slug")
        if channel_slug is not None
        else None
    )
    allow_camera_plan = clean_slug is None or clean_slug == "distriklol"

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
        camera_plan = (
            _sanitize_camera_plan(item.get("cameraPlan"))
            if allow_camera_plan
            else None
        )
        visible_actors: tuple[str, ...] | None = None
        if allow_camera_plan and "visibleActors" in item and item.get("visibleActors") is not None:
            visible_actors = _validate_visible_actors(
                item.get("visibleActors"),
                f"storyboard[{idx}].visibleActors",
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
                camera_plan=camera_plan,
                visible_actors=visible_actors,
            )
        )

    return tuple(validated)


def validate_speaker_timeline(
    raw_timeline: Any,
    *,
    audio_duration_sec: float,
    channel_slug: str | None = None,
) -> tuple[SpeakerTimelineSegment, ...] | None:
    """Strictly validates optional top-level `speakerTimeline` for Distriklol.

    Rules:
    - Returns `None` if `raw_timeline` is `None` or channel is not `distriklol`.
    - `verified` MUST be an explicit boolean on every segment.
    - `speaker` MUST match canonical Distriklol actor IDs (`kiko`, `pak_kumis`, `bara`);
      narrator and unknown labels are rejected (never mapped to Kiko).
    - `startSec` and `endSec` MUST be finite and satisfy
      `0.0 <= startSec < endSec <= audio_duration_sec`.
    """
    if raw_timeline is None:
        return None
    if channel_slug is not None:
        clean_slug = _validate_channel_slug(channel_slug, "channel_slug")
        if clean_slug != "distriklol":
            return None

    clean_audio_dur = _require_finite_float(
        audio_duration_sec,
        "audio_duration_sec",
        min_value=0.0,
        max_value=MAX_AUDIO_DURATION_SEC,
        strict_min=True,
    )

    if not isinstance(raw_timeline, (list, tuple)):
        raise PermanentJobError("Invalid speakerTimeline: expected a list of segments.")

    validated: list[SpeakerTimelineSegment] = []
    for idx, entry in enumerate(raw_timeline):
        if isinstance(entry, SpeakerTimelineSegment):
            raw_speaker: Any = entry.speaker
            raw_start: Any = entry.start_sec
            raw_end: Any = entry.end_sec
            raw_verified: Any = entry.verified
        elif isinstance(entry, Mapping):
            raw_speaker = entry.get("speaker")
            raw_start = entry.get("startSec")
            raw_end = entry.get("endSec")
            raw_verified = entry.get("verified")
        else:
            raise PermanentJobError(
                f"Invalid speakerTimeline[{idx}]: expected segment object."
            )

        if not isinstance(raw_verified, bool):
            raise PermanentJobError(
                f"Invalid speakerTimeline[{idx}].verified: explicit boolean required."
            )

        canonical_speaker = normalize_distriklol_actor_id(raw_speaker)
        if canonical_speaker is None:
            raise PermanentJobError(
                f"Invalid speakerTimeline[{idx}].speaker: unsupported or non-canonical actor '{raw_speaker}'."
            )

        start_sec = _require_finite_float(
            raw_start,
            f"speakerTimeline[{idx}].startSec",
            min_value=0.0,
            max_value=clean_audio_dur,
            strict_min=False,
        )
        end_sec = _require_finite_float(
            raw_end,
            f"speakerTimeline[{idx}].endSec",
            min_value=0.0,
            max_value=clean_audio_dur,
            strict_min=True,
        )
        if end_sec <= start_sec:
            raise PermanentJobError(
                f"Invalid speakerTimeline[{idx}]: endSec ({end_sec}) must be greater than startSec ({start_sec})."
            )

        validated.append(
            SpeakerTimelineSegment(
                speaker=canonical_speaker,
                start_sec=round(start_sec, 4),
                end_sec=round(end_sec, 4),
                verified=raw_verified,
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

    parsed_speaker_segments: tuple[SpeakerTimelineSegment, ...] | None = None
    if "speakerSegments" in raw_doc and raw_doc.get("speakerSegments") is not None:
        if channel_slug != "distriklol":
            raise PermanentJobError(
                f"timestamps.speakerSegments is only allowed for 'distriklol', got '{channel_slug}'."
            )
        raw_speaker_segments = raw_doc.get("speakerSegments")
        if not isinstance(raw_speaker_segments, list) or len(raw_speaker_segments) == 0:
            raise PermanentJobError(
                "timestamps.speakerSegments must be a non-empty list when present."
            )
        parsed_seg_list: list[SpeakerTimelineSegment] = []
        prev_seg_end = 0.0
        for s_idx, seg_entry in enumerate(raw_speaker_segments):
            if not isinstance(seg_entry, Mapping):
                raise PermanentJobError(
                    f"timestamps.speakerSegments[{s_idx}] must be an object."
                )
            raw_speaker = seg_entry.get("speaker")
            if (
                not isinstance(raw_speaker, str)
                or raw_speaker not in DISTRIKLOL_VISIBLE_ACTOR_IDS
            ):
                raise PermanentJobError(
                    f"timestamps.speakerSegments[{s_idx}].speaker must be a canonical visual actor "
                    f"in {list(DISTRIKLOL_VISIBLE_ACTOR_IDS)}, got {raw_speaker!r}."
                )
            if seg_entry.get("verified") is not True:
                raise PermanentJobError(
                    f"timestamps.speakerSegments[{s_idx}].verified must be strict boolean True."
                )
            seg_start = _require_finite_float(
                seg_entry.get("startSec"),
                f"timestamps.speakerSegments[{s_idx}].startSec",
                min_value=0.0,
                max_value=duration_sec,
                strict_min=False,
            )
            seg_end = _require_finite_float(
                seg_entry.get("endSec"),
                f"timestamps.speakerSegments[{s_idx}].endSec",
                min_value=0.0,
                max_value=duration_sec,
                strict_min=True,
            )
            if seg_end <= seg_start:
                raise PermanentJobError(
                    f"timestamps.speakerSegments[{s_idx}]: endSec ({seg_end}) must be greater than startSec ({seg_start})."
                )
            if parsed_seg_list and seg_start < prev_seg_end:
                raise PermanentJobError(
                    f"timestamps.speakerSegments[{s_idx}]: overlapping or out-of-order segment "
                    f"({seg_start} < {prev_seg_end})."
                )
            parsed_seg_list.append(
                SpeakerTimelineSegment(
                    speaker=raw_speaker,
                    start_sec=round(seg_start, 4),
                    end_sec=round(seg_end, 4),
                    verified=True,
                )
            )
            prev_seg_end = seg_end
        parsed_speaker_segments = tuple(parsed_seg_list)

    return MarikaTimestampsDocument(
        version=1,
        episode_id=episode_id,
        channel_slug=channel_slug,
        voice_id=voice_id,
        duration_sec=round(duration_sec, 3),
        voiceover_duration_sec=round(voiceover_duration_sec, 3),
        word_count=len(parsed_words),
        words=tuple(parsed_words),
        speaker_segments=parsed_speaker_segments,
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
    storyboard = validate_storyboard(storyboard_json, channel_slug=clean_slug)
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
                camera_plan=(
                    _clone_camera_plan(scene.camera_plan)
                    if scene.camera_plan is not None
                    else None
                ),
                visible_actors=scene.visible_actors,
            )
        )

    return tuple(items)


_ALLOWED_STAGED_ASSET_FORMATS = frozenset({"svg", "png"})
_DRIVE_LETTER_RE = re.compile(r"^[A-Za-z]:")


def _validate_safe_relative_posix_path(raw_path: Any, field_name: str) -> str:
    """Validates a relative POSIX path safe for Remotion `staticFile()`."""
    cleaned = _require_non_empty_str(raw_path, field_name, max_len=512)
    lower = cleaned.lower()
    if lower.startswith(("http://", "https://", "file://", "storage://", "data:")):
        raise PermanentJobError(
            f"Invalid {field_name}: URLs are forbidden; relative POSIX path required."
        )

    decoded_once = unquote(cleaned)
    decoded_twice = unquote(decoded_once)
    for candidate in (cleaned, decoded_once, decoded_twice):
        if (
            "\\" in candidate
            or ".." in candidate
            or "?" in candidate
            or "#" in candidate
            or any(ord(ch) < 32 or ord(ch) == 127 for ch in candidate)
        ):
            raise PermanentJobError(
                f"Invalid {field_name}: contains forbidden traversal, backslash, query, fragment, or control characters."
            )
    if "%" in cleaned:
        raise PermanentJobError(
            f"Invalid {field_name}: percent-encoded characters are forbidden."
        )
    if cleaned.startswith("/") or cleaned.endswith("/"):
        raise PermanentJobError(
            f"Invalid {field_name}: must not start or end with '/'."
        )
    if _DRIVE_LETTER_RE.match(cleaned) or Path(cleaned).is_absolute():
        raise PermanentJobError(
            f"Invalid {field_name}: absolute paths are forbidden."
        )

    segments = cleaned.split("/")
    if any(not seg or seg in (".", "..") for seg in segments):
        raise PermanentJobError(
            f"Invalid {field_name}: contains invalid path segments."
        )
    return cleaned


def _assert_no_symlink_in_tree(target: Path, root: Path, label: str) -> Path:
    """Verifies `target` and all parents up to `root` are not symlinks and stay within `root`."""
    if root.is_symlink():
        raise PermanentJobError(f"Symlink rejected for root of {label}.")
    resolved_root = root.resolve()

    cur = target
    while True:
        if cur.is_symlink():
            raise PermanentJobError(f"Symlink rejected for {label}: {cur.name}")
        if cur == root or cur == resolved_root or cur.parent == cur:
            break
        cur = cur.parent

    resolved_target = target.resolve()
    try:
        resolved_target.relative_to(resolved_root)
    except ValueError as exc:
        raise PermanentJobError(
            f"Path traversal blocked for {label}: escapes allowed directory."
        ) from exc
    return resolved_target


def _resolve_work_dir_relative_posix(
    raw_path: Path,
    *,
    resolved_work_dir: Path,
    field_name: str,
) -> str:
    """Converts a path inside `work_dir` (or already relative) to a safe POSIX relative path."""
    if not isinstance(raw_path, Path):
        raise PermanentJobError(f"Invalid {field_name}: expected Path object.")
    raw_str = str(raw_path).strip()
    if not raw_str:
        raise PermanentJobError(f"Invalid {field_name}: path cannot be empty.")

    lower = raw_str.lower()
    if lower.startswith(("http://", "https://", "file://", "storage://", "data:")):
        raise PermanentJobError(f"Invalid {field_name}: URLs are forbidden.")

    if raw_path.is_absolute():
        resolved = _assert_no_symlink_in_tree(raw_path, resolved_work_dir, field_name)
        rel_posix = resolved.relative_to(resolved_work_dir).as_posix()
        return _validate_safe_relative_posix_path(rel_posix, field_name)

    rel_posix = raw_path.as_posix()
    clean_rel = _validate_safe_relative_posix_path(rel_posix, field_name)
    candidate = resolved_work_dir / Path(*clean_rel.split("/"))
    _assert_no_symlink_in_tree(candidate, resolved_work_dir, field_name)
    return clean_rel


def _validate_and_serialize_staged_assets(
    *,
    episode_input: EpisodeRenderInput,
    normalized_timeline: Sequence[NormalizedSceneTimelineItem],
    staged_assets: StagedAssetsResult,
) -> tuple[list[dict[str, Any]], dict[str, Any], Path]:
    """Validates `StagedAssetsResult` and returns `(per_scene_assets, top_level_assets, resolved_work_dir)`."""
    from worker.src.ekko.asset_resolver import (
        AssetFileSpec,
        ResolvedActorAsset,
        ResolvedSceneAssets,
        StagedAssetsResult as RuntimeStagedAssetsResult,
    )

    if not isinstance(staged_assets, RuntimeStagedAssetsResult):
        raise PermanentJobError("Invalid staged_assets: expected StagedAssetsResult.")

    if not isinstance(staged_assets.work_dir, Path) or not isinstance(
        staged_assets.staging_root, Path
    ):
        raise PermanentJobError("Invalid staged_assets: work_dir and staging_root must be Path objects.")
    if staged_assets.work_dir.is_symlink() or not staged_assets.work_dir.is_dir():
        raise PermanentJobError("Invalid staged_assets: work_dir must be a real directory.")
    if staged_assets.staging_root.is_symlink():
        raise PermanentJobError("Invalid staged_assets: staging_root must be a real directory.")

    has_any_referenced_assets = (
        bool(staged_assets.staged_files)
        or bool(staged_assets.element_assets)
        or any(
            (
                isinstance(res, ResolvedSceneAssets)
                and (
                    (res.visible_actor_assets is not None and len(res.visible_actor_assets) > 0)
                    or res.character_asset is not None
                    or res.accessory_asset is not None
                )
            )
            for res in staged_assets.scene_resolutions
        )
    )
    if staged_assets.staging_root.exists() and not staged_assets.staging_root.is_dir():
        raise PermanentJobError("Invalid staged_assets: staging_root must be a real directory.")
    if has_any_referenced_assets and not staged_assets.staging_root.is_dir():
        raise PermanentJobError("Invalid staged_assets: staging_root must be a real directory.")

    resolved_work_dir = staged_assets.work_dir.resolve()
    resolved_staging_root = _assert_no_symlink_in_tree(
        staged_assets.staging_root, resolved_work_dir, "staged_assets.staging_root"
    )
    if resolved_staging_root == resolved_work_dir:
        raise PermanentJobError(
            "Invalid staged_assets: staging_root must be a subdirectory inside work_dir."
        )
    staging_subdir_posix = _validate_safe_relative_posix_path(
        resolved_staging_root.relative_to(resolved_work_dir).as_posix(),
        "staged_assets.staging_subdir",
    )

    if len(staged_assets.scene_resolutions) != len(episode_input.storyboard):
        raise PermanentJobError(
            "Staged scene resolutions count does not match storyboard scene count."
        )
    if len(staged_assets.scene_resolutions) != len(normalized_timeline):
        raise PermanentJobError(
            "Staged scene resolutions count does not match normalized timeline count."
        )

    staged_files = staged_assets.staged_files
    if not isinstance(staged_files, Mapping):
        raise PermanentJobError("Invalid staged_assets.staged_files mapping.")

    # Pre-check staged_files map itself for case-folded destination collisions
    seen_dest_to_rel: dict[str, str] = {}

    def _serialize_spec(
        spec: Any,
        *,
        label: str,
        include_kind: bool,
    ) -> dict[str, Any]:
        if not isinstance(spec, AssetFileSpec):
            raise PermanentJobError(f"Invalid asset spec for {label}.")

        clean_rel = _validate_safe_relative_posix_path(
            spec.relative_path, f"{label}.relative_path"
        )
        if clean_rel not in staged_files:
            raise PermanentJobError(
                f"Referenced asset was not staged into workspace: {clean_rel}"
            )

        staged_path = staged_files[clean_rel]
        if not isinstance(staged_path, Path):
            raise PermanentJobError(
                f"Invalid staged file path object for asset: {clean_rel}"
            )

        expected_dst = resolved_staging_root / Path(*clean_rel.split("/"))
        resolved_dst = _assert_no_symlink_in_tree(
            staged_path, resolved_staging_root, f"staged_file:{clean_rel}"
        )
        resolved_expected = _assert_no_symlink_in_tree(
            expected_dst, resolved_staging_root, f"expected_staged_file:{clean_rel}"
        )
        if resolved_dst != resolved_expected:
            raise PermanentJobError(
                f"Staged asset path mismatch for '{clean_rel}'."
            )
        if not resolved_dst.exists() or not resolved_dst.is_file():
            raise PermanentJobError(
                f"Staged asset file is missing or not a regular file: {clean_rel}"
            )
        if resolved_dst.stat().st_size <= 0:
            raise PermanentJobError(
                f"Staged asset file is empty (0 bytes): {clean_rel}"
            )

        dest_key = str(resolved_dst).casefold()
        existing_rel = seen_dest_to_rel.get(dest_key)
        if existing_rel is not None and existing_rel != clean_rel:
            raise PermanentJobError(
                f"Staged destination collision detected between '{existing_rel}' and '{clean_rel}'."
            )
        seen_dest_to_rel[dest_key] = clean_rel

        asset_id = _require_non_empty_str(spec.asset_id, f"{label}.asset_id", max_len=128)
        fmt = _require_non_empty_str(spec.format, f"{label}.format", max_len=16).lower()
        if fmt not in _ALLOWED_STAGED_ASSET_FORMATS:
            raise PermanentJobError(
                f"Unsupported staged asset format '{fmt}' for {label}."
            )
        if not clean_rel.lower().endswith(f".{fmt}"):
            raise PermanentJobError(
                f"Staged asset extension does not match format '{fmt}': {clean_rel}"
            )
        width = _require_positive_int(spec.width, f"{label}.width", max_value=8192)
        height = _require_positive_int(spec.height, f"{label}.height", max_value=8192)
        if not isinstance(spec.has_alpha, bool):
            raise PermanentJobError(f"Invalid {label}.has_alpha: expected boolean.")

        public_path = _validate_safe_relative_posix_path(
            f"{staging_subdir_posix}/{clean_rel}", f"{label}.publicPath"
        )

        payload: dict[str, Any] = {
            "assetId": asset_id,
            "publicPath": public_path,
            "format": fmt,
            "width": width,
            "height": height,
            "hasAlpha": spec.has_alpha,
        }
        if include_kind:
            payload["kind"] = str(spec.kind or "").strip()
        return payload

    # Validate every staged_files entry for destination collision even across case variants
    staged_key_dests: dict[str, str] = {}
    for rel_key, st_path in staged_files.items():
        clean_k = _validate_safe_relative_posix_path(rel_key, "staged_files.key")
        if not isinstance(st_path, Path):
            raise PermanentJobError(f"Invalid staged_files value for '{clean_k}'.")
        res_p = _assert_no_symlink_in_tree(
            st_path, resolved_staging_root, f"staged_files:{clean_k}"
        )
        dest_cf = str(res_p).casefold()
        prev_k = staged_key_dests.get(dest_cf)
        if prev_k is not None and prev_k != clean_k:
            raise PermanentJobError(
                f"Destination collision in staged_files between '{prev_k}' and '{clean_k}'."
            )
        staged_key_dests[dest_cf] = clean_k

    # 1. Per-scene asset metadata (timeline[i].assets)
    per_scene_assets: list[dict[str, Any]] = []
    for idx, (scene, tl_item, res) in enumerate(
        zip(
            episode_input.storyboard,
            normalized_timeline,
            staged_assets.scene_resolutions,
        )
    ):
        if not isinstance(res, ResolvedSceneAssets):
            raise PermanentJobError(
                f"Invalid scene resolution at index {idx}: expected ResolvedSceneAssets."
            )
        if res.channel_slug != episode_input.channel_slug:
            raise PermanentJobError(
                f"Channel mismatch in scene resolution {idx}: "
                f"expected '{episode_input.channel_slug}', got '{res.channel_slug}'."
            )
        if res.scene_index != idx or res.scene_index != scene.index or res.scene_index != tl_item.scene_index:
            raise PermanentJobError(
                f"Scene index mismatch at position {idx}: "
                f"storyboard={scene.index}, timeline={tl_item.scene_index}, resolution={res.scene_index}."
            )

        if (res.accessory_id is None) != (res.accessory_asset is None):
            raise PermanentJobError(
                f"Inconsistent accessory resolution at scene {idx}: accessory_id and accessory_asset must both be set or both be None."
            )

        serialized_visible_actors: list[dict[str, Any]] | None = None
        if res.visible_actor_assets is not None:
            serialized_visible_actors = []
            for actor_idx, actor_res in enumerate(res.visible_actor_assets):
                if not isinstance(actor_res, ResolvedActorAsset):
                    raise PermanentJobError(
                        f"Invalid visible actor resolution at scene {idx}[{actor_idx}]."
                    )
                if (actor_res.accessory_id is None) != (actor_res.accessory_asset is None):
                    raise PermanentJobError(
                        f"Inconsistent accessory resolution at scene {idx} actor '{actor_res.actor_id}'."
                    )
                actor_char_ref = _serialize_spec(
                    actor_res.character_asset,
                    label=f"scene[{idx}].visibleActorAssets[{actor_idx}].characterAsset",
                    include_kind=False,
                )
                actor_acc_ref = (
                    _serialize_spec(
                        actor_res.accessory_asset,
                        label=f"scene[{idx}].visibleActorAssets[{actor_idx}].accessoryAsset",
                        include_kind=False,
                    )
                    if actor_res.accessory_asset is not None
                    else None
                )
                serialized_visible_actors.append(
                    {
                        "actorId": _require_non_empty_str(
                            actor_res.actor_id,
                            f"scene[{idx}].visibleActorAssets[{actor_idx}].actorId",
                            max_len=128,
                        ),
                        "characterId": _require_non_empty_str(
                            actor_res.character_id,
                            f"scene[{idx}].visibleActorAssets[{actor_idx}].characterId",
                            max_len=128,
                        ),
                        "characterName": _require_non_empty_str(
                            actor_res.character_name,
                            f"scene[{idx}].visibleActorAssets[{actor_idx}].characterName",
                            max_len=128,
                        ),
                        "variantId": _require_non_empty_str(
                            actor_res.variant_id,
                            f"scene[{idx}].visibleActorAssets[{actor_idx}].variantId",
                            max_len=128,
                        ),
                        "characterAsset": actor_char_ref,
                        "accessoryId": (
                            _require_non_empty_str(
                                actor_res.accessory_id,
                                f"scene[{idx}].visibleActorAssets[{actor_idx}].accessoryId",
                                max_len=128,
                            )
                            if actor_res.accessory_id is not None
                            else None
                        ),
                        "accessoryAsset": actor_acc_ref,
                        "usedVariantFallback": actor_res.used_variant_fallback,
                        "fallbackReasons": [
                            _require_non_empty_str(
                                reason,
                                f"scene[{idx}].visibleActorAssets[{actor_idx}].fallbackReasons",
                                max_len=300,
                            )
                            for reason in actor_res.fallback_reasons
                        ],
                    }
                )

        is_empty_visible_cast = (
            res.visible_actor_assets is not None and len(res.visible_actor_assets) == 0
        )
        char_asset_ref = (
            None
            if is_empty_visible_cast and res.character_asset is None
            else _serialize_spec(
                res.character_asset,
                label=f"scene[{idx}].characterAsset",
                include_kind=False,
            )
        )
        acc_asset_ref = (
            _serialize_spec(
                res.accessory_asset,
                label=f"scene[{idx}].accessoryAsset",
                include_kind=False,
            )
            if res.accessory_asset is not None
            else None
        )

        if not isinstance(res.used_character_fallback, bool) or not isinstance(
            res.used_variant_fallback, bool
        ):
            raise PermanentJobError(
                f"Invalid fallback flags at scene {idx}: expected booleans."
            )

        fallback_reasons = [
            _require_non_empty_str(reason, f"scene[{idx}].fallbackReasons", max_len=300)
            for reason in res.fallback_reasons
        ]

        scene_asset_payload: dict[str, Any] = {
            "characterId": (
                None
                if is_empty_visible_cast and res.character_id is None
                else _require_non_empty_str(
                    res.character_id, f"scene[{idx}].characterId", max_len=128
                )
            ),
            "characterName": (
                None
                if is_empty_visible_cast and res.character_name is None
                else _require_non_empty_str(
                    res.character_name, f"scene[{idx}].characterName", max_len=128
                )
            ),
            "variantId": (
                None
                if is_empty_visible_cast and res.variant_id is None
                else _require_non_empty_str(
                    res.variant_id, f"scene[{idx}].variantId", max_len=128
                )
            ),
            "characterAsset": char_asset_ref,
            "accessoryId": (
                _require_non_empty_str(
                    res.accessory_id, f"scene[{idx}].accessoryId", max_len=128
                )
                if res.accessory_id is not None
                else None
            ),
            "accessoryAsset": acc_asset_ref,
            "usedCharacterFallback": res.used_character_fallback,
            "usedVariantFallback": res.used_variant_fallback,
            "fallbackReasons": fallback_reasons,
        }
        if serialized_visible_actors is not None:
            scene_asset_payload["visibleActorAssets"] = serialized_visible_actors
        per_scene_assets.append(scene_asset_payload)

    # 2. Channel-level elements (top-level assets.elements)
    elements_map: dict[str, dict[str, Any]] = {}
    seen_element_ids: set[str] = set()
    for el in sorted(staged_assets.element_assets, key=lambda item: item.asset_id):
        el_ref = _serialize_spec(
            el,
            label=f"elements.{getattr(el, 'asset_id', 'unknown')}",
            include_kind=True,
        )
        el_id = el_ref["assetId"]
        el_key = el_id.casefold()
        if el_key in seen_element_ids:
            raise PermanentJobError(
                f"Duplicate channel element ID in staged_assets: '{el_id}'."
            )
        seen_element_ids.add(el_key)
        elements_map[el_id] = el_ref

    top_level_assets = {
        "stagingSubdir": staging_subdir_posix,
        "elements": elements_map,
    }
    return per_scene_assets, top_level_assets, resolved_work_dir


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
    staged_assets: StagedAssetsResult | None = None,
    speaker_timeline: Sequence[SpeakerTimelineSegment | Mapping[str, Any]] | None = None,
) -> dict[str, Any]:
    """Builds a secret-free, deterministic `render_props.json` dictionary for Remotion.

    When `staged_assets` is None, preserves the exact legacy schemaVersion 1 output.
    When `staged_assets` is provided, validates all staged files and attaches:
    - per-scene `timeline[i].assets`
    - top-level `assets` (`stagingSubdir` + `elements`)
    using safe relative POSIX paths for Remotion `staticFile()`.
    """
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

    timeline_dicts = [item.to_dict() for item in normalized_timeline]
    audio_local_str = str(final_audio_local_path)
    timestamps_local_str = str(timestamps_local_path)
    top_level_assets: dict[str, Any] | None = None

    if staged_assets is not None:
        per_scene_assets, top_level_assets, resolved_work_dir = (
            _validate_and_serialize_staged_assets(
                episode_input=episode_input,
                normalized_timeline=normalized_timeline,
                staged_assets=staged_assets,
            )
        )
        audio_local_str = _resolve_work_dir_relative_posix(
            final_audio_local_path,
            resolved_work_dir=resolved_work_dir,
            field_name="audio.localPath",
        )
        timestamps_local_str = _resolve_work_dir_relative_posix(
            timestamps_local_path,
            resolved_work_dir=resolved_work_dir,
            field_name="audio.timestampsPath",
        )
        for tl_dict, scene_assets in zip(timeline_dicts, per_scene_assets):
            tl_dict["assets"] = scene_assets

    props: dict[str, Any] = {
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
            "localPath": audio_local_str,
            "timestampsPath": timestamps_local_str,
            "durationSec": round(clean_duration, 3),
            "voiceId": timestamps.voice_id,
            "wordCount": timestamps.word_count,
        },
        "storyboard": [scene.to_dict() for scene in episode_input.storyboard],
        "timeline": timeline_dicts,
        "words": [word.to_dict() for word in timestamps.words],
    }

    if top_level_assets is not None:
        props["assets"] = top_level_assets

    validated_speaker_timeline = validate_speaker_timeline(
        speaker_timeline,
        audio_duration_sec=clean_duration,
        channel_slug=episode_input.channel_slug,
    )
    if validated_speaker_timeline is not None:
        props["speakerTimeline"] = [seg.to_dict() for seg in validated_speaker_timeline]

    return props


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
