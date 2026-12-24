"""Deterministic Procedural Environmental Ambience Generator (Increment 3.6M-G-H3C-B).

Generates 100% original, royalty-free, seamless 12.0-second stereo ambience loops
for Distriklol Hybrid 2.5D environments using fixed PRNG seeds, pure Python DSP,
equal-power 1.5s overlap-add loop crossfading, constant-gain EBU R128 loudness
calibration (~ -16 LUFS, preserving exact loop boundary continuity), and FFmpeg
MP3 encoding (44.1 kHz, stereo, 128 kbps).

Usage:
    python assets/distriklol/ambience/generate_ambience.py
"""

from __future__ import annotations

import array
import math
import random
import subprocess
import tempfile
import wave
from pathlib import Path

SAMPLE_RATE = 44100
CHANNELS = 2
LOOP_DURATION_SEC = 12.0
CROSSFADE_SEC = 1.5
TARGET_LUFS = -16.0
MP3_BITRATE = "128k"


def _generate_pink_noise_channel(num_samples: int, seed: int) -> list[float]:
    """Paul Kellet's deterministic pink noise filter."""
    rng = random.Random(seed)
    b0 = b1 = b2 = b3 = b4 = b5 = b6 = 0.0
    out = [0.0] * num_samples
    for i in range(num_samples):
        white = rng.uniform(-1.0, 1.0)
        b0 = 0.99886 * b0 + white * 0.0555179
        b1 = 0.99332 * b1 + white * 0.0750759
        b2 = 0.96900 * b2 + white * 0.1538520
        b3 = 0.86650 * b3 + white * 0.3104856
        b4 = 0.55000 * b4 + white * 0.5329522
        b5 = -0.7616 * b5 - white * 0.0168980
        pink = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362
        b6 = white * 0.115926
        out[i] = pink * 0.11
    return out


def _one_pole_lowpass(samples: list[float], cutoff_hz: float, sr: int = SAMPLE_RATE) -> list[float]:
    rc = 1.0 / (2.0 * math.pi * cutoff_hz)
    dt = 1.0 / float(sr)
    alpha = dt / (rc + dt)
    out = [0.0] * len(samples)
    prev = 0.0
    for i, x in enumerate(samples):
        prev = prev + alpha * (x - prev)
        out[i] = prev
    return out


def _one_pole_highpass(samples: list[float], cutoff_hz: float, sr: int = SAMPLE_RATE) -> list[float]:
    rc = 1.0 / (2.0 * math.pi * cutoff_hz)
    dt = 1.0 / float(sr)
    alpha = rc / (rc + dt)
    out = [0.0] * len(samples)
    prev_y = 0.0
    prev_x = 0.0
    for i, x in enumerate(samples):
        y = alpha * (prev_y + x - prev_x)
        out[i] = y
        prev_y = y
        prev_x = x
    return out


def _seamless_crossfade_loop(
    left: list[float],
    right: list[float],
    loop_frames: int,
    xfade_frames: int,
) -> tuple[list[float], list[float]]:
    """Equal-power cosine/sine overlap-add crossfade for click-free seamless looping."""
    out_l = left[:loop_frames]
    out_r = right[:loop_frames]
    for i in range(xfade_frames):
        t = i / float(xfade_frames)
        # Fade in head [0..xfade], fade out tail [loop..loop+xfade]
        w_head = math.sin(0.5 * math.pi * t)
        w_tail = math.cos(0.5 * math.pi * t)
        out_l[i] = out_l[i] * w_head + left[loop_frames + i] * w_tail
        out_r[i] = out_r[i] * w_head + right[loop_frames + i] * w_tail
    return out_l, out_r


def _write_stereo_wav(path: Path, left: list[float], right: list[float], gain: float = 1.0) -> None:
    n = min(len(left), len(right))
    interleaved = array.array("h", [0] * (n * 2))
    for i in range(n):
        sl = max(-32767, min(32767, int(round(left[i] * gain * 32767.0))))
        sr_val = max(-32767, min(32767, int(round(right[i] * gain * 32767.0))))
        interleaved[i * 2] = sl
        interleaved[i * 2 + 1] = sr_val
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(CHANNELS)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(interleaved.tobytes())


def _measure_lufs(audio_path: Path) -> float:
    proc = subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-nostats",
            "-i",
            str(audio_path),
            "-af",
            "ebur128=framelog=quiet",
            "-f",
            "null",
            "-",
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    for line in proc.stderr.splitlines():
        if "I:" in line and "LUFS" in line:
            parts = line.split("I:")[-1].strip().split()
            return float(parts[0])
    raise RuntimeError(f"Could not parse LUFS for {audio_path}")


