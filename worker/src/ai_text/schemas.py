"""Strict output validators and subset JSON Schemas for CurioHouse text agents.

Single Source of Truth (read-only reference):
- `web/src/lib/ai/contracts/types.ts`
- `web/src/lib/ai/contracts/validators.ts`
- `worker/src/ekko/contracts.py` & `docs/BLUEPRINT.md` (Rohan `cameraPlan`)

Guarantees:
- Exact 1:1 parity with Web Studio `validators.ts` for Nolan, Tifa, Rohan, and Evelyn.
- Raises `ValidationFailedError` (subclass of `PermanentJobError`, 0 retries) on
  malformed JSON, missing required fields, wrong types, invalid enums, or violated
  domain constraints.
- Never mutates input objects; constructs fresh normalized dicts containing ONLY
  official contract fields (stripping unknown fields identically to `validators.ts`).
- All JSON Schemas returned by `get_agent_json_schema()` use ONLY keywords in
  `SUPPORTED_JSON_SCHEMA_KEYWORDS` of `worker/src/antigravity/stream_parser.py`
  (zero `$ref`, `oneOf`, `pattern`, or `format`).
"""

from __future__ import annotations

import copy
import json
import math
import re
from typing import Any, Mapping, Sequence

from worker.src.errors import ValidationFailedError

ALLOWED_AI_TEXT_AGENTS: frozenset[str] = frozenset({"nolan", "tifa", "rohan", "evelyn"})

_TIME_RANGE_REGEX = re.compile(r"^(\d{2}):([0-5]\d)-(\d{2}):([0-5]\d)$")
_WHITESPACE_REGEX = re.compile(r"\s")
_MULTI_WHITESPACE_REGEX = re.compile(r"\s+")

_TIME_RANGE_TOLERANCE_SEC = 0.5
DEFAULT_TIFA_MIN_DURATION_SEC = 45
DEFAULT_TIFA_MAX_DURATION_SEC = 60
ABSOLUTE_MIN_DURATION_SEC = 15
ABSOLUTE_MAX_DURATION_SEC = 180

