"""Offline regression tests for Increment 3.6M-G-H3H — Edge-TTS Prosody Safe Fallback.

Covers all 12 required scenarios:
1. Zero prosody succeeds without fallback.
2. Non-zero prosody succeeds without fallback.
3. NoAudioReceived with non-zero prosody triggers exactly one neutral fallback.
4. Fallback success produces valid audio and timestamps.
5. Fallback failure still raises RetryableJobError without masking failure.
6. Non-NoAudioReceived errors do not trigger fallback.
7. SegmentSynthesisOrchestrator avoids 3x repeated identical prosody retries when fallback succeeds.
8. Metadata records requested vs effective prosody and fallback reason.
9. Speaker identity and turn ordering remain intact.
10. AudioAssembler and TimestampReconstructor (speakerSegments) have zero regression.
11. Distriklol and LunaVault profiles remain isolated and permanently unchanged.
12. Non-Edge-TTS providers are completely unaffected.
"""

from __future__ import annotations

import asyncio
import math
import struct
import tempfile
import threading
import unittest
import wave
from pathlib import Path
from typing import Any

from worker.src.errors import JobTimeoutError, LeaseLostError, PermanentJobError, RetryableJobError
from worker.src.marika.audio_assembly import (
    AudioAssembler,
    MAX_ALLOWED_SEGMENT_RETRIES,
    SegmentSynthesisOrchestrator,
    TimestampReconstructor,
)
from worker.src.marika.providers import (
    EDGE_TTS_PROVIDER_NAME,
    EdgeTtsAdapter,
    ProviderCapabilities,
    ProviderSynthesisResult,
    ProviderVoiceIdentity,
    TtsProviderRegistry,
    TtsSynthesisRequest,
)
from worker.src.marika.providers.edge_tts_adapter import (
    DEFAULT_PROSODY_FALLBACK_DELAY_SEC,
    MAX_PROSODY_FALLBACK_DELAY_SEC,
    is_no_audio_received_error,
)
from worker.src.marika.storage_repo import DialogueTurn
from worker.src.marika.tts import WordTimestamp
from worker.src.marika.voice_direction import build_speaker_directed_plan
from worker.src.marika.voice_profiles import (
    CHANNEL_VOICE_PROFILES,
    resolve_provider_voice_identity,
)


class NoAudioReceived(Exception):
    """Exact exception class name matching `edge_tts.exceptions.NoAudioReceived`."""


class _FakeCommunicate:
    def __init__(self, chunks: list[dict[str, Any]] | None = None, error: Exception | None = None):
        self._chunks = chunks or []
        self._error = error

    async def stream(self):
        if self._error is not None:
            raise self._error
        for chunk in self._chunks:
            yield chunk


def _valid_chunks(text: str = "Halo dunia") -> list[dict[str, Any]]:
    words = text.split()
    chunks: list[dict[str, Any]] = [
        {"type": "audio", "data": b"ID3-FAKE-MP3-PAYLOAD-BYTES-1234567890"}
    ]
    offset = 500_000
    for w in words:
        chunks.append(
            {"type": "WordBoundary", "text": w, "offset": offset, "duration": 2_500_000}
        )
        offset += 3_000_000
    return chunks


def _write_pcm_wav(path: Path, duration_sec: float = 1.0, sr: int = 44100) -> None:
    n = int(duration_sec * sr)
    samples = [int(6000 * math.sin(2 * math.pi * 440.0 * i / sr)) for i in range(n)]
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(sr)
        frames = bytearray()
        for s in samples:
            frames.extend(struct.pack("<hh", s, s))
        w.writeframes(bytes(frames))


class _FakeNonEdgeProvider:
    @property
    def name(self) -> str:
        return "custom_tts"

    @property
    def capabilities(self) -> ProviderCapabilities:
        return ProviderCapabilities(
            provider_name="custom_tts",
            supports_rate=True,
            supports_pitch=True,
            supports_word_timestamps=True,
            supported_voices=frozenset({"custom-voice-1"}),
        )

    def validate_config(self, identity: ProviderVoiceIdentity) -> ProviderVoiceIdentity:
        return identity

    def synthesize(self, request: TtsSynthesisRequest) -> ProviderSynthesisResult:
        raise RetryableJobError("Custom provider failed (NoAudioReceived).") from NoAudioReceived(
            "custom no audio"
        )


