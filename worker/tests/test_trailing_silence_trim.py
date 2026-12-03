"""Offline unit, integration & regression tests untuk Phase 3.10 Step 2E.1
(Hybrid Trailing-Silence Trimming + Micro Fade-Out + Observability Metadata).

100% offline: nol live Edge-TTS, nol Supabase, nol upload, nol render video.
"""

from __future__ import annotations

import json
import math
import random
import struct
import tempfile
import unittest
import wave
from pathlib import Path

from worker.src.config import WorkerConfig
from worker.src.dispatcher import JobDispatcher
from worker.src.ekko.contracts import validate_timestamps_document
from worker.src.marika.audio_assembly import (
    AudioAssembler,
    AudioValidator,
    SynthesizedSegment,
    TimestampReconstructor,
    TrailingSilenceTrimPolicy,
    analyze_trailing_silence_trim,
    apply_linear_fade_out_pcm_s16le,
    pause_ms_to_pcm_frames,
    pcm_frames_to_ticks,
    resolve_trailing_silence_policy,
    ticks_to_pcm_frames_ceil,
)
from worker.src.marika.ffmpeg_audio import (
    CANONICAL_PCM_CHANNELS,
    CANONICAL_PCM_SAMPLE_RATE,
    CANONICAL_PCM_SAMPLE_WIDTH_BYTES,
)
from worker.src.marika.handler import create_marika_audio_handler
from worker.src.marika.providers import (
    EDGE_TTS_PROVIDER_NAME,
    ProviderSynthesisResult,
    TtsProviderRegistry,
)
from worker.src.marika.tts import TICKS_PER_SECOND, WordTimestamp
from worker.src.marika.voice_direction import DirectedSpeechSegment
from worker.src.marika.voice_profiles import resolve_provider_voice_identity
from worker.src.poller import WorkerPoller
from worker.src.supabase_queue import WorkerQueueClient
from worker.tests.test_audio_assembly import (
    _make_fake_ffmpeg_runner,
    _make_word,
    _ScriptedFakeAdapter,
)
from worker.tests.test_marika_audio import FullFakeSupabaseClient
from worker.tests.test_worker_queue_and_poller import EPISODE_ID


def _write_profiled_wav(
    path: Path,
    *,
    speech_ms: int,
    low_energy_ms: int = 0,
    silence_ms: int = 0,
    speech_amp: int = 12000,
    low_energy_amp: int = 260,
    noise_floor_amp: int = 0,
    sample_rate: int = CANONICAL_PCM_SAMPLE_RATE,
) -> tuple[Path, int]:
    """Menulis WAV PCM 16-bit stereo sintetis dengan segmen ucapan, low-energy, & tail silence."""
    speech_f = pause_ms_to_pcm_frames(speech_ms, sample_rate)
    low_f = pause_ms_to_pcm_frames(low_energy_ms, sample_rate)
    sil_f = pause_ms_to_pcm_frames(silence_ms, sample_rate)
    total_f = speech_f + low_f + sil_f

    buf = bytearray(total_f * CANONICAL_PCM_CHANNELS * CANONICAL_PCM_SAMPLE_WIDTH_BYTES)
    stride = CANONICAL_PCM_CHANNELS * CANONICAL_PCM_SAMPLE_WIDTH_BYTES

    # Gelombang sinus 440Hz untuk bagian speech
    for f in range(speech_f):
        s = int(speech_amp * math.sin(2.0 * math.pi * 440.0 * f / sample_rate))
        struct.pack_into("<hh", buf, f * stride, s, s)

    # Ekor low-energy (meniru konsonan akhir lembut / peluruhan alami)
    for f in range(speech_f, speech_f + low_f):
        s = int(low_energy_amp * math.sin(2.0 * math.pi * 1200.0 * f / sample_rate))
        struct.pack_into("<hh", buf, f * stride, s, s)

    # Tail silence (0 untuk silence digital, atau noise floor sangat rendah)
    if noise_floor_amp > 0:
        for f in range(speech_f + low_f, total_f):
            s = noise_floor_amp if (f % 2 == 0) else -noise_floor_amp
            struct.pack_into("<hh", buf, f * stride, s, s)

    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(CANONICAL_PCM_CHANNELS)
        wf.setsampwidth(CANONICAL_PCM_SAMPLE_WIDTH_BYTES)
        wf.setframerate(sample_rate)
        wf.writeframes(bytes(buf))
    return path, total_f


