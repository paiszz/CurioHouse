"""FFprobe validation and FFmpeg audio processing/mixing for Marika Audio Engine.

Security guarantees:
- Strictly uses `subprocess.run(args_list, shell=False)` (never shell strings).
- Enforces explicit subprocess timeouts.
- Validates both voiceover and final mixed MP3 using FFprobe.
"""

from __future__ import annotations

import json
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from worker.src.errors import JobTimeoutError, PermanentJobError, RetryableJobError

SubprocessRunner = Callable[..., subprocess.CompletedProcess[str]]


@dataclass(frozen=True)
class AudioProbeMetadata:
    duration_sec: float
    size_bytes: int
    codec_name: str
    sample_rate: int
    channels: int
    bit_rate: int | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "durationSec": self.duration_sec,
            "sizeBytes": self.size_bytes,
            "codec": self.codec_name,
            "sampleRate": self.sample_rate,
            "channels": self.channels,
            "bitRate": self.bit_rate,
        }


def probe_audio(
    audio_path: Path,
    *,
    ffprobe_bin: str = "ffprobe",
    timeout_sec: float = 30.0,
    runner: SubprocessRunner = subprocess.run,
) -> AudioProbeMetadata:
    """Validates an audio file with FFprobe and returns verified metadata."""
    if not audio_path.exists() or not audio_path.is_file():
        raise PermanentJobError(f"Audio file not found for FFprobe: {audio_path.name}")
    if audio_path.stat().st_size <= 0:
        raise PermanentJobError(f"Audio file is empty (0 bytes): {audio_path.name}")

    cmd = [
        ffprobe_bin,
        "-v",
        "error",
        "-show_entries",
        "format=duration,size,bit_rate:stream=codec_name,codec_type,sample_rate,channels",
        "-of",
        "json",
        str(audio_path),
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
            f"FFprobe rejected audio file (exit code {proc.returncode})."
        )

    try:
        parsed = json.loads(proc.stdout or "{}")
    except json.JSONDecodeError as exc:
        raise PermanentJobError("FFprobe returned invalid JSON output.") from exc

    streams = parsed.get("streams")
    fmt = parsed.get("format")
    if not isinstance(streams, list) or not isinstance(fmt, dict):
        raise PermanentJobError("FFprobe output missing streams or format metadata.")

    audio_stream = next(
        (
            s
            for s in streams
            if isinstance(s, dict) and s.get("codec_type") == "audio"
        ),
        None,
    )
    if audio_stream is None:
        raise PermanentJobError("FFprobe found no valid audio stream in file.")

    try:
        duration_sec = round(float(fmt.get("duration", 0)), 3)
        size_bytes = int(fmt.get("size", audio_path.stat().st_size))
        sample_rate = int(audio_stream.get("sample_rate", 0))
        channels = int(audio_stream.get("channels", 0))
        raw_bitrate = fmt.get("bit_rate")
        bit_rate = int(raw_bitrate) if raw_bitrate is not None else None
    except (TypeError, ValueError) as exc:
        raise PermanentJobError("FFprobe returned non-numeric audio metadata.") from exc

    codec_name = str(audio_stream.get("codec_name") or "").strip()
    if duration_sec <= 0 or size_bytes <= 0 or sample_rate <= 0 or channels <= 0 or not codec_name:
        raise PermanentJobError(
            "FFprobe validation failed: audio duration, sample rate, or codec is invalid."
        )

    return AudioProbeMetadata(
        duration_sec=duration_sec,
        size_bytes=size_bytes,
        codec_name=codec_name,
        sample_rate=sample_rate,
        channels=channels,
        bit_rate=bit_rate,
    )


def process_and_mix_audio(
    *,
    voiceover_path: Path,
    output_path: Path,
    voiceover_duration_sec: float,
    sfx_path: Path | None = None,
    sfx_volume: float = 0.18,
    ffmpeg_bin: str = "ffmpeg",
    timeout_sec: float = 120.0,
    runner: SubprocessRunner = subprocess.run,
) -> Path:
    """Processes voiceover (and optional SFX) into normalized final MP3 via FFmpeg.

    - Without SFX: applies broadcast loudness normalization (`loudnorm`) to voiceover.
    - With SFX: loops shorter SFX or trims longer SFX to match `voiceover_duration_sec`,
      applies gentle fade-in/fade-out and low `sfx_volume` so narration stays clear.
    """
    if not voiceover_path.exists() or voiceover_path.stat().st_size <= 0:
        raise PermanentJobError("Voiceover file missing or empty before FFmpeg mixing.")
    if voiceover_duration_sec <= 0:
        raise PermanentJobError("Voiceover duration must be positive.")

    clamped_sfx_vol = max(0.05, min(0.4, float(sfx_volume)))
    output_path.parent.mkdir(parents=True, exist_ok=True)

    if sfx_path is not None:
        if not sfx_path.exists() or not sfx_path.is_file() or sfx_path.stat().st_size <= 0:
            raise PermanentJobError(f"SFX audio file invalid or missing: {sfx_path.name}")

        dur_str = f"{voiceover_duration_sec:.3f}"
        fade_out_start = max(0.0, voiceover_duration_sec - 0.4)
        fade_out_str = f"{fade_out_start:.3f}"
        filter_complex = (
            "[0:a]loudnorm=I=-16:TP=-1.5:LRA=11,"
            "aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo[vo];"
            f"[1:a]atrim=0:{dur_str},asetpts=PTS-STARTPTS,"
            "aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,"
            f"afade=t=in:st=0:d=0.2,afade=t=out:st={fade_out_str}:d=0.4,"
            f"volume={clamped_sfx_vol:.2f}[sfx];"
            "[vo][sfx]amix=inputs=2:duration=first:dropout_transition=2:normalize=0,"
            "alimiter=limit=0.95[out]"
        )
        cmd = [
            ffmpeg_bin,
            "-y",
            "-v",
            "error",
            "-i",
            str(voiceover_path),
            "-stream_loop",
            "-1",
            "-i",
            str(sfx_path),
            "-filter_complex",
            filter_complex,
            "-map",
            "[out]",
            "-c:a",
            "libmp3lame",
            "-b:a",
            "192k",
            "-ar",
            "44100",
            "-ac",
            "2",
            str(output_path),
        ]
    else:
        cmd = [
            ffmpeg_bin,
            "-y",
            "-v",
            "error",
            "-i",
            str(voiceover_path),
            "-af",
            "loudnorm=I=-16:TP=-1.5:LRA=11",
            "-c:a",
            "libmp3lame",
            "-b:a",
            "192k",
            "-ar",
            "44100",
            "-ac",
            "2",
            str(output_path),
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
            f"FFmpeg binary '{ffmpeg_bin}' not found in PATH."
        ) from exc
    except subprocess.TimeoutExpired as exc:
        raise JobTimeoutError(f"FFmpeg processing timed out after {timeout_sec}s.") from exc
    except Exception as exc:
        raise RetryableJobError(
            f"FFmpeg execution failed ({type(exc).__name__})."
        ) from exc

    if proc.returncode != 0:
        raise RetryableJobError(
            f"FFmpeg failed with exit code {proc.returncode}."
        )
    if not output_path.exists() or output_path.stat().st_size <= 0:
        raise RetryableJobError("FFmpeg exited 0 but produced empty output file.")

    return output_path


