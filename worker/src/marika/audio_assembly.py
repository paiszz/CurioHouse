"""Audio Assembly, Timestamp Reconstruction & Pre-Upload Validation (Phase 3.10 Step 2C).

Komponen utama:
- `SegmentSynthesisOrchestrator`: sintesis sekuensial per `DirectedSpeechSegment`,
  mengunci 1 provider & 1 voice_id (no mixing), retry terbatas (maks 2 retry tambahan),
  serta pembersihan file attempt gagal agar tidak ada audio duplikat.
- `AudioAssembler`: decode sekuensial tiap segmen ke PCM WAV kanonik
  (`pcm_s16le`, `44100 Hz`, `stereo`), penyisipan jeda eksak berbasis integer sample,
  concat streaming chunk 64 KB ke `assembled_vo.wav`, encode `voiceover.mp3` (192k),
  dan `process_and_mix_audio()` ke `final_audio.mp3`.
- `TimestampReconstructor`: rekonstruksi timestamp global berbasis **integer PCM frames**
  dan **integer 100-ns ticks** (bukan float hasil pembulatan); konversi ke detik
  dilakukan hanya saat membentuk output `WordTimestamp` / `timestamps.json` v1.
  Tidak pernah mengarang timestamp bila provider tidak menyediakannya.
- `AudioValidator`: gate validasi lokal pra-upload (codec/format MP3, sanity check
  durasi final `±0.30s`, dan validasi ketat per kata kompatibel Ekko `timestamps.json` v1).
"""

from __future__ import annotations

import array
import math
import struct
import subprocess
import sys
import threading
import time
import wave
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Mapping, Sequence

from worker.src.errors import (
    JobTimeoutError,
    LeaseLostError,
    PermanentJobError,
    RetryableJobError,
)
from worker.src.marika.ffmpeg_audio import (
    CANONICAL_PCM_CHANNELS,
    CANONICAL_PCM_SAMPLE_RATE,
    CANONICAL_PCM_SAMPLE_WIDTH_BYTES,
    AudioProbeMetadata,
    SubprocessRunner,
    decode_audio_to_pcm_wav,
    encode_wav_to_mp3,
    probe_audio,
    process_and_mix_audio,
)
from worker.src.marika.providers.base import (
    TIMESTAMP_AUDIO_DURATION_TOLERANCE_SEC,
    ProviderSynthesisResult,
    TtsProviderRegistry,
    TtsSynthesisRequest,
    validate_synthesis_result,
)
from worker.src.marika.providers.edge_tts_adapter import is_no_audio_received_error
from worker.src.marika.tts import TICKS_PER_SECOND, WordTimestamp
from worker.src.marika.voice_direction import (
    ALLOWED_TURN_SPEAKERS,
    VISUAL_DISTRIKLOL_SPEAKERS,
    DirectedSpeechSegment,
)
from worker.src.temp_storage import safe_resolve_child_path

DEFAULT_MAX_SEGMENT_RETRIES = 2  # Maks 2 retry tambahan (3 percobaan total)
MAX_ALLOWED_SEGMENT_RETRIES = 3  # Batas atas eksplisit retry per segmen
DEFAULT_RETRY_BACKOFF_BASE_SEC = 0.5
DEFAULT_NO_AUDIO_BACKOFF_BASE_SEC = 1.0  # Exponential backoff base khusus NoAudioReceived
MAX_RETRY_BACKOFF_SEC = 8.0
DEFAULT_INTER_SEGMENT_PACING_SEC = 0.5  # Jeda aman antarsegmen untuk mencegah throttling burst
MAX_INTER_SEGMENT_PACING_SEC = 5.0
FINAL_DURATION_SANITY_TOLERANCE_SEC = 0.30  # Sanity check kasar; BUKAN pengganti validasi kata
TICK_TO_SECOND_CONSISTENCY_EPSILON = 0.00015  # Toleransi pembulatan 4 desimal (0.0001s)
WAV_STREAM_CHUNK_FRAMES = 16384  # 16384 frames * 4 bytes = 65536 bytes (64 KB)


def _check_abort_signals(
    *,
    check_lease: Callable[[], None] | None,
    cancel_event: threading.Event | None,
) -> None:
    if check_lease is not None:
        check_lease()
    if cancel_event is not None and cancel_event.is_set():
        raise JobTimeoutError("Marika multi-segment audio pipeline was cancelled.")


