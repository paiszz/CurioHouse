"""Offline unit & integration tests for Increment 3.6M-C3B — Marika Speaker-Aware Synthesis.

Covers all 19 required scenarios:
1. Distriklol multi-turn: Kiko, Pak Kumis, Bara, narrator.
2. Turn ordering preserved.
3. Long turn split into multiple sub-segments.
4. Speaker and turn_index inherited on all sub-segments.
5. No cross-speaker merge.
6. Narrator synthesized for audio/words but excluded from speakerSegments.
7. Inter-turn pause excluded from speaker duration.
8. Trailing silence trimming preserves accurate PCM speaker timestamps.
9. TTS failure on turn N produces zero partial final audio / zero uploads.
10. Sample rate normalization (44100 Hz stereo pcm_s16le).
11. Very short audio segment handling.
12. End timestamp exceeding final duration (deterministic tolerance vs hard fail).
13. Feature flag false preserves legacy single-shot without speakerSegments.
14. Feature flag true + Distriklol + valid metadata activates speaker-aware synthesis.
15. NULL metadata stays legacy without speakerSegments.
16. Invalid non-NULL metadata stays fail-closed (PermanentJobError).
17. LunaVault stays legacy without speakerSegments.
18. Consistent locked voice ID (`id-ID-ArdiNeural`) + mixed-voice guard preserved.
19. All speakerSegments reconstructed strictly from integer PCM frame offsets.

100% offline: zero real TTS, zero Supabase network calls, zero video rendering.
"""

from __future__ import annotations

import json
import math
import struct
import subprocess
import tempfile
import threading
import unittest
import wave
from pathlib import Path
from typing import Any

from worker.src.config import WorkerConfig
from worker.src.dispatcher import JobExecutionContext
from worker.src.ekko.contracts import (
    validate_speaker_timeline,
    validate_timestamps_document,
)
from worker.src.errors import PermanentJobError, RetryableJobError
from worker.src.marika.audio_assembly import (
    AssembledSegmentTiming,
    AudioAssembler,
    AudioValidator,
    SegmentSynthesisOrchestrator,
    TimestampReconstructor,
    pause_ms_to_pcm_frames,
    pcm_frames_to_ticks,
)
from worker.src.marika.ffmpeg_audio import (
    CANONICAL_PCM_CHANNELS,
    CANONICAL_PCM_SAMPLE_RATE,
    CANONICAL_PCM_SAMPLE_WIDTH_BYTES,
)
from worker.src.marika.handler import create_marika_audio_handler
from worker.src.marika.providers import (
    EDGE_TTS_CAPABILITIES,
    EDGE_TTS_PROVIDER_NAME,
    ProviderSynthesisResult,
    ProviderVoiceIdentity,
    TtsProviderRegistry,
    TtsSynthesisRequest,
)
from worker.src.marika.storage_repo import DialogueTurn
from worker.src.marika.tts import TICKS_PER_SECOND, WordTimestamp
from worker.src.marika.voice_direction import (
    DirectedSpeechSegment,
    build_speaker_directed_plan,
)
from worker.src.marika.voice_profiles import (
    DEFAULT_VOICE_ID,
    resolve_provider_voice_identity,
)
from worker.src.supabase_queue import ClaimedJob
from worker.tests.test_audio_assembly import (
    FakeMarikaSupabase,
    _make_fake_ffmpeg_runner,
)
from worker.tests.test_worker_queue_and_poller import EPISODE_ID


SAMPLE_MULTI_TURN_SCRIPT = (
    "[00:00 - 00:04] Narator: Di distrik ini ada aturan baru soal galon kosong.\n"
    "[00:04 - 00:09] Pak Kumis: Kiko, galon kamu belum dicap stempel RT!\n"
    "[00:09 - 00:14] Kiko: Lah Pak Kumis, ini galon baru saya beli di warung!\n"
    "[00:14 - 00:18] Bara: Waduh, aku pura-pura tidak lihat saja deh."
)

SAMPLE_MULTI_TURNS = [
    {"speaker": "narrator", "text": "Di distrik ini ada aturan baru soal galon kosong."},
    {"speaker": "pak_kumis", "text": "Kiko, galon kamu belum dicap stempel RT!"},
    {"speaker": "kiko", "text": "Lah Pak Kumis, ini galon baru saya beli di warung!"},
    {"speaker": "bara", "text": "Waduh, aku pura-pura tidak lihat saja deh."},
]


def _write_tone_with_trailing_silence_wav(
    path: Path,
    *,
    tone_ms: int,
    silence_ms: int,
    sample_rate: int = CANONICAL_PCM_SAMPLE_RATE,
    channels: int = CANONICAL_PCM_CHANNELS,
) -> int:
    tone_frames = pause_ms_to_pcm_frames(tone_ms, sample_rate)
    sil_frames = pause_ms_to_pcm_frames(silence_ms, sample_rate)
    total_frames = tone_frames + sil_frames
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(CANONICAL_PCM_SAMPLE_WIDTH_BYTES)
        wf.setframerate(sample_rate)
        buf = bytearray()
        for i in range(tone_frames):
            val = int(round(12000.0 * math.sin(2.0 * math.pi * 440.0 * i / sample_rate)))
            for _ in range(channels):
                buf.extend(struct.pack("<h", val))
        buf.extend(b"\x00" * (sil_frames * channels * CANONICAL_PCM_SAMPLE_WIDTH_BYTES))
        wf.writeframes(bytes(buf))
    return total_frames