CANONICAL_PCM_SAMPLE_RATE = 44100
CANONICAL_PCM_CHANNELS = 2
CANONICAL_PCM_SAMPLE_WIDTH_BYTES = 2  # pcm_s16le


def _run_ffmpeg_command(
    cmd: list[str],
    *,
    ffmpeg_bin: str,
    timeout_sec: float,
    runner: SubprocessRunner,
    output_path: Path,
    operation: str,
) -> Path:
    """Menjalankan perintah FFmpeg secara aman (`shell=False`) dengan timeout eksplisit."""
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
            f"FFmpeg binary '{ffmpeg_bin}' not found in PATH."
        ) from exc
    except subprocess.TimeoutExpired as exc:
        raise JobTimeoutError(
            f"FFmpeg {operation} timed out after {timeout_sec}s."
        ) from exc
    except Exception as exc:
        raise RetryableJobError(
            f"FFmpeg {operation} execution failed ({type(exc).__name__})."
        ) from exc

    if proc.returncode != 0:
        raise RetryableJobError(
            f"FFmpeg {operation} failed with exit code {proc.returncode}."
        )
    if not output_path.exists() or output_path.stat().st_size <= 0:
        raise RetryableJobError(
            f"FFmpeg {operation} exited 0 but produced empty output file."
        )
    return output_path


def decode_audio_to_pcm_wav(
    *,
    input_path: Path,
    output_wav_path: Path,
    sample_rate: int = CANONICAL_PCM_SAMPLE_RATE,
    channels: int = CANONICAL_PCM_CHANNELS,
    ffmpeg_bin: str = "ffmpeg",
    timeout_sec: float = 60.0,
    runner: SubprocessRunner = subprocess.run,
) -> Path:
    """Men-decode audio segmen (MP3/WAV/OGG) ke PCM WAV kanonik (pcm_s16le, 44.1kHz, stereo)."""
    if not input_path.exists() or not input_path.is_file() or input_path.stat().st_size <= 0:
        raise PermanentJobError(
            f"Input segment audio missing or empty before PCM decode: {input_path.name}"
        )
    output_wav_path.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        ffmpeg_bin,
        "-y",
        "-v",
        "error",
        "-i",
        str(input_path),
        "-vn",
        "-c:a",
        "pcm_s16le",
        "-ar",
        str(int(sample_rate)),
        "-ac",
        str(int(channels)),
        str(output_wav_path),
    ]
    return _run_ffmpeg_command(
        cmd,
        ffmpeg_bin=ffmpeg_bin,
        timeout_sec=timeout_sec,
        runner=runner,
        output_path=output_wav_path,
        operation="PCM decode",
    )


def encode_wav_to_mp3(
    *,
    input_wav_path: Path,
    output_mp3_path: Path,
    sample_rate: int = CANONICAL_PCM_SAMPLE_RATE,
    channels: int = CANONICAL_PCM_CHANNELS,
    bitrate: str = "192k",
    ffmpeg_bin: str = "ffmpeg",
    timeout_sec: float = 120.0,
    runner: SubprocessRunner = subprocess.run,
) -> Path:
    """Meng-encode WAV tergabung menjadi MP3 kanonik (libmp3lame, 192k, 44.1kHz, stereo)."""
    if (
        not input_wav_path.exists()
        or not input_wav_path.is_file()
        or input_wav_path.stat().st_size <= 0
    ):
        raise PermanentJobError(
            f"Assembled WAV missing or empty before MP3 encode: {input_wav_path.name}"
        )
    output_mp3_path.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        ffmpeg_bin,
        "-y",
        "-v",
        "error",
        "-i",
        str(input_wav_path),
        "-vn",
        "-c:a",
        "libmp3lame",
        "-b:a",
        bitrate,
        "-ar",
        str(int(sample_rate)),
        "-ac",
        str(int(channels)),
        str(output_mp3_path),
    ]
    return _run_ffmpeg_command(
        cmd,
        ffmpeg_bin=ffmpeg_bin,
        timeout_sec=timeout_sec,
        runner=runner,
        output_path=output_mp3_path,
        operation="MP3 encode",
    )