def _encode_constant_gain_mp3(
    left: list[float],
    right: list[float],
    output_mp3: Path,
    target_lufs: float = TARGET_LUFS,
) -> None:
    """Calibrates constant linear gain to hit `target_lufs` without dynamic pumping,
    preserving mathematical loop-boundary continuity, then encodes 44.1kHz stereo 128k MP3."""
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        raw_wav = tmp_path / "raw.wav"
        cal_wav = tmp_path / "cal.wav"
        _write_stereo_wav(raw_wav, left, right, gain=1.0)
        measured_lufs = _measure_lufs(raw_wav)
        delta_db = target_lufs - measured_lufs
        linear_gain = 10.0 ** (delta_db / 20.0)
        # Hard peak ceiling guard at -3.0 dBFS (~0.707) to guarantee 0 clipping
        peak = max(max(abs(x) for x in left), max(abs(x) for x in right), 1e-9)
        max_safe_gain = 0.707 / peak
        final_gain = min(linear_gain, max_safe_gain)
        _write_stereo_wav(cal_wav, left, right, gain=final_gain)

        output_mp3.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-v",
                "error",
                "-i",
                str(cal_wav),
                "-c:a",
                "libmp3lame",
                "-b:a",
                MP3_BITRATE,
                "-ar",
                str(SAMPLE_RATE),
                "-ac",
                str(CHANNELS),
                "-t",
                f"{LOOP_DURATION_SEC:.3f}",
                str(output_mp3),
            ],
            check=True,
        )


def build_guard_post_ambience(output_mp3: Path) -> None:
    """Soft Outdoor Complex Breeze (seed 3601/3602): filtered pink noise + gentle 2-cycle breeze swell."""
    loop_frames = int(round(LOOP_DURATION_SEC * SAMPLE_RATE))
    xfade_frames = int(round(CROSSFADE_SEC * SAMPLE_RATE))
    total_frames = loop_frames + xfade_frames

    raw_l = _generate_pink_noise_channel(total_frames, seed=3601)
    raw_r = _generate_pink_noise_channel(total_frames, seed=3602)

    # Band-limit to soft outdoor breeze (65 Hz - 520 Hz)
    filt_l = _one_pole_highpass(_one_pole_lowpass(raw_l, 520.0), 65.0)
    filt_r = _one_pole_highpass(_one_pole_lowpass(raw_r, 520.0), 65.0)

    # Gentle stereo cohesion + exact 2-cycle per 12s outdoor breeze swell
    mod_l = [0.0] * total_frames
    mod_r = [0.0] * total_frames
    for i in range(total_frames):
        phase = 2.0 * math.pi * 2.0 * (i / float(loop_frames))
        breeze = 0.84 + 0.16 * math.sin(phase)
        l_val = (0.78 * filt_l[i] + 0.22 * filt_r[i]) * breeze
        r_val = (0.78 * filt_r[i] + 0.22 * filt_l[i]) * breeze
        mod_l[i] = l_val
        mod_r[i] = r_val

    loop_l, loop_r = _seamless_crossfade_loop(mod_l, mod_r, loop_frames, xfade_frames)
    _encode_constant_gain_mp3(loop_l, loop_r, output_mp3)


def build_shop_warung_ambience(output_mp3: Path) -> None:
    """Warm Semi-Open Room Tone (seed 3611/3612): warmer low-mid room air with 3-cycle micro variation."""
    loop_frames = int(round(LOOP_DURATION_SEC * SAMPLE_RATE))
    xfade_frames = int(round(CROSSFADE_SEC * SAMPLE_RATE))
    total_frames = loop_frames + xfade_frames

    raw_l = _generate_pink_noise_channel(total_frames, seed=3611)
    raw_r = _generate_pink_noise_channel(total_frames, seed=3612)

    # Warmer semi-open indoor room tone (55 Hz - 340 Hz) + tiny airy upper texture (900 Hz)
    warm_l = _one_pole_highpass(_one_pole_lowpass(raw_l, 340.0), 55.0)
    warm_r = _one_pole_highpass(_one_pole_lowpass(raw_r, 340.0), 55.0)
    air_l = _one_pole_highpass(_one_pole_lowpass(raw_l, 950.0), 420.0)
    air_r = _one_pole_highpass(_one_pole_lowpass(raw_r, 950.0), 420.0)

    mod_l = [0.0] * total_frames
    mod_r = [0.0] * total_frames
    for i in range(total_frames):
        phase = 2.0 * math.pi * 3.0 * (i / float(loop_frames))
        micro = 0.92 + 0.08 * math.sin(phase)
        l_mix = (warm_l[i] * 0.88 + air_l[i] * 0.14)
        r_mix = (warm_r[i] * 0.88 + air_r[i] * 0.14)
        mod_l[i] = (0.82 * l_mix + 0.18 * r_mix) * micro
        mod_r[i] = (0.82 * r_mix + 0.18 * l_mix) * micro

    loop_l, loop_r = _seamless_crossfade_loop(mod_l, mod_r, loop_frames, xfade_frames)
    _encode_constant_gain_mp3(loop_l, loop_r, output_mp3)


def main() -> None:
    out_dir = Path(__file__).resolve().parent
    build_guard_post_ambience(out_dir / "guard_post_ambience.mp3")
    build_shop_warung_ambience(out_dir / "shop_warung_ambience.mp3")
    print("Generated guard_post_ambience.mp3 and shop_warung_ambience.mp3")


if __name__ == "__main__":
    main()
