"""Supabase DB & Private Storage repository helpers for Marika Audio Engine."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import re
from typing import Any, Mapping, Sequence

from worker.src.errors import PermanentJobError, RetryableJobError
from worker.src.marika.voice_profiles import (
    DEFAULT_VOICE_ID,
    validate_marika_channel_slug,
)

ALLOWED_DIALOGUE_SPEAKERS: frozenset[str] = frozenset(
    {"kiko", "pak_kumis", "bara", "narrator"}
)

_EXPLICIT_SPEAKER_PREFIX_MAP: dict[str, str] = {
    "kiko": "kiko",
    "pak_kumis": "pak_kumis",
    "pak kumis": "pak_kumis",
    "pakkumis": "pak_kumis",
    "bara": "bara",
    "narrator": "narrator",
    "narator": "narrator",
}

_LEADING_TIMECODE_RE = re.compile(
    r"^[ \t]*\[[ \t]*\d{1,2}:\d{2}(?::\d{2})?(?:[ \t]*[-–—][ \t]*\d{1,2}:\d{2}(?::\d{2})?)?[ \t]*\][ \t]*"
)
_LEADING_EDITORIAL_CUE_RE = re.compile(
    r"^[ \t]*(?:hard[ \t-]?cut|jump[ \t-]?cut|smash[ \t-]?cut|punch[ \t-]?cut)[ \t]*[!:.–—-]*[ \t]*",
    re.IGNORECASE,
)
_LEADING_SPEAKER_PREFIX_RE = re.compile(r"^([A-Za-z][A-Za-z0-9 _-]{0,30})\s*:\s*")
_NON_ALNUM_RE = re.compile(r"[^a-z0-9\s]")
_WHITESPACE_RE = re.compile(r"\s+")


@dataclass(frozen=True)
class DialogueTurn:
    speaker: str
    text: str


@dataclass(frozen=True)
class _ScriptToken:
    word: str
    explicit_speaker: str | None


@dataclass(frozen=True)
class EpisodeAudioInput:
    episode_id: str
    channel_id: str
    channel_slug: str
    episode_number: int
    status: str
    selected_script: str
    voice_id: str
    dialogue_turns: tuple[DialogueTurn, ...] | None = None


def _tokenize_normalized_words(text: str) -> list[str]:
    cleaned = _WHITESPACE_RE.sub(" ", _NON_ALNUM_RE.sub(" ", text.lower())).strip()
    return cleaned.split(" ") if cleaned else []


def _parse_script_tokens(selected_script: str) -> list[_ScriptToken]:
    lines = selected_script.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    tokens: list[_ScriptToken] = []

    for raw_line in lines:
        line = raw_line.strip()
        if not line:
            continue

        changed = True
        while changed:
            changed = False
            without_time = _LEADING_TIMECODE_RE.sub("", line)
            if without_time != line:
                line = without_time.lstrip()
                changed = True
            without_cue = _LEADING_EDITORIAL_CUE_RE.sub("", line)
            if without_cue != line:
                line = without_cue.lstrip()
                changed = True

        if not line:
            continue

        explicit_speaker: str | None = None
        prefix_match = _LEADING_SPEAKER_PREFIX_RE.match(line)
        if prefix_match:
            normalized_prefix = _WHITESPACE_RE.sub(
                " ", prefix_match.group(1).strip().lower()
            )
            parsed_speaker = _EXPLICIT_SPEAKER_PREFIX_MAP.get(normalized_prefix)
            if parsed_speaker is not None:
                explicit_speaker = parsed_speaker
                line = line[prefix_match.end() :].lstrip()

        for word in _tokenize_normalized_words(line):
            tokens.append(_ScriptToken(word=word, explicit_speaker=explicit_speaker))

    return tokens


def are_dialogue_turns_consistent_with_script(
    turns: Sequence[DialogueTurn],
    selected_script: str,
) -> bool:
    """Strictly verifies 1-to-1 sequential alignment between dialogue turns and `selected_script`."""
    script_tokens = _parse_script_tokens(selected_script)
    if not script_tokens or not turns:
        return False

    cursor = 0
    total_turn_tokens = 0
    total_matched_tokens = 0

    for turn in turns:
        turn_tokens = _tokenize_normalized_words(turn.text)
        if not turn_tokens:
            return False
        total_turn_tokens += len(turn_tokens)

        prev_cursor = cursor
        turn_matched = 0
        first_match_idx = -1

        for token in turn_tokens:
            max_search_idx = min(len(script_tokens) - 1, cursor + 2)
            found_idx = -1
            for idx in range(cursor, max_search_idx + 1):
                if script_tokens[idx].word == token:
                    found_idx = idx
                    break

            if found_idx != -1:
                matched_script_token = script_tokens[found_idx]
                if (
                    matched_script_token.explicit_speaker is not None
                    and matched_script_token.explicit_speaker != turn.speaker
                ):
                    return False
                if first_match_idx == -1:
                    first_match_idx = found_idx
                turn_matched += 1
                cursor = found_idx + 1

        min_turn_match_ratio = 1.0 if len(turn_tokens) <= 3 else 0.9
        if (turn_matched / len(turn_tokens)) < min_turn_match_ratio:
            return False

        if first_match_idx == -1 or (first_match_idx - prev_cursor) > 1:
            return False

        total_matched_tokens += turn_matched

    trailing_unconsumed = len(script_tokens) - cursor
    if trailing_unconsumed > 1:
        return False

    ordered_match_ratio = total_matched_tokens / total_turn_tokens
    script_coverage_ratio = total_matched_tokens / len(script_tokens)
    return ordered_match_ratio >= 0.95 and script_coverage_ratio >= 0.95


def validate_episode_dialogue_turns(
    raw_turns: Any,
    *,
    selected_script: str,
    channel_slug: str,
) -> tuple[DialogueTurn, ...] | None:
    """Validates optional `episodes.dialogue_turns_json` metadata for Marika handoff.

    - `None` -> legacy episode (`None`).
    - Non-Distriklol channels (e.g. `lunavault`) -> ignored (`None`).
    - Distriklol non-`None` -> strictly validates structure, canonical speaker allowlist,
      non-empty text, and sequential consistency against `selected_script`.
      Never mutates `selected_script`, never guesses speakers, and raises `PermanentJobError`
      on invalid or inconsistent metadata.
    """
    if raw_turns is None:
        return None

    if channel_slug != "distriklol":
        return None

    if not isinstance(raw_turns, (list, tuple)) or len(raw_turns) == 0:
        raise PermanentJobError(
            "Invalid episode dialogue_turns_json: expected a non-empty array of dialogue turns."
        )

    validated: list[DialogueTurn] = []
    for idx, item in enumerate(raw_turns):
        if not isinstance(item, Mapping):
            raise PermanentJobError(
                f"Invalid episode dialogue_turns_json[{idx}]: expected an object with speaker and text."
            )

        raw_speaker = item.get("speaker")
        if not isinstance(raw_speaker, str):
            raise PermanentJobError(
                f"Invalid episode dialogue_turns_json[{idx}].speaker: must be a canonical speaker string."
            )
        speaker = raw_speaker.strip().lower()
        if speaker not in ALLOWED_DIALOGUE_SPEAKERS:
            raise PermanentJobError(
                f"Invalid episode dialogue_turns_json[{idx}].speaker: unsupported speaker {raw_speaker!r}."
            )

        raw_text = item.get("text")
        if not isinstance(raw_text, str) or not raw_text.strip():
            raise PermanentJobError(
                f"Invalid episode dialogue_turns_json[{idx}].text: must be a non-empty string."
            )

        validated.append(DialogueTurn(speaker=speaker, text=raw_text.strip()))

    if not are_dialogue_turns_consistent_with_script(validated, selected_script):
        raise PermanentJobError(
            "Invalid episode dialogue_turns_json: dialogue turns are inconsistent with selected_script."
        )

    return tuple(validated)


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
            .select("id, channel_id, episode_number, status, selected_script, dialogue_turns_json")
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
    dialogue_turns = validate_episode_dialogue_turns(
        ep.get("dialogue_turns_json"),
        selected_script=script,
        channel_slug=clean_slug,
    )

    return EpisodeAudioInput(
        episode_id=str(ep["id"]),
        channel_id=str(ch["id"]),
        channel_slug=clean_slug,
        episode_number=int(ep.get("episode_number", 0)),
        status=str(ep.get("status", "")),
        selected_script=script,
        voice_id=str(ch.get("voice_id") or DEFAULT_VOICE_ID).strip(),
        dialogue_turns=dialogue_turns,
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