class _FakeSpeakerAdapter:
    """Offline mock TTS adapter producing deterministic WAV bytes & word timestamps."""

    name = EDGE_TTS_PROVIDER_NAME
    capabilities = EDGE_TTS_CAPABILITIES

    def __init__(
        self,
        *,
        fail_on_call_index: int | None = None,
        tone_ms: int = 800,
        trailing_silence_ms: int = 0,
    ) -> None:
        self.calls: list[TtsSynthesisRequest] = []
        self._fail_on_call_index = fail_on_call_index
        self._tone_ms = tone_ms
        self._trailing_silence_ms = trailing_silence_ms

    def validate_config(self, identity: ProviderVoiceIdentity) -> ProviderVoiceIdentity:
        return identity

    def synthesize(self, request: TtsSynthesisRequest) -> ProviderSynthesisResult:
        call_idx = len(self.calls)
        self.calls.append(request)

        if self._fail_on_call_index is not None and call_idx == self._fail_on_call_index:
            raise PermanentJobError(f"Simulated TTS failure on segment call {call_idx}.")

        _write_tone_with_trailing_silence_wav(
            request.output_path,
            tone_ms=self._tone_ms,
            silence_ms=self._trailing_silence_ms,
        )

        words = [w for w in request.script_text.strip().split() if w] or ["kata"]
        usable_ticks = int((self._tone_ms / 1000.0) * 0.85 * TICKS_PER_SECOND)
        step = max(100_000, usable_ticks // max(1, len(words)))
        dur = max(50_000, int(step * 0.8))

        timestamps: list[WordTimestamp] = []
        for idx, word in enumerate(words):
            off = idx * step
            timestamps.append(
                WordTimestamp(
                    word=word,
                    offset_ticks=off,
                    duration_ticks=dur,
                    start_sec=round(off / TICKS_PER_SECOND, 4),
                    end_sec=round((off + dur) / TICKS_PER_SECOND, 4),
                    duration_sec=round(dur / TICKS_PER_SECOND, 4),
                )
            )

        return ProviderSynthesisResult(
            audio_path=request.output_path,
            timestamps=tuple(timestamps),
            voice_id=request.voice_identity.voice_id,
            provider_name=self.name,
            bytes_written=request.output_path.stat().st_size,
        )


def _make_ctx(work_dir: Path, channel_slug: str = "distriklol") -> JobExecutionContext:
    job = ClaimedJob(
        id="job-c3b-1",
        episode_id=EPISODE_ID,
        channel_slug=channel_slug,
        job_type="audio",
        status="running",
        attempts=1,
        max_attempts=1,
        payload_json={},
        locked_by="worker-c3b-test",
        locked_at="2026-12-18T16:00:00Z",
        heartbeat_at="2026-12-18T16:00:00Z",
        fencing_token=1,
    )
    return JobExecutionContext(
        job=job,
        work_dir=work_dir,
        cancel_event=threading.Event(),
        lease_lost_event=threading.Event(),
        shutdown_event=threading.Event(),
        log=lambda _msg: None,
    )


def _make_config(tmp_dir: Path, *, speaker_aware: bool = False) -> WorkerConfig:
    return WorkerConfig(
        supabase_url="https://example.supabase.co",
        supabase_secret_key="sb_secret_dummy_test_key_123456",
        worker_id="worker-c3b-test",
        poll_interval_sec=0.05,
        heartbeat_interval_sec=0.05,
        temp_root=tmp_dir / "work",
        speaker_aware_synthesis_enabled=speaker_aware,
    )


class TestIncrement36MC3BSpeakerAwareSynthesis(unittest.TestCase):
    def test_01_config_feature_flag_defaults_false_and_parses_env(self) -> None:
        base_env = {
            "SUPABASE_URL": "https://example.supabase.co",
            "SUPABASE_SECRET_KEY": "sb_secret_dummy_123456",
        }
        cfg_default = WorkerConfig.from_env(env=base_env)
        self.assertFalse(cfg_default.speaker_aware_synthesis_enabled)

        cfg_true = WorkerConfig.from_env(
            env={**base_env, "WORKER_SPEAKER_AWARE_SYNTHESIS_ENABLED": "true"}
        )
        self.assertTrue(cfg_true.speaker_aware_synthesis_enabled)

        cfg_false = WorkerConfig.from_env(
            env={**base_env, "WORKER_SPEAKER_AWARE_SYNTHESIS_ENABLED": "false"}
        )
        self.assertFalse(cfg_false.speaker_aware_synthesis_enabled)

        # Fail-closed on invalid boolean value
        with self.assertRaises(ValueError):
            WorkerConfig.from_env(
                env={**base_env, "WORKER_SPEAKER_AWARE_SYNTHESIS_ENABLED": "invalid"}
            )

    def test_02_speaker_directed_plan_preserves_order_splits_long_turn_and_never_merges_speakers(
        self,
    ) -> None:
        base_identity = resolve_provider_voice_identity("distriklol")
        long_kiko_text = (
            "Lah Pak Kumis, ini galon baru banget saya beli dari warung depan barusan! "
            "Masa baru lewat gerbang pos langsung kena denda stempel RT sih? "
            "Padahal kemarin Bara bawa tiga galon lewat sini malah dikasih kopi gratis! "
            "Ini aturan baru bikin warga pusing tujuh keliling beneran deh!"
        )
        turns = [
            DialogueTurn(speaker="narrator", text="Narasi pembuka distrik."),
            DialogueTurn(speaker="kiko", text=long_kiko_text),
            DialogueTurn(speaker="pak_kumis", text="Aturan tetap aturan, Kiko!"),
            DialogueTurn(speaker="bara", text="Aku tidak ikut-ikutan ya."),
        ]

        segments = build_speaker_directed_plan(
            dialogue_turns=turns,
            channel_slug="distriklol",
            base_identity=base_identity,
            capabilities=EDGE_TTS_CAPABILITIES,
        )

        # Every segment keeps locked `id-ID-ArdiNeural`
        self.assertTrue(all(s.voice_identity.voice_id == DEFAULT_VOICE_ID for s in segments))
        # Turn order is monotonically non-decreasing and covers all 4 turns
        turn_indices = [s.turn_index for s in segments]
        self.assertEqual(turn_indices, sorted(turn_indices))
        self.assertEqual(set(turn_indices), {0, 1, 2, 3})

        # Long Kiko turn (turn_index=1) splits into >=2 sub-segments all inheriting speaker="kiko"
        kiko_segs = [s for s in segments if s.turn_index == 1]
        self.assertGreaterEqual(len(kiko_segs), 2)
        self.assertTrue(all(s.speaker == "kiko" and s.turn_index == 1 for s in kiko_segs))

        # No cross-speaker merge: Pak Kumis text is strictly in turn_index=2, Bara in turn_index=3
        pak_segs = [s for s in segments if s.turn_index == 2]
        bara_segs = [s for s in segments if s.turn_index == 3]
        self.assertTrue(all(s.speaker == "pak_kumis" for s in pak_segs))
        self.assertTrue(all(s.speaker == "bara" for s in bara_segs))
        self.assertEqual(segments[-1].pause_after_ms, 0)
        # Non-final turns have deterministic inter-turn pause > 0
        self.assertGreater(kiko_segs[-1].pause_after_ms, 0)

    def test_03_speaker_directed_plan_rejects_lunavault_unknown_speaker_and_empty_turn(
        self,
    ) -> None:
        base_identity = resolve_provider_voice_identity("distriklol")
        with self.assertRaises(PermanentJobError):
            build_speaker_directed_plan(
                dialogue_turns=[DialogueTurn(speaker="kiko", text="Halo.")],
                channel_slug="lunavault",
                base_identity=base_identity,
                capabilities=EDGE_TTS_CAPABILITIES,
            )
        with self.assertRaises(PermanentJobError):
            build_speaker_directed_plan(
                dialogue_turns=[DialogueTurn(speaker="alien", text="Halo.")],
                channel_slug="distriklol",
                base_identity=base_identity,
                capabilities=EDGE_TTS_CAPABILITIES,
            )
        with self.assertRaises(PermanentJobError):
            build_speaker_directed_plan(
                dialogue_turns=[DialogueTurn(speaker="kiko", text="   ")],
                channel_slug="distriklol",
                base_identity=base_identity,
                capabilities=EDGE_TTS_CAPABILITIES,
            )

    def test_04_pcm_reconstruction_excludes_narrator_excludes_pauses_and_merges_subsegments(
        self,
    ) -> None:
        sr = CANONICAL_PCM_SAMPLE_RATE
        # Turn 0: narrator (1.0s audio + 0.2s pause) -> frames 0..44100, pause 8820 -> next at 52920 (1.2s)
        # Turn 1 (sub 0): kiko (0.5s audio + 0.1s pause) -> frames 52920..74970, pause 4410 -> next at 79380
        # Turn 1 (sub 1): kiko (0.5s audio + 0.2s pause) -> frames 79380..101430, pause 8820 -> next at 110250 (2.5s)
        # Turn 2: pak_kumis (1.0s audio + 0.0s pause) -> frames 110250..154350 (2.5s..3.5s)
        def _wt(word: str) -> tuple[WordTimestamp, ...]:
            return (
                WordTimestamp(
                    word=word,
                    offset_ticks=0,
                    duration_ticks=2_000_000,
                    start_sec=0.0,
                    end_sec=0.2,
                    duration_sec=0.2,
                ),
            )

        timings = [
            AssembledSegmentTiming(
                segment_index=0,
                delivery_style="casual_setup",
                pcm_frames=44100,
                silence_frames=8820,
                pause_after_ms=200,
                wav_duration_sec=1.0,
                local_timestamps=_wt("narasi"),
                speaker="narrator",
                turn_index=0,
            ),
            AssembledSegmentTiming(
                segment_index=1,
                delivery_style="casual_setup",
                pcm_frames=22050,
                silence_frames=4410,
                pause_after_ms=100,
                wav_duration_sec=0.5,
                local_timestamps=_wt("kiko1"),
                speaker="kiko",
                turn_index=1,
            ),
            AssembledSegmentTiming(
                segment_index=2,
                delivery_style="playful_escalation",
                pcm_frames=22050,
                silence_frames=8820,
                pause_after_ms=200,
                wav_duration_sec=0.5,
                local_timestamps=_wt("kiko2"),
                speaker="kiko",
                turn_index=1,
            ),
            AssembledSegmentTiming(
                segment_index=3,
                delivery_style="punchline_beat",
                pcm_frames=44100,
                silence_frames=0,
                pause_after_ms=0,
                wav_duration_sec=1.0,
                local_timestamps=_wt("kumis"),
                speaker="pak_kumis",
                turn_index=2,
            ),
        ]

        rec = TimestampReconstructor().reconstruct(
            timings,
            sample_rate=sr,
            supports_word_timestamps=True,
            max_audio_duration_sec=3.5,
        )

        # Narrator excluded; Kiko's two sub-segments merged; inter-turn pause (2.3s..2.5s) excluded!
        self.assertEqual(len(rec.speaker_segments), 2)
        kiko_seg, kumis_seg = rec.speaker_segments
        self.assertEqual(kiko_seg.speaker, "kiko")
        self.assertEqual(kiko_seg.start_sec, 1.2)
        self.assertEqual(kiko_seg.end_sec, 2.3)
        self.assertTrue(kiko_seg.verified)

        self.assertEqual(kumis_seg.speaker, "pak_kumis")
        self.assertEqual(kumis_seg.start_sec, 2.5)
        self.assertEqual(kumis_seg.end_sec, 3.5)
        self.assertTrue(kumis_seg.verified)

        # Strictly derived from integer PCM frames
        expected_kiko_start = round(pcm_frames_to_ticks(52920, sr) / TICKS_PER_SECOND, 4)
        self.assertEqual(kiko_seg.start_sec, expected_kiko_start)

    def test_05_short_audio_and_final_duration_boundary_enforcement(self) -> None:
        sr = CANONICAL_PCM_SAMPLE_RATE
        wt = (
            WordTimestamp(
                word="ya",
                offset_ticks=0,
                duration_ticks=500_000,
                start_sec=0.0,
                end_sec=0.05,
                duration_sec=0.05,
            ),
        )
        # Very short 0.10s segment (4410 frames)
        short_timing = [
            AssembledSegmentTiming(
                segment_index=0,
                delivery_style="casual_setup",
                pcm_frames=4410,
                silence_frames=0,
                pause_after_ms=0,
                wav_duration_sec=0.1,
                local_timestamps=wt,
                speaker="bara",
                turn_index=0,
            )
        ]

        # Within tiny MP3 rounding tolerance with >4 decimals: floors to 4 decimals so endSec <= max_dur
        rec_clamped = TimestampReconstructor().reconstruct(
            short_timing,
            sample_rate=sr,
            max_audio_duration_sec=0.09567,
        )
        self.assertEqual(rec_clamped.speaker_segments[0].start_sec, 0.0)
        self.assertEqual(rec_clamped.speaker_segments[0].end_sec, 0.0956)
        self.assertLessEqual(rec_clamped.speaker_segments[0].end_sec, 0.09567)

        # Middle (non-final) segment exceeding max_audio_duration_sec even within 0.30s MUST fail-closed
        two_seg_timings = [
            AssembledSegmentTiming(
                segment_index=0,
                delivery_style="casual_setup",
                pcm_frames=int(sr * 1.0),
                silence_frames=0,
                pause_after_ms=0,
                wav_duration_sec=1.0,
                local_timestamps=wt,
                speaker="kiko",
                turn_index=0,
            ),
            AssembledSegmentTiming(
                segment_index=1,
                delivery_style="casual_setup",
                pcm_frames=int(sr * 0.1),
                silence_frames=0,
                pause_after_ms=0,
                wav_duration_sec=0.1,
                local_timestamps=wt,
                speaker="bara",
                turn_index=1,
            ),
        ]
        with self.assertRaises(PermanentJobError):
            TimestampReconstructor().reconstruct(
                two_seg_timings,
                sample_rate=sr,
                max_audio_duration_sec=0.95,
            )

        # Final segment where floored max_dur <= start_sec MUST fail-closed
        with self.assertRaises(PermanentJobError):
            TimestampReconstructor().reconstruct(
                two_seg_timings,
                sample_rate=sr,
                max_audio_duration_sec=1.0,
            )

        # Beyond tolerance (1.5s segment vs 0.8s final audio): MUST fail-closed (never silently hide!)
        long_timing = [
            AssembledSegmentTiming(
                segment_index=0,
                delivery_style="casual_setup",
                pcm_frames=int(sr * 1.5),
                silence_frames=0,
                pause_after_ms=0,
                wav_duration_sec=1.5,
                local_timestamps=wt,
                speaker="bara",
                turn_index=0,
            )
        ]
        with self.assertRaises(PermanentJobError):
            TimestampReconstructor().reconstruct(
                long_timing,
                sample_rate=sr,
                max_audio_duration_sec=0.8,
            )

    def test_06_handler_end_to_end_speaker_aware_with_trailing_trim_and_ekko_compat(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            fake_sb = FakeMarikaSupabase(
                channel_slug="distriklol",
                selected_script=SAMPLE_MULTI_TURN_SCRIPT,
            )
            fake_sb.episode_row["dialogue_turns_json"] = SAMPLE_MULTI_TURNS

            adapter = _FakeSpeakerAdapter(tone_ms=650, trailing_silence_ms=350)
            registry = TtsProviderRegistry(
                adapters={EDGE_TTS_PROVIDER_NAME: adapter},
                channel_providers={"distriklol": EDGE_TTS_PROVIDER_NAME},
                default_provider=EDGE_TTS_PROVIDER_NAME,
            )
            cfg = _make_config(tmp_path, speaker_aware=True)
            handler = create_marika_audio_handler(
                fake_sb,
                cfg,
                subprocess_runner=_make_fake_ffmpeg_runner(),
                provider_registry=registry,
            )
            ctx = _make_ctx(tmp_path / "job1")
            ctx.work_dir.mkdir(parents=True, exist_ok=True)

            result = handler(ctx)
            self.assertTrue(result["speakerAwareSynthesisEnabled"])
            self.assertEqual(result["speakerSegmentCount"], 3)
            self.assertEqual(result["voiceId"], DEFAULT_VOICE_ID)

            # Inspect uploaded timestamps.json
            ts_upload = next(
                content
                for key, content, _ in fake_sb.storage_uploads
                if key.endswith("timestamps.json")
            )
            ts_doc = json.loads(ts_upload.decode("utf-8"))
            self.assertEqual(ts_doc["version"], 1)
            self.assertIn("speakerSegments", ts_doc)

            segs = ts_doc["speakerSegments"]
            self.assertEqual([s["speaker"] for s in segs], ["pak_kumis", "kiko", "bara"])
            self.assertTrue(all(s["verified"] is True for s in segs))
            self.assertTrue(all(0.0 <= s["startSec"] < s["endSec"] <= ts_doc["durationSec"] for s in segs))
            # Monotonic & non-overlapping (inter-turn pauses preserved between speakers)
            self.assertGreater(segs[0]["startSec"], 0.0)  # narrator spoke first!
            self.assertLess(segs[0]["endSec"], segs[1]["startSec"])
            self.assertLess(segs[1]["endSec"], segs[2]["startSec"])

            # Non-final trimmed segments (pak_kumis, kiko) must be strictly shorter than untrimmed 1.000s
            self.assertLess(segs[0]["endSec"] - segs[0]["startSec"], 1.0)
            self.assertLess(segs[1]["endSec"] - segs[1]["startSec"], 1.0)

            # Cross-layer compatibility with Ekko contracts.py!
            ekko_ts = validate_timestamps_document(
                ts_doc,
                expected_episode_id=EPISODE_ID,
                expected_channel_slug="distriklol",
            )
            ekko_timeline = validate_speaker_timeline(
                ts_doc["speakerSegments"],
                audio_duration_sec=ekko_ts.duration_sec,
                channel_slug="distriklol",
            )
            self.assertIsNotNone(ekko_timeline)
            assert ekko_timeline is not None
            self.assertEqual(len(ekko_timeline), 3)

    def test_07_handler_flag_false_and_null_metadata_and_lunavault_stay_legacy(self) -> None:
        # Case A: Flag FALSE with valid Distriklol dialogue_turns -> stays legacy single-shot
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            fake_sb = FakeMarikaSupabase(
                channel_slug="distriklol",
                selected_script=SAMPLE_MULTI_TURN_SCRIPT,
            )
            fake_sb.episode_row["dialogue_turns_json"] = SAMPLE_MULTI_TURNS
            adapter = _FakeSpeakerAdapter(tone_ms=900)
            registry = TtsProviderRegistry(
                adapters={EDGE_TTS_PROVIDER_NAME: adapter},
                channel_providers={"distriklol": EDGE_TTS_PROVIDER_NAME},
                default_provider=EDGE_TTS_PROVIDER_NAME,
            )
            handler = create_marika_audio_handler(
                fake_sb,
                _make_config(tmp_path, speaker_aware=False),
                subprocess_runner=_make_fake_ffmpeg_runner(),
                provider_registry=registry,
            )
            ctx = _make_ctx(tmp_path / "job_flag_false")
            ctx.work_dir.mkdir(parents=True, exist_ok=True)
            handler(ctx)
            self.assertEqual(len(adapter.calls), 1)
            ts_doc = json.loads(
                next(c for k, c, _ in fake_sb.storage_uploads if k.endswith("timestamps.json")).decode("utf-8")
            )
            self.assertNotIn("speakerSegments", ts_doc)

        # Case B: Flag TRUE with NULL metadata (legacy episode) -> stays legacy without speakerSegments
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            fake_sb = FakeMarikaSupabase(
                channel_slug="distriklol",
                selected_script=SAMPLE_MULTI_TURN_SCRIPT,
            )
            fake_sb.episode_row["dialogue_turns_json"] = None
            adapter = _FakeSpeakerAdapter(tone_ms=900)
            registry = TtsProviderRegistry(
                adapters={EDGE_TTS_PROVIDER_NAME: adapter},
                channel_providers={"distriklol": EDGE_TTS_PROVIDER_NAME},
                default_provider=EDGE_TTS_PROVIDER_NAME,
            )
            handler = create_marika_audio_handler(
                fake_sb,
                _make_config(tmp_path, speaker_aware=True),
                subprocess_runner=_make_fake_ffmpeg_runner(),
                provider_registry=registry,
            )
            ctx = _make_ctx(tmp_path / "job_null_meta")
            ctx.work_dir.mkdir(parents=True, exist_ok=True)
            handler(ctx)
            self.assertEqual(len(adapter.calls), 1)
            ts_doc = json.loads(
                next(c for k, c, _ in fake_sb.storage_uploads if k.endswith("timestamps.json")).decode("utf-8")
            )
            self.assertNotIn("speakerSegments", ts_doc)

        # Case C: Flag TRUE on LunaVault -> strictly stays legacy without speakerSegments
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            fake_sb = FakeMarikaSupabase(
                channel_slug="lunavault",
                selected_script="Di ruang arsip gelap tahun 1974 ditemukan rekaman radio misterius.",
            )
            fake_sb.episode_row["dialogue_turns_json"] = SAMPLE_MULTI_TURNS
            adapter = _FakeSpeakerAdapter(tone_ms=900)
            registry = TtsProviderRegistry(
                adapters={EDGE_TTS_PROVIDER_NAME: adapter},
                channel_providers={"lunavault": EDGE_TTS_PROVIDER_NAME},
                default_provider=EDGE_TTS_PROVIDER_NAME,
            )
            handler = create_marika_audio_handler(
                fake_sb,
                _make_config(tmp_path, speaker_aware=True),
                subprocess_runner=_make_fake_ffmpeg_runner(),
                provider_registry=registry,
            )
            ctx = _make_ctx(tmp_path / "job_luna")
            ctx.work_dir.mkdir(parents=True, exist_ok=True)
            handler(ctx)
            self.assertEqual(len(adapter.calls), 1)
            ts_doc = json.loads(
                next(c for k, c, _ in fake_sb.storage_uploads if k.endswith("timestamps.json")).decode("utf-8")
            )
            self.assertNotIn("speakerSegments", ts_doc)

    def test_08_handler_narrator_only_omits_speaker_segments(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            narrator_script = "Narator: Di distrik ini semua warga sedang tidur siang dengan tenang."
            fake_sb = FakeMarikaSupabase(
                channel_slug="distriklol",
                selected_script=narrator_script,
            )
            fake_sb.episode_row["dialogue_turns_json"] = [
                {
                    "speaker": "narrator",
                    "text": "Di distrik ini semua warga sedang tidur siang dengan tenang.",
                }
            ]
            adapter = _FakeSpeakerAdapter(tone_ms=700)
            registry = TtsProviderRegistry(
                adapters={EDGE_TTS_PROVIDER_NAME: adapter},
                channel_providers={"distriklol": EDGE_TTS_PROVIDER_NAME},
                default_provider=EDGE_TTS_PROVIDER_NAME,
            )
            handler = create_marika_audio_handler(
                fake_sb,
                _make_config(tmp_path, speaker_aware=True),
                subprocess_runner=_make_fake_ffmpeg_runner(),
                provider_registry=registry,
            )
            ctx = _make_ctx(tmp_path / "job_narrator_only")
            ctx.work_dir.mkdir(parents=True, exist_ok=True)
            result = handler(ctx)
            self.assertEqual(result["speakerSegmentCount"], 0)
            ts_doc = json.loads(
                next(c for k, c, _ in fake_sb.storage_uploads if k.endswith("timestamps.json")).decode("utf-8")
            )
            # Never emit empty speakerSegments: []
            self.assertNotIn("speakerSegments", ts_doc)

    def test_09_invalid_metadata_fail_closed_and_tts_failure_zero_partial_uploads(
        self,
    ) -> None:
        # Case A: Invalid non-NULL metadata -> PermanentJobError, zero TTS calls, zero uploads
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            fake_sb = FakeMarikaSupabase(
                channel_slug="distriklol",
                selected_script=SAMPLE_MULTI_TURN_SCRIPT,
            )
            fake_sb.episode_row["dialogue_turns_json"] = [
                {"speaker": "unknown_actor", "text": "Dialog ilegal."}
            ]
            adapter = _FakeSpeakerAdapter(tone_ms=600)
            registry = TtsProviderRegistry(
                adapters={EDGE_TTS_PROVIDER_NAME: adapter},
                channel_providers={"distriklol": EDGE_TTS_PROVIDER_NAME},
                default_provider=EDGE_TTS_PROVIDER_NAME,
            )
            handler = create_marika_audio_handler(
                fake_sb,
                _make_config(tmp_path, speaker_aware=True),
                subprocess_runner=_make_fake_ffmpeg_runner(),
                provider_registry=registry,
            )
            ctx = _make_ctx(tmp_path / "job_bad_meta")
            ctx.work_dir.mkdir(parents=True, exist_ok=True)
            with self.assertRaises(PermanentJobError):
                handler(ctx)
            self.assertEqual(len(adapter.calls), 0)
            self.assertEqual(len(fake_sb.storage_uploads), 0)

        # Case B: TTS fails on turn #2 -> zero final_audio.mp3, zero uploads
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            fake_sb = FakeMarikaSupabase(
                channel_slug="distriklol",
                selected_script=SAMPLE_MULTI_TURN_SCRIPT,
            )
            fake_sb.episode_row["dialogue_turns_json"] = SAMPLE_MULTI_TURNS
            adapter = _FakeSpeakerAdapter(fail_on_call_index=2, tone_ms=600)
            registry = TtsProviderRegistry(
                adapters={EDGE_TTS_PROVIDER_NAME: adapter},
                channel_providers={"distriklol": EDGE_TTS_PROVIDER_NAME},
                default_provider=EDGE_TTS_PROVIDER_NAME,
            )
            handler = create_marika_audio_handler(
                fake_sb,
                _make_config(tmp_path, speaker_aware=True),
                subprocess_runner=_make_fake_ffmpeg_runner(),
                provider_registry=registry,
            )
            ctx = _make_ctx(tmp_path / "job_tts_fail")
            ctx.work_dir.mkdir(parents=True, exist_ok=True)
            with self.assertRaises(PermanentJobError):
                handler(ctx)
            self.assertEqual(len(fake_sb.storage_uploads), 0)
            self.assertFalse((ctx.work_dir / "final_audio.mp3").exists())

    def test_10_audio_validator_rejects_invalid_speaker_segments_before_upload(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            adapter = _FakeSpeakerAdapter(tone_ms=500)
            registry = TtsProviderRegistry(
                adapters={EDGE_TTS_PROVIDER_NAME: adapter},
                channel_providers={"distriklol": EDGE_TTS_PROVIDER_NAME},
                default_provider=EDGE_TTS_PROVIDER_NAME,
            )
            base_identity = resolve_provider_voice_identity("distriklol")
            segs = build_speaker_directed_plan(
                dialogue_turns=[DialogueTurn(speaker="kiko", text="Halo semua.")],
                channel_slug="distriklol",
                base_identity=base_identity,
                capabilities=EDGE_TTS_CAPABILITIES,
            )
            orch = SegmentSynthesisOrchestrator(registry=registry)
            synth = orch.synthesize_segments(segs, work_dir=tmp_path)
            assembled = AudioAssembler(runner=_make_fake_ffmpeg_runner()).assemble(
                synth,
                work_dir=tmp_path,
                voiceover_path=tmp_path / "voiceover.mp3",
                final_audio_path=tmp_path / "final_audio.mp3",
            )
            rec = TimestampReconstructor().reconstruct(
                assembled.segment_timings,
                sample_rate=assembled.sample_rate,
                max_audio_duration_sec=assembled.final_meta.duration_sec,
            )
            base_doc = {
                "version": 1,
                "episodeId": EPISODE_ID,
                "channelSlug": "distriklol",
                "voiceId": DEFAULT_VOICE_ID,
                "durationSec": assembled.final_meta.duration_sec,
                "voiceoverDurationSec": assembled.voiceover_meta.duration_sec,
                "wordCount": len(rec.words),
                "words": [w.to_dict() for w in rec.words],
            }
            validator = AudioValidator()

            bad_cases = [
                # Empty array forbidden
                {**base_doc, "speakerSegments": []},
                # Unknown speaker forbidden
                {**base_doc, "speakerSegments": [{"speaker": "alien", "startSec": 0.0, "endSec": 0.2, "verified": True}]},
                # Narrator forbidden in speakerSegments
                {**base_doc, "speakerSegments": [{"speaker": "narrator", "startSec": 0.0, "endSec": 0.2, "verified": True}]},
                # verified != True forbidden
                {**base_doc, "speakerSegments": [{"speaker": "kiko", "startSec": 0.0, "endSec": 0.2, "verified": False}]},
                # NaN on startSec forbidden
                {**base_doc, "speakerSegments": [{"speaker": "kiko", "startSec": float("nan"), "endSec": 0.2, "verified": True}]},
                # Infinity on endSec forbidden
                {**base_doc, "speakerSegments": [{"speaker": "kiko", "startSec": 0.0, "endSec": float("inf"), "verified": True}]},
                # Negative startSec forbidden
                {**base_doc, "speakerSegments": [{"speaker": "kiko", "startSec": -0.01, "endSec": 0.2, "verified": True}]},
                # endSec == startSec forbidden
                {**base_doc, "speakerSegments": [{"speaker": "kiko", "startSec": 0.2, "endSec": 0.2, "verified": True}]},
                # endSec < startSec forbidden
                {**base_doc, "speakerSegments": [{"speaker": "kiko", "startSec": 0.3, "endSec": 0.1, "verified": True}]},
                # Overlapping segments forbidden
                {
                    **base_doc,
                    "speakerSegments": [
                        {"speaker": "kiko", "startSec": 0.0, "endSec": 0.3, "verified": True},
                        {"speaker": "bara", "startSec": 0.2, "endSec": 0.4, "verified": True},
                    ],
                },
                # Out-of-order segments forbidden
                {
                    **base_doc,
                    "speakerSegments": [
                        {"speaker": "kiko", "startSec": 0.25, "endSec": 0.4, "verified": True},
                        {"speaker": "bara", "startSec": 0.0, "endSec": 0.15, "verified": True},
                    ],
                },
                # Exceeds final duration forbidden
                {**base_doc, "speakerSegments": [{"speaker": "kiko", "startSec": 0.0, "endSec": 9.9, "verified": True}]},
                # LunaVault with speakerSegments forbidden
                {
                    **base_doc,
                    "channelSlug": "lunavault",
                    "speakerSegments": [{"speaker": "kiko", "startSec": 0.0, "endSec": 0.2, "verified": True}],
                },
            ]
            for bad_doc in bad_cases:
                with self.assertRaises(PermanentJobError):
                    validator.validate(assembled=assembled, timestamps_doc=bad_doc)

    def test_11_trailing_silence_trim_and_canonical_sample_rate_normalization(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            adapter = _FakeSpeakerAdapter(tone_ms=650, trailing_silence_ms=350)
            registry = TtsProviderRegistry(
                adapters={EDGE_TTS_PROVIDER_NAME: adapter},
                channel_providers={"distriklol": EDGE_TTS_PROVIDER_NAME},
                default_provider=EDGE_TTS_PROVIDER_NAME,
            )
            base_identity = resolve_provider_voice_identity("distriklol")
            segs = build_speaker_directed_plan(
                dialogue_turns=[
                    DialogueTurn(speaker="kiko", text="Galon ini baru saya beli!"),
                    DialogueTurn(speaker="bara", text="Waduh gawat banget!"),
                ],
                channel_slug="distriklol",
                base_identity=base_identity,
                capabilities=EDGE_TTS_CAPABILITIES,
            )
            orch = SegmentSynthesisOrchestrator(registry=registry)
            synth = orch.synthesize_segments(segs, work_dir=tmp_path)

            recorded_cmds: list[list[str]] = []
            base_runner = _make_fake_ffmpeg_runner()

            def recording_runner(cmd: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
                recorded_cmds.append(list(cmd))
                return base_runner(cmd, **kwargs)

            assembled = AudioAssembler(runner=recording_runner).assemble(
                synth,
                work_dir=tmp_path,
                voiceover_path=tmp_path / "voiceover.mp3",
                final_audio_path=tmp_path / "final_audio.mp3",
            )

            # 1. Verify canonical PCM decode flags (44100 Hz, stereo, pcm_s16le) were passed to FFmpeg
            decode_cmds = [c for c in recorded_cmds if "pcm_s16le" in c]
            self.assertEqual(len(decode_cmds), len(synth))
            for cmd in decode_cmds:
                self.assertIn("44100", cmd)
                self.assertIn("-ac", cmd)
                self.assertEqual(cmd[cmd.index("-ac") + 1], "2")

            # 2. Explicitly verify trailing silence trim reduced effective_pcm_frames on non-final segment
            first_timing = assembled.segment_timings[0]
            self.assertTrue(first_timing.trim_applied)
            self.assertLess(first_timing.pcm_frames, first_timing.original_pcm_frames)

            # 3. Verify reconstructed speaker timestamp matches exact post-trim effective PCM frames
            rec = TimestampReconstructor().reconstruct(
                assembled.segment_timings,
                sample_rate=assembled.sample_rate,
                max_audio_duration_sec=assembled.final_meta.duration_sec,
            )
            expected_kiko_end = round(
                pcm_frames_to_ticks(first_timing.pcm_frames, assembled.sample_rate)
                / TICKS_PER_SECOND,
                4,
            )
            self.assertEqual(rec.speaker_segments[0].start_sec, 0.0)
            self.assertEqual(rec.speaker_segments[0].end_sec, expected_kiko_end)
            self.assertLessEqual(
                rec.speaker_segments[-1].end_sec, assembled.final_meta.duration_sec
            )

        # 4. Verify non-canonical sample rate (24000 Hz) from decoded WAV is rejected fail-closed
        with tempfile.TemporaryDirectory() as tmp2:
            tmp_path2 = Path(tmp2)
            adapter2 = _FakeSpeakerAdapter(tone_ms=500)
            registry2 = TtsProviderRegistry(
                adapters={EDGE_TTS_PROVIDER_NAME: adapter2},
                channel_providers={"distriklol": EDGE_TTS_PROVIDER_NAME},
                default_provider=EDGE_TTS_PROVIDER_NAME,
            )
            segs2 = build_speaker_directed_plan(
                dialogue_turns=[DialogueTurn(speaker="kiko", text="Halo.")],
                channel_slug="distriklol",
                base_identity=resolve_provider_voice_identity("distriklol"),
                capabilities=EDGE_TTS_CAPABILITIES,
            )
            synth2 = SegmentSynthesisOrchestrator(registry=registry2).synthesize_segments(
                segs2, work_dir=tmp_path2
            )
            base_runner2 = _make_fake_ffmpeg_runner()

            def wrong_sr_runner(cmd: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
                res = base_runner2(cmd, **kwargs)
                if Path(cmd[0]).name.lower().startswith("ffprobe") and cmd[-1].endswith(".wav"):
                    parsed = json.loads(res.stdout)
                    parsed["streams"][0]["sample_rate"] = "24000"
                    return subprocess.CompletedProcess(
                        args=cmd, returncode=0, stdout=json.dumps(parsed), stderr=""
                    )
                return res

            with self.assertRaises(PermanentJobError):
                AudioAssembler(runner=wrong_sr_runner).assemble(
                    synth2,
                    work_dir=tmp_path2,
                    voiceover_path=tmp_path2 / "voiceover.mp3",
                    final_audio_path=tmp_path2 / "final_audio.mp3",
                )

    def test_12_leading_and_trailing_trim_end_to_end_speaker_offset_integrity(self) -> None:
        """G-H2A: Leading + trailing trim on multi-speaker Distriklol preserves exact WAV frames,
        non-overlapping speakerSegments, and integer-adjusted word timestamps."""
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            sr = 44100

            class _LeadingSilenceSpeakerAdapter(_FakeSpeakerAdapter):
                def synthesize(self, request: TtsSynthesisRequest) -> ProviderSynthesisResult:
                    request.output_path.parent.mkdir(parents=True, exist_ok=True)
                    # 220ms leading silence + 500ms active tone + 400ms trailing silence
                    lead_f = int(sr * 0.22)
                    tone_f = int(sr * 0.50)
                    trail_f = int(sr * 0.40)
                    with wave.open(str(request.output_path), "wb") as wf:
                        wf.setnchannels(2)
                        wf.setsampwidth(2)
                        wf.setframerate(sr)
                        wf.writeframes(b"\x00\x00\x00\x00" * lead_f)
                        wf.writeframes(struct.pack("<hh", 4000, 4000) * tone_f)
                        wf.writeframes(b"\x00\x00\x00\x00" * trail_f)
                    # Word starts at 220ms, duration 450ms
                    words = (
                        WordTimestamp(
                            word=request.script_text.split()[0].strip(".,!?") or "Kata",
                            offset_ticks=2_200_000,
                            duration_ticks=4_500_000,
                            start_sec=0.22,
                            end_sec=0.67,
                            duration_sec=0.45,
                        ),
                    )
                    return ProviderSynthesisResult(
                        audio_path=request.output_path,
                        provider_name=EDGE_TTS_PROVIDER_NAME,
                        voice_id=request.voice_identity.voice_id,
                        timestamps=words,
                        bytes_written=request.output_path.stat().st_size,
                    )

            adapter = _LeadingSilenceSpeakerAdapter()
            registry = TtsProviderRegistry(
                adapters={EDGE_TTS_PROVIDER_NAME: adapter},
                channel_providers={"distriklol": EDGE_TTS_PROVIDER_NAME},
                default_provider=EDGE_TTS_PROVIDER_NAME,
            )
            segs = build_speaker_directed_plan(
                dialogue_turns=[
                    DialogueTurn(speaker="narrator", text="Pagi di komplek."),
                    DialogueTurn(speaker="kiko", text="Hah!"),
                    DialogueTurn(speaker="pak_kumis", text="Tenang dulu."),
                ],
                channel_slug="distriklol",
                base_identity=resolve_provider_voice_identity("distriklol"),
                capabilities=EDGE_TTS_CAPABILITIES,
            )
            synth = SegmentSynthesisOrchestrator(registry=registry).synthesize_segments(
                segs, work_dir=tmp_path
            )
            base_runner = _make_fake_ffmpeg_runner()

            def preserve_wav_runner(cmd: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
                # Preserve exact synthetic WAV written by _LeadingSilenceSpeakerAdapter when decoding
                if "pcm_s16le" in cmd and "-i" in cmd:
                    in_path = Path(cmd[cmd.index("-i") + 1])
                    out_path = Path(cmd[-1])
                    out_path.parent.mkdir(parents=True, exist_ok=True)
                    out_path.write_bytes(in_path.read_bytes())
                    return subprocess.CompletedProcess(args=cmd, returncode=0, stdout="", stderr="")
                return base_runner(cmd, **kwargs)

            assembled = AudioAssembler(runner=preserve_wav_runner).assemble(
                synth,
                work_dir=tmp_path,
                voiceover_path=tmp_path / "voiceover.mp3",
                final_audio_path=tmp_path / "final_audio.mp3",
            )

            # All 3 segments had 220ms leading silence -> leading trim applied on all 3
            for timing in assembled.segment_timings:
                self.assertTrue(timing.lead_trim_applied)
                self.assertTrue(timing.fade_in_applied)
                self.assertGreater(timing.lead_trimmed_frames, 0)
                self.assertLess(timing.pcm_frames, timing.original_pcm_frames)

            # Reconstructed word offsets must be shifted earlier by exact lead_trimmed_frames
            rec = TimestampReconstructor().reconstruct(
                assembled.segment_timings,
                sample_rate=assembled.sample_rate,
                max_audio_duration_sec=assembled.final_meta.duration_sec,
            )
            self.assertEqual(len(rec.words), 3)
            self.assertLess(rec.words[0].start_sec, 0.05)  # shifted from 0.22s down to ~0.03s!
            # Monotonic & non-overlapping speakerSegments (narrator excluded -> 2 visual speakers)
            self.assertEqual(len(rec.speaker_segments), 2)
            self.assertEqual(rec.speaker_segments[0].speaker, "kiko")
            self.assertEqual(rec.speaker_segments[1].speaker, "pak_kumis")
            self.assertLess(rec.speaker_segments[0].end_sec, rec.speaker_segments[1].start_sec)

            # Pre-upload AudioValidator must PASS cleanly
            ts_doc = {
                "version": 1,
                "episodeId": "11111111-1111-4111-8111-111111111111",
                "channelSlug": "distriklol",
                "voiceId": "id-ID-ArdiNeural",
                "durationSec": assembled.final_meta.duration_sec,
                "voiceoverDurationSec": assembled.voiceover_meta.duration_sec,
                "wordCount": len(rec.words),
                "words": [w.to_dict() for w in rec.words],
                "speakerSegments": [s.to_dict() for s in rec.speaker_segments],
            }
            AudioValidator().validate(assembled=assembled, timestamps_doc=ts_doc)


if __name__ == "__main__":
    unittest.main()
