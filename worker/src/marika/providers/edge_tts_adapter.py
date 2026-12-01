"""Adapter Edge-TTS untuk kontrak `TtsProviderAdapter` (Phase 3.10 Step 2A).

Membungkus implementasi `synthesize_voiceover_edge_tts()` eksisting tanpa mengubah
perilaku produksi, format output audio, maupun struktur `WordBoundary` timestamps.
"""

from __future__ import annotations

from worker.src.errors import PermanentJobError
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
    ) -> None:
        self._communicate_factory = communicate_factory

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
        """Menjalankan sintesis Edge-TTS tervalidasi dan mengembalikan `ProviderSynthesisResult`."""
        if not isinstance(request, TtsSynthesisRequest):
            raise PermanentJobError("Invalid TTS request: expected TtsSynthesisRequest.")

        validated_identity = self.validate_config(request.voice_identity)

        tts_res = synthesize_voiceover_edge_tts(
            script_text=request.script_text,
            output_path=request.output_path,
            voice_id=validated_identity.voice_id,
            rate=validated_identity.rate,
            pitch=validated_identity.pitch,
            timeout_sec=request.timeout_sec,
            communicate_factory=self._communicate_factory,
        )

        result = ProviderSynthesisResult(
            audio_path=tts_res.voiceover_path,
            provider_name=self.name,
            voice_id=tts_res.voice_id,
            timestamps=tuple(tts_res.timestamps),
            bytes_written=tts_res.bytes_written,
            metadata={
                "profileId": validated_identity.profile_id,
                "rate": validated_identity.rate,
                "pitch": validated_identity.pitch,
                "channelSlug": validated_identity.channel_slug,
            },
        )
        return validate_synthesis_result(result, require_word_timestamps=True)
