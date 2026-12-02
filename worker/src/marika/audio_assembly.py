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

import math
import subprocess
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
from worker.src.marika.tts import TICKS_PER_SECOND, WordTimestamp
from worker.src.marika.voice_direction import DirectedSpeechSegment
from worker.src.temp_storage import safe_resolve_child_path

DEFAULT_MAX_SEGMENT_RETRIES = 2  # Maks 2 retry tambahan (3 percobaan total)
MAX_ALLOWED_SEGMENT_RETRIES = 2
DEFAULT_RETRY_BACKOFF_BASE_SEC = 0.5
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
    - Retry maks `max_retries` (default 2, maks 2 -> total 3 percobaan) hanya untuk
      `RetryableJobError` & `JobTimeoutError`; menghapus file attempt gagal segera.
    """

    def __init__(
        self,
        *,
        registry: TtsProviderRegistry,
        max_retries: int = DEFAULT_MAX_SEGMENT_RETRIES,
        retry_backoff_base_sec: float = DEFAULT_RETRY_BACKOFF_BASE_SEC,
        sleep_fn: Callable[[float], None] = time.sleep,
    ) -> None:
        if max_retries < 0 or max_retries > MAX_ALLOWED_SEGMENT_RETRIES:
            raise PermanentJobError(
                f"max_retries must be between 0 and {MAX_ALLOWED_SEGMENT_RETRIES}."
            )
        self._registry = registry
        self._max_retries = int(max_retries)
        self._retry_backoff_base_sec = max(0.0, float(retry_backoff_base_sec))
        self._sleep_fn = sleep_fn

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

        deadline = time.monotonic() + max(1.0, float(total_timeout_sec))
        results: list[SynthesizedSegment] = []

        for seg in segments:
            _check_abort_signals(check_lease=check_lease, cancel_event=cancel_event)
            validated_identity = adapter.validate_config(seg.voice_identity)

            max_attempts = 1 + self._max_retries
            last_retryable_exc: Exception | None = None
            synth_result: ProviderSynthesisResult | None = None
            attempts_used = 0

            for attempt in range(1, max_attempts + 1):
                _check_abort_signals(check_lease=check_lease, cancel_event=cancel_event)
                remaining_sec = deadline - time.monotonic()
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
                        backoff = self._retry_backoff_base_sec * attempt
                        if backoff > 0.0:
                            _check_abort_signals(
                                check_lease=check_lease, cancel_event=cancel_event
                            )
                            self._sleep_fn(backoff)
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
    ) -> None:
        self._ffmpeg_bin = ffmpeg_bin
        self._ffprobe_bin = ffprobe_bin
        self._runner = runner
        self._sample_rate = int(sample_rate)
        self._channels = int(channels)
        self._cleanup_raw_after_decode = bool(cleanup_raw_after_decode)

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
        decoded_items: list[tuple[Path, AssembledSegmentTiming]] = []
        last_pos = len(synthesized_segments) - 1
        per_seg_timeout = min(60.0, max(10.0, float(timeout_sec) * 0.35))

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

            pcm_frames = read_canonical_wav_frame_count(
                seg_wav_path,
                expected_sample_rate=self._sample_rate,
                expected_channels=self._channels,
                expected_sample_width=CANONICAL_PCM_SAMPLE_WIDTH_BYTES,
            )
            exact_wav_dur = pcm_frames / float(self._sample_rate)

            # Validasi timestamp lokal segmen terhadap durasi WAV aktual
            validate_synthesis_result(
                item.synthesis,
                require_word_timestamps=require_word_timestamps,
                max_audio_duration_sec=exact_wav_dur,
            )

            pause_ms = 0 if pos == last_pos else max(0, int(item.segment.pause_after_ms))
            silence_frames = pause_ms_to_pcm_frames(pause_ms, self._sample_rate)

            decoded_items.append(
                (
                    seg_wav_path,
                    AssembledSegmentTiming(
                        segment_index=item.segment.index,
                        delivery_style=item.segment.delivery_style,
                        pcm_frames=pcm_frames,
                        silence_frames=silence_frames,
                        pause_after_ms=pause_ms,
                        wav_duration_sec=round(exact_wav_dur, 6),
                        local_timestamps=item.synthesis.timestamps,
                    ),
                )
            )

            if self._cleanup_raw_after_decode:
                try:
                    item.synthesis.audio_path.resolve().relative_to(work_dir.resolve())
                    item.synthesis.audio_path.unlink(missing_ok=True)
                except ValueError:
                    pass

        stage_timings["decode_segments_sec"] = round(time.perf_counter() - t_decode_start, 4)

        # 2. Concat streaming PCM WAV + silence eksak (chunk 64 KB)
        _check_abort_signals(check_lease=check_lease, cancel_event=cancel_event)
        t_concat_start = time.perf_counter()
        frame_bytes = self._channels * CANONICAL_PCM_SAMPLE_WIDTH_BYTES
        zero_chunk = b"\x00" * (WAV_STREAM_CHUNK_FRAMES * frame_bytes)
        total_pcm_frames = 0

        with wave.open(str(assembled_wav_path), "wb") as out_wf:
            out_wf.setnchannels(self._channels)
            out_wf.setsampwidth(CANONICAL_PCM_SAMPLE_WIDTH_BYTES)
            out_wf.setframerate(self._sample_rate)

            for seg_wav_path, timing in decoded_items:
                with wave.open(str(seg_wav_path), "rb") as in_wf:
                    remaining_seg_frames = timing.pcm_frames
                    while remaining_seg_frames > 0:
                        to_read = min(WAV_STREAM_CHUNK_FRAMES, remaining_seg_frames)
                        data = in_wf.readframes(to_read)
                        if not data:
                            raise PermanentJobError(
                                f"Unexpected EOF while streaming {seg_wav_path.name}."
                            )
                        out_wf.writeframesraw(data)
                        remaining_seg_frames -= to_read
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
            segment_timings=tuple(t for _, t in decoded_items),
            stage_timings_sec=stage_timings,
        )


# =============================================================================
# C. TimestampReconstructor (Integer PCM Frames & Integer 100-ns Ticks)
# =============================================================================


@dataclass(frozen=True)
class ReconstructedTimestamps:
    """Hasil rekonstruksi timestamp global bebas drift floating-point."""

    words: tuple[WordTimestamp, ...]
    has_word_timestamps: bool
    total_pcm_frames: int
    sample_rate: int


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
            )

        reconstructed: list[WordTimestamp] = []
        cumulative_pcm_frames = 0
        prev_offset_ticks = -1
        prev_start_sec = -1.0

        for seg in segment_timings:
            pcm_frames = _require_int_not_bool(
                seg.pcm_frames, f"segment[{seg.segment_index}].pcm_frames"
            )
            silence_frames = _require_int_not_bool(
                seg.silence_frames, f"segment[{seg.segment_index}].silence_frames"
            )
            if pcm_frames <= 0:
                raise PermanentJobError(
                    f"Segment {seg.segment_index} has non-positive pcm_frames ({pcm_frames})."
                )
            if silence_frames < 0:
                raise PermanentJobError(
                    f"Segment {seg.segment_index} has negative silence_frames ({silence_frames})."
                )
            if not seg.local_timestamps:
                raise PermanentJobError(
                    f"Segment {seg.segment_index} missing word timestamps from provider "
                    "that declares supports_word_timestamps=True."
                )

            segment_offset_ticks = pcm_frames_to_ticks(cumulative_pcm_frames, sample_rate)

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

                global_offset_ticks = segment_offset_ticks + local_offset_ticks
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

        return ReconstructedTimestamps(
            words=tuple(reconstructed),
            has_word_timestamps=len(reconstructed) > 0,
            total_pcm_frames=cumulative_pcm_frames,
            sample_rate=int(sample_rate),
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
