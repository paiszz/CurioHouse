"""Edge-TTS integration for Marika Audio Engine (voiceover MP3 + WordBoundary timestamps)."""

from __future__ import annotations

import asyncio
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, AsyncIterator, Callable

from worker.src.errors import JobTimeoutError, PermanentJobError, RetryableJobError
from worker.src.marika.voice_profiles import DEFAULT_VOICE_ID, validate_rate_pitch

TICKS_PER_SECOND = 10_000_000  # Edge-TTS emits 100-nanosecond ticks
MAX_SCRIPT_LENGTH = 20_000

_LEADING_TIMESTAMP_RE = re.compile(
    r"^[ \t]*\[[ \t]*\d{1,2}:\d{2}(?::\d{2})?(?:[ \t]*[-–—][ \t]*\d{1,2}:\d{2}(?::\d{2})?)?[ \t]*\][ \t]*",
    re.MULTILINE,
)
_LEADING_EDITORIAL_CUE_RE = re.compile(
    r"^[ \t]*(?:hard[ \t-]?cut|jump[ \t-]?cut|smash[ \t-]?cut|punch[ \t-]?cut)[ \t]*[!:.–—-]*[ \t]*",
    re.IGNORECASE | re.MULTILINE,
)
_EXCESS_BLANK_LINES_RE = re.compile(r"\n{3,}")


def preprocess_script_for_tts(raw_script: str) -> str:
    """Strips leading bracket timecodes and editorial cut cues for TTS only.

    Pure in-memory helper: never mutates stored `episodes.selected_script`.
    Fails closed with `PermanentJobError` if input is empty or becomes empty
    after removing non-spoken markers.
    """
    if not isinstance(raw_script, str):
        raise PermanentJobError("Episode selected_script must be a string.")
    if not raw_script.strip():
        raise PermanentJobError("Episode selected_script is empty; cannot run TTS.")

    normalized = raw_script.replace("\r\n", "\n").replace("\r", "\n")
    without_timestamps = _LEADING_TIMESTAMP_RE.sub("", normalized)
    without_cues = _LEADING_EDITORIAL_CUE_RE.sub("", without_timestamps)
    lines = [line.strip() for line in without_cues.split("\n")]
    collapsed = _EXCESS_BLANK_LINES_RE.sub("\n\n", "\n".join(lines)).strip()

    if not collapsed:
        raise PermanentJobError(
            "Episode selected_script contains no speakable text after TTS preprocessing."
        )
    return collapsed


@dataclass(frozen=True)
class WordTimestamp:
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
class TtsSynthesisResult:
    voiceover_path: Path
    voice_id: str
    timestamps: list[WordTimestamp]
    bytes_written: int


CommunicateFactory = Callable[..., Any]


def convert_word_boundary_event(event: dict[str, Any]) -> WordTimestamp | None:
    """Converts a single Edge-TTS WordBoundary event (100ns ticks) to seconds."""
    text = str(event.get("text") or "").strip()
    if not text:
        return None

    raw_offset = event.get("offset")
    raw_duration = event.get("duration")
    if not isinstance(raw_offset, (int, float)) or not isinstance(
        raw_duration, (int, float)
    ):
        return None

    offset_ticks = max(0, int(raw_offset))
    duration_ticks = max(0, int(raw_duration))
    start_sec = round(offset_ticks / TICKS_PER_SECOND, 4)
    duration_sec = round(duration_ticks / TICKS_PER_SECOND, 4)
    end_sec = round((offset_ticks + duration_ticks) / TICKS_PER_SECOND, 4)

    return WordTimestamp(
        word=text,
        offset_ticks=offset_ticks,
        duration_ticks=duration_ticks,
        start_sec=start_sec,
        end_sec=end_sec,
        duration_sec=duration_sec,
    )