class TrailingSilenceTrimStep2E1Tests(unittest.TestCase):
    # ------------------------------------------------------------------
    # Group A: RMS & Trimming
    # ------------------------------------------------------------------
    def test_a01_900ms_tail_trimmed_safely_and_respects_max_and_min_bounds(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            # 1000ms ucapan + 900ms silence digital
            wav_p, orig_f = _write_profiled_wav(
                Path(tmp) / "seg.wav", speech_ms=1000, silence_ms=900
            )
            wt = _make_word("halo", 0, 9_500_000)  # berakhir di 950ms
            policy = resolve_trailing_silence_policy("distriklol", "casual_setup")

            res = analyze_trailing_silence_trim(
                wav_p,
                original_pcm_frames=orig_f,
                local_timestamps=(wt,),
                policy=policy,
            )
            self.assertTrue(res.trim_applied)
            self.assertEqual(res.policy_id, "distriklol:casual_setup")
            self.assertLess(res.trimmed_pcm_frames, orig_f)
            # Word floor = ceil(950ms) + 120ms = 1070ms; RMS floor = 1000ms + 60ms = 1060ms
            # Maka batas potong harus >= 1070ms (~47187 frames), dipangkas ~830ms
            self.assertGreaterEqual(
                res.trimmed_pcm_frames, pause_ms_to_pcm_frames(1070)
            )
            self.assertAlmostEqual(res.trimmed_ms, 830.0, delta=15.0)

            # Uji max_trim_ms dipatuhi pada silence 1500ms
            wav_long, orig_long = _write_profiled_wav(
                Path(tmp) / "seg_long.wav", speech_ms=600, silence_ms=1500
            )
            wt_short = _make_word("ya", 0, 5_500_000)
            res_long = analyze_trailing_silence_trim(
                wav_long,
                original_pcm_frames=orig_long,
                local_timestamps=(wt_short,),
                policy=policy,  # max_trim_ms = 950
            )
            self.assertTrue(res_long.trim_applied)
            self.assertLessEqual(res_long.trimmed_ms, float(policy.max_trim_ms) + 0.5)

            # Uji min_effective_trim_ms (40ms): jika silence tersisa < 40ms di atas batas aman -> dibatalkan
            wav_tiny, orig_tiny = _write_profiled_wav(
                Path(tmp) / "seg_tiny.wav", speech_ms=1000, silence_ms=90
            )
            res_tiny = analyze_trailing_silence_trim(
                wav_tiny,
                original_pcm_frames=orig_tiny,
                local_timestamps=(_make_word("ok", 0, 9_500_000),),
                policy=policy,  # word_floor=1070ms, sisa cuma 20ms < 40ms
            )
            self.assertFalse(res_tiny.trim_applied)
            self.assertEqual(res_tiny.trimmed_pcm_frames, orig_tiny)
            self.assertEqual(res_tiny.reason, "below_min_effective_trim")

    def test_a02_active_signal_low_energy_tail_noise_floor_and_untrusted_timestamps(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            policy = resolve_trailing_silence_policy("lunavault", "calm_investigative")

            # 1. Sinyal aktif sampai akhir -> tidak dipangkas
            wav_act, orig_act = _write_profiled_wav(
                Path(tmp) / "active.wav", speech_ms=1200, silence_ms=0
            )
            res_act = analyze_trailing_silence_trim(
                wav_act,
                original_pcm_frames=orig_act,
                local_timestamps=(_make_word("arsip", 0, 8_000_000),),
                policy=policy,
            )
            self.assertFalse(res_act.trim_applied)
            self.assertEqual(res_act.trimmed_pcm_frames, orig_act)
            self.assertEqual(res_act.reason, "active_signal_at_end")

            # 2. Ekor low-energy (RMS ~184 > threshold 140) -> dipertahankan utuh + tail_keep_ms
            wav_low, orig_low = _write_profiled_wav(
                Path(tmp) / "low_tail.wav",
                speech_ms=800,
                low_energy_ms=400,
                silence_ms=500,
                low_energy_amp=260,  # RMS sinus 260/sqrt(2) ≈ 183.8 > 140
            )
            res_low = analyze_trailing_silence_trim(
                wav_low,
                original_pcm_frames=orig_low,
                local_timestamps=(_make_word("desis", 0, 7_500_000),),
                policy=policy,
            )
            self.assertTrue(res_low.trim_applied)
            # Seluruh 800ms + 400ms low-energy + 110ms tail_keep = 1310ms wajib bertahan!
            self.assertGreaterEqual(
                res_low.trimmed_pcm_frames, pause_ms_to_pcm_frames(1300)
            )

            # 3. Noise floor (amp 60 < threshold 140) vs silence digital -> deterministik identik
            wav_nf, orig_nf = _write_profiled_wav(
                Path(tmp) / "nf.wav", speech_ms=900, silence_ms=800, noise_floor_amp=60
            )
            wav_dig, orig_dig = _write_profiled_wav(
                Path(tmp) / "dig.wav", speech_ms=900, silence_ms=800, noise_floor_amp=0
            )
            wt = (_make_word("tes", 0, 8_500_000),)
            r_nf = analyze_trailing_silence_trim(
                wav_nf, original_pcm_frames=orig_nf, local_timestamps=wt, policy=policy
            )
            r_dig = analyze_trailing_silence_trim(
                wav_dig, original_pcm_frames=orig_dig, local_timestamps=wt, policy=policy
            )
            self.assertTrue(r_nf.trim_applied)
            self.assertEqual(r_nf.trimmed_pcm_frames, r_dig.trimmed_pcm_frames)

            # 4. Timestamp kosong atau tidak valid -> batalkan trimming (fail-safe)
            res_empty = analyze_trailing_silence_trim(
                wav_dig, original_pcm_frames=orig_dig, local_timestamps=(), policy=policy
            )
            self.assertFalse(res_empty.trim_applied)
            self.assertEqual(res_empty.trimmed_pcm_frames, orig_dig)
            self.assertEqual(res_empty.reason, "untrusted_or_empty_timestamps")

            bad_wt = WordTimestamp("x", offset_ticks=-10, duration_ticks=100, start_sec=0.0, end_sec=0.0, duration_sec=0.0)
            res_bad = analyze_trailing_silence_trim(
                wav_dig, original_pcm_frames=orig_dig, local_timestamps=(bad_wt,), policy=policy
            )
            self.assertFalse(res_bad.trim_applied)
            self.assertEqual(res_bad.trimmed_pcm_frames, orig_dig)

    # ------------------------------------------------------------------
    # Group B: WordBoundary & Ceiling Conversion
    # ------------------------------------------------------------------
    def test_b01_ceiling_conversion_and_exact_next_segment_shift(self) -> None:
        # Pembulatan CEILING: 1 tick -> 1 frame (bukan 0), tepat 1 detik -> 44100, +1 tick -> 44101
        self.assertEqual(ticks_to_pcm_frames_ceil(0), 0)
        self.assertEqual(ticks_to_pcm_frames_ceil(1), 1)
        self.assertEqual(ticks_to_pcm_frames_ceil(TICKS_PER_SECOND), 44100)
        self.assertEqual(ticks_to_pcm_frames_ceil(TICKS_PER_SECOND + 1), 44101)

        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp)
            # 2 segmen: seg 0 punya 900ms trailing silence; seg 1 adalah segmen terakhir
            seg0_wav, _ = _write_profiled_wav(
                work_dir / "in0.wav", speech_ms=1000, silence_ms=900
            )
            seg1_wav, _ = _write_profiled_wav(
                work_dir / "in1.wav", speech_ms=1000, silence_ms=900
            )

            base_id = resolve_provider_voice_identity("distriklol", provider_name="edge_tts")
            w0 = _make_word("pertama", 1_000_000, 8_000_000)  # 0.1s..0.9s
            w1 = _make_word("kedua", 500_000, 7_000_000)  # 0.05s..0.75s

            def _make_synth(idx: int, p: Path, wt: WordTimestamp, pause_ms: int) -> SynthesizedSegment:
                seg = DirectedSpeechSegment(
                    index=idx,
                    text=wt.word,
                    delivery_style="casual_setup",
                    rate="+8%",
                    pitch="+2Hz",
                    pause_after_ms=pause_ms,
                    emotion_hint=None,
                    emphasis_level=None,
                    applied_controls=("rate", "pitch"),
                    degraded_controls=("emotion", "pause"),
                    voice_identity=base_id,
                )
                sr = ProviderSynthesisResult(
                    audio_path=p,
                    provider_name=EDGE_TTS_PROVIDER_NAME,
                    voice_id=base_id.voice_id,
                    timestamps=(wt,),
                    bytes_written=p.stat().st_size,
                )
                return SynthesizedSegment(segment=seg, synthesis=sr, attempts_used=1)

            synths = [
                _make_synth(0, seg0_wav, w0, 200),
                _make_synth(1, seg1_wav, w1, 0),
            ]

            # Fake runner yang menyalin WAV input apa adanya sebagai hasil decode
            base_runner = _make_fake_ffmpeg_runner()

            def _copy_wav_runner(cmd, **_kw):
                out_p = Path(cmd[-1])
                if "ffprobe" not in Path(cmd[0]).name.lower() and out_p.suffix == ".wav":
                    in_p = Path(cmd[cmd.index("-i") + 1])
                    out_p.parent.mkdir(parents=True, exist_ok=True)
                    out_p.write_bytes(in_p.read_bytes())
                    import subprocess
                    return subprocess.CompletedProcess(cmd, 0, "", "")
                return base_runner(cmd, **_kw)

            asm_trim = AudioAssembler(
                runner=_copy_wav_runner,
                cleanup_raw_after_decode=False,
                enable_trailing_silence_trim=True,
            ).assemble(
                synths,
                work_dir=work_dir / "with_trim",
                voiceover_path=work_dir / "with_trim" / "vo.mp3",
                final_audio_path=work_dir / "with_trim" / "final.mp3",
            )
            asm_notrim = AudioAssembler(
                runner=_copy_wav_runner,
                cleanup_raw_after_decode=False,
                enable_trailing_silence_trim=False,
            ).assemble(
                synths,
                work_dir=work_dir / "no_trim",
                voiceover_path=work_dir / "no_trim" / "vo.mp3",
                final_audio_path=work_dir / "no_trim" / "final.mp3",
            )

            t0 = asm_trim.segment_timings[0]
            t1 = asm_trim.segment_timings[1]
            self.assertTrue(t0.trim_applied)
            self.assertFalse(t1.trim_applied)  # Segmen terakhir dilindungi
            self.assertEqual(t1.trim_policy_id, "distriklol:last_segment_preserve")

            rec_trim = TimestampReconstructor().reconstruct(asm_trim.segment_timings)
            rec_notrim = TimestampReconstructor().reconstruct(asm_notrim.segment_timings)

            # Kata di segmen 0 tidak berubah sedikit pun
            self.assertEqual(rec_trim.words[0].offset_ticks, w0.offset_ticks)
            self.assertEqual(rec_trim.words[0].duration_ticks, w0.duration_ticks)

            # Kata di segmen 1 bergeser maju PERSIS sebesar frame yang dipangkas dari segmen 0
            expected_seg1_offset = (
                pcm_frames_to_ticks(t0.trimmed_pcm_frames + t0.silence_frames)
                + w1.offset_ticks
            )
            self.assertEqual(rec_trim.words[1].offset_ticks, expected_seg1_offset)
            self.assertLess(rec_trim.words[1].offset_ticks, rec_notrim.words[1].offset_ticks)

    # ------------------------------------------------------------------
    # Group C: Policy Differentiation (Channel, Style, Last Segment)
    # ------------------------------------------------------------------
    def test_c01_channel_style_and_last_segment_policies_differ(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            wav_p, orig_f = _write_profiled_wav(
                Path(tmp) / "same.wav", speech_ms=1000, silence_ms=900
            )
            wt = (_make_word("sama", 0, 8_000_000),)

            p_d_fast = resolve_trailing_silence_policy("distriklol", "playful_escalation")
            p_d_punch = resolve_trailing_silence_policy("distriklol", "punchline_beat")
            p_l_calm = resolve_trailing_silence_policy("lunavault", "calm_investigative")
            p_l_susp = resolve_trailing_silence_policy("lunavault", "suspense_reveal")
            p_last = resolve_trailing_silence_policy("lunavault", "closing_question", is_last_segment=True)

            r_d_fast = analyze_trailing_silence_trim(wav_p, original_pcm_frames=orig_f, local_timestamps=wt, policy=p_d_fast)
            r_d_punch = analyze_trailing_silence_trim(wav_p, original_pcm_frames=orig_f, local_timestamps=wt, policy=p_d_punch)
            r_l_calm = analyze_trailing_silence_trim(wav_p, original_pcm_frames=orig_f, local_timestamps=wt, policy=p_l_calm)
            r_l_susp = analyze_trailing_silence_trim(wav_p, original_pcm_frames=orig_f, local_timestamps=wt, policy=p_l_susp)
            r_last = analyze_trailing_silence_trim(wav_p, original_pcm_frames=orig_f, local_timestamps=wt, policy=p_last)

            # Distriklol memotong lebih rapat dibanding LunaVault pada WAV identik
            self.assertGreater(r_d_fast.trimmed_ms, r_d_punch.trimmed_ms)
            self.assertGreater(r_d_punch.trimmed_ms, r_l_calm.trimmed_ms)
            self.assertGreater(r_l_calm.trimmed_ms, r_l_susp.trimmed_ms)
            self.assertFalse(r_last.trim_applied)
            self.assertEqual(r_last.trimmed_pcm_frames, orig_f)

    # ------------------------------------------------------------------
    # Group D: Micro Fade-Out
    # ------------------------------------------------------------------
    def test_d01_micro_fade_out_linear_no_clipping_and_low_energy_safe(self) -> None:
        # Buat 265 frame (6ms @ 44.1kHz) konstan amp 10000
        nframes = pause_ms_to_pcm_frames(6)
        raw = b"".join(struct.pack("<hh", 10000, -10000) for _ in range(nframes))
        faded = apply_linear_fade_out_pcm_s16le(raw, channels=2)
        self.assertEqual(len(faded), len(raw))

        left_samples = [struct.unpack_from("<hh", faded, i * 4)[0] for i in range(nframes)]
        right_samples = [struct.unpack_from("<hh", faded, i * 4)[1] for i in range(nframes)]

        # Monotonik mengecil tanpa clipping dan berakhir di 0
        self.assertEqual(left_samples[-1], 0)
        self.assertEqual(right_samples[-1], 0)
        self.assertLess(left_samples[0], 10000)
        self.assertGreater(left_samples[0], 9800)
        for i in range(1, nframes):
            self.assertLessEqual(left_samples[i], left_samples[i - 1])
            self.assertGreaterEqual(right_samples[i], right_samples[i - 1])

    # ------------------------------------------------------------------
    # Group E: 12-Segment Integration, Ekko v1 & Legacy Regression
    # ------------------------------------------------------------------
    def test_e01_12_segment_assembly_ekko_v1_and_legacy_single_shot_regression(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp)
            base_id = resolve_provider_voice_identity("lunavault", provider_name="edge_tts")
            synths: list[SynthesizedSegment] = []
            wav_by_name: dict[str, Path] = {}

            for i in range(12):
                p, _ = _write_profiled_wav(
                    work_dir / f"in_{i:02d}.wav",
                    speech_ms=1000,
                    low_energy_ms=100,
                    silence_ms=800,
                )
                wav_by_name[p.name] = p
                seg = DirectedSpeechSegment(
                    index=i,
                    text=f"Segmen {i + 1}.",
                    delivery_style="suspense_reveal" if i in (5, 10) else "calm_investigative",
                    rate="-6%",
                    pitch="-5Hz",
                    pause_after_ms=0 if i == 11 else 340,
                    emotion_hint=None,
                    emphasis_level=None,
                    applied_controls=("rate", "pitch"),
                    degraded_controls=("emotion", "pause"),
                    voice_identity=base_id,
                )
                sr = ProviderSynthesisResult(
                    audio_path=p,
                    provider_name=EDGE_TTS_PROVIDER_NAME,
                    voice_id=base_id.voice_id,
                    timestamps=(_make_word(f"kata{i}", 500_000, 8_500_000),),
                    bytes_written=p.stat().st_size,
                )
                synths.append(SynthesizedSegment(segment=seg, synthesis=sr, attempts_used=1))

            base_runner = _make_fake_ffmpeg_runner()

            def _copy_runner(cmd, **_kw):
                out_p = Path(cmd[-1])
                if "ffprobe" not in Path(cmd[0]).name.lower() and out_p.suffix == ".wav":
                    in_p = Path(cmd[cmd.index("-i") + 1])
                    out_p.parent.mkdir(parents=True, exist_ok=True)
                    out_p.write_bytes(in_p.read_bytes())
                    import subprocess
                    return subprocess.CompletedProcess(cmd, 0, "", "")
                return base_runner(cmd, **_kw)

            assembled = AudioAssembler(
                runner=_copy_runner, cleanup_raw_after_decode=False
            ).assemble(
                synths,
                work_dir=work_dir / "run12",
                voiceover_path=work_dir / "run12" / "vo.mp3",
                final_audio_path=work_dir / "run12" / "final.mp3",
            )
            # 11 segmen awal ter-trim + fade; segmen ke-12 (terakhir) preserved
            self.assertEqual(len(assembled.segment_timings), 12)
            for t in assembled.segment_timings[:-1]:
                self.assertTrue(t.trim_applied)
                self.assertTrue(t.fade_applied)
                self.assertGreater(t.trimmed_ms, 400.0)
                self.assertEqual(t.pcm_frames, t.trimmed_pcm_frames)
                self.assertGreater(t.original_pcm_frames, t.trimmed_pcm_frames)
            last_t = assembled.segment_timings[-1]
            self.assertFalse(last_t.trim_applied)
            self.assertFalse(last_t.fade_applied)
            self.assertEqual(last_t.trim_policy_id, "lunavault:last_segment_preserve")

            reconstructed = TimestampReconstructor().reconstruct(assembled.segment_timings)
            ts_doc = {
                "version": 1,
                "episodeId": EPISODE_ID,
                "channelSlug": "lunavault",
                "voiceId": base_id.voice_id,
                "durationSec": assembled.final_meta.duration_sec,
                "voiceoverDurationSec": assembled.voiceover_meta.duration_sec,
                "wordCount": len(reconstructed.words),
                "words": [w.to_dict() for w in reconstructed.words],
            }
            AudioValidator().validate(assembled=assembled, timestamps_doc=ts_doc)
            ekko_doc = validate_timestamps_document(
                ts_doc, expected_episode_id=EPISODE_ID, expected_channel_slug="lunavault"
            )
            self.assertEqual(ekko_doc.version, 1)
            self.assertEqual(ekko_doc.word_count, 12)

            # Regresi jalur single-shot (flag=false) via WorkerPoller tetap 100% identik
            fake = FullFakeSupabaseClient()
            fake.episodes[EPISODE_ID]["selected_script"] = "Tes regresi jalur lama."
            fake.rpc(
                "worker_enqueue_job",
                {"p_episode_id": EPISODE_ID, "p_job_type": "audio"},
            ).execute()
            poller_root = work_dir / "poller_legacy"
            cfg = WorkerConfig(
                supabase_url="https://example.supabase.co",
                supabase_secret_key="sb_secret_dummy",
                worker_id="worker-2e1-legacy",
                poll_interval_sec=0.05,
                heartbeat_interval_sec=0.05,
                temp_root=poller_root,
                voice_direction_enabled=False,
            )
            adapter = _ScriptedFakeAdapter()
            reg = TtsProviderRegistry(adapters={EDGE_TTS_PROVIDER_NAME: adapter})
            disp = JobDispatcher(register_default_stubs=True)
            disp.register(
                "audio",
                create_marika_audio_handler(
                    fake, cfg, subprocess_runner=_make_fake_ffmpeg_runner(), provider_registry=reg
                ),
            )
            poller = WorkerPoller(cfg, WorkerQueueClient(fake), disp)
            self.assertTrue(poller.poll_once())
            self.assertEqual(len(adapter.calls), 1)
            self.assertEqual(fake.jobs[0]["status"], "completed")
            self.assertEqual(list(poller_root.glob("job-*")), [])

    # ------------------------------------------------------------------
    # Group F: Code Review Edge Cases (Broadband, Decay, Partial Window, Opposite Phase)
    # ------------------------------------------------------------------
    def test_f01_broadband_low_energy_noise(self) -> None:
        """Broadband noise berenergi rendah di bawah ambang dipangkas; di atas ambang dipertahankan."""
        with tempfile.TemporaryDirectory() as tmp:
            policy = resolve_trailing_silence_policy("lunavault", "calm_investigative")  # threshold 140
            sr = CANONICAL_PCM_SAMPLE_RATE
            speech_f = pause_ms_to_pcm_frames(900, sr)
            tail_f = pause_ms_to_pcm_frames(800, sr)
            total_f = speech_f + tail_f
            stride = 4

            def _make_broadband_wav(name: str, noise_peak: int) -> Path:
                rng = random.Random(42)
                buf = bytearray(total_f * stride)
                for f in range(speech_f):
                    s = int(12000 * math.sin(2.0 * math.pi * 440.0 * f / sr))
                    struct.pack_into("<hh", buf, f * stride, s, s)
                for f in range(speech_f, total_f):
                    l_n = rng.randint(-noise_peak, noise_peak)
                    r_n = rng.randint(-noise_peak, noise_peak)
                    struct.pack_into("<hh", buf, f * stride, l_n, r_n)
                p = Path(tmp) / name
                with wave.open(str(p), "wb") as wf:
                    wf.setnchannels(2)
                    wf.setsampwidth(2)
                    wf.setframerate(sr)
                    wf.writeframes(bytes(buf))
                return p

            wt = (_make_word("noise", 0, 8_500_000),)

            # 1. Broadband noise rendah (uniform [-95..95] -> RMS ~55 < 140) -> dipangkas aman
            wav_low_bb = _make_broadband_wav("bb_low.wav", noise_peak=95)
            r_low = analyze_trailing_silence_trim(
                wav_low_bb, original_pcm_frames=total_f, local_timestamps=wt, policy=policy
            )
            self.assertTrue(r_low.trim_applied)
            self.assertGreater(r_low.trimmed_ms, 500.0)

            # 2. Broadband noise lebih tinggi (uniform [-380..380] -> RMS ~219 > 140) -> tidak dipangkas
            wav_high_bb = _make_broadband_wav("bb_high.wav", noise_peak=380)
            r_high = analyze_trailing_silence_trim(
                wav_high_bb, original_pcm_frames=total_f, local_timestamps=wt, policy=policy
            )
            self.assertFalse(r_high.trim_applied)
            self.assertEqual(r_high.trimmed_pcm_frames, total_f)
            self.assertEqual(r_high.reason, "active_signal_at_end")

    def test_f02_gradually_decaying_tail_amplitude(self) -> None:
        """Tail dengan amplitudo menurun bertahap dipertahankan hingga ambang + tail_keep_ms."""
        with tempfile.TemporaryDirectory() as tmp:
            policy = resolve_trailing_silence_policy("lunavault", "calm_investigative")  # threshold 140, tail_keep 110ms
            sr = CANONICAL_PCM_SAMPLE_RATE
            speech_f = pause_ms_to_pcm_frames(800, sr)
            decay_f = pause_ms_to_pcm_frames(600, sr)
            sil_f = pause_ms_to_pcm_frames(600, sr)
            total_f = speech_f + decay_f + sil_f
            stride = 4

            buf = bytearray(total_f * stride)
            for f in range(speech_f):
                s = int(10000 * math.sin(2.0 * math.pi * 440.0 * f / sr))
                struct.pack_into("<hh", buf, f * stride, s, s)
            # Amplitudo menurun linear dari 4000 -> 0 selama 600ms (RMS jatuh di bawah 140 sekitar amp 198 -> ~95% dari 600ms = ~570ms)
            for idx in range(decay_f):
                amp = 4000.0 * (1.0 - idx / float(decay_f))
                f = speech_f + idx
                s = int(amp * math.sin(2.0 * math.pi * 440.0 * f / sr))
                struct.pack_into("<hh", buf, f * stride, s, s)

            wav_p = Path(tmp) / "decay.wav"
            with wave.open(str(wav_p), "wb") as wf:
                wf.setnchannels(2)
                wf.setsampwidth(2)
                wf.setframerate(sr)
                wf.writeframes(bytes(buf))

            wt = (_make_word("gema", 0, 7_500_000),)
            res = analyze_trailing_silence_trim(
                wav_p, original_pcm_frames=total_f, local_timestamps=wt, policy=policy
            )
            self.assertTrue(res.trim_applied)
            # Bagian decay aktif (~800 + 570 = 1370ms) + 110ms tail_keep = ~1480ms wajib dipertahankan
            self.assertGreaterEqual(res.trimmed_pcm_frames, pause_ms_to_pcm_frames(1450, sr))
            self.assertLess(res.trimmed_pcm_frames, total_f)

    def test_f03_active_signal_on_final_partial_window(self) -> None:
        """Sinyal aktif pada partial window terakhir (< 10ms / < 441 frames) wajib terdeteksi."""
        with tempfile.TemporaryDirectory() as tmp:
            policy = resolve_trailing_silence_policy("distriklol", "casual_setup")  # window 10ms = 441 frames
            sr = CANONICAL_PCM_SAMPLE_RATE
            # 1000ms (44100 = 100 full windows) + 220 frames partial window di akhir
            speech_f = pause_ms_to_pcm_frames(500, sr)
            sil_f = pause_ms_to_pcm_frames(500, sr)
            partial_f = 220  # < 441 frames (partial window)
            total_f = speech_f + sil_f + partial_f
            stride = 4

            buf = bytearray(total_f * stride)
            for f in range(speech_f):
                s = int(10000 * math.sin(2.0 * math.pi * 440.0 * f / sr))
                struct.pack_into("<hh", buf, f * stride, s, s)
            # Sinyal aktif HANYA pada 220 frame partial window terakhir
            for f in range(speech_f + sil_f, total_f):
                s = int(3000 * math.sin(2.0 * math.pi * 880.0 * f / sr))
                struct.pack_into("<hh", buf, f * stride, s, s)

            wav_p = Path(tmp) / "partial_end.wav"
            with wave.open(str(wav_p), "wb") as wf:
                wf.setnchannels(2)
                wf.setsampwidth(2)
                wf.setframerate(sr)
                wf.writeframes(bytes(buf))

            wt = (_make_word("klik", 0, 4_500_000),)
            res = analyze_trailing_silence_trim(
                wav_p, original_pcm_frames=total_f, local_timestamps=wt, policy=policy
            )
            self.assertFalse(res.trim_applied)
            self.assertEqual(res.trimmed_pcm_frames, total_f)
            self.assertEqual(res.reason, "active_signal_at_end")

    def test_f04_opposite_phase_stereo_no_phase_cancellation(self) -> None:
        """Stereo kanal kiri & kanan berlawanan fase (L=+A, R=-A) tidak boleh saling meniadakan."""
        with tempfile.TemporaryDirectory() as tmp:
            policy = resolve_trailing_silence_policy("distriklol", "casual_setup")  # threshold 180
            sr = CANONICAL_PCM_SAMPLE_RATE
            speech_f = pause_ms_to_pcm_frames(700, sr)
            opp_tail_f = pause_ms_to_pcm_frames(400, sr)
            sil_f = pause_ms_to_pcm_frames(600, sr)
            stride = 4

            # Kasus 1: Ekor berlawanan fase 400ms (amp 800, RMS_L=RMS_R=566 > 180) + 600ms silence
            total_1 = speech_f + opp_tail_f + sil_f
            buf1 = bytearray(total_1 * stride)
            for f in range(speech_f):
                s = int(10000 * math.sin(2.0 * math.pi * 440.0 * f / sr))
                struct.pack_into("<hh", buf1, f * stride, s, s)
            for f in range(speech_f, speech_f + opp_tail_f):
                s = int(800 * math.sin(2.0 * math.pi * 600.0 * f / sr))
                struct.pack_into("<hh", buf1, f * stride, s, -s)  # Berlawanan fase!
            wav_1 = Path(tmp) / "opp_tail.wav"
            with wave.open(str(wav_1), "wb") as wf:
                wf.setnchannels(2)
                wf.setsampwidth(2)
                wf.setframerate(sr)
                wf.writeframes(bytes(buf1))

            wt = (_make_word("stereo", 0, 6_500_000),)
            r1 = analyze_trailing_silence_trim(
                wav_1, original_pcm_frames=total_1, local_timestamps=wt, policy=policy
            )
            self.assertTrue(r1.trim_applied)
            # Ekor berlawanan fase (700 + 400 = 1100ms) + 60ms tail_keep = 1160ms wajib utuh!
            self.assertGreaterEqual(r1.trimmed_pcm_frames, pause_ms_to_pcm_frames(1150, sr))

            # Kasus 2: Sinyal berlawanan fase sampai akhir file -> active_signal_at_end, 0 trim
            total_2 = speech_f + opp_tail_f
            buf2 = bytearray(total_2 * stride)
            for f in range(speech_f):
                s = int(10000 * math.sin(2.0 * math.pi * 440.0 * f / sr))
                struct.pack_into("<hh", buf2, f * stride, s, s)
            for f in range(speech_f, total_2):
                s = int(800 * math.sin(2.0 * math.pi * 600.0 * f / sr))
                struct.pack_into("<hh", buf2, f * stride, s, -s)
            wav_2 = Path(tmp) / "opp_eof.wav"
            with wave.open(str(wav_2), "wb") as wf:
                wf.setnchannels(2)
                wf.setsampwidth(2)
                wf.setframerate(sr)
                wf.writeframes(bytes(buf2))

            r2 = analyze_trailing_silence_trim(
                wav_2, original_pcm_frames=total_2, local_timestamps=wt, policy=policy
            )
            self.assertFalse(r2.trim_applied)
            self.assertEqual(r2.trimmed_pcm_frames, total_2)
            self.assertEqual(r2.reason, "active_signal_at_end")


if __name__ == "__main__":
    unittest.main()