def _require_int_not_bool(value: Any, label: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise PermanentJobError(f"Invalid {label}: expected integer.")
    return value


def _require_finite_float(value: Any, label: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise PermanentJobError(f"Invalid {label}: expected finite number.")
    num = float(value)
    if not math.isfinite(num):
        raise PermanentJobError(f"Invalid {label}: NaN or Infinity is not allowed.")
    return num


def pcm_frames_to_ticks(pcm_frames: int, sample_rate: int = CANONICAL_PCM_SAMPLE_RATE) -> int:
    """Konversi eksak integer PCM frames -> integer 100-ns ticks tanpa drift float."""
    if pcm_frames < 0:
        raise PermanentJobError("PCM frame count cannot be negative.")
    if sample_rate <= 0:
        raise PermanentJobError("PCM sample rate must be positive.")
    return (pcm_frames * TICKS_PER_SECOND + (sample_rate // 2)) // sample_rate


def pause_ms_to_pcm_frames(
    pause_ms: int,
    sample_rate: int = CANONICAL_PCM_SAMPLE_RATE,
) -> int:
    """Konversi integer milidetik jeda -> integer PCM frames pada `sample_rate`."""
    if pause_ms <= 0:
        return 0
    return (int(pause_ms) * int(sample_rate) + 500) // 1000


def ticks_to_pcm_frames_ceil(
    ticks: int,
    sample_rate: int = CANONICAL_PCM_SAMPLE_RATE,
) -> int:
    """Konversi integer 100-ns ticks -> integer PCM frames dengan pembulatan CEILING.

    Digunakan untuk batas aman bawah (safety floor) WordBoundary saat trimming agar
    tidak pernah membulatkan ke bawah dan memotong akhir kata.
    """
    if ticks < 0:
        raise PermanentJobError("Ticks cannot be negative.")
    if sample_rate <= 0:
        raise PermanentJobError("PCM sample rate must be positive.")
    if ticks == 0:
        return 0
    return (int(ticks) * int(sample_rate) + TICKS_PER_SECOND - 1) // TICKS_PER_SECOND


def ticks_to_pcm_frames_floor(
    ticks: int,
    sample_rate: int = CANONICAL_PCM_SAMPLE_RATE,
) -> int:
    """Konversi integer 100-ns ticks -> integer PCM frames dengan pembulatan FLOOR.

    Digunakan untuk batas aman atas (safety ceiling) WordBoundary saat leading trimming
    agar tidak pernah membulatkan ke atas dan memotong konsonan awal kata pertama.
    """
    if ticks < 0:
        raise PermanentJobError("Ticks cannot be negative.")
    if sample_rate <= 0:
        raise PermanentJobError("PCM sample rate must be positive.")
    if ticks == 0:
        return 0
    return (int(ticks) * int(sample_rate)) // TICKS_PER_SECOND


# =============================================================================
# Hybrid Trailing-Silence Trimming Policy & Analysis (Phase 3.10 Step 2E.1)
# =============================================================================

DEFAULT_TRIM_WINDOW_MS = 10
DEFAULT_MIN_EFFECTIVE_TRIM_MS = 40
DEFAULT_MICRO_FADE_OUT_MS = 6


@dataclass(frozen=True)
class TrailingSilenceTrimPolicy:
    """Kebijakan deterministik pemangkasan trailing silence per channel & `delivery_style`."""

    policy_id: str
    silence_rms_threshold: float
    tail_keep_ms: int
    word_guard_ms: int
    max_trim_ms: int
    max_scan_ms: int
    window_ms: int = DEFAULT_TRIM_WINDOW_MS
    min_effective_trim_ms: int = DEFAULT_MIN_EFFECTIVE_TRIM_MS
    fade_out_ms: int = DEFAULT_MICRO_FADE_OUT_MS
    skip_trim: bool = False


_DISTRIKLOL_TAIL_KEEP_MS: Mapping[str, int] = {
    "casual_setup": 60,
    "playful_escalation": 50,
    "sarcastic_deadpan": 90,
    "punchline_beat": 90,
}

_LUNAVAULT_TAIL_KEEP_MS: Mapping[str, int] = {
    "calm_investigative": 110,
    "deliberate_emphasis": 130,
    "suspense_reveal": 160,
    "closing_question": 150,
}


def resolve_trailing_silence_policy(
    channel_slug: str,
    delivery_style: str,
    *,
    is_last_segment: bool = False,
) -> TrailingSilenceTrimPolicy:
    """Menentukan policy trailing-silence berdasarkan channel, gaya, dan posisi segmen akhir."""
    clean_channel = (channel_slug or "").strip().lower()
    clean_style = (delivery_style or "").strip().lower()

    if is_last_segment:
        # Segmen terakhir mempertahankan ekor natural penuh (skip trimming)
        return TrailingSilenceTrimPolicy(
            policy_id=f"{clean_channel or 'default'}:last_segment_preserve",
            silence_rms_threshold=140.0,
            tail_keep_ms=250,
            word_guard_ms=160,
            max_trim_ms=0,
            max_scan_ms=0,
            window_ms=DEFAULT_TRIM_WINDOW_MS,
            min_effective_trim_ms=DEFAULT_MIN_EFFECTIVE_TRIM_MS,
            fade_out_ms=0,
            skip_trim=True,
        )

    if clean_channel == "distriklol":
        tail_keep = _DISTRIKLOL_TAIL_KEEP_MS.get(clean_style, 60)
        style_tag = clean_style if clean_style in _DISTRIKLOL_TAIL_KEEP_MS else "default"
        return TrailingSilenceTrimPolicy(
            policy_id=f"distriklol:{style_tag}",
            silence_rms_threshold=180.0,
            tail_keep_ms=tail_keep,
            word_guard_ms=120,
            max_trim_ms=1350,
            max_scan_ms=1600,
            window_ms=DEFAULT_TRIM_WINDOW_MS,
            min_effective_trim_ms=DEFAULT_MIN_EFFECTIVE_TRIM_MS,
            fade_out_ms=DEFAULT_MICRO_FADE_OUT_MS,
            skip_trim=False,
        )

    if clean_channel == "lunavault":
        tail_keep = _LUNAVAULT_TAIL_KEEP_MS.get(clean_style, 110)
        style_tag = clean_style if clean_style in _LUNAVAULT_TAIL_KEEP_MS else "default"
        return TrailingSilenceTrimPolicy(
            policy_id=f"lunavault:{style_tag}",
            silence_rms_threshold=140.0,
            tail_keep_ms=tail_keep,
            word_guard_ms=160,
            max_trim_ms=850,
            max_scan_ms=1150,
            window_ms=DEFAULT_TRIM_WINDOW_MS,
            min_effective_trim_ms=DEFAULT_MIN_EFFECTIVE_TRIM_MS,
            fade_out_ms=DEFAULT_MICRO_FADE_OUT_MS,
            skip_trim=False,
        )

    return TrailingSilenceTrimPolicy(
        policy_id="default:conservative",
        silence_rms_threshold=140.0,
        tail_keep_ms=150,
        word_guard_ms=160,
        max_trim_ms=600,
        max_scan_ms=900,
        window_ms=DEFAULT_TRIM_WINDOW_MS,
        min_effective_trim_ms=DEFAULT_MIN_EFFECTIVE_TRIM_MS,
        fade_out_ms=DEFAULT_MICRO_FADE_OUT_MS,
        skip_trim=False,
    )


@dataclass(frozen=True)
class TrailingSilenceAnalysis:
    """Hasil analisis pemangkasan trailing silence yang deterministik & fail-safe."""

    original_pcm_frames: int
    trimmed_pcm_frames: int
    trimmed_ms: float
    trim_applied: bool
    policy_id: str
    reason: str


def _validate_local_timestamps_for_trim(
    local_timestamps: Sequence[WordTimestamp],
    original_pcm_frames: int,
    sample_rate: int,
) -> int | None:
    """Mengembalikan `max_word_end_ticks` bila seluruh timestamp lokal valid & terpercaya; else None."""
    if not local_timestamps:
        return None

    max_allowed_ticks = pcm_frames_to_ticks(original_pcm_frames, sample_rate) + int(
        round(TIMESTAMP_AUDIO_DURATION_TOLERANCE_SEC * TICKS_PER_SECOND)
    )
    prev_offset = -1
    max_end_ticks = 0

    for wt in local_timestamps:
        if not isinstance(wt, WordTimestamp):
            return None
        if (
            isinstance(wt.offset_ticks, bool)
            or not isinstance(wt.offset_ticks, int)
            or isinstance(wt.duration_ticks, bool)
            or not isinstance(wt.duration_ticks, int)
        ):
            return None
        if wt.offset_ticks < 0 or wt.duration_ticks <= 0:
            return None
        if prev_offset >= 0 and wt.offset_ticks < prev_offset:
            return None
        end_ticks = wt.offset_ticks + wt.duration_ticks
        if end_ticks > max_allowed_ticks:
            return None
        if end_ticks > max_end_ticks:
            max_end_ticks = end_ticks
        prev_offset = wt.offset_ticks

    return max_end_ticks if max_end_ticks > 0 else None


def analyze_trailing_silence_trim(
    wav_path: Path,
    *,
    original_pcm_frames: int,
    local_timestamps: Sequence[WordTimestamp],
    policy: TrailingSilenceTrimPolicy,
    sample_rate: int = CANONICAL_PCM_SAMPLE_RATE,
    channels: int = CANONICAL_PCM_CHANNELS,
) -> TrailingSilenceAnalysis:
    """Menganalisis ekor WAV (terbatas `max_scan_ms`) untuk menentukan `trimmed_pcm_frames`.

    Fail-safe: jika `skip_trim=True`, timestamp lokal kosong/tidak valid, sinyal aktif
    hingga akhir, atau pemangkasan < `min_effective_trim_ms`, seluruh audio dipertahankan.
    """
    if policy.skip_trim or policy.max_trim_ms <= 0 or policy.max_scan_ms <= 0:
        return TrailingSilenceAnalysis(
            original_pcm_frames=original_pcm_frames,
            trimmed_pcm_frames=original_pcm_frames,
            trimmed_ms=0.0,
            trim_applied=False,
            policy_id=policy.policy_id,
            reason="skip_policy",
        )

    # Fail-safe: jangan memangkas bila timestamp lokal kosong atau tidak dapat dipercaya
    max_word_end_ticks = _validate_local_timestamps_for_trim(
        local_timestamps, original_pcm_frames, sample_rate
    )
    if max_word_end_ticks is None:
        return TrailingSilenceAnalysis(
            original_pcm_frames=original_pcm_frames,
            trimmed_pcm_frames=original_pcm_frames,
            trimmed_ms=0.0,
            trim_applied=False,
            policy_id=policy.policy_id,
            reason="untrusted_or_empty_timestamps",
        )

    window_frames = max(1, pause_ms_to_pcm_frames(policy.window_ms, sample_rate))
    max_scan_frames = pause_ms_to_pcm_frames(policy.max_scan_ms, sample_rate)
    scan_start_frame = max(0, original_pcm_frames - max_scan_frames)
    frames_to_read = original_pcm_frames - scan_start_frame

    if frames_to_read < window_frames:
        return TrailingSilenceAnalysis(
            original_pcm_frames=original_pcm_frames,
            trimmed_pcm_frames=original_pcm_frames,
            trimmed_ms=0.0,
            trim_applied=False,
            policy_id=policy.policy_id,
            reason="segment_too_short",
        )

    # Baca hanya bagian tail sesuai `max_scan_ms` tanpa memuat seluruh WAV ke RAM
    with wave.open(str(wav_path), "rb") as wf:
        wf.setpos(scan_start_frame)
        raw = wf.readframes(frames_to_read)

    frame_bytes = channels * CANONICAL_PCM_SAMPLE_WIDTH_BYTES
    actual_read_frames = len(raw) // frame_bytes
    if actual_read_frames < window_frames:
        return TrailingSilenceAnalysis(
            original_pcm_frames=original_pcm_frames,
            trimmed_pcm_frames=original_pcm_frames,
            trimmed_ms=0.0,
            trim_applied=False,
            policy_id=policy.policy_id,
            reason="short_tail_read",
        )

    # Scan mundur per jendela `window_ms` (default 10 ms), TERMASUK partial window terakhir.
    # Energi stereo dihitung per kanal terpisah `(L^2 + R^2) / 2` agar kanal berlawanan fase
    # tidak saling membatalkan (phase cancellation).
    samples = array.array("h")
    samples.frombytes(raw[: actual_read_frames * frame_bytes])
    if sys.byteorder != "little":
        samples.byteswap()

    last_active_frame: int | None = None
    threshold_sq = float(policy.silence_rms_threshold) ** 2
    num_windows = (actual_read_frames + window_frames - 1) // window_frames

    for w_idx in range(num_windows - 1, -1, -1):
        w_start = w_idx * window_frames
        w_end = min(actual_read_frames, w_start + window_frames)
        win_len = w_end - w_start
        if win_len <= 0:
            continue

        sample_start = w_start * channels
        sample_end = w_end * channels
        sq_sum = 0.0
        for s in samples[sample_start:sample_end]:
            sq_sum += s * s
        mean_energy = sq_sum / float(win_len * channels)
        if mean_energy >= threshold_sq:
            last_active_frame = scan_start_frame + w_end
            break

    # Jika sinyal aktif masih terdeteksi sampai jendela terakhir -> silence tidak meyakinkan
    if last_active_frame is not None and last_active_frame >= original_pcm_frames - window_frames:
        return TrailingSilenceAnalysis(
            original_pcm_frames=original_pcm_frames,
            trimmed_pcm_frames=original_pcm_frames,
            trimmed_ms=0.0,
            trim_applied=False,
            policy_id=policy.policy_id,
            reason="active_signal_at_end",
        )

    tail_keep_frames = pause_ms_to_pcm_frames(policy.tail_keep_ms, sample_rate)
    word_guard_frames = pause_ms_to_pcm_frames(policy.word_guard_ms, sample_rate)
    max_trim_frames = pause_ms_to_pcm_frames(policy.max_trim_ms, sample_rate)
    min_effective_frames = pause_ms_to_pcm_frames(policy.min_effective_trim_ms, sample_rate)

    if last_active_frame is None:
        rms_floor_frame = scan_start_frame + tail_keep_frames
    else:
        rms_floor_frame = last_active_frame + tail_keep_frames

    # Pembulatan CEILING untuk batas bawah WordBoundary agar kata terakhir tidak pernah terpotong
    word_end_frames_ceil = ticks_to_pcm_frames_ceil(max_word_end_ticks, sample_rate)
    word_floor_frame = word_end_frames_ceil + word_guard_frames

    candidate_frame = max(rms_floor_frame, word_floor_frame)
    min_allowed_frame = max(1, original_pcm_frames - max_trim_frames)
    trimmed_pcm_frames = min(original_pcm_frames, max(candidate_frame, min_allowed_frame))

    removed_frames = original_pcm_frames - trimmed_pcm_frames
    if removed_frames < min_effective_frames:
        return TrailingSilenceAnalysis(
            original_pcm_frames=original_pcm_frames,
            trimmed_pcm_frames=original_pcm_frames,
            trimmed_ms=0.0,
            trim_applied=False,
            policy_id=policy.policy_id,
            reason="below_min_effective_trim",
        )

    trimmed_ms = round((removed_frames / float(sample_rate)) * 1000.0, 2)
    return TrailingSilenceAnalysis(
        original_pcm_frames=original_pcm_frames,
        trimmed_pcm_frames=trimmed_pcm_frames,
        trimmed_ms=trimmed_ms,
        trim_applied=True,
        policy_id=policy.policy_id,
        reason="trimmed",
    )


def apply_linear_fade_out_pcm_s16le(
    pcm_bytes: bytes,
    *,
    channels: int = CANONICAL_PCM_CHANNELS,
) -> bytes:
    """Menerapkan micro fade-out linear pada buffer PCM 16-bit LE tanpa clipping."""
    frame_bytes = channels * CANONICAL_PCM_SAMPLE_WIDTH_BYTES
    num_frames = len(pcm_bytes) // frame_bytes
    if num_frames <= 1:
        return pcm_bytes

    out = bytearray(pcm_bytes)
    denom = float(num_frames)
    for k in range(num_frames):
        gain = (num_frames - 1 - k) / denom
        off = k * frame_bytes
        for ch in range(channels):
            sample_off = off + ch * CANONICAL_PCM_SAMPLE_WIDTH_BYTES
            val = struct.unpack_from("<h", out, sample_off)[0]
            faded = int(round(val * gain))
            faded = max(-32768, min(32767, faded))
            struct.pack_into("<h", out, sample_off, faded)
    return bytes(out)


# =============================================================================
# Safe Leading-Silence Trimming Policy & Analysis (Increment 3.6M-G-H2A)
# =============================================================================

DEFAULT_HEAD_KEEP_MS = 30
DEFAULT_HEAD_WORD_GUARD_MS = 25
DEFAULT_MICRO_FADE_IN_MS = 5


@dataclass(frozen=True)
class LeadingSilenceTrimPolicy:
    """Kebijakan deterministik fail-closed pemangkasan leading silence per channel."""

    policy_id: str
    silence_rms_threshold: float
    head_keep_ms: int
    head_word_guard_ms: int
    max_trim_ms: int
    max_scan_ms: int
    window_ms: int = DEFAULT_TRIM_WINDOW_MS
    min_effective_trim_ms: int = DEFAULT_MIN_EFFECTIVE_TRIM_MS
    fade_in_ms: int = DEFAULT_MICRO_FADE_IN_MS
    skip_trim: bool = False


@dataclass(frozen=True)
class LeadingSilenceAnalysis:
    """Hasil analisis pemangkasan leading silence yang deterministik & fail-closed."""

    original_pcm_frames: int
    lead_trimmed_frames: int
    lead_trimmed_ms: float
    trim_applied: bool
    policy_id: str
    reason: str


def resolve_leading_silence_policy(channel_slug: str) -> LeadingSilenceTrimPolicy:
    """Menentukan policy leading-silence (aktif khusus Distriklol; LunaVault/legacy skip)."""
    clean_channel = (channel_slug or "").strip().lower()
    if clean_channel == "distriklol":
        return LeadingSilenceTrimPolicy(
            policy_id="distriklol:safe_leading",
            silence_rms_threshold=180.0,
            head_keep_ms=DEFAULT_HEAD_KEEP_MS,
            head_word_guard_ms=DEFAULT_HEAD_WORD_GUARD_MS,
            max_trim_ms=450,
            max_scan_ms=600,
            window_ms=DEFAULT_TRIM_WINDOW_MS,
            min_effective_trim_ms=DEFAULT_MIN_EFFECTIVE_TRIM_MS,
            fade_in_ms=DEFAULT_MICRO_FADE_IN_MS,
            skip_trim=False,
        )

    return LeadingSilenceTrimPolicy(
        policy_id=f"{clean_channel or 'default'}:leading_disabled",
        silence_rms_threshold=180.0,
        head_keep_ms=DEFAULT_HEAD_KEEP_MS,
        head_word_guard_ms=DEFAULT_HEAD_WORD_GUARD_MS,
        max_trim_ms=0,
        max_scan_ms=0,
        window_ms=DEFAULT_TRIM_WINDOW_MS,
        min_effective_trim_ms=DEFAULT_MIN_EFFECTIVE_TRIM_MS,
        fade_in_ms=0,
        skip_trim=True,
    )


def analyze_leading_silence_trim(
    wav_path: Path,
    *,
    original_pcm_frames: int,
    local_timestamps: Sequence[WordTimestamp],
    policy: LeadingSilenceTrimPolicy,
    sample_rate: int = CANONICAL_PCM_SAMPLE_RATE,
    channels: int = CANONICAL_PCM_CHANNELS,
) -> LeadingSilenceAnalysis:
    """Menganalisis kepala WAV (terbatas `max_scan_ms`) untuk menentukan `lead_trimmed_frames`.

    Dual safety ceiling (fail-closed):
    - `first_active_frame - head_keep_frames` (minimal 30 ms sebelum transien aktif)
    - `first_word_offset_frames - head_word_guard_frames` (minimal 25 ms sebelum kata pertama)
    - Tidak pernah menghasilkan nilai negatif atau `lead_trim_ticks > min_word_offset_ticks`.
    """
    if policy.skip_trim or policy.max_trim_ms <= 0 or policy.max_scan_ms <= 0:
        return LeadingSilenceAnalysis(
            original_pcm_frames=original_pcm_frames,
            lead_trimmed_frames=0,
            lead_trimmed_ms=0.0,
            trim_applied=False,
            policy_id=policy.policy_id,
            reason="skip_policy",
        )

    max_word_end_ticks = _validate_local_timestamps_for_trim(
        local_timestamps, original_pcm_frames, sample_rate
    )
    if max_word_end_ticks is None:
        return LeadingSilenceAnalysis(
            original_pcm_frames=original_pcm_frames,
            lead_trimmed_frames=0,
            lead_trimmed_ms=0.0,
            trim_applied=False,
            policy_id=policy.policy_id,
            reason="untrusted_or_empty_timestamps",
        )

    min_word_offset_ticks = min(wt.offset_ticks for wt in local_timestamps)
    window_frames = max(1, pause_ms_to_pcm_frames(policy.window_ms, sample_rate))
    max_scan_frames = min(
        original_pcm_frames, pause_ms_to_pcm_frames(policy.max_scan_ms, sample_rate)
    )
    if max_scan_frames < window_frames:
        return LeadingSilenceAnalysis(
            original_pcm_frames=original_pcm_frames,
            lead_trimmed_frames=0,
            lead_trimmed_ms=0.0,
            trim_applied=False,
            policy_id=policy.policy_id,
            reason="segment_too_short",
        )

    with wave.open(str(wav_path), "rb") as wf:
        wf.setpos(0)
        raw = wf.readframes(max_scan_frames)

    frame_bytes = channels * CANONICAL_PCM_SAMPLE_WIDTH_BYTES
    actual_read_frames = len(raw) // frame_bytes
    if actual_read_frames < window_frames:
        return LeadingSilenceAnalysis(
            original_pcm_frames=original_pcm_frames,
            lead_trimmed_frames=0,
            lead_trimmed_ms=0.0,
            trim_applied=False,
            policy_id=policy.policy_id,
            reason="short_head_read",
        )

    samples = array.array("h")
    samples.frombytes(raw[: actual_read_frames * frame_bytes])
    if sys.byteorder != "little":
        samples.byteswap()

    first_active_frame: int | None = None
    threshold_sq = float(policy.silence_rms_threshold) ** 2
    num_windows = (actual_read_frames + window_frames - 1) // window_frames

    for w_idx in range(num_windows):
        w_start = w_idx * window_frames
        w_end = min(actual_read_frames, w_start + window_frames)
        win_len = w_end - w_start
        if win_len <= 0:
            continue

        sample_start = w_start * channels
        sample_end = w_end * channels
        sq_sum = 0.0
        for s in samples[sample_start:sample_end]:
            sq_sum += s * s
        mean_energy = sq_sum / float(win_len * channels)
        if mean_energy >= threshold_sq:
            first_active_frame = w_start
            break

    # Fail-closed: jika tidak ditemukan sinyal aktif dalam area scan kepala (mis. speech sangat pelan)
    if first_active_frame is None:
        return LeadingSilenceAnalysis(
            original_pcm_frames=original_pcm_frames,
            lead_trimmed_frames=0,
            lead_trimmed_ms=0.0,
            trim_applied=False,
            policy_id=policy.policy_id,
            reason="no_active_signal_in_head_scan",
        )

    if first_active_frame == 0:
        return LeadingSilenceAnalysis(
            original_pcm_frames=original_pcm_frames,
            lead_trimmed_frames=0,
            lead_trimmed_ms=0.0,
            trim_applied=False,
            policy_id=policy.policy_id,
            reason="active_signal_at_start",
        )

    head_keep_frames = pause_ms_to_pcm_frames(policy.head_keep_ms, sample_rate)
    head_word_guard_frames = pause_ms_to_pcm_frames(policy.head_word_guard_ms, sample_rate)
    max_trim_frames = pause_ms_to_pcm_frames(policy.max_trim_ms, sample_rate)
    min_effective_frames = pause_ms_to_pcm_frames(policy.min_effective_trim_ms, sample_rate)

    rms_ceiling = max(0, first_active_frame - head_keep_frames)
    first_word_frames_floor = ticks_to_pcm_frames_floor(min_word_offset_ticks, sample_rate)
    word_ceiling = max(0, first_word_frames_floor - head_word_guard_frames)

    candidate_frames = max(0, min(rms_ceiling, word_ceiling, max_trim_frames))

    # Pastikan konversi ticks tidak pernah melebihi min_word_offset_ticks (jaminan offset >= 0)
    while candidate_frames > 0 and pcm_frames_to_ticks(candidate_frames, sample_rate) > min_word_offset_ticks:
        candidate_frames -= 1

    if candidate_frames < min_effective_frames:
        return LeadingSilenceAnalysis(
            original_pcm_frames=original_pcm_frames,
            lead_trimmed_frames=0,
            lead_trimmed_ms=0.0,
            trim_applied=False,
            policy_id=policy.policy_id,
            reason="below_min_effective_trim",
        )

    lead_trimmed_ms = round((candidate_frames / float(sample_rate)) * 1000.0, 2)
    return LeadingSilenceAnalysis(
        original_pcm_frames=original_pcm_frames,
        lead_trimmed_frames=candidate_frames,
        lead_trimmed_ms=lead_trimmed_ms,
        trim_applied=True,
        policy_id=policy.policy_id,
        reason="trimmed",
    )


def apply_linear_fade_in_pcm_s16le(
    pcm_bytes: bytes,
    *,
    channels: int = CANONICAL_PCM_CHANNELS,
) -> bytes:
    """Menerapkan micro fade-in linear pada buffer PCM 16-bit LE tanpa clipping."""
    frame_bytes = channels * CANONICAL_PCM_SAMPLE_WIDTH_BYTES
    num_frames = len(pcm_bytes) // frame_bytes
    if num_frames <= 1:
        return pcm_bytes

    out = bytearray(pcm_bytes)
    denom = float(num_frames)
    for k in range(num_frames):
        gain = k / denom
        off = k * frame_bytes
        for ch in range(channels):
            sample_off = off + ch * CANONICAL_PCM_SAMPLE_WIDTH_BYTES
            val = struct.unpack_from("<h", out, sample_off)[0]
            faded = int(round(val * gain))
            faded = max(-32768, min(32767, faded))
            struct.pack_into("<h", out, sample_off, faded)
    return bytes(out)


def read_canonical_wav_frame_count(
    wav_path: Path,
    *,
    expected_sample_rate: int = CANONICAL_PCM_SAMPLE_RATE,
    expected_channels: int = CANONICAL_PCM_CHANNELS,
    expected_sample_width: int = CANONICAL_PCM_SAMPLE_WIDTH_BYTES,
) -> int:
    """Membaca jumlah PCM frames eksak dari file WAV kanonik dan memvalidasi parameternya."""
    if not wav_path.exists() or not wav_path.is_file() or wav_path.stat().st_size <= 0:
        raise PermanentJobError(f"Canonical WAV file missing or empty: {wav_path.name}")
    try:
        with wave.open(str(wav_path), "rb") as wf:
            channels = wf.getnchannels()
            sampwidth = wf.getsampwidth()
            framerate = wf.getframerate()
            nframes = wf.getnframes()
    except (wave.Error, OSError) as exc:
        raise PermanentJobError(
            f"Failed to read canonical WAV header for {wav_path.name}: {exc}"
        ) from exc

    if channels != expected_channels:
        raise PermanentJobError(
            f"Unexpected WAV channel count in {wav_path.name}: {channels} != {expected_channels}."
        )
    if sampwidth != expected_sample_width:
        raise PermanentJobError(
            f"Unexpected WAV sample width in {wav_path.name}: {sampwidth} != {expected_sample_width}."
        )
    if framerate != expected_sample_rate:
        raise PermanentJobError(
            f"Unexpected WAV sample rate in {wav_path.name}: {framerate} != {expected_sample_rate}."
        )
    if nframes <= 0:
        raise PermanentJobError(f"Canonical WAV file has 0 audio frames: {wav_path.name}")
    return int(nframes)


# =============================================================================
# A. SegmentSynthesisOrchestrator
# =============================================================================


@dataclass(frozen=True)
class SynthesizedSegment:
    """Hasil sintesis tervalidasi untuk satu `DirectedSpeechSegment`."""

    segment: DirectedSpeechSegment
    synthesis: ProviderSynthesisResult
    attempts_used: int


class SegmentSynthesisOrchestrator:
    """Menyintesis `DirectedSpeechSegment` secara sekuensial dengan retry terbatas.

    Jaminan:
    - Mengunci tepat 1 `provider_name` dan 1 `voice_id` untuk seluruh episode.
    - Tidak pernah mengembalikan hasil parsial.
    - Pemilik tunggal (single owner) retry per segmen dengan batas eksplisit
      (`max_retries <= MAX_ALLOWED_SEGMENT_RETRIES`), jeda pacing antarsegmen,
      dan exponential backoff terukur khusus untuk `NoAudioReceived` transient.
    """

    def __init__(
        self,
        *,
        registry: TtsProviderRegistry,
        max_retries: int = DEFAULT_MAX_SEGMENT_RETRIES,
        retry_backoff_base_sec: float = DEFAULT_RETRY_BACKOFF_BASE_SEC,
        inter_segment_pacing_sec: float = DEFAULT_INTER_SEGMENT_PACING_SEC,
        sleep_fn: Callable[[float], None] = time.sleep,
        clock_fn: Callable[[], float] = time.monotonic,
    ) -> None:
        if max_retries < 0 or max_retries > MAX_ALLOWED_SEGMENT_RETRIES:
            raise PermanentJobError(
                f"max_retries must be between 0 and {MAX_ALLOWED_SEGMENT_RETRIES}."
            )
        pacing = _require_finite_float(inter_segment_pacing_sec, "inter_segment_pacing_sec")
        if pacing < 0.0 or pacing > MAX_INTER_SEGMENT_PACING_SEC:
            raise PermanentJobError(
                f"inter_segment_pacing_sec must be between 0.0 and {MAX_INTER_SEGMENT_PACING_SEC}."
            )
        self._registry = registry
        self._max_retries = int(max_retries)
        self._retry_backoff_base_sec = max(0.0, float(retry_backoff_base_sec))
        self._inter_segment_pacing_sec = pacing
        self._sleep_fn = sleep_fn
        self._clock_fn = clock_fn

    def _compute_retry_backoff_sec(self, exc: BaseException, attempt: int) -> float:
        if self._retry_backoff_base_sec <= 0.0:
            return 0.0
        if is_no_audio_received_error(exc):
            base = max(self._retry_backoff_base_sec, DEFAULT_NO_AUDIO_BACKOFF_BASE_SEC)
            return min(MAX_RETRY_BACKOFF_SEC, base * (2 ** max(0, attempt - 1)))
        return min(MAX_RETRY_BACKOFF_SEC, self._retry_backoff_base_sec * attempt)

    def synthesize_segments(
        self,
        segments: Sequence[DirectedSpeechSegment],
        *,
        work_dir: Path,
        total_timeout_sec: float = 120.0,
        check_lease: Callable[[], None] | None = None,
        cancel_event: threading.Event | None = None,
        log: Callable[[str], None] | None = None,
    ) -> list[SynthesizedSegment]:
        """Menyintesis seluruh segmen secara berurutan ke `work_dir/segments/`."""
        if not segments:
            raise PermanentJobError("Cannot synthesize an empty segment list.")

        # 1. Kunci 1 provider & 1 voice_id (cegah pencampuran suara lintas provider/aktor)
        first_identity = segments[0].voice_identity
        locked_provider = first_identity.provider_name.strip().lower()
        locked_voice_id = first_identity.voice_id.strip()
        locked_channel = first_identity.channel_slug.strip().lower()

        for seg in segments:
            ident = seg.voice_identity
            if ident.provider_name.strip().lower() != locked_provider:
                raise PermanentJobError(
                    "Mixed TTS providers detected within a single episode batch "
                    f"('{locked_provider}' vs '{ident.provider_name}')."
                )
            if ident.voice_id.strip() != locked_voice_id:
                raise PermanentJobError(
                    "Mixed voice_id detected within a single episode batch "
                    f"('{locked_voice_id}' vs '{ident.voice_id}')."
                )
            if ident.channel_slug.strip().lower() != locked_channel:
                raise PermanentJobError(
                    "Mixed channel_slug detected within a single episode batch."
                )

        adapter = self._registry.get_adapter(locked_provider)
        require_ts = adapter.capabilities.supports_word_timestamps

        segments_dir = safe_resolve_child_path(work_dir, "segments")
        segments_dir.mkdir(parents=True, exist_ok=True)

        deadline = self._clock_fn() + max(1.0, float(total_timeout_sec))
        results: list[SynthesizedSegment] = []

        for seg_pos, seg in enumerate(segments):
            _check_abort_signals(check_lease=check_lease, cancel_event=cancel_event)
            if seg_pos > 0 and self._inter_segment_pacing_sec > 0.0:
                remaining_for_pacing = deadline - self._clock_fn()
                if remaining_for_pacing <= 0.0:
                    raise JobTimeoutError(
                        f"Total synthesis timeout exceeded before segment {seg.index}."
                    )
                self._sleep_fn(min(self._inter_segment_pacing_sec, remaining_for_pacing))
                _check_abort_signals(check_lease=check_lease, cancel_event=cancel_event)
            validated_identity = adapter.validate_config(seg.voice_identity)

            max_attempts = 1 + self._max_retries
            last_retryable_exc: Exception | None = None
            synth_result: ProviderSynthesisResult | None = None
            attempts_used = 0

            for attempt in range(1, max_attempts + 1):
                _check_abort_signals(check_lease=check_lease, cancel_event=cancel_event)
                remaining_sec = deadline - self._clock_fn()
                if remaining_sec <= 0.0:
                    raise JobTimeoutError(
                        f"Total synthesis timeout exceeded before segment {seg.index}."
                    )

                attempt_timeout = min(35.0, remaining_sec)
                attempt_path = safe_resolve_child_path(
                    segments_dir, f"seg_{seg.index:02d}_attempt_{attempt}.raw"
                )
                attempt_path.unlink(missing_ok=True)
                attempts_used = attempt

                try:
                    raw_res = adapter.synthesize(
                        TtsSynthesisRequest(
                            script_text=seg.text,
                            output_path=attempt_path,
                            voice_identity=validated_identity,
                            timeout_sec=attempt_timeout,
                        )
                    )
                    validated_res = validate_synthesis_result(
                        raw_res,
                        require_word_timestamps=require_ts,
                    )
                    synth_result = validated_res
                    break
                except (PermanentJobError, LeaseLostError):
                    attempt_path.unlink(missing_ok=True)
                    raise
                except (JobTimeoutError, RetryableJobError) as exc:
                    attempt_path.unlink(missing_ok=True)
                    last_retryable_exc = exc
                    if attempt < max_attempts:
                        if log is not None:
                            log(
                                f"Segment {seg.index} attempt {attempt}/{max_attempts} failed "
                                f"({type(exc).__name__}); retrying..."
                            )
                        backoff = self._compute_retry_backoff_sec(exc, attempt)
                        if backoff > 0.0:
                            remaining_for_backoff = deadline - self._clock_fn()
                            if remaining_for_backoff <= 0.0:
                                raise JobTimeoutError(
                                    f"Total synthesis timeout exceeded before retry backoff for segment {seg.index}."
                                ) from exc
                            _check_abort_signals(
                                check_lease=check_lease, cancel_event=cancel_event
                            )
                            self._sleep_fn(min(backoff, remaining_for_backoff))
                            _check_abort_signals(
                                check_lease=check_lease, cancel_event=cancel_event
                            )
                            if deadline - self._clock_fn() <= 0.0:
                                raise JobTimeoutError(
                                    f"Total synthesis timeout exceeded after retry backoff for segment {seg.index}."
                                ) from exc
                    else:
                        raise exc
                except Exception as exc:
                    attempt_path.unlink(missing_ok=True)
                    raise RetryableJobError(
                        f"Unexpected error synthesizing segment {seg.index} ({type(exc).__name__})."
                    ) from exc

            if synth_result is None:
                if last_retryable_exc is not None:
                    raise last_retryable_exc
                raise RetryableJobError(f"Segment {seg.index} synthesis failed.")

            results.append(
                SynthesizedSegment(
                    segment=seg,
                    synthesis=synth_result,
                    attempts_used=attempts_used,
                )
            )

        return results


# =============================================================================
# B. AudioAssembler
# =============================================================================


@dataclass(frozen=True)
class AssembledSegmentTiming:
    """Metadata timing eksak (berbasis integer PCM frames) untuk 1 segmen tergabung."""

    segment_index: int
    delivery_style: str
    pcm_frames: int
    silence_frames: int
    pause_after_ms: int
    wav_duration_sec: float
    local_timestamps: tuple[WordTimestamp, ...]
    original_pcm_frames: int = 0
    trimmed_pcm_frames: int = 0
    trimmed_ms: float = 0.0
    trim_applied: bool = False
    trim_policy_id: str = "none"
    fade_applied: bool = False
    trim_analysis_sec: float = 0.0
    speaker: str | None = None
    turn_index: int | None = None
    lead_trimmed_frames: int = 0
    lead_trimmed_ms: float = 0.0
    lead_trim_applied: bool = False
    fade_in_applied: bool = False


@dataclass(frozen=True)
class AssembledAudioResult:
    """Hasil assembly lokal (WAV intermediate + voiceover.mp3 + final_audio.mp3)."""

    assembled_wav_path: Path
    voiceover_path: Path
    final_audio_path: Path
    voiceover_meta: AudioProbeMetadata
    final_meta: AudioProbeMetadata
    sample_rate: int
    total_pcm_frames: int
    assembled_wav_duration_sec: float
    segment_timings: tuple[AssembledSegmentTiming, ...]
    stage_timings_sec: Mapping[str, float] = field(default_factory=dict)


class AudioAssembler:
    """Menggabungkan segmen suara melalui PCM WAV intermediate + silence eksak.

    Catatan teknis:
    - Decoding MP3 ke PCM WAV tidak diasumsikan otomatis menghilangkan 100% encoder
      delay/padding apabila stream provider tidak membawa header gapless lengkap;
      pengujian deviasi transien & durasi disediakan secara terpisah di test suite.
    - Concatenation dilakukan streaming chunk 64 KB via modul `wave` agar penggunaan
      RAM Python tetap rendah dan deterministik.
    """

    def __init__(
        self,
        *,
        ffmpeg_bin: str = "ffmpeg",
        ffprobe_bin: str = "ffprobe",
        runner: SubprocessRunner = subprocess.run,
        sample_rate: int = CANONICAL_PCM_SAMPLE_RATE,
        channels: int = CANONICAL_PCM_CHANNELS,
        cleanup_raw_after_decode: bool = True,
        enable_trailing_silence_trim: bool = True,
        enable_leading_silence_trim: bool = True,
    ) -> None:
        self._ffmpeg_bin = ffmpeg_bin
        self._ffprobe_bin = ffprobe_bin
        self._runner = runner
        self._sample_rate = int(sample_rate)
        self._channels = int(channels)
        self._cleanup_raw_after_decode = bool(cleanup_raw_after_decode)
        self._enable_trailing_silence_trim = bool(enable_trailing_silence_trim)
        self._enable_leading_silence_trim = bool(enable_leading_silence_trim)

    def assemble(
        self,
        synthesized_segments: Sequence[SynthesizedSegment],
        *,
        work_dir: Path,
        voiceover_path: Path,
        final_audio_path: Path,
        sfx_path: Path | None = None,
        require_word_timestamps: bool = True,
        timeout_sec: float = 180.0,
        check_lease: Callable[[], None] | None = None,
        cancel_event: threading.Event | None = None,
    ) -> AssembledAudioResult:
        if not synthesized_segments:
            raise PermanentJobError("Cannot assemble an empty list of synthesized segments.")

        stage_timings: dict[str, float] = {}
        assembly_dir = safe_resolve_child_path(work_dir, "assembly")
        assembly_dir.mkdir(parents=True, exist_ok=True)
        assembled_wav_path = safe_resolve_child_path(assembly_dir, "assembled_vo.wav")

        # 1. Decode setiap segmen ke PCM WAV kanonik & ukur integer frames eksak
        t_decode_start = time.perf_counter()
        decoded_items: list[tuple[Path, AssembledSegmentTiming, int, int]] = []
        last_pos = len(synthesized_segments) - 1
        per_seg_timeout = min(60.0, max(10.0, float(timeout_sec) * 0.35))
        total_trim_analysis_sec = 0.0

        for pos, item in enumerate(synthesized_segments):
            _check_abort_signals(check_lease=check_lease, cancel_event=cancel_event)
            seg_wav_path = safe_resolve_child_path(
                assembly_dir, f"seg_{item.segment.index:02d}.wav"
            )
            decode_audio_to_pcm_wav(
                input_path=item.synthesis.audio_path,
                output_wav_path=seg_wav_path,
                sample_rate=self._sample_rate,
                channels=self._channels,
                ffmpeg_bin=self._ffmpeg_bin,
                timeout_sec=per_seg_timeout,
                runner=self._runner,
            )
            wav_probe = probe_audio(
                seg_wav_path,
                ffprobe_bin=self._ffprobe_bin,
                runner=self._runner,
            )
            if wav_probe.sample_rate != self._sample_rate or wav_probe.channels != self._channels:
                raise PermanentJobError(
                    f"Decoded WAV {seg_wav_path.name} does not match canonical format "
                    f"({wav_probe.sample_rate}Hz/{wav_probe.channels}ch)."
                )

            original_pcm_frames = read_canonical_wav_frame_count(
                seg_wav_path,
                expected_sample_rate=self._sample_rate,
                expected_channels=self._channels,
                expected_sample_width=CANONICAL_PCM_SAMPLE_WIDTH_BYTES,
            )
            original_wav_dur = original_pcm_frames / float(self._sample_rate)

            # Validasi timestamp lokal segmen terhadap durasi WAV asli
            validate_synthesis_result(
                item.synthesis,
                require_word_timestamps=require_word_timestamps,
                max_audio_duration_sec=original_wav_dur,
            )

            # Analisis trailing & leading silence hybrid (fail-closed, integer frames)
            t_trim0 = time.perf_counter()
            if self._enable_trailing_silence_trim:
                trim_policy = resolve_trailing_silence_policy(
                    item.segment.voice_identity.channel_slug,
                    item.segment.delivery_style,
                    is_last_segment=(pos == last_pos),
                )
                trim_analysis = analyze_trailing_silence_trim(
                    seg_wav_path,
                    original_pcm_frames=original_pcm_frames,
                    local_timestamps=item.synthesis.timestamps,
                    policy=trim_policy,
                    sample_rate=self._sample_rate,
                    channels=self._channels,
                )
                tail_end_frame = trim_analysis.trimmed_pcm_frames
                trimmed_ms = trim_analysis.trimmed_ms
                trim_applied = trim_analysis.trim_applied
                trim_policy_id = trim_analysis.policy_id
                fade_out_candidate = (
                    pause_ms_to_pcm_frames(trim_policy.fade_out_ms, self._sample_rate)
                    if trim_applied and trim_policy.fade_out_ms > 0
                    else 0
                )
            else:
                tail_end_frame = original_pcm_frames
                trimmed_ms = 0.0
                trim_applied = False
                trim_policy_id = "disabled"
                fade_out_candidate = 0

            if self._enable_leading_silence_trim:
                lead_policy = resolve_leading_silence_policy(
                    item.segment.voice_identity.channel_slug
                )
                lead_analysis = analyze_leading_silence_trim(
                    seg_wav_path,
                    original_pcm_frames=original_pcm_frames,
                    local_timestamps=item.synthesis.timestamps,
                    policy=lead_policy,
                    sample_rate=self._sample_rate,
                    channels=self._channels,
                )
                lead_trimmed_frames = lead_analysis.lead_trimmed_frames
                lead_trimmed_ms = lead_analysis.lead_trimmed_ms
                lead_trim_applied = lead_analysis.trim_applied
                fade_in_candidate = (
                    pause_ms_to_pcm_frames(lead_policy.fade_in_ms, self._sample_rate)
                    if lead_trim_applied and lead_policy.fade_in_ms > 0
                    else 0
                )
            else:
                lead_trimmed_frames = 0
                lead_trimmed_ms = 0.0
                lead_trim_applied = False
                fade_in_candidate = 0

            # Guard: pastikan segmen efektif tetap positif setelah leading + trailing trim
            if lead_trimmed_frames >= tail_end_frame:
                lead_trimmed_frames = 0
                lead_trimmed_ms = 0.0
                lead_trim_applied = False
                fade_in_candidate = 0

            effective_pcm_frames = tail_end_frame - lead_trimmed_frames
            effective_fade_in_frames = (
                fade_in_candidate
                if (
                    fade_in_candidate > 1
                    and effective_pcm_frames > fade_in_candidate * 2
                )
                else 0
            )
            effective_fade_frames = (
                fade_out_candidate
                if (
                    fade_out_candidate > 1
                    and effective_pcm_frames - effective_fade_in_frames > fade_out_candidate * 2
                )
                else 0
            )

            seg_trim_sec = time.perf_counter() - t_trim0
            total_trim_analysis_sec += seg_trim_sec
            effective_wav_dur = effective_pcm_frames / float(self._sample_rate)

            # Validasi ulang WordBoundary lokal (setelah koreksi offset leading) terhadap durasi efektif
            if trim_applied or lead_trim_applied:
                lead_trim_ticks_check = pcm_frames_to_ticks(
                    lead_trimmed_frames, self._sample_rate
                )
                max_effective_end_ticks = pcm_frames_to_ticks(
                    effective_pcm_frames, self._sample_rate
                ) + int(round(TIMESTAMP_AUDIO_DURATION_TOLERANCE_SEC * TICKS_PER_SECOND))
                for wt in item.synthesis.timestamps:
                    adj_off = wt.offset_ticks - lead_trim_ticks_check
                    if adj_off < 0:
                        raise PermanentJobError(
                            f"Leading trim ({lead_trimmed_frames} frames) exceeded first word "
                            f"offset in segment {item.segment.index}."
                        )
                    if adj_off + wt.duration_ticks > max_effective_end_ticks:
                        raise PermanentJobError(
                            f"Post-trim word timestamp exceeded effective duration in segment "
                            f"{item.segment.index}."
                        )

            pause_ms = 0 if pos == last_pos else max(0, int(item.segment.pause_after_ms))
            silence_frames = pause_ms_to_pcm_frames(pause_ms, self._sample_rate)

            decoded_items.append(
                (
                    seg_wav_path,
                    AssembledSegmentTiming(
                        segment_index=item.segment.index,
                        delivery_style=item.segment.delivery_style,
                        pcm_frames=effective_pcm_frames,
                        silence_frames=silence_frames,
                        pause_after_ms=pause_ms,
                        wav_duration_sec=round(effective_wav_dur, 6),
                        local_timestamps=item.synthesis.timestamps,
                        original_pcm_frames=original_pcm_frames,
                        trimmed_pcm_frames=effective_pcm_frames,
                        trimmed_ms=trimmed_ms,
                        trim_applied=trim_applied,
                        trim_policy_id=trim_policy_id,
                        fade_applied=effective_fade_frames > 0,
                        trim_analysis_sec=round(seg_trim_sec, 6),
                        speaker=item.segment.speaker,
                        turn_index=item.segment.turn_index,
                        lead_trimmed_frames=lead_trimmed_frames,
                        lead_trimmed_ms=lead_trimmed_ms,
                        lead_trim_applied=lead_trim_applied,
                        fade_in_applied=effective_fade_in_frames > 0,
                    ),
                    effective_fade_in_frames,
                    effective_fade_frames,
                )
            )

            if self._cleanup_raw_after_decode:
                try:
                    item.synthesis.audio_path.resolve().relative_to(work_dir.resolve())
                    item.synthesis.audio_path.unlink(missing_ok=True)
                except ValueError:
                    pass

        stage_timings["decode_segments_sec"] = round(time.perf_counter() - t_decode_start, 4)
        stage_timings["trim_analysis_total_sec"] = round(total_trim_analysis_sec, 5)

        # 2. Concat streaming PCM WAV (hanya `trimmed_pcm_frames`) + micro fade-out + silence eksak
        _check_abort_signals(check_lease=check_lease, cancel_event=cancel_event)
        t_concat_start = time.perf_counter()
        frame_bytes = self._channels * CANONICAL_PCM_SAMPLE_WIDTH_BYTES
        zero_chunk = b"\x00" * (WAV_STREAM_CHUNK_FRAMES * frame_bytes)
        total_pcm_frames = 0

        with wave.open(str(assembled_wav_path), "wb") as out_wf:
            out_wf.setnchannels(self._channels)
            out_wf.setsampwidth(CANONICAL_PCM_SAMPLE_WIDTH_BYTES)
            out_wf.setframerate(self._sample_rate)

            for seg_wav_path, timing, fade_in_frames, fade_frames in decoded_items:
                with wave.open(str(seg_wav_path), "rb") as in_wf:
                    if timing.lead_trimmed_frames > 0:
                        in_wf.setpos(timing.lead_trimmed_frames)

                    if fade_in_frames > 0:
                        head_data = in_wf.readframes(fade_in_frames)
                        if len(head_data) != fade_in_frames * frame_bytes:
                            raise PermanentJobError(
                                f"Unexpected EOF while applying fade-in to {seg_wav_path.name}."
                            )
                        out_wf.writeframesraw(
                            apply_linear_fade_in_pcm_s16le(
                                head_data, channels=self._channels
                            )
                        )

                    body_frames = timing.pcm_frames - fade_in_frames - fade_frames
                    remaining_body = body_frames
                    while remaining_body > 0:
                        to_read = min(WAV_STREAM_CHUNK_FRAMES, remaining_body)
                        data = in_wf.readframes(to_read)
                        if not data:
                            raise PermanentJobError(
                                f"Unexpected EOF while streaming {seg_wav_path.name}."
                            )
                        out_wf.writeframesraw(data)
                        remaining_body -= to_read

                    if fade_frames > 0:
                        tail_data = in_wf.readframes(fade_frames)
                        if len(tail_data) != fade_frames * frame_bytes:
                            raise PermanentJobError(
                                f"Unexpected EOF while applying fade-out to {seg_wav_path.name}."
                            )
                        out_wf.writeframesraw(
                            apply_linear_fade_out_pcm_s16le(
                                tail_data, channels=self._channels
                            )
                        )
                total_pcm_frames += timing.pcm_frames

                remaining_sil = timing.silence_frames
                while remaining_sil > 0:
                    to_write = min(WAV_STREAM_CHUNK_FRAMES, remaining_sil)
                    if to_write == WAV_STREAM_CHUNK_FRAMES:
                        out_wf.writeframesraw(zero_chunk)
                    else:
                        out_wf.writeframesraw(b"\x00" * (to_write * frame_bytes))
                    remaining_sil -= to_write
                total_pcm_frames += timing.silence_frames

        verified_total_frames = read_canonical_wav_frame_count(
            assembled_wav_path,
            expected_sample_rate=self._sample_rate,
            expected_channels=self._channels,
            expected_sample_width=CANONICAL_PCM_SAMPLE_WIDTH_BYTES,
        )
        if verified_total_frames != total_pcm_frames:
            raise PermanentJobError(
                f"Assembled WAV frame mismatch: expected {total_pcm_frames}, "
                f"got {verified_total_frames}."
            )
        assembled_wav_duration_sec = round(total_pcm_frames / float(self._sample_rate), 6)
        stage_timings["concat_wav_sec"] = round(time.perf_counter() - t_concat_start, 4)

        # 3. Encode assembled_vo.wav -> voiceover.mp3 (pre-SFX canonical MP3)
        _check_abort_signals(check_lease=check_lease, cancel_event=cancel_event)
        t_enc_start = time.perf_counter()
        encode_wav_to_mp3(
            input_wav_path=assembled_wav_path,
            output_mp3_path=voiceover_path,
            sample_rate=self._sample_rate,
            channels=self._channels,
            bitrate="192k",
            ffmpeg_bin=self._ffmpeg_bin,
            timeout_sec=min(120.0, float(timeout_sec) * 0.4),
            runner=self._runner,
        )
        voiceover_meta = probe_audio(
            voiceover_path,
            ffprobe_bin=self._ffprobe_bin,
            runner=self._runner,
        )
        stage_timings["encode_voiceover_mp3_sec"] = round(
            time.perf_counter() - t_enc_start, 4
        )

        # 4. Loudnorm + optional SFX -> final_audio.mp3 (kontrak produksi lama)
        _check_abort_signals(check_lease=check_lease, cancel_event=cancel_event)
        t_mix_start = time.perf_counter()
        process_and_mix_audio(
            voiceover_path=voiceover_path,
            output_path=final_audio_path,
            voiceover_duration_sec=voiceover_meta.duration_sec,
            sfx_path=sfx_path,
            ffmpeg_bin=self._ffmpeg_bin,
            timeout_sec=min(180.0, float(timeout_sec) * 0.5),
            runner=self._runner,
        )
        final_meta = probe_audio(
            final_audio_path,
            ffprobe_bin=self._ffprobe_bin,
            runner=self._runner,
        )
        stage_timings["loudnorm_final_mp3_sec"] = round(
            time.perf_counter() - t_mix_start, 4
        )

        return AssembledAudioResult(
            assembled_wav_path=assembled_wav_path,
            voiceover_path=voiceover_path,
            final_audio_path=final_audio_path,
            voiceover_meta=voiceover_meta,
            final_meta=final_meta,
            sample_rate=self._sample_rate,
            total_pcm_frames=total_pcm_frames,
            assembled_wav_duration_sec=assembled_wav_duration_sec,
            segment_timings=tuple(t for _, t, _, _ in decoded_items),
            stage_timings_sec=stage_timings,
        )


# =============================================================================
# C. TimestampReconstructor (Integer PCM Frames & Integer 100-ns Ticks)
# =============================================================================


@dataclass(frozen=True)
class SpeakerSegmentTiming:
    """Verified visual speaker interval reconstructed strictly from integer PCM frame offsets."""

    speaker: str
    start_sec: float
    end_sec: float
    verified: bool = True

    def to_dict(self) -> dict[str, Any]:
        return {
            "speaker": self.speaker,
            "startSec": self.start_sec,
            "endSec": self.end_sec,
            "verified": self.verified,
        }


@dataclass(frozen=True)
class ReconstructedTimestamps:
    """Hasil rekonstruksi timestamp global bebas drift floating-point."""

    words: tuple[WordTimestamp, ...]
    has_word_timestamps: bool
    total_pcm_frames: int
    sample_rate: int
    speaker_segments: tuple[SpeakerSegmentTiming, ...] = ()


class TimestampReconstructor:
    """Mengubah timestamp lokal segmen menjadi timestamp global berbasis integer ticks/frames.

    Aturan presisi:
    - Seluruh akumulasi posisi segmen memakai `cumulative_pcm_frames: int`.
    - Offset kata memakai `w.offset_ticks: int` dan `w.duration_ticks: int`
      (TIDAK pernah menggunakan float `w.start_sec` / `w.end_sec` sebagai input).
    - Konversi ke detik (`start_sec`, `end_sec`, `duration_sec`) dilakukan hanya saat
      membentuk `WordTimestamp` akhir untuk `timestamps.json` v1.
    - Tidak pernah mengarang timestamp bila provider tidak mendukung word timestamps.
    """

    def reconstruct(
        self,
        segment_timings: Sequence[AssembledSegmentTiming],
        *,
        sample_rate: int = CANONICAL_PCM_SAMPLE_RATE,
        supports_word_timestamps: bool = True,
        max_audio_duration_sec: float | None = None,
    ) -> ReconstructedTimestamps:
        if not segment_timings:
            raise PermanentJobError("Cannot reconstruct timestamps for empty segments.")
        if sample_rate <= 0:
            raise PermanentJobError("sample_rate must be positive.")

        if not supports_word_timestamps:
            total_frames = sum(
                int(t.pcm_frames) + int(t.silence_frames) for t in segment_timings
            )
            return ReconstructedTimestamps(
                words=(),
                has_word_timestamps=False,
                total_pcm_frames=total_frames,
                sample_rate=int(sample_rate),
                speaker_segments=(),
            )

        reconstructed: list[WordTimestamp] = []
        raw_speaker_groups: list[list[Any]] = []
        cumulative_pcm_frames = 0
        prev_offset_ticks = -1
        prev_start_sec = -1.0
        has_open_visual_group = False

        for seg in segment_timings:
            pcm_frames = _require_int_not_bool(
                seg.pcm_frames, f"segment[{seg.segment_index}].pcm_frames"
            )
            silence_frames = _require_int_not_bool(
                seg.silence_frames, f"segment[{seg.segment_index}].silence_frames"
            )
            lead_trimmed_frames = _require_int_not_bool(
                seg.lead_trimmed_frames, f"segment[{seg.segment_index}].lead_trimmed_frames"
            )
            if pcm_frames <= 0:
                raise PermanentJobError(
                    f"Segment {seg.segment_index} has non-positive pcm_frames ({pcm_frames})."
                )
            if silence_frames < 0:
                raise PermanentJobError(
                    f"Segment {seg.segment_index} has negative silence_frames ({silence_frames})."
                )
            if lead_trimmed_frames < 0:
                raise PermanentJobError(
                    f"Segment {seg.segment_index} has negative lead_trimmed_frames ({lead_trimmed_frames})."
                )
            if not seg.local_timestamps:
                raise PermanentJobError(
                    f"Segment {seg.segment_index} missing word timestamps from provider "
                    "that declares supports_word_timestamps=True."
                )

            seg_start_frames = cumulative_pcm_frames
            seg_end_frames = cumulative_pcm_frames + pcm_frames
            segment_offset_ticks = pcm_frames_to_ticks(seg_start_frames, sample_rate)
            lead_trim_ticks = pcm_frames_to_ticks(lead_trimmed_frames, sample_rate)

            if seg.speaker is not None:
                clean_speaker = seg.speaker.strip().lower()
                if clean_speaker not in ALLOWED_TURN_SPEAKERS:
                    raise PermanentJobError(
                        f"Unsupported speaker metadata on segment {seg.segment_index}: {seg.speaker!r}."
                    )
                if clean_speaker in VISUAL_DISTRIKLOL_SPEAKERS:
                    if (
                        has_open_visual_group
                        and raw_speaker_groups
                        and seg.turn_index is not None
                        and raw_speaker_groups[-1][1] == seg.turn_index
                        and raw_speaker_groups[-1][0] == clean_speaker
                    ):
                        # Merge contiguous sub-segments belonging to the exact same DialogueTurn
                        raw_speaker_groups[-1][3] = seg_end_frames
                    else:
                        raw_speaker_groups.append(
                            [clean_speaker, seg.turn_index, seg_start_frames, seg_end_frames]
                        )
                        has_open_visual_group = True
                else:
                    # `narrator` advances PCM frames normally but never creates a visual speaker segment
                    has_open_visual_group = False
            else:
                has_open_visual_group = False

            for w_idx, wt in enumerate(seg.local_timestamps):
                word = wt.word.strip() if isinstance(wt.word, str) else ""
                if not word:
                    raise PermanentJobError(
                        f"Empty word text in segment {seg.segment_index} word[{w_idx}]."
                    )
                local_offset_ticks = _require_int_not_bool(
                    wt.offset_ticks,
                    f"segment[{seg.segment_index}].words[{w_idx}].offset_ticks",
                )
                local_duration_ticks = _require_int_not_bool(
                    wt.duration_ticks,
                    f"segment[{seg.segment_index}].words[{w_idx}].duration_ticks",
                )
                if local_offset_ticks < 0:
                    raise PermanentJobError(
                        f"Negative offset_ticks in segment {seg.segment_index} word[{w_idx}]."
                    )
                if local_duration_ticks <= 0:
                    raise PermanentJobError(
                        f"Non-positive duration_ticks in segment {seg.segment_index} word[{w_idx}]."
                    )

                adjusted_local_offset_ticks = local_offset_ticks - lead_trim_ticks
                if adjusted_local_offset_ticks < 0:
                    raise PermanentJobError(
                        f"Negative adjusted offset_ticks in segment {seg.segment_index} "
                        f"word[{w_idx}] ({local_offset_ticks} - {lead_trim_ticks} < 0)."
                    )

                global_offset_ticks = segment_offset_ticks + adjusted_local_offset_ticks
                global_duration_ticks = local_duration_ticks
                global_end_ticks = global_offset_ticks + global_duration_ticks

                if prev_offset_ticks >= 0 and global_offset_ticks < prev_offset_ticks:
                    raise PermanentJobError(
                        f"Out-of-order reconstructed offsetTicks at segment {seg.segment_index} "
                        f"word[{w_idx}] ({global_offset_ticks} < {prev_offset_ticks})."
                    )

                # Konversi ke detik dilakukan HANYA saat membentuk output WordTimestamp
                start_sec = round(global_offset_ticks / TICKS_PER_SECOND, 4)
                duration_sec = round(global_duration_ticks / TICKS_PER_SECOND, 4)
                end_sec = round(global_end_ticks / TICKS_PER_SECOND, 4)

                if duration_sec <= 0.0 or end_sec <= start_sec:
                    raise PermanentJobError(
                        f"Reconstructed word duration rounds to non-positive seconds at "
                        f"segment {seg.segment_index} word[{w_idx}]."
                    )
                if prev_start_sec >= 0.0 and start_sec < prev_start_sec:
                    raise PermanentJobError(
                        f"Out-of-order reconstructed startSec at segment {seg.segment_index} "
                        f"word[{w_idx}] ({start_sec} < {prev_start_sec})."
                    )

                reconstructed.append(
                    WordTimestamp(
                        word=word,
                        offset_ticks=global_offset_ticks,
                        duration_ticks=global_duration_ticks,
                        start_sec=start_sec,
                        end_sec=end_sec,
                        duration_sec=duration_sec,
                    )
                )
                prev_offset_ticks = global_offset_ticks
                prev_start_sec = start_sec

            cumulative_pcm_frames += pcm_frames + silence_frames

        # Reconstruct visual speaker segments strictly from integer PCM frame boundaries
        speaker_segments: list[SpeakerSegmentTiming] = []
        prev_speaker_end_sec = 0.0
        bounded_max_dur = (
            _require_finite_float(max_audio_duration_sec, "max_audio_duration_sec")
            if max_audio_duration_sec is not None
            else None
        )
        if bounded_max_dur is not None and bounded_max_dur <= 0.0:
            raise PermanentJobError("max_audio_duration_sec must be positive.")

        last_group_idx = len(raw_speaker_groups) - 1
        for grp_idx, (spk, _turn_idx, start_frames, end_frames) in enumerate(
            raw_speaker_groups
        ):
            start_ticks = pcm_frames_to_ticks(start_frames, sample_rate)
            end_ticks = pcm_frames_to_ticks(end_frames, sample_rate)
            start_sec = round(start_ticks / TICKS_PER_SECOND, 4)
            end_sec = round(end_ticks / TICKS_PER_SECOND, 4)

            if bounded_max_dur is not None and end_sec > bounded_max_dur:
                floored_max_dur = math.floor(bounded_max_dur * 10000) / 10000.0
                if (
                    grp_idx == last_group_idx
                    and end_sec - bounded_max_dur <= FINAL_DURATION_SANITY_TOLERANCE_SEC
                    and floored_max_dur > start_sec
                ):
                    end_sec = floored_max_dur
                else:
                    raise PermanentJobError(
                        f"Reconstructed speakerSegments[{grp_idx}] endSec ({end_sec:.4f}s) "
                        f"exceeds final audio duration ({bounded_max_dur:.4f}s)."
                    )

            if start_sec < 0.0 or end_sec <= start_sec:
                raise PermanentJobError(
                    f"Invalid reconstructed speakerSegments[{grp_idx}] range "
                    f"({start_sec:.4f}s..{end_sec:.4f}s)."
                )
            if speaker_segments and start_sec < prev_speaker_end_sec:
                raise PermanentJobError(
                    f"Overlapping reconstructed speakerSegments[{grp_idx}] "
                    f"({start_sec:.4f}s < {prev_speaker_end_sec:.4f}s)."
                )

            speaker_segments.append(
                SpeakerSegmentTiming(
                    speaker=spk,
                    start_sec=start_sec,
                    end_sec=end_sec,
                    verified=True,
                )
            )
            prev_speaker_end_sec = end_sec

        return ReconstructedTimestamps(
            words=tuple(reconstructed),
            has_word_timestamps=len(reconstructed) > 0,
            total_pcm_frames=cumulative_pcm_frames,
            sample_rate=int(sample_rate),
            speaker_segments=tuple(speaker_segments),
        )


# =============================================================================
# D. AudioValidator (Pre-Upload Local Gate)
# =============================================================================


class AudioValidator:
    """Gate validasi lokal sebelum 1 file pun diunggah ke Supabase Storage.

    Memeriksa:
    1. Format & durasi `voiceover.mp3` dan `final_audio.mp3` (MP3, 44.1kHz, stereo).
    2. Sanity check kasar selisih durasi `final_audio.mp3` vs `assembled_vo.wav` (`±0.30s`).
       Ini BUKAN pengganti validasi timestamp per kata.
    3. Validasi ketat per kata & kompatibilitas kontrak Ekko `timestamps.json` v1
       (fail-closed jika `require_word_timestamps=True` dan `words` kosong).
    """

    def __init__(
        self,
        *,
        expected_sample_rate: int = CANONICAL_PCM_SAMPLE_RATE,
        expected_channels: int = CANONICAL_PCM_CHANNELS,
        final_duration_sanity_tolerance_sec: float = FINAL_DURATION_SANITY_TOLERANCE_SEC,
        word_duration_tolerance_sec: float = TIMESTAMP_AUDIO_DURATION_TOLERANCE_SEC,
    ) -> None:
        self._expected_sample_rate = int(expected_sample_rate)
        self._expected_channels = int(expected_channels)
        self._final_duration_sanity_tolerance_sec = float(
            final_duration_sanity_tolerance_sec
        )
        self._word_duration_tolerance_sec = float(word_duration_tolerance_sec)

    def _validate_mp3_meta(self, path: Path, meta: AudioProbeMetadata, label: str) -> None:
        if not path.exists() or not path.is_file() or path.stat().st_size <= 0:
            raise PermanentJobError(f"{label} file is missing or empty: {path.name}")
        if meta.codec_name.strip().lower() != "mp3":
            raise PermanentJobError(
                f"{label} codec must be 'mp3', got '{meta.codec_name}'."
            )
        if meta.sample_rate != self._expected_sample_rate:
            raise PermanentJobError(
                f"{label} sample rate must be {self._expected_sample_rate}Hz, "
                f"got {meta.sample_rate}Hz."
            )
        if meta.channels != self._expected_channels:
            raise PermanentJobError(
                f"{label} must have {self._expected_channels} channels (stereo), "
                f"got {meta.channels}."
            )
        dur = _require_finite_float(meta.duration_sec, f"{label}.duration_sec")
        if dur <= 0.0:
            raise PermanentJobError(f"{label} duration must be positive.")

    def validate(
        self,
        *,
        assembled: AssembledAudioResult,
        timestamps_doc: Mapping[str, Any],
        require_word_timestamps: bool = True,
    ) -> None:
        """Memvalidasi audio final dan dokumen `timestamps.json` v1 sebelum upload."""
        self._validate_mp3_meta(
            assembled.voiceover_path, assembled.voiceover_meta, "voiceover.mp3"
        )
        self._validate_mp3_meta(
            assembled.final_audio_path, assembled.final_meta, "final_audio.mp3"
        )

        # Sanity check kasar durasi (BUKAN pengganti validasi timestamp per kata)
        wav_dur = _require_finite_float(
            assembled.assembled_wav_duration_sec, "assembled_wav_duration_sec"
        )
        final_dur = assembled.final_meta.duration_sec
        if abs(final_dur - wav_dur) > self._final_duration_sanity_tolerance_sec:
            raise PermanentJobError(
                "Final MP3 duration diverged beyond sanity tolerance from assembled WAV "
                f"(final={final_dur:.3f}s, wav={wav_dur:.3f}s, "
                f"tol=±{self._final_duration_sanity_tolerance_sec:.2f}s)."
            )

        # Validasi struktur `timestamps.json` v1 (kompatibel Ekko contracts.py)
        if not isinstance(timestamps_doc, Mapping):
            raise PermanentJobError("timestamps_doc must be a mapping.")
        version = timestamps_doc.get("version")
        if isinstance(version, bool) or version != 1:
            raise PermanentJobError("timestamps_doc version must be integer 1.")

        for req_str in ("episodeId", "channelSlug", "voiceId"):
            val = timestamps_doc.get(req_str)
            if not isinstance(val, str) or not val.strip():
                raise PermanentJobError(f"timestamps_doc missing non-empty '{req_str}'.")

        doc_dur = _require_finite_float(
            timestamps_doc.get("durationSec"), "timestamps_doc.durationSec"
        )
        doc_vo_dur = _require_finite_float(
            timestamps_doc.get("voiceoverDurationSec"),
            "timestamps_doc.voiceoverDurationSec",
        )
        if doc_dur <= 0.0 or doc_vo_dur <= 0.0:
            raise PermanentJobError(
                "timestamps_doc durationSec and voiceoverDurationSec must be positive."
            )

        raw_words = timestamps_doc.get("words")
        if not isinstance(raw_words, list):
            raise PermanentJobError("timestamps_doc.words must be a list.")

        word_count = _require_int_not_bool(
            timestamps_doc.get("wordCount"), "timestamps_doc.wordCount"
        )
        if word_count != len(raw_words):
            raise PermanentJobError(
                f"timestamps_doc.wordCount ({word_count}) != len(words) ({len(raw_words)})."
            )

        # Fail-closed untuk pipeline Ekko v1 bila tidak ada word timestamps
        if require_word_timestamps and len(raw_words) == 0:
            raise PermanentJobError(
                "Fail-closed: Ekko v1 requires non-empty word timestamps in timestamps.json."
            )

        max_allowed_end = final_dur + self._word_duration_tolerance_sec
        prev_offset_ticks = -1
        prev_start_sec = -1.0

        for idx, entry in enumerate(raw_words):
            if not isinstance(entry, Mapping):
                raise PermanentJobError(f"timestamps.words[{idx}] must be an object.")
            word = entry.get("word")
            if not isinstance(word, str) or not word.strip():
                raise PermanentJobError(f"timestamps.words[{idx}].word must be non-empty.")

            offset_ticks = _require_int_not_bool(
                entry.get("offsetTicks"), f"timestamps.words[{idx}].offsetTicks"
            )
            duration_ticks = _require_int_not_bool(
                entry.get("durationTicks"), f"timestamps.words[{idx}].durationTicks"
            )
            if offset_ticks < 0:
                raise PermanentJobError(
                    f"timestamps.words[{idx}].offsetTicks cannot be negative."
                )
            if duration_ticks <= 0:
                raise PermanentJobError(
                    f"timestamps.words[{idx}].durationTicks must be positive."
                )

            start_sec = _require_finite_float(
                entry.get("startSec"), f"timestamps.words[{idx}].startSec"
            )
            end_sec = _require_finite_float(
                entry.get("endSec"), f"timestamps.words[{idx}].endSec"
            )
            duration_sec = _require_finite_float(
                entry.get("durationSec"), f"timestamps.words[{idx}].durationSec"
            )

            if start_sec < 0.0 or end_sec < 0.0:
                raise PermanentJobError(
                    f"Negative word timestamp at index {idx} ({start_sec}..{end_sec})."
                )
            if duration_sec <= 0.0 or end_sec <= start_sec:
                raise PermanentJobError(
                    f"Non-positive word duration at index {idx} "
                    f"(start={start_sec}, end={end_sec}, duration={duration_sec})."
                )

            # Konsistensi ticks <-> detik
            expected_start = offset_ticks / TICKS_PER_SECOND
            expected_dur = duration_ticks / TICKS_PER_SECOND
            expected_end = (offset_ticks + duration_ticks) / TICKS_PER_SECOND
            if (
                abs(start_sec - expected_start) > TICK_TO_SECOND_CONSISTENCY_EPSILON
                or abs(duration_sec - expected_dur) > TICK_TO_SECOND_CONSISTENCY_EPSILON
                or abs(end_sec - expected_end) > TICK_TO_SECOND_CONSISTENCY_EPSILON
            ):
                raise PermanentJobError(
                    f"Inconsistent ticks vs seconds at timestamps.words[{idx}]."
                )

            if prev_offset_ticks >= 0 and offset_ticks < prev_offset_ticks:
                raise PermanentJobError(
                    f"Out-of-order offsetTicks at timestamps.words[{idx}] "
                    f"({offset_ticks} < {prev_offset_ticks})."
                )
            if prev_start_sec >= 0.0 and start_sec < prev_start_sec:
                raise PermanentJobError(
                    f"Out-of-order startSec at timestamps.words[{idx}] "
                    f"({start_sec} < {prev_start_sec})."
                )
            if end_sec > max_allowed_end:
                raise PermanentJobError(
                    f"Word timestamp at index {idx} exceeds final audio duration "
                    f"({end_sec:.4f}s > {max_allowed_end:.4f}s)."
                )

            prev_offset_ticks = offset_ticks
            prev_start_sec = start_sec

        # Validasi opsional `speakerSegments[]` (khusus Distriklol speaker-aware synthesis)
        if "speakerSegments" in timestamps_doc:
            channel_slug_clean = str(timestamps_doc.get("channelSlug") or "").strip().lower()
            if channel_slug_clean != "distriklol":
                raise PermanentJobError(
                    f"timestamps_doc.speakerSegments is only permitted for 'distriklol', got '{channel_slug_clean}'."
                )

            raw_speaker_segments = timestamps_doc.get("speakerSegments")
            if not isinstance(raw_speaker_segments, list) or len(raw_speaker_segments) == 0:
                raise PermanentJobError(
                    "timestamps_doc.speakerSegments must be a non-empty list when present."
                )

            prev_seg_end_sec = 0.0
            for s_idx, seg_entry in enumerate(raw_speaker_segments):
                if not isinstance(seg_entry, Mapping):
                    raise PermanentJobError(
                        f"timestamps.speakerSegments[{s_idx}] must be an object."
                    )
                seg_speaker = seg_entry.get("speaker")
                if not isinstance(seg_speaker, str) or seg_speaker not in VISUAL_DISTRIKLOL_SPEAKERS:
                    raise PermanentJobError(
                        f"timestamps.speakerSegments[{s_idx}].speaker must be a canonical visual actor "
                        f"in {sorted(VISUAL_DISTRIKLOL_SPEAKERS)}, got {seg_speaker!r}."
                    )
                if seg_entry.get("verified") is not True:
                    raise PermanentJobError(
                        f"timestamps.speakerSegments[{s_idx}].verified must be boolean True."
                    )

                seg_start = _require_finite_float(
                    seg_entry.get("startSec"), f"timestamps.speakerSegments[{s_idx}].startSec"
                )
                seg_end = _require_finite_float(
                    seg_entry.get("endSec"), f"timestamps.speakerSegments[{s_idx}].endSec"
                )
                if seg_start < 0.0 or seg_end <= seg_start:
                    raise PermanentJobError(
                        f"Invalid timestamps.speakerSegments[{s_idx}] range "
                        f"({seg_start:.4f}s..{seg_end:.4f}s)."
                    )
                if seg_end > final_dur:
                    raise PermanentJobError(
                        f"timestamps.speakerSegments[{s_idx}].endSec ({seg_end:.4f}s) "
                        f"exceeds final audio duration ({final_dur:.4f}s)."
                    )
                if s_idx > 0 and seg_start < prev_seg_end_sec:
                    raise PermanentJobError(
                        f"Overlapping or out-of-order timestamps.speakerSegments[{s_idx}] "
                        f"({seg_start:.4f}s < {prev_seg_end_sec:.4f}s)."
                    )
                prev_seg_end_sec = seg_end
