"""FFprobe video validator for Ekko Video Production Engine.

Security guarantees:
- Strictly uses `subprocess.run(args_list, shell=False)` (never shell strings).
- Enforces explicit subprocess timeouts.
- Rejects missing/empty/corrupt files, missing video or audio streams, and invalid resolutions.
"""

from __future__ import annotations

import json
import math
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from worker.src.ekko.contracts import DEFAULT_VIDEO_HEIGHT, DEFAULT_VIDEO_WIDTH
from worker.src.errors import JobTimeoutError, PermanentJobError, RetryableJobError

SubprocessRunner = Callable[..., subprocess.CompletedProcess[str]]


@dataclass(frozen=True)
class VideoProbeMetadata:
    duration_sec: float
    width: int
    height: int
    video_codec: str
    pixel_format: str
    frame_rate: float
    size_bytes: int
    has_video_stream: bool
    has_audio_stream: bool
    audio_codec: str | None = None
    bit_rate: int | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "durationSec": self.duration_sec,
            "width": self.width,
            "height": self.height,
            "videoCodec": self.video_codec,
            "pixelFormat": self.pixel_format,
            "frameRate": self.frame_rate,
            "sizeBytes": self.size_bytes,
            "hasVideoStream": self.has_video_stream,
            "hasAudioStream": self.has_audio_stream,
            "audioCodec": self.audio_codec,
            "bitRate": self.bit_rate,
        }


def _parse_frame_rate(raw_rate: Any) -> float:
    """Safely parses FFprobe rational frame rates (e.g. '30/1', '30000/1001')."""
    if isinstance(raw_rate, (int, float)) and not isinstance(raw_rate, bool):
        val = float(raw_rate)
        return round(val, 3) if math.isfinite(val) and val > 0 else 0.0
    if not isinstance(raw_rate, str):
        return 0.0
    cleaned = raw_rate.strip()
    if not cleaned:
        return 0.0
    if "/" in cleaned:
        parts = cleaned.split("/", 1)
        try:
            num = float(parts[0])
            den = float(parts[1])
        except ValueError:
            return 0.0
        if not (math.isfinite(num) and math.isfinite(den)) or den <= 0 or num <= 0:
            return 0.0
        return round(num / den, 3)
    try:
        val = float(cleaned)
    except ValueError:
        return 0.0
    return round(val, 3) if math.isfinite(val) and val > 0 else 0.0


