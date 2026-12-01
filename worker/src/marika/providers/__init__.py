"""Paket abstraksi provider TTS Marika (Phase 3.10 Step 2A)."""

from worker.src.marika.providers.base import (
    DEFAULT_TTS_PROVIDER_NAME,
    ProviderCapabilities,
    ProviderSynthesisResult,
    ProviderVoiceIdentity,
    TtsProviderAdapter,
    TtsProviderRegistry,
    TtsSynthesisRequest,
    validate_provider_voice_identity,
    validate_synthesis_result,
)
from worker.src.marika.providers.edge_tts_adapter import (
    EDGE_TTS_CAPABILITIES,
    EDGE_TTS_PROVIDER_NAME,
    EDGE_TTS_SUPPORTED_VOICES,
    EdgeTtsAdapter,
)

__all__ = [
    "DEFAULT_TTS_PROVIDER_NAME",
    "EDGE_TTS_CAPABILITIES",
    "EDGE_TTS_PROVIDER_NAME",
    "EDGE_TTS_SUPPORTED_VOICES",
    "EdgeTtsAdapter",
    "ProviderCapabilities",
    "ProviderSynthesisResult",
    "ProviderVoiceIdentity",
    "TtsProviderAdapter",
    "TtsProviderRegistry",
    "TtsSynthesisRequest",
    "validate_provider_voice_identity",
    "validate_synthesis_result",
]
