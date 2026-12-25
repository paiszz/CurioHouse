"""Adapter Edge-TTS untuk kontrak `TtsProviderAdapter` (Phase 3.10 Step 2A).

Membungkus implementasi `synthesize_voiceover_edge_tts()` eksisting tanpa mengubah
perilaku produksi, format output audio, maupun struktur `WordBoundary` timestamps.
"""

from __future__ import annotations

import math
import time
from typing import Callable

from worker.src.errors import PermanentJobError, RetryableJobError
from worker.src.marika.providers.base import (
    DEFAULT_TTS_PROVIDER_NAME,
    ProviderCapabilities,
    ProviderSynthesisResult,
    ProviderVoiceIdentity,
    TtsSynthesisRequest,
    validate_provider_voice_identity,
    validate_synthesis_result,
)
from worker.src.marika.tts import (
    CommunicateFactory,
    synthesize_voiceover_edge_tts,
)

EDGE_TTS_PROVIDER_NAME = DEFAULT_TTS_PROVIDER_NAME
NEUTRAL_EDGE_TTS_RATE = "+0%"
NEUTRAL_EDGE_TTS_PITCH = "+0Hz"
DEFAULT_PROSODY_FALLBACK_DELAY_SEC = 0.35
MAX_PROSODY_FALLBACK_DELAY_SEC = 2.0


def _is_neutral_prosody(rate: str, pitch: str) -> bool:
    return rate in ("+0%", "-0%") and pitch in ("+0Hz", "-0Hz")


def is_no_audio_received_error(exc: BaseException, *, max_depth: int = 5) -> bool:
    """Identifies `NoAudioReceived` across a bounded `__cause__` chain without infinite loops."""
    seen: set[int] = set()
    current: BaseException | None = exc
    hops = 0
    while current is not None and hops <= max_depth:
        obj_id = id(current)
        if obj_id in seen:
            break
        seen.add(obj_id)
        if type(current).__name__ == "NoAudioReceived":
            return True
        current = current.__cause__
        hops += 1
    return False


_is_no_audio_received_error = is_no_audio_received_error

# Daftar voice resmi Bahasa Indonesia yang didukung adapter Edge-TTS.
EDGE_TTS_SUPPORTED_VOICES: frozenset[str] = frozenset(
    {
        "id-ID-ArdiNeural",
        "id-ID-GadisNeural",
    }
)

EDGE_TTS_CAPABILITIES = ProviderCapabilities(
    provider_name=EDGE_TTS_PROVIDER_NAME,
    supports_rate=True,
    supports_pitch=True,
    supports_word_timestamps=True,
    supports_emotion=False,
    supports_emphasis=False,
    supports_explicit_pause=False,
    supported_voices=EDGE_TTS_SUPPORTED_VOICES,
)


class EdgeTtsAdapter:
    """Implementasi `TtsProviderAdapter` berbasis `edge-tts` sebagai baseline & fallback."""

    def __init__(
        self,
        *,
        communicate_factory: CommunicateFactory | None = None,
        fallback_delay_sec: float = DEFAULT_PROSODY_FALLBACK_DELAY_SEC,
        sleep_fn: Callable[[float], None] = time.sleep,
    ) -> None:
        if isinstance(fallback_delay_sec, bool) or not isinstance(
            fallback_delay_sec, (int, float)
        ):
            raise PermanentJobError(
                "Invalid fallback_delay_sec: expected finite number."
            )
        delay_val = float(fallback_delay_sec)
        if not math.isfinite(delay_val):
            raise PermanentJobError(
                "Invalid fallback_delay_sec: NaN or Infinity is not allowed."
            )
        self._communicate_factory = communicate_factory
        self._fallback_delay_sec = max(
            0.0, min(MAX_PROSODY_FALLBACK_DELAY_SEC, delay_val)
        )
        self._sleep_fn = sleep_fn

    @property
    def name(self) -> str:
        return EDGE_TTS_PROVIDER_NAME

    @property
    def capabilities(self) -> ProviderCapabilities:
        return EDGE_TTS_CAPABILITIES

    def validate_config(
        self, identity: ProviderVoiceIdentity
    ) -> ProviderVoiceIdentity:
        """Memvalidasi identitas suara terhadap allowlist & kapabilitas Edge-TTS."""
        return validate_provider_voice_identity(identity, self.capabilities)

    def synthesize(self, request: TtsSynthesisRequest) -> ProviderSynthesisResult:
        """Menjalankan sintesis Edge-TTS tervalidasi dan mengembalikan `ProviderSynthesisResult`.

        Jika sintesis dengan prosody non-zero gagal spesifik dengan `NoAudioReceived`,
        adapter mencoba tepat satu kali fallback aman ke prosody netral (`+0%`, `+0Hz`)
        tanpa mengubah profil permanen maupun menyamarkan kegagalan lain.
        """
        if not isinstance(request, TtsSynthesisRequest):
            raise PermanentJobError("Invalid TTS request: expected TtsSynthesisRequest.")

        validated_identity = self.validate_config(request.voice_identity)
        requested_rate = validated_identity.rate
        requested_pitch = validated_identity.pitch
        effective_rate = requested_rate
        effective_pitch = requested_pitch
        prosody_fallback_used = False
        prosody_fallback_reason: str | None = None

        try:
            tts_res = synthesize_voiceover_edge_tts(
                script_text=request.script_text,
                output_path=request.output_path,
                voice_id=validated_identity.voice_id,
                rate=requested_rate,
                pitch=requested_pitch,
                timeout_sec=request.timeout_sec,
                communicate_factory=self._communicate_factory,
            )
        except RetryableJobError as exc:
            if (
                _is_no_audio_received_error(exc)
                and not _is_neutral_prosody(requested_rate, requested_pitch)
            ):
                request.output_path.unlink(missing_ok=True)
                if self._fallback_delay_sec > 0.0:
                    self._sleep_fn(self._fallback_delay_sec)
                tts_res = synthesize_voiceover_edge_tts(
                    script_text=request.script_text,
                    output_path=request.output_path,
                    voice_id=validated_identity.voice_id,
                    rate=NEUTRAL_EDGE_TTS_RATE,
                    pitch=NEUTRAL_EDGE_TTS_PITCH,
                    timeout_sec=request.timeout_sec,
                    communicate_factory=self._communicate_factory,
                )
                effective_rate = NEUTRAL_EDGE_TTS_RATE
                effective_pitch = NEUTRAL_EDGE_TTS_PITCH
                prosody_fallback_used = True
                prosody_fallback_reason = "NoAudioReceived"
            else:
                raise

        result = ProviderSynthesisResult(
            audio_path=tts_res.voiceover_path,
            provider_name=self.name,
            voice_id=tts_res.voice_id,
            timestamps=tuple(tts_res.timestamps),
            bytes_written=tts_res.bytes_written,
            metadata={
                "profileId": validated_identity.profile_id,
                "rate": effective_rate,
                "pitch": effective_pitch,
                "requestedRate": requested_rate,
                "requestedPitch": requested_pitch,
                "effectiveRate": effective_rate,
                "effectivePitch": effective_pitch,
                "prosodyFallbackUsed": prosody_fallback_used,
                "prosodyFallbackReason": prosody_fallback_reason,
                "channelSlug": validated_identity.channel_slug,
            },
        )
        return validate_synthesis_result(result, require_word_timestamps=True)