def probe_video(
    video_path: Path,
    *,
    ffprobe_bin: str = "ffprobe",
    timeout_sec: float = 30.0,
    strict_resolution: bool = False,
    expected_width: int = DEFAULT_VIDEO_WIDTH,
    expected_height: int = DEFAULT_VIDEO_HEIGHT,
    require_audio: bool = True,
    runner: SubprocessRunner = subprocess.run,
) -> VideoProbeMetadata:
    """Validates a rendered video file via FFprobe and returns verified metadata."""
    if not video_path.exists() or not video_path.is_file():
        raise PermanentJobError(f"Video file not found for FFprobe: {video_path.name}")
    if video_path.stat().st_size <= 0:
        raise PermanentJobError(f"Video file is empty (0 bytes): {video_path.name}")

    cmd = [
        ffprobe_bin,
        "-v",
        "error",
        "-show_entries",
        (
            "format=duration,size,bit_rate:"
            "stream=codec_name,codec_type,width,height,pix_fmt,avg_frame_rate,r_frame_rate"
        ),
        "-of",
        "json",
        str(video_path),
    ]

    try:
        proc = runner(
            cmd,
            shell=False,
            capture_output=True,
            text=True,
            timeout=timeout_sec,
            check=False,
        )
    except FileNotFoundError as exc:
        raise PermanentJobError(
            f"FFprobe binary '{ffprobe_bin}' not found in PATH."
        ) from exc
    except subprocess.TimeoutExpired as exc:
        raise JobTimeoutError(f"FFprobe timed out after {timeout_sec}s.") from exc
    except Exception as exc:
        raise RetryableJobError(
            f"FFprobe execution failed ({type(exc).__name__})."
        ) from exc

    if proc.returncode != 0:
        raise PermanentJobError(
            f"FFprobe rejected video file (exit code {proc.returncode})."
        )

    try:
        parsed = json.loads(proc.stdout or "{}")
    except json.JSONDecodeError as exc:
        raise PermanentJobError("FFprobe returned invalid JSON output.") from exc

    if not isinstance(parsed, dict):
        raise PermanentJobError("FFprobe output must be a JSON object.")

    streams = parsed.get("streams")
    fmt = parsed.get("format")
    if not isinstance(streams, list) or not isinstance(fmt, dict):
        raise PermanentJobError("FFprobe output missing streams or format metadata.")

    video_stream = next(
        (
            s
            for s in streams
            if isinstance(s, dict) and s.get("codec_type") == "video"
        ),
        None,
    )
    audio_stream = next(
        (
            s
            for s in streams
            if isinstance(s, dict) and s.get("codec_type") == "audio"
        ),
        None,
    )

    if video_stream is None:
        raise PermanentJobError("FFprobe found no valid video stream in file.")
    if require_audio and audio_stream is None:
        raise PermanentJobError("FFprobe found no valid audio stream in video file.")

    try:
        raw_dur_val = fmt.get("duration", 0)
        if isinstance(raw_dur_val, bool):
            raise TypeError("duration cannot be boolean")
        raw_duration = float(raw_dur_val)
        duration_sec = round(raw_duration, 3) if math.isfinite(raw_duration) else 0.0

        raw_size_val = fmt.get("size")
        if raw_size_val is None:
            size_bytes = video_path.stat().st_size
        elif isinstance(raw_size_val, bool):
            raise TypeError("size cannot be boolean")
        else:
            size_bytes = int(raw_size_val)

        raw_width = video_stream.get("width", 0)
        raw_height = video_stream.get("height", 0)
        if isinstance(raw_width, bool) or isinstance(raw_height, bool):
            raise TypeError("width/height cannot be boolean")
        width = int(raw_width)
        height = int(raw_height)
    except (TypeError, ValueError) as exc:
        raise PermanentJobError("FFprobe returned non-numeric video metadata.") from exc

    # Optional bit_rate: FFprobe may emit "N/A", null, or non-numeric values on valid streams
    bit_rate: int | None = None
    raw_bitrate = fmt.get("bit_rate")
    if raw_bitrate is not None and not isinstance(raw_bitrate, bool):
        try:
            parsed_br = int(str(raw_bitrate).strip())
            if parsed_br > 0:
                bit_rate = parsed_br
        except (TypeError, ValueError):
            bit_rate = None

    video_codec = str(video_stream.get("codec_name") or "").strip()
    pixel_format = str(video_stream.get("pix_fmt") or "").strip()
    frame_rate = _parse_frame_rate(
        video_stream.get("avg_frame_rate") or video_stream.get("r_frame_rate")
    )
    if frame_rate <= 0:
        frame_rate = _parse_frame_rate(video_stream.get("r_frame_rate"))

    audio_codec: str | None = None
    if audio_stream is not None:
        raw_acodec = str(audio_stream.get("codec_name") or "").strip()
        audio_codec = raw_acodec or None

    if (
        duration_sec <= 0
        or size_bytes <= 0
        or width <= 0
        or height <= 0
        or not video_codec
        or not pixel_format
        or frame_rate <= 0
    ):
        raise PermanentJobError(
            "FFprobe validation failed: video duration, dimensions, codec, or frame rate is invalid."
        )

    if strict_resolution and (width != expected_width or height != expected_height):
        raise PermanentJobError(
            f"Video resolution mismatch: expected {expected_width}x{expected_height}, got {width}x{height}."
        )

    return VideoProbeMetadata(
        duration_sec=duration_sec,
        width=width,
        height=height,
        video_codec=video_codec,
        pixel_format=pixel_format,
        frame_rate=frame_rate,
        size_bytes=size_bytes,
        has_video_stream=True,
        has_audio_stream=audio_stream is not None,
        audio_codec=audio_codec,
        bit_rate=bit_rate,
    )