ALLOWED_ROHAN_CAMERA_PRESETS: frozenset[str] = frozenset(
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
ALLOWED_ROHAN_CAMERA_SHOT_TYPES: frozenset[str] = frozenset(
    {"wide", "medium", "close_up", "reaction"}
)
ALLOWED_ROHAN_CAMERA_TARGETS: frozenset[str] = frozenset(
    {
        "character_center",
        "character_face",
        "environment_wide",
        "left_third",
        "right_third",
    }
)
ALLOWED_ROHAN_CAMERA_EASINGS: frozenset[str] = frozenset(
    {"linear", "ease_out_cubic", "ease_in_out_sine", "snap_out"}
)
ALLOWED_ROHAN_CHARACTER_FRAMINGS: frozenset[str] = frozenset(
    {"center", "left", "right"}
)
ALLOWED_ROHAN_CAMERA_TRANSITIONS: frozenset[str] = frozenset(
    {"hard_cut", "punch_cut"}
)
MAX_ROHAN_CAMERA_MOVEMENT_DURATION_SEC = 10.0
MAX_ROHAN_CAMERA_SUB_BEATS = 2


# ---------------------------------------------------------------------------
# Internal helpers matching `web/src/lib/ai/contracts/validators.ts`
# ---------------------------------------------------------------------------


def _is_record(value: Any) -> bool:
    return isinstance(value, Mapping)


def _is_finite_number(value: Any) -> bool:
    return (
        not isinstance(value, bool)
        and isinstance(value, (int, float))
        and math.isfinite(float(value))
    )


def _js_round(value: float) -> int:
    return int(math.floor(float(value) + 0.5))


def _round4(value: float) -> float:
    rounded = math.floor(float(value) * 10_000.0 + 0.5) / 10_000.0
    return 0.0 if rounded == 0.0 else rounded


def _read_non_empty_string(value: Any, max_length: int = 4000) -> str | None:
    if not isinstance(value, str):
        return None
    trimmed = value.strip()
    if not trimmed or len(trimmed) > max_length:
        return None
    return trimmed


def _read_nullable_string(value: Any, max_length: int = 1000) -> tuple[bool, str | None]:
    if value is None:
        return True, None
    if not isinstance(value, str):
        return False, None
    trimmed = value.strip()
    if len(trimmed) > max_length:
        return False, None
    return True, (trimmed if trimmed else None)


def _read_score_0_to_100(value: Any) -> int | None:
    if not _is_finite_number(value):
        return None
    rounded = _js_round(float(value))
    if rounded < 0 or rounded > 100:
        return None
    return rounded


def _normalize_idea_title(title: str) -> str:
    return _MULTI_WHITESPACE_REGEX.sub(" ", title.strip().lower())


def _normalize_character_name(name: str) -> str:
    return _MULTI_WHITESPACE_REGEX.sub(" ", name.strip().lower())


def _parse_time_range_duration_sec(time_range: str) -> int | None:
    match = _TIME_RANGE_REGEX.match(time_range)
    if not match:
        return None
    start_sec = int(match.group(1)) * 60 + int(match.group(2))
    end_sec = int(match.group(3)) * 60 + int(match.group(4))
    if end_sec <= start_sec:
        return None
    return end_sec - start_sec


def _validate_target_duration_bounds(bounds: Mapping[str, Any]) -> tuple[int, int]:
    raw_min = bounds.get("min")
    raw_max = bounds.get("max")
    if not _is_finite_number(raw_min) or not _is_finite_number(raw_max):
        raise ValidationFailedError("targetDurationSec harus berupa angka valid.")
    rounded_min = _js_round(float(raw_min))
    rounded_max = _js_round(float(raw_max))
    if (
        rounded_min < ABSOLUTE_MIN_DURATION_SEC
        or rounded_max > ABSOLUTE_MAX_DURATION_SEC
        or rounded_min > rounded_max
    ):
        raise ValidationFailedError(
            f"targetDurationSec harus berada dalam rentang "
            f"{ABSOLUTE_MIN_DURATION_SEC}–{ABSOLUTE_MAX_DURATION_SEC} detik dengan min <= max."
        )
    return rounded_min, rounded_max


def _read_hashtags_array(value: Any) -> list[str] | None:
    if not isinstance(value, list) or len(value) == 0 or len(value) > 15:
        return None
    tags: list[str] = []
    for item in value:
        raw = _read_non_empty_string(item, 60)
        if not raw:
            return None
        normalized = raw if raw.startswith("#") else f"#{raw}"
        if _WHITESPACE_REGEX.search(normalized):
            return None
        tags.append(normalized)
    return tags


def _parse_raw_output(raw: Any) -> Any:
    if isinstance(raw, str):
        try:
            return json.loads(raw)
        except (ValueError, TypeError) as exc:
            raise ValidationFailedError(f"Output agent bukan JSON valid: {exc}") from exc
    return raw


# ---------------------------------------------------------------------------
# 1. Nolan Validator (`validateNolanOutput`)
# ---------------------------------------------------------------------------


def validate_nolan_output(
    raw: Any,
    *,
    existing_idea_titles: Sequence[str] = (),
    has_provided_source: bool | None = None,
) -> dict[str, Any]:
    """Validates Nolan output (3–5 ideas + anti-duplicate check + sourceReference guard)."""
    parsed = _parse_raw_output(raw)
    if not _is_record(parsed) or not isinstance(parsed.get("ideas"), list):
        raise ValidationFailedError("Output Nolan harus berisi array `ideas`.")

    raw_ideas = parsed["ideas"]
    if len(raw_ideas) < 3 or len(raw_ideas) > 5:
        raise ValidationFailedError("Output Nolan harus memuat antara 3 hingga 5 ide.")

    existing_normalized: dict[str, str] = {}
    for title in existing_idea_titles:
        if isinstance(title, str) and title.strip():
            clean = title.strip()
            existing_normalized[_normalize_idea_title(clean)] = clean

    seen_batch_titles: set[str] = set()
    ideas: list[dict[str, Any]] = []

    for raw_item in raw_ideas:
        if not _is_record(raw_item):
            raise ValidationFailedError("Setiap ide Nolan harus berupa objek.")

        title = _read_non_empty_string(raw_item.get("title"), 200)
        summary = _read_non_empty_string(raw_item.get("summary"), 1000)
        relevance_reason = _read_non_empty_string(raw_item.get("relevanceReason"), 600)
        source_ok, source_val = _read_nullable_string(raw_item.get("sourceReference"), 500)

        if not title or not summary or not relevance_reason or not source_ok:
            raise ValidationFailedError(
                "Field ide Nolan (title, summary, relevanceReason, sourceReference) tidak valid."
            )

        if has_provided_source is False and source_val is not None:
            raise ValidationFailedError(
                "Field `sourceReference` harus null karena tidak ada sumber referensi yang diberikan."
            )

        normalized = _normalize_idea_title(title)
        if normalized in seen_batch_titles:
            raise ValidationFailedError(
                "Ditemukan judul ide duplikat di dalam batch output Nolan."
            )
        seen_batch_titles.add(normalized)

        dc = raw_item.get("duplicateCheck")
        if not _is_record(dc):
            raise ValidationFailedError(
                "Setiap ide Nolan wajib menyertakan objek `duplicateCheck`."
            )

        raw_is_dup = dc.get("isPotentialDuplicate")
        if not isinstance(raw_is_dup, bool):
            raise ValidationFailedError(
                "`duplicateCheck.isPotentialDuplicate` harus boolean."
            )

        matched_ok, matched_from_model = _read_nullable_string(
            dc.get("matchedExistingTitle"), 200
        )
        reason_ok, dup_reason_from_model = _read_nullable_string(
            dc.get("duplicateReason"), 400
        )
        if not matched_ok or not reason_ok:
            raise ValidationFailedError("Field `duplicateCheck` tidak valid.")

        exact_db_match = existing_normalized.get(normalized)
        is_potential_duplicate = raw_is_dup or (exact_db_match is not None)
        matched_existing_title = (
            exact_db_match if exact_db_match is not None else matched_from_model
        )
        duplicate_reason = (
            (
                dup_reason_from_model
                if dup_reason_from_model is not None
                else "Judul sama persis dengan riwayat ide pada ideas_ledger."
            )
            if exact_db_match is not None
            else dup_reason_from_model
        )

        ideas.append(
            {
                "title": title,
                "summary": summary,
                "sourceReference": source_val,
                "relevanceReason": relevance_reason,
                "duplicateCheck": {
                    "normalizedTitle": normalized,
                    "isPotentialDuplicate": is_potential_duplicate,
                    "matchedExistingTitle": matched_existing_title,
                    "duplicateReason": duplicate_reason,
                },
            }
        )

    return {"ideas": ideas}


# ---------------------------------------------------------------------------
# 2. Tifa Validator (`validateTifaOutput`)
# ---------------------------------------------------------------------------


def validate_tifa_output(
    raw: Any,
    *,
    target_duration_sec: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Validates Tifa output (3 hooks A/B/C, single winner, scores 0–100, duration, script)."""
    if target_duration_sec is not None:
        min_dur, max_dur = _validate_target_duration_bounds(target_duration_sec)
    else:
        min_dur, max_dur = DEFAULT_TIFA_MIN_DURATION_SEC, DEFAULT_TIFA_MAX_DURATION_SEC

    parsed = _parse_raw_output(raw)
    if not _is_record(parsed) or not isinstance(parsed.get("hooks"), list):
        raise ValidationFailedError("Output Tifa harus berisi array `hooks`.")

    raw_hooks = parsed["hooks"]
    if len(raw_hooks) != 3:
        raise ValidationFailedError("Tifa wajib menghasilkan tepat 3 hook (A, B, C).")

    hooks_by_label: dict[str, dict[str, Any]] = {}
    for raw_hook in raw_hooks:
        if not _is_record(raw_hook):
            raise ValidationFailedError("Setiap item hook Tifa harus berupa objek.")

        label = raw_hook.get("label")
        if label not in ("A", "B", "C"):
            raise ValidationFailedError("Label hook Tifa harus 'A', 'B', atau 'C'.")
        if label in hooks_by_label:
            raise ValidationFailedError("Label hook A/B/C tidak boleh duplikat.")

        text = _read_non_empty_string(raw_hook.get("text"), 500)
        score = _read_score_0_to_100(raw_hook.get("score"))
        rationale = _read_non_empty_string(raw_hook.get("rationale"), 500)
        is_winner = raw_hook.get("isWinner")
        if not text or score is None or not rationale or not isinstance(is_winner, bool):
            raise ValidationFailedError("Field hook Tifa tidak lengkap atau tidak valid.")

        hooks_by_label[label] = {
            "label": label,
            "text": text,
            "score": score,
            "rationale": rationale,
            "isWinner": is_winner,
        }

    if not ("A" in hooks_by_label and "B" in hooks_by_label and "C" in hooks_by_label):
        raise ValidationFailedError("Tifa harus menyertakan ketiga label A, B, dan C.")

    ordered_hooks = [hooks_by_label["A"], hooks_by_label["B"], hooks_by_label["C"]]
    winners = [h for h in ordered_hooks if h["isWinner"]]
    if len(winners) != 1:
        raise ValidationFailedError("Harus ada tepat 1 hook pemenang (`isWinner: true`).")

    selected_hook_label = parsed.get("selectedHookLabel")
    if selected_hook_label not in ("A", "B", "C"):
        raise ValidationFailedError("`selectedHookLabel` harus 'A', 'B', atau 'C'.")
    if winners[0]["label"] != selected_hook_label:
        raise ValidationFailedError(
            "`selectedHookLabel` harus cocok dengan hook yang memiliki `isWinner: true`."
        )

    hype_score = _read_score_0_to_100(parsed.get("hypeScore"))
    if hype_score is None:
        raise ValidationFailedError("`hypeScore` harus angka 0–100.")

    raw_est = parsed.get("estimatedDurationSec")
    est_duration = _js_round(float(raw_est)) if _is_finite_number(raw_est) else None
    if est_duration is None or est_duration < min_dur or est_duration > max_dur:
        raise ValidationFailedError(
            f"`estimatedDurationSec` harus berada pada rentang {min_dur}–{max_dur} detik."
        )

    full_script = _read_non_empty_string(parsed.get("fullScript"), 12000)
    if not full_script:
        raise ValidationFailedError("`fullScript` wajib diisi.")

    return {
        "hooks": ordered_hooks,
        "selectedHookLabel": selected_hook_label,
        "hookScore": winners[0]["score"],
        "hypeScore": hype_score,
        "estimatedDurationSec": est_duration,
        "fullScript": full_script,
    }


# ---------------------------------------------------------------------------
# 3. Rohan Validator (`validateRohanOutput` & `sanitizeRohanCameraPlan`)
# ---------------------------------------------------------------------------


def sanitize_rohan_camera_plan(raw: Any) -> dict[str, Any] | None:
    """Soft-sanitizes optional Distriklol `cameraPlan` identically to `validators.ts`."""
    if not _is_record(raw):
        return None

    sanitized: dict[str, Any] = {}

    preset = raw.get("preset")
    if isinstance(preset, str) and preset in ALLOWED_ROHAN_CAMERA_PRESETS:
        sanitized["preset"] = preset

    shot_type = raw.get("shotType")
    if isinstance(shot_type, str) and shot_type in ALLOWED_ROHAN_CAMERA_SHOT_TYPES:
        sanitized["shotType"] = shot_type

    target = raw.get("target")
    if isinstance(target, str) and target in ALLOWED_ROHAN_CAMERA_TARGETS:
        sanitized["target"] = target

    easing = raw.get("easing")
    if isinstance(easing, str) and easing in ALLOWED_ROHAN_CAMERA_EASINGS:
        sanitized["easing"] = easing

    framing = raw.get("characterFraming")
    if isinstance(framing, str) and framing in ALLOWED_ROHAN_CHARACTER_FRAMINGS:
        sanitized["characterFraming"] = framing

    transition = raw.get("transition")
    if isinstance(transition, str) and transition in ALLOWED_ROHAN_CAMERA_TRANSITIONS:
        sanitized["transition"] = transition

    raw_move_dur = raw.get("movementDurationSec")
    if _is_finite_number(raw_move_dur):
        move_dur = float(raw_move_dur)
        if 0.0 < move_dur <= MAX_ROHAN_CAMERA_MOVEMENT_DURATION_SEC:
            sanitized["movementDurationSec"] = _round4(move_dur)

    raw_hold = raw.get("holdRatio")
    if _is_finite_number(raw_hold):
        sanitized["holdRatio"] = _round4(min(1.0, max(0.0, float(raw_hold))))

    raw_sub_beats = raw.get("subBeats")
    if isinstance(raw_sub_beats, list):
        valid_beats: list[dict[str, Any]] = []
        for item in raw_sub_beats:
            if len(valid_beats) >= MAX_ROHAN_CAMERA_SUB_BEATS:
                break
            if not _is_record(item):
                continue
            b_preset = item.get("preset")
            if not isinstance(b_preset, str) or b_preset not in ALLOWED_ROHAN_CAMERA_PRESETS:
                continue
            raw_at = item.get("atProgress")
            if not _is_finite_number(raw_at):
                continue
            beat: dict[str, Any] = {
                "atProgress": _round4(min(1.0, max(0.0, float(raw_at)))),
                "preset": b_preset,
            }
            raw_b_dur = item.get("durationSec")
            if _is_finite_number(raw_b_dur):
                b_dur = float(raw_b_dur)
                if 0.0 < b_dur <= MAX_ROHAN_CAMERA_MOVEMENT_DURATION_SEC:
                    beat["durationSec"] = _round4(b_dur)
            valid_beats.append(beat)
        if valid_beats:
            sanitized["subBeats"] = valid_beats

    return sanitized if sanitized else None


def validate_rohan_output(
    raw: Any,
    *,
    allowed_characters: Sequence[str] | None = None,
    channel_slug: str | None = None,
) -> dict[str, Any]:
    """Validates Rohan storyboard output (3–60 scenes, 1–3s, MM:SS-MM:SS, cameraPlan)."""
    parsed = _parse_raw_output(raw)
    if not _is_record(parsed) or not isinstance(parsed.get("scenes"), list):
        raise ValidationFailedError("Output Rohan harus berisi array `scenes`.")

    raw_scenes = parsed["scenes"]
    if len(raw_scenes) < 3 or len(raw_scenes) > 60:
        raise ValidationFailedError("Storyboard Rohan harus memiliki antara 3 hingga 60 scene.")

    allowed_char_set: set[str] | None = None
    if allowed_characters is not None:
        allowed_char_set = {
            _normalize_character_name(name)
            for name in allowed_characters
            if isinstance(name, str) and _normalize_character_name(name)
        }
        if not allowed_char_set:
            raise ValidationFailedError(
                "Daftar `allowedCharacters` kosong sehingga tidak ada karakter yang dapat divalidasi."
            )

    norm_channel = channel_slug.strip().lower() if isinstance(channel_slug, str) else None
    allow_camera_plan = norm_channel is None or norm_channel == "distriklol"

    scenes: list[dict[str, Any]] = []
    for raw_scene in raw_scenes:
        if not _is_record(raw_scene):
            raise ValidationFailedError("Setiap scene Rohan harus berupa objek.")

        time_range = _read_non_empty_string(raw_scene.get("timeRange"), 32)
        raw_dur = raw_scene.get("durationSec")
        duration_sec = (
            float(f"{float(raw_dur):.1f}") if _is_finite_number(raw_dur) else None
        )
        location = _read_non_empty_string(raw_scene.get("location"), 200)
        character = _read_non_empty_string(raw_scene.get("character"), 120)
        expression_or_pose = _read_non_empty_string(raw_scene.get("expressionOrPose"), 200)
        camera = _read_non_empty_string(raw_scene.get("camera"), 120)
        highlight_text = _read_non_empty_string(raw_scene.get("highlightText"), 120)

        if (
            not time_range
            or duration_sec is None
            or duration_sec < 1.0
            or duration_sec > 3.0
            or not location
            or not character
            or not expression_or_pose
            or not camera
            or not highlight_text
        ):
            raise ValidationFailedError(
                "Field scene Rohan tidak valid (durasi wajib 1–3 detik dan seluruh atribut visual terisi)."
            )

        range_dur_sec = _parse_time_range_duration_sec(time_range)
        if range_dur_sec is None:
            raise ValidationFailedError(
                "Format `timeRange` Rohan wajib `MM:SS-MM:SS` dengan waktu akhir lebih besar dari waktu awal."
            )

        if abs(range_dur_sec - duration_sec) > _TIME_RANGE_TOLERANCE_SEC:
            raise ValidationFailedError(
                "Selisih `timeRange` Rohan tidak konsisten dengan `durationSec`."
            )

        if (
            allowed_char_set is not None
            and _normalize_character_name(character) not in allowed_char_set
        ):
            raise ValidationFailedError(
                f"Karakter '{character}' tidak terdaftar pada daftar aset yang tersedia."
            )

        scene_obj: dict[str, Any] = {
            "timeRange": time_range,
            "durationSec": duration_sec,
            "location": location,
            "character": character,
            "expressionOrPose": expression_or_pose,
            "camera": camera,
            "highlightText": highlight_text,
        }
        if allow_camera_plan:
            camera_plan = sanitize_rohan_camera_plan(raw_scene.get("cameraPlan"))
            if camera_plan is not None:
                scene_obj["cameraPlan"] = camera_plan

        scenes.append(scene_obj)

    return {"scenes": scenes}


# ---------------------------------------------------------------------------
# 4. Evelyn Validator (`validateEvelynOutput`)
# ---------------------------------------------------------------------------


def validate_evelyn_output(raw: Any) -> dict[str, Any]:
    """Validates Evelyn 4-platform metadata & caption output."""
    parsed = _parse_raw_output(raw)
    if not _is_record(parsed):
        raise ValidationFailedError("Output Evelyn harus berupa objek.")

    yt = parsed.get("youtubeShorts")
    tt = parsed.get("tiktok")
    ig = parsed.get("instagramReels")
    fb = parsed.get("facebookReels")

    if not (_is_record(yt) and _is_record(tt) and _is_record(ig) and _is_record(fb)):
        raise ValidationFailedError(
            "Output Evelyn wajib memuat objek `youtubeShorts`, `tiktok`, `instagramReels`, dan `facebookReels`."
        )

    yt_title = _read_non_empty_string(yt.get("seoTitle"), 100)
    yt_caption = _read_non_empty_string(yt.get("caption"), 2000)
    yt_tags = _read_hashtags_array(yt.get("hashtags"))

    tt_caption = _read_non_empty_string(tt.get("caption"), 2000)
    tt_tags = _read_hashtags_array(tt.get("hashtags"))

    ig_caption = _read_non_empty_string(ig.get("caption"), 2200)
    ig_tags = _read_hashtags_array(ig.get("hashtags"))

    fb_caption = _read_non_empty_string(fb.get("caption"), 2000)
    fb_tags = _read_hashtags_array(fb.get("hashtags"))

    if not (
        yt_title
        and yt_caption
        and yt_tags
        and tt_caption
        and tt_tags
        and ig_caption
        and ig_tags
        and fb_caption
        and fb_tags
    ):
        raise ValidationFailedError(
            "Seluruh 4 platform Evelyn wajib memiliki caption, hashtags valid, dan `seoTitle` untuk YouTube Shorts."
        )

    return {
        "youtubeShorts": {
            "seoTitle": yt_title,
            "caption": yt_caption,
            "hashtags": yt_tags,
        },
        "tiktok": {
            "caption": tt_caption,
            "hashtags": tt_tags,
        },
        "instagramReels": {
            "caption": ig_caption,
            "hashtags": ig_tags,
        },
        "facebookReels": {
            "caption": fb_caption,
            "hashtags": fb_tags,
        },
    }


# ---------------------------------------------------------------------------
# Unified Dispatcher
# ---------------------------------------------------------------------------


def validate_agent_output(
    agent_id: str,
    raw: Any,
    *,
    validation_options: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Dispatches raw output to the strict validator for Nolan, Tifa, Rohan, or Evelyn."""
    clean_agent = (agent_id or "").strip().lower()
    opts = validation_options if isinstance(validation_options, Mapping) else {}

    if clean_agent == "nolan":
        existing = opts.get("existingIdeaTitles")
        if existing is None:
            existing = opts.get("existing_idea_titles", ())
        has_source = opts.get("hasProvidedSource")
        if has_source is None:
            has_source = opts.get("has_provided_source")
        return validate_nolan_output(
            raw,
            existing_idea_titles=tuple(existing) if isinstance(existing, (list, tuple)) else (),
            has_provided_source=has_source if isinstance(has_source, bool) else None,
        )

    if clean_agent == "tifa":
        target_dur = opts.get("targetDurationSec") or opts.get("target_duration_sec")
        return validate_tifa_output(
            raw,
            target_duration_sec=target_dur if isinstance(target_dur, Mapping) else None,
        )

    if clean_agent == "rohan":
        allowed_chars = opts.get("allowedCharacters")
        if allowed_chars is None:
            allowed_chars = opts.get("allowed_characters")
        channel_slug = opts.get("channelSlug") or opts.get("channel_slug")
        return validate_rohan_output(
            raw,
            allowed_characters=list(allowed_chars) if isinstance(allowed_chars, (list, tuple)) else None,
            channel_slug=str(channel_slug) if isinstance(channel_slug, str) else None,
        )

    if clean_agent == "evelyn":
        return validate_evelyn_output(raw)

    raise ValidationFailedError(f"Agent ai_text tidak dikenal: '{agent_id}'.")


# ---------------------------------------------------------------------------
# Subset JSON Schemas for `AntigravityStreamParser` (SUPPORTED_JSON_SCHEMA_KEYWORDS ONLY)
# ---------------------------------------------------------------------------

_NOLAN_JSON_SCHEMA: dict[str, Any] = {
    "type": "object",
    "required": ["ideas"],
    "properties": {
        "ideas": {
            "type": "array",
            "minItems": 3,
            "maxItems": 5,
            "items": {
                "type": "object",
                "required": [
                    "title",
                    "summary",
                    "sourceReference",
                    "relevanceReason",
                    "duplicateCheck",
                ],
                "properties": {
                    "title": {"type": "string", "minLength": 1, "maxLength": 200},
                    "summary": {"type": "string", "minLength": 1, "maxLength": 1000},
                    "sourceReference": {"type": ["string", "null"], "maxLength": 500},
                    "relevanceReason": {"type": "string", "minLength": 1, "maxLength": 600},
                    "duplicateCheck": {
                        "type": "object",
                        "required": [
                            "isPotentialDuplicate",
                            "matchedExistingTitle",
                            "duplicateReason",
                        ],
                        "properties": {
                            "normalizedTitle": {"type": "string"},
                            "isPotentialDuplicate": {"type": "boolean"},
                            "matchedExistingTitle": {"type": ["string", "null"], "maxLength": 200},
                            "duplicateReason": {"type": ["string", "null"], "maxLength": 400},
                        },
                    },
                },
            },
        }
    },
}

_TIFA_JSON_SCHEMA: dict[str, Any] = {
    "type": "object",
    "required": [
        "hooks",
        "selectedHookLabel",
        "hypeScore",
        "estimatedDurationSec",
        "fullScript",
    ],
    "properties": {
        "hooks": {
            "type": "array",
            "minItems": 3,
            "maxItems": 3,
            "items": {
                "type": "object",
                "required": ["label", "text", "score", "rationale", "isWinner"],
                "properties": {
                    "label": {"type": "string", "enum": ["A", "B", "C"]},
                    "text": {"type": "string", "minLength": 1, "maxLength": 500},
                    "score": {"type": "number", "minimum": 0, "maximum": 100},
                    "rationale": {"type": "string", "minLength": 1, "maxLength": 500},
                    "isWinner": {"type": "boolean"},
                },
            },
        },
        "selectedHookLabel": {"type": "string", "enum": ["A", "B", "C"]},
        "hypeScore": {"type": "number", "minimum": 0, "maximum": 100},
        "estimatedDurationSec": {
            "type": "number",
            "minimum": ABSOLUTE_MIN_DURATION_SEC,
            "maximum": ABSOLUTE_MAX_DURATION_SEC,
        },
        "fullScript": {"type": "string", "minLength": 1, "maxLength": 12000},
    },
}

_ROHAN_JSON_SCHEMA: dict[str, Any] = {
    "type": "object",
    "required": ["scenes"],
    "properties": {
        "scenes": {
            "type": "array",
            "minItems": 3,
            "maxItems": 60,
            "items": {
                "type": "object",
                "required": [
                    "timeRange",
                    "durationSec",
                    "location",
                    "character",
                    "expressionOrPose",
                    "camera",
                    "highlightText",
                ],
                "properties": {
                    "timeRange": {"type": "string", "minLength": 1, "maxLength": 32},
                    "durationSec": {"type": "number", "minimum": 1, "maximum": 3},
                    "location": {"type": "string", "minLength": 1, "maxLength": 200},
                    "character": {"type": "string", "minLength": 1, "maxLength": 120},
                    "expressionOrPose": {"type": "string", "minLength": 1, "maxLength": 200},
                    "camera": {"type": "string", "minLength": 1, "maxLength": 120},
                    "highlightText": {"type": "string", "minLength": 1, "maxLength": 120},
                    # Note: cameraPlan is intentionally soft-sanitized in Python domain
                    # validator (`sanitize_rohan_camera_plan`), so structural schema only
                    # accepts object/null without hard-rejecting invalid cameraPlan subfields.
                    "cameraPlan": {"type": ["object", "null"]},
                },
            },
        }
    },
}

_HASHTAGS_SCHEMA: dict[str, Any] = {
    "type": "array",
    "minItems": 1,
    "maxItems": 15,
    "items": {"type": "string", "minLength": 1, "maxLength": 60},
}

_EVELYN_JSON_SCHEMA: dict[str, Any] = {
    "type": "object",
    "required": ["youtubeShorts", "tiktok", "instagramReels", "facebookReels"],
    "properties": {
        "youtubeShorts": {
            "type": "object",
            "required": ["seoTitle", "caption", "hashtags"],
            "properties": {
                "seoTitle": {"type": "string", "minLength": 1, "maxLength": 100},
                "caption": {"type": "string", "minLength": 1, "maxLength": 2000},
                "hashtags": _HASHTAGS_SCHEMA,
            },
        },
        "tiktok": {
            "type": "object",
            "required": ["caption", "hashtags"],
            "properties": {
                "caption": {"type": "string", "minLength": 1, "maxLength": 2000},
                "hashtags": _HASHTAGS_SCHEMA,
            },
        },
        "instagramReels": {
            "type": "object",
            "required": ["caption", "hashtags"],
            "properties": {
                "caption": {"type": "string", "minLength": 1, "maxLength": 2200},
                "hashtags": _HASHTAGS_SCHEMA,
            },
        },
        "facebookReels": {
            "type": "object",
            "required": ["caption", "hashtags"],
            "properties": {
                "caption": {"type": "string", "minLength": 1, "maxLength": 2000},
                "hashtags": _HASHTAGS_SCHEMA,
            },
        },
    },
}

_AGENT_SCHEMAS: dict[str, dict[str, Any]] = {
    "nolan": _NOLAN_JSON_SCHEMA,
    "tifa": _TIFA_JSON_SCHEMA,
    "rohan": _ROHAN_JSON_SCHEMA,
    "evelyn": _EVELYN_JSON_SCHEMA,
}


def get_agent_json_schema(agent_id: str) -> dict[str, Any]:
    """Returns a fresh copy of the subset-compatible JSON Schema for `agent_id`."""
    clean = (agent_id or "").strip().lower()
    if clean not in _AGENT_SCHEMAS:
        raise ValidationFailedError(f"Tidak ada JSON Schema untuk agent '{agent_id}'.")
    return copy.deepcopy(_AGENT_SCHEMAS[clean])
