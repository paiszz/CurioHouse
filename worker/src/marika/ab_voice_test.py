"""Isolated offline A/B voice profile testing harness for Marika (Phase 3.10 Step 1).

Strict isolation guarantees:
- Completely separate from production `JobDispatcher`, `WorkerPoller`, Supabase DB,
  and private Storage uploads.
- Never writes or overwrites production `final_audio.mp3`.
- Runs strictly sequentially (max 3 samples per channel) to respect local RAM/CPU limits.
- Fails loudly on Edge-TTS or FFprobe errors (never substitutes fake audio).
"""

from __future__ import annotations

import json
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Sequence

from worker.src.errors import PermanentJobError
from worker.src.marika.ffmpeg_audio import SubprocessRunner, probe_audio
from worker.src.marika.tts import CommunicateFactory, synthesize_voiceover_edge_tts
from worker.src.marika.voice_profiles import (
    DEFAULT_VOICE_ID,
    VoiceProfile,
    validate_marika_channel_slug,
    validate_voice_profile,
)
from worker.src.temp_storage import safe_resolve_child_path

MAX_AB_SAMPLES_PER_CHANNEL = 3

DEFAULT_AB_SAMPLES: tuple[tuple[str, VoiceProfile], ...] = (
    (
        "baseline",
        VoiceProfile(
            voice=DEFAULT_VOICE_ID,
            rate="+0%",
            pitch="+0Hz",
            profile_id="ab_baseline",
        ),
    ),
    (
        "candidate_a",
        VoiceProfile(
            voice=DEFAULT_VOICE_ID,
            rate="+8%",
            pitch="+2Hz",
            profile_id="ab_candidate_a",
        ),
    ),
    (
        "candidate_b",
        VoiceProfile(
            voice=DEFAULT_VOICE_ID,
            rate="-6%",
            pitch="-5Hz",
            profile_id="ab_candidate_b",
        ),
    ),
)


@dataclass(frozen=True)
class ABSampleResult:
    channel_slug: str
    sample_name: str
    voice: str
    rate: str
    pitch: str
    output_path: Path
    duration_sec: float
    size_bytes: int
    word_count: int

    def to_dict(self) -> dict[str, Any]:
        return {
            "channel": self.channel_slug,
            "sample": self.sample_name,
            "voice": self.voice,
            "rate": self.rate,
            "pitch": self.pitch,
            "outputPath": str(self.output_path),
            "durationSec": self.duration_sec,
            "sizeBytes": self.size_bytes,
            "wordCount": self.word_count,
        }


def run_offline_ab_voice_experiment(
    *,
    channel_slug: str,
    script_text: str,
    output_dir: Path,
    samples: Sequence[tuple[str, VoiceProfile]] = DEFAULT_AB_SAMPLES,
    ffprobe_bin: str = "ffprobe",
    timeout_sec: float = 90.0,
    communicate_factory: CommunicateFactory | None = None,
    subprocess_runner: SubprocessRunner = subprocess.run,
) -> list[ABSampleResult]:
    """Synthesizes up to 3 sequential A/B voice samples into `output_dir` with identical text."""
    clean_slug = validate_marika_channel_slug(channel_slug)
    clean_script = script_text.strip() if isinstance(script_text, str) else ""
    if not clean_script:
        raise PermanentJobError("A/B experiment script_text cannot be empty.")
    if not samples or len(samples) > MAX_AB_SAMPLES_PER_CHANNEL:
        raise PermanentJobError(
            f"A/B experiment must define between 1 and {MAX_AB_SAMPLES_PER_CHANNEL} samples."
        )

    channel_dir = (output_dir / clean_slug).resolve()
    channel_dir.mkdir(parents=True, exist_ok=True)

    results: list[ABSampleResult] = []
    for sample_name, raw_profile in samples:
        clean_name = "".join(
            ch for ch in str(sample_name).strip().lower() if ch.isalnum() or ch in ("_", "-")
        )
        if not clean_name:
            raise PermanentJobError("Invalid A/B sample name.")
        profile = validate_voice_profile(raw_profile)

        sample_path = safe_resolve_child_path(
            channel_dir, f"{clean_slug}_{clean_name}.mp3"
        )
        tts_res = synthesize_voiceover_edge_tts(
            script_text=clean_script,
            output_path=sample_path,
            voice_id=profile.voice,
            rate=profile.rate,
            pitch=profile.pitch,
            timeout_sec=timeout_sec,
            communicate_factory=communicate_factory,
        )
        meta = probe_audio(
            tts_res.voiceover_path,
            ffprobe_bin=ffprobe_bin,
            runner=subprocess_runner,
        )
        results.append(
            ABSampleResult(
                channel_slug=clean_slug,
                sample_name=clean_name,
                voice=profile.voice,
                rate=profile.rate,
                pitch=profile.pitch,
                output_path=sample_path,
                duration_sec=meta.duration_sec,
                size_bytes=meta.size_bytes,
                word_count=len(tts_res.timestamps),
            )
        )

    metadata_path = safe_resolve_child_path(channel_dir, "ab_metadata.json")
    metadata_path.write_text(
        json.dumps(
            {
                "channel": clean_slug,
                "scriptText": clean_script,
                "samples": [r.to_dict() for r in results],
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    return results


def cleanup_ab_experiment_dir(output_dir: Path) -> None:
    """Safely removes an offline A/B experiment temporary directory."""
    if output_dir.exists() and output_dir.is_dir():
        shutil.rmtree(output_dir, ignore_errors=False)