def _default_communicate_factory(
    *,
    text: str,
    voice: str,
    rate: str,
    pitch: str,
    boundary: str,
) -> Any:
    try:
        import edge_tts
    except ImportError as exc:
        raise PermanentJobError(
            "Python package 'edge-tts' is not installed in worker/.venv."
        ) from exc

    return edge_tts.Communicate(
        text=text,
        voice=voice,
        rate=rate,
        pitch=pitch,
        boundary=boundary,
    )


async def _stream_tts_to_file(
    *,
    script_text: str,
    voice_id: str,
    output_path: Path,
    rate: str,
    pitch: str,
    communicate_factory: CommunicateFactory,
) -> TtsSynthesisResult:
    communicate = communicate_factory(
        text=script_text,
        voice=voice_id,
        rate=rate,
        pitch=pitch,
        boundary="WordBoundary",
    )

    timestamps: list[WordTimestamp] = []
    bytes_written = 0
    output_path.parent.mkdir(parents=True, exist_ok=True)

    stream: AsyncIterator[dict[str, Any]] = communicate.stream()
    with output_path.open("wb") as handle:
        async for chunk in stream:
            if not isinstance(chunk, dict):
                continue
            chunk_type = chunk.get("type")
            if chunk_type == "audio":
                data = chunk.get("data")
                if isinstance(data, (bytes, bytearray)) and data:
                    handle.write(data)
                    bytes_written += len(data)
            elif chunk_type == "WordBoundary":
                wt = convert_word_boundary_event(chunk)
                if wt is not None:
                    timestamps.append(wt)

    if bytes_written <= 0 or not output_path.exists() or output_path.stat().st_size <= 0:
        output_path.unlink(missing_ok=True)
        raise RetryableJobError("Edge-TTS returned empty audio stream.")

    if len(timestamps) == 0:
        output_path.unlink(missing_ok=True)
        raise RetryableJobError(
            "Edge-TTS returned audio without WordBoundary timestamp events."
        )

    return TtsSynthesisResult(
        voiceover_path=output_path,
        voice_id=voice_id,
        timestamps=timestamps,
        bytes_written=bytes_written,
    )


def synthesize_voiceover_edge_tts(
    *,
    script_text: str,
    output_path: Path,
    voice_id: str | None = None,
    rate: str = "+0%",
    pitch: str = "+0Hz",
    timeout_sec: float = 90.0,
    communicate_factory: CommunicateFactory | None = None,
) -> TtsSynthesisResult:
    """Synthesizes Indonesian voiceover MP3 + WordBoundary timestamps via Edge-TTS."""
    if not isinstance(script_text, str):
        raise PermanentJobError("Episode selected_script must be a string.")
    clean_script = script_text.strip()
    if not clean_script:
        raise PermanentJobError("Episode selected_script is empty; cannot run TTS.")
    if len(clean_script) > MAX_SCRIPT_LENGTH:
        raise PermanentJobError(
            f"Episode selected_script exceeds maximum length ({MAX_SCRIPT_LENGTH} chars)."
        )

    resolved_voice = (voice_id or "").strip() or DEFAULT_VOICE_ID
    clean_rate, clean_pitch = validate_rate_pitch(rate, pitch)
    factory = communicate_factory or _default_communicate_factory

    async def _runner() -> TtsSynthesisResult:
        return await asyncio.wait_for(
            _stream_tts_to_file(
                script_text=clean_script,
                voice_id=resolved_voice,
                output_path=output_path,
                rate=clean_rate,
                pitch=clean_pitch,
                communicate_factory=factory,
            ),
            timeout=timeout_sec,
        )

    try:
        return asyncio.run(_runner())
    except (PermanentJobError, RetryableJobError):
        raise
    except asyncio.TimeoutError as exc:
        raise JobTimeoutError(
            f"Edge-TTS synthesis timed out after {timeout_sec}s."
        ) from exc
    except Exception as exc:
        raise RetryableJobError(
            f"Edge-TTS service failed ({type(exc).__name__})."
        ) from exc