class EdgeTtsProsodyFallbackTests(unittest.TestCase):
    def _make_identity(
        self,
        channel_slug: str = "distriklol",
        rate: str = "+8%",
        pitch: str = "+2Hz",
        profile_id: str = "distriklol_candidate_a",
    ) -> ProviderVoiceIdentity:
        return ProviderVoiceIdentity(
            channel_slug=channel_slug,
            provider_name=EDGE_TTS_PROVIDER_NAME,
            voice_id="id-ID-ArdiNeural",
            rate=rate,
            pitch=pitch,
            profile_id=profile_id,
        )

    def test_1_zero_prosody_succeeds_without_fallback(self) -> None:
        calls: list[tuple[str, str]] = []

        def factory(**kwargs: Any) -> _FakeCommunicate:
            calls.append((kwargs["rate"], kwargs["pitch"]))
            return _FakeCommunicate(chunks=_valid_chunks(kwargs["text"]))

        adapter = EdgeTtsAdapter(communicate_factory=factory)
        with tempfile.TemporaryDirectory() as tmp:
            res = adapter.synthesize(
                TtsSynthesisRequest(
                    script_text="Halo dunia",
                    output_path=Path(tmp) / "out.mp3",
                    voice_identity=self._make_identity(rate="+0%", pitch="+0Hz"),
                )
            )
        self.assertEqual(calls, [("+0%", "+0Hz")])
        self.assertFalse(res.metadata["prosodyFallbackUsed"])
        self.assertIsNone(res.metadata["prosodyFallbackReason"])
        self.assertEqual(res.metadata["requestedRate"], "+0%")
        self.assertEqual(res.metadata["effectiveRate"], "+0%")

    def test_2_nonzero_prosody_succeeds_without_fallback(self) -> None:
        calls: list[tuple[str, str]] = []

        def factory(**kwargs: Any) -> _FakeCommunicate:
            calls.append((kwargs["rate"], kwargs["pitch"]))
            return _FakeCommunicate(chunks=_valid_chunks(kwargs["text"]))

        adapter = EdgeTtsAdapter(communicate_factory=factory)
        with tempfile.TemporaryDirectory() as tmp:
            res = adapter.synthesize(
                TtsSynthesisRequest(
                    script_text="Halo dunia",
                    output_path=Path(tmp) / "out.mp3",
                    voice_identity=self._make_identity(rate="+8%", pitch="+2Hz"),
                )
            )
        self.assertEqual(calls, [("+8%", "+2Hz")])
        self.assertFalse(res.metadata["prosodyFallbackUsed"])
        self.assertEqual(res.metadata["requestedRate"], "+8%")
        self.assertEqual(res.metadata["requestedPitch"], "+2Hz")
        self.assertEqual(res.metadata["effectiveRate"], "+8%")
        self.assertEqual(res.metadata["effectivePitch"], "+2Hz")

    def test_3_4_8_no_audio_received_triggers_single_neutral_fallback_with_metadata(self) -> None:
        calls: list[tuple[str, str]] = []

        def factory(**kwargs: Any) -> _FakeCommunicate:
            calls.append((kwargs["rate"], kwargs["pitch"]))
            if kwargs["rate"] != "+0%" or kwargs["pitch"] != "+0Hz":
                return _FakeCommunicate(error=NoAudioReceived("No audio was received."))
            return _FakeCommunicate(chunks=_valid_chunks(kwargs["text"]))

        adapter = EdgeTtsAdapter(communicate_factory=factory)
        with tempfile.TemporaryDirectory() as tmp:
            out_path = Path(tmp) / "out.mp3"
            res = adapter.synthesize(
                TtsSynthesisRequest(
                    script_text="Es teh gratis",
                    output_path=out_path,
                    voice_identity=self._make_identity(rate="+8%", pitch="+2Hz"),
                )
            )
            self.assertTrue(out_path.exists())
            self.assertGreater(res.bytes_written, 0)
            self.assertEqual(len(res.timestamps), 3)

        self.assertEqual(calls, [("+8%", "+2Hz"), ("+0%", "+0Hz")])
        self.assertTrue(res.metadata["prosodyFallbackUsed"])
        self.assertEqual(res.metadata["prosodyFallbackReason"], "NoAudioReceived")
        self.assertEqual(res.metadata["requestedRate"], "+8%")
        self.assertEqual(res.metadata["requestedPitch"], "+2Hz")
        self.assertEqual(res.metadata["effectiveRate"], "+0%")
        self.assertEqual(res.metadata["effectivePitch"], "+0Hz")
        self.assertEqual(res.metadata["rate"], "+0%")
        self.assertEqual(res.metadata["pitch"], "+0Hz")

    def test_5_fallback_failure_still_raises_retryable_error(self) -> None:
        calls: list[tuple[str, str]] = []

        def factory(**kwargs: Any) -> _FakeCommunicate:
            calls.append((kwargs["rate"], kwargs["pitch"]))
            return _FakeCommunicate(error=NoAudioReceived("No audio was received."))

        adapter = EdgeTtsAdapter(communicate_factory=factory)
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(RetryableJobError):
                adapter.synthesize(
                    TtsSynthesisRequest(
                        script_text="Gagal total",
                        output_path=Path(tmp) / "out.mp3",
                        voice_identity=self._make_identity(rate="+8%", pitch="+2Hz"),
                    )
                )
        # Exactly 1 primary + 1 neutral fallback, never masked
        self.assertEqual(calls, [("+8%", "+2Hz"), ("+0%", "+0Hz")])

    def test_6_non_no_audio_errors_do_not_trigger_fallback(self) -> None:
        calls: list[tuple[str, str]] = []

        def factory_conn(**kwargs: Any) -> _FakeCommunicate:
            calls.append((kwargs["rate"], kwargs["pitch"]))
            return _FakeCommunicate(error=ConnectionError("network down"))

        adapter = EdgeTtsAdapter(communicate_factory=factory_conn)
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(RetryableJobError):
                adapter.synthesize(
                    TtsSynthesisRequest(
                        script_text="Tes jaringan",
                        output_path=Path(tmp) / "out.mp3",
                        voice_identity=self._make_identity(rate="+8%", pitch="+2Hz"),
                    )
                )
        self.assertEqual(calls, [("+8%", "+2Hz")])

        # Zero prosody + NoAudioReceived must NOT make a redundant second call
        zero_calls: list[tuple[str, str]] = []

        def factory_zero(**kwargs: Any) -> _FakeCommunicate:
            zero_calls.append((kwargs["rate"], kwargs["pitch"]))
            return _FakeCommunicate(error=NoAudioReceived("no audio"))

        adapter_zero = EdgeTtsAdapter(communicate_factory=factory_zero)
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(RetryableJobError):
                adapter_zero.synthesize(
                    TtsSynthesisRequest(
                        script_text="Tes netral",
                        output_path=Path(tmp) / "out.mp3",
                        voice_identity=self._make_identity(rate="+0%", pitch="+0Hz"),
                    )
                )
        self.assertEqual(zero_calls, [("+0%", "+0Hz")])

    def test_7_9_10_orchestrator_avoids_redundant_retries_and_preserves_speaker_pipeline(self) -> None:
        calls: list[tuple[str, str, str]] = []

        def factory(**kwargs: Any) -> _FakeCommunicate:
            calls.append((kwargs["text"], kwargs["rate"], kwargs["pitch"]))
            if kwargs["rate"] != "+0%" or kwargs["pitch"] != "+0Hz":
                return _FakeCommunicate(error=NoAudioReceived("No audio"))
            return _FakeCommunicate(chunks=_valid_chunks(kwargs["text"]))

        adapter = EdgeTtsAdapter(communicate_factory=factory)
        registry = TtsProviderRegistry()
        registry.register(adapter)
        base_identity = resolve_provider_voice_identity(
            channel_slug="distriklol",
            provider_name=adapter.name,
            legacy_db_voice_id="id-ID-ArdiNeural",
            strict_channel=True,
        )
        turns = (
            DialogueTurn(speaker="narrator", text="Pagi di pos satpam."),
            DialogueTurn(speaker="kiko", text="Pak Kumis serius nih?"),
            DialogueTurn(speaker="pak_kumis", text="Betul Kiko santai saja."),
            DialogueTurn(speaker="bara", text="Galon warung juga habis."),
        )
        plan = build_speaker_directed_plan(
            dialogue_turns=turns,
            channel_slug="distriklol",
            base_identity=base_identity,
            capabilities=adapter.capabilities,
        )
        orchestrator = SegmentSynthesisOrchestrator(
            registry=registry, max_retries=2, retry_backoff_base_sec=0.0
        )

        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp)
            synthesized = orchestrator.synthesize_segments(plan, work_dir=work_dir)
            # Every segment succeeded on attempt 1 (no 3x retry loop!)
            self.assertEqual(len(synthesized), len(plan))
            self.assertTrue(all(item.attempts_used == 1 for item in synthesized))
            self.assertEqual(
                [item.segment.speaker for item in synthesized],
                ["narrator", "kiko", "pak_kumis", "bara"],
            )
            self.assertTrue(
                all(item.synthesis.metadata["prosodyFallbackUsed"] for item in synthesized)
            )
            # Verify AudioAssembler + TimestampReconstructor produce valid speakerSegments
            # (replace raw fake mp3 with real PCM wav for ffmpeg decode in offline test)
            for item in synthesized:
                _write_pcm_wav(item.synthesis.audio_path, duration_sec=1.2)
            assembler = AudioAssembler(ffmpeg_bin="ffmpeg", ffprobe_bin="ffprobe")
            assembled = assembler.assemble(
                synthesized,
                work_dir=work_dir,
                voiceover_path=work_dir / "vo.mp3",
                final_audio_path=work_dir / "final.mp3",
                sfx_path=None,
                require_word_timestamps=True,
            )
            reconstructed = TimestampReconstructor().reconstruct(
                assembled.segment_timings,
                sample_rate=assembled.sample_rate,
                supports_word_timestamps=True,
                max_audio_duration_sec=assembled.final_meta.duration_sec,
            )
            self.assertEqual(
                [seg.speaker for seg in reconstructed.speaker_segments],
                ["kiko", "pak_kumis", "bara"],
            )
            self.assertTrue(all(seg.verified for seg in reconstructed.speaker_segments))

    def test_11_distriklol_and_lunavault_isolated_and_profiles_unchanged(self) -> None:
        # Permanent channel voice profiles MUST remain intact
        self.assertEqual(CHANNEL_VOICE_PROFILES["distriklol"].rate, "+8%")
        self.assertEqual(CHANNEL_VOICE_PROFILES["distriklol"].pitch, "+2Hz")
        self.assertEqual(CHANNEL_VOICE_PROFILES["lunavault"].rate, "-6%")
        self.assertEqual(CHANNEL_VOICE_PROFILES["lunavault"].pitch, "-5Hz")

        def factory(**kwargs: Any) -> _FakeCommunicate:
            # Fail only distriklol (+8%), let lunavault (-6%) succeed directly
            if kwargs["rate"] == "+8%":
                return _FakeCommunicate(error=NoAudioReceived("distriklol rejected"))
            return _FakeCommunicate(chunks=_valid_chunks(kwargs["text"]))

        adapter = EdgeTtsAdapter(communicate_factory=factory)
        with tempfile.TemporaryDirectory() as tmp:
            d_res = adapter.synthesize(
                TtsSynthesisRequest(
                    script_text="Halo Distrik",
                    output_path=Path(tmp) / "d.mp3",
                    voice_identity=self._make_identity("distriklol", "+8%", "+2Hz"),
                )
            )
            l_res = adapter.synthesize(
                TtsSynthesisRequest(
                    script_text="Arsip rahasia",
                    output_path=Path(tmp) / "l.mp3",
                    voice_identity=self._make_identity("lunavault", "-6%", "-5Hz", "lunavault_candidate_b"),
                )
            )
        self.assertTrue(d_res.metadata["prosodyFallbackUsed"])
        self.assertEqual(d_res.metadata["effectiveRate"], "+0%")
        self.assertFalse(l_res.metadata["prosodyFallbackUsed"])
        self.assertEqual(l_res.metadata["effectiveRate"], "-6%")
        self.assertEqual(l_res.metadata["effectivePitch"], "-5Hz")

    def test_12_non_edge_tts_provider_unaffected(self) -> None:
        registry = TtsProviderRegistry()
        custom = _FakeNonEdgeProvider()
        registry.register(custom)
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(RetryableJobError):
                registry.get_adapter("custom_tts").synthesize(
                    TtsSynthesisRequest(
                        script_text="Tes provider lain",
                        output_path=Path(tmp) / "c.mp3",
                        voice_identity=ProviderVoiceIdentity(
                            channel_slug="distriklol",
                            provider_name="custom_tts",
                            voice_id="custom-voice-1",
                            rate="+8%",
                            pitch="+2Hz",
                        ),
                    )
                )

    def test_13_transient_no_audio_retry_succeeds_with_exponential_backoff_and_pacing(self) -> None:
        sleeps: list[float] = []
        call_count = 0

        def factory(**kwargs: Any) -> _FakeCommunicate:
            nonlocal call_count
            call_count += 1
            # Attempt 1 (primary + neutral fallback = calls 1 & 2) both hit transient NoAudioReceived
            # Attempt 2 (call 3, primary prosody) succeeds!
            if call_count <= 2:
                return _FakeCommunicate(error=NoAudioReceived("transient drop"))
            return _FakeCommunicate(chunks=_valid_chunks(kwargs["text"]))

        adapter = EdgeTtsAdapter(
            communicate_factory=factory, fallback_delay_sec=0.35, sleep_fn=sleeps.append
        )
        registry = TtsProviderRegistry()
        registry.register(adapter)
        base_identity = resolve_provider_voice_identity(
            channel_slug="distriklol",
            provider_name=adapter.name,
            legacy_db_voice_id="id-ID-ArdiNeural",
            strict_channel=True,
        )
        plan = build_speaker_directed_plan(
            dialogue_turns=(
                DialogueTurn(speaker="kiko", text="Halo Pak Kumis!"),
                DialogueTurn(speaker="pak_kumis", text="Halo juga Kiko!"),
            ),
            channel_slug="distriklol",
            base_identity=base_identity,
            capabilities=adapter.capabilities,
        )
        orch = SegmentSynthesisOrchestrator(
            registry=registry,
            max_retries=3,
            retry_backoff_base_sec=0.5,
            inter_segment_pacing_sec=0.5,
            sleep_fn=sleeps.append,
        )
        with tempfile.TemporaryDirectory() as tmp:
            res = orch.synthesize_segments(plan, work_dir=Path(tmp))
            # Verify no orphan failed attempt files remain
            seg_files = list((Path(tmp) / "segments").glob("*"))
            self.assertEqual(len(seg_files), 2)

        self.assertEqual(len(res), 2)
        self.assertEqual(res[0].attempts_used, 2)
        self.assertFalse(res[0].synthesis.metadata["prosodyFallbackUsed"])
        self.assertEqual(res[1].attempts_used, 1)
        # Sleep sequence: 0.35 (fallback delay on attempt 1) -> 1.0 (exp backoff for NoAudioReceived) -> 0.5 (inter-segment pacing)
        self.assertEqual(sleeps, [0.35, 1.0, 0.5])

    def test_14_exponential_backoff_cap_and_retry_limit_validation(self) -> None:
        sleeps: list[float] = []

        def always_no_audio(**kwargs: Any) -> _FakeCommunicate:
            return _FakeCommunicate(error=NoAudioReceived("persistent drop"))

        adapter = EdgeTtsAdapter(
            communicate_factory=always_no_audio, fallback_delay_sec=0.0, sleep_fn=sleeps.append
        )
        registry = TtsProviderRegistry()
        registry.register(adapter)
        base_identity = resolve_provider_voice_identity(
            channel_slug="distriklol",
            provider_name=adapter.name,
            legacy_db_voice_id="id-ID-ArdiNeural",
            strict_channel=True,
        )
        plan = build_speaker_directed_plan(
            dialogue_turns=(DialogueTurn(speaker="kiko", text="Tes gagal."),),
            channel_slug="distriklol",
            base_identity=base_identity,
            capabilities=adapter.capabilities,
        )
        orch = SegmentSynthesisOrchestrator(
            registry=registry,
            max_retries=3,
            retry_backoff_base_sec=0.5,
            inter_segment_pacing_sec=0.0,
            sleep_fn=sleeps.append,
        )
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(RetryableJobError):
                orch.synthesize_segments(plan, work_dir=Path(tmp))
            # All failed attempt files must be cleaned up
            self.assertEqual(list((Path(tmp) / "segments").glob("*")), [])
        # Exponential NoAudioReceived backoff: 1.0s, 2.0s, 4.0s
        self.assertEqual(sleeps, [1.0, 2.0, 4.0])

        # Bounds enforcement
        with self.assertRaises(PermanentJobError):
            SegmentSynthesisOrchestrator(
                registry=registry, max_retries=MAX_ALLOWED_SEGMENT_RETRIES + 1
            )
        with self.assertRaises(PermanentJobError):
            SegmentSynthesisOrchestrator(
                registry=registry, inter_segment_pacing_sec=-0.1
            )

    def test_15_deadline_aware_backoff_deterministic_clock(self) -> None:
        base_identity = resolve_provider_voice_identity(
            channel_slug="distriklol",
            provider_name=EDGE_TTS_PROVIDER_NAME,
            legacy_db_voice_id="id-ID-ArdiNeural",
            strict_channel=True,
        )

        # A. Deadline already expired before backoff -> immediate JobTimeoutError, 0 sleep, 0 retry
        now = [100.0]
        sleeps: list[float] = []
        synth_calls = [0]

        def factory_advance_past_deadline(**kwargs: Any) -> _FakeCommunicate:
            synth_calls[0] += 1
            now[0] += 2.0  # exceeds 1.0s total_timeout_sec
            return _FakeCommunicate(error=NoAudioReceived("drop"))

        adapter_a = EdgeTtsAdapter(
            communicate_factory=factory_advance_past_deadline,
            fallback_delay_sec=0.0,
            sleep_fn=sleeps.append,
        )
        reg_a = TtsProviderRegistry()
        reg_a.register(adapter_a)
        plan = build_speaker_directed_plan(
            dialogue_turns=(DialogueTurn(speaker="kiko", text="Tes timeout."),),
            channel_slug="distriklol",
            base_identity=base_identity,
            capabilities=adapter_a.capabilities,
        )
        orch_a = SegmentSynthesisOrchestrator(
            registry=reg_a,
            max_retries=2,
            retry_backoff_base_sec=0.5,
            inter_segment_pacing_sec=0.0,
            sleep_fn=lambda d: (sleeps.append(d), now.__setitem__(0, now[0] + d)),
            clock_fn=lambda: now[0],
        )
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(JobTimeoutError):
                orch_a.synthesize_segments(plan, work_dir=Path(tmp), total_timeout_sec=1.0)
        self.assertEqual(sleeps, [])
        self.assertEqual(synth_calls[0], 2)  # Attempt 1 (primary + neutral fallback), 0 retry

        # B. Remaining deadline (0.3s) shorter than backoff (1.0s) -> sleep clamped to 0.3s, 0 retry
        now = [200.0]
        sleeps = []
        synth_calls = [0]

        def factory_leave_03s(**kwargs: Any) -> _FakeCommunicate:
            synth_calls[0] += 1
            if synth_calls[0] == 1:
                now[0] += 0.7  # leaves 0.3s out of 1.0s deadline
            return _FakeCommunicate(error=NoAudioReceived("drop"))

        adapter_b = EdgeTtsAdapter(
            communicate_factory=factory_leave_03s,
            fallback_delay_sec=0.0,
            sleep_fn=sleeps.append,
        )
        reg_b = TtsProviderRegistry()
        reg_b.register(adapter_b)
        orch_b = SegmentSynthesisOrchestrator(
            registry=reg_b,
            max_retries=2,
            retry_backoff_base_sec=0.5,
            inter_segment_pacing_sec=0.0,
            sleep_fn=lambda d: (sleeps.append(round(d, 4)), now.__setitem__(0, now[0] + d)),
            clock_fn=lambda: now[0],
        )
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(JobTimeoutError):
                orch_b.synthesize_segments(plan, work_dir=Path(tmp), total_timeout_sec=1.0)
        self.assertEqual(sleeps, [0.3])
        self.assertEqual(synth_calls[0], 2)  # No retry synthesis after deadline expires

        # C. Deadline sufficient -> full 1.0s backoff, retry succeeds on attempt 2
        now = [300.0]
        sleeps = []
        synth_calls = [0]

        def factory_recover_attempt2(**kwargs: Any) -> _FakeCommunicate:
            synth_calls[0] += 1
            if synth_calls[0] <= 2:
                return _FakeCommunicate(error=NoAudioReceived("transient"))
            return _FakeCommunicate(chunks=_valid_chunks(kwargs["text"]))

        adapter_c = EdgeTtsAdapter(
            communicate_factory=factory_recover_attempt2,
            fallback_delay_sec=0.0,
            sleep_fn=sleeps.append,
        )
        reg_c = TtsProviderRegistry()
        reg_c.register(adapter_c)
        orch_c = SegmentSynthesisOrchestrator(
            registry=reg_c,
            max_retries=2,
            retry_backoff_base_sec=0.5,
            inter_segment_pacing_sec=0.0,
            sleep_fn=lambda d: (sleeps.append(round(d, 4)), now.__setitem__(0, now[0] + d)),
            clock_fn=lambda: now[0],
        )
        with tempfile.TemporaryDirectory() as tmp:
            res_c = orch_c.synthesize_segments(plan, work_dir=Path(tmp), total_timeout_sec=10.0)
        self.assertEqual(sleeps, [1.0])
        self.assertEqual(res_c[0].attempts_used, 2)

        # D. Abort triggered during backoff sleep -> raises immediately after sleep, 0 retry
        now = [400.0]
        sleeps = []
        synth_calls = [0]
        cancel_ev = threading.Event()

        def sleep_and_cancel(d: float) -> None:
            sleeps.append(round(d, 4))
            now[0] += d
            cancel_ev.set()

        adapter_d = EdgeTtsAdapter(
            communicate_factory=lambda **kw: (
                synth_calls.__setitem__(0, synth_calls[0] + 1),
                _FakeCommunicate(error=NoAudioReceived("drop")),
            )[1],
            fallback_delay_sec=0.0,
            sleep_fn=sleeps.append,
        )
        reg_d = TtsProviderRegistry()
        reg_d.register(adapter_d)
        orch_d = SegmentSynthesisOrchestrator(
            registry=reg_d,
            max_retries=2,
            retry_backoff_base_sec=0.5,
            inter_segment_pacing_sec=0.0,
            sleep_fn=sleep_and_cancel,
            clock_fn=lambda: now[0],
        )
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(JobTimeoutError):
                orch_d.synthesize_segments(
                    plan, work_dir=Path(tmp), total_timeout_sec=10.0, cancel_event=cancel_ev
                )
        self.assertEqual(sleeps, [1.0])
        self.assertEqual(synth_calls[0], 2)  # No retry after abort

    def test_16_fallback_delay_finite_validation(self) -> None:
        # Reject NaN, +Inf, -Inf, and bool
        for bad in (float("nan"), float("inf"), float("-inf"), True):
            with self.assertRaises(PermanentJobError):
                EdgeTtsAdapter(fallback_delay_sec=bad)  # type: ignore[arg-type]

        # Clamp negative and above-max finite values; preserve default and normal values
        self.assertEqual(EdgeTtsAdapter()._fallback_delay_sec, DEFAULT_PROSODY_FALLBACK_DELAY_SEC)
        self.assertEqual(EdgeTtsAdapter(fallback_delay_sec=-2.5)._fallback_delay_sec, 0.0)
        self.assertEqual(
            EdgeTtsAdapter(fallback_delay_sec=9.0)._fallback_delay_sec,
            MAX_PROSODY_FALLBACK_DELAY_SEC,
        )
        self.assertEqual(EdgeTtsAdapter(fallback_delay_sec=1.25)._fallback_delay_sec, 1.25)

    def test_17_shared_bounded_no_audio_received_helper(self) -> None:
        # 1. Direct error
        direct = NoAudioReceived("direct")
        self.assertTrue(is_no_audio_received_error(direct))

        # 2. 1-hop wrapped error
        wrapped = RetryableJobError("wrap1")
        wrapped.__cause__ = direct
        self.assertTrue(is_no_audio_received_error(wrapped))

        # 3. Multi-hop nested error (within 5-hop bound)
        e2 = RuntimeError("hop2")
        e2.__cause__ = wrapped
        e3 = RetryableJobError("hop3")
        e3.__cause__ = e2
        self.assertTrue(is_no_audio_received_error(e3))

        # 4. Beyond 5-hop bound -> False
        deep: BaseException = direct
        for i in range(6):
            nxt = RuntimeError(f"depth_{i}")
            nxt.__cause__ = deep
            deep = nxt
        self.assertFalse(is_no_audio_received_error(deep))

        # 5. Non-matching error
        self.assertFalse(is_no_audio_received_error(ConnectionError("net")))

        # 6. Circular __cause__ chain -> terminates safely with False
        cyc_a = RuntimeError("a")
        cyc_b = RuntimeError("b")
        cyc_a.__cause__ = cyc_b
        cyc_b.__cause__ = cyc_a
        self.assertFalse(is_no_audio_received_error(cyc_a))


if __name__ == "__main__":
    unittest.main()
