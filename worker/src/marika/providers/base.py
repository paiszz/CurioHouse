"""Kontrak dasar abstraksi provider TTS untuk Marika Voice Direction Engine (Phase 3.10 Step 2A).

Memisahkan kontrak provider dari implementasi spesifik (Edge-TTS dan provider alternatif
di tahap mendatang) agar identitas suara, kapabilitas prosody, validasi konfigurasi,
dan penanganan error bersifat konsisten serta terisolasi per provider.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Mapping, Protocol, runtime_checkable

from worker.src.errors import PermanentJobError
from worker.src.marika.tts import WordTimestamp
from worker.src.marika.voice_profiles import (
    validate_marika_channel_slug,
    validate_rate_pitch,
)

DEFAULT_TTS_PROVIDER_NAME = "edge_tts"
TIMESTAMP_AUDIO_DURATION_TOLERANCE_SEC = 0.05  # Toleransi pembulatan frame MP3 vs tick 100ns


@dataclass(frozen=True)
class ProviderCapabilities:
    """Deklarasi kapabilitas resmi milik satu provider TTS."""

    provider_name: str
    supports_rate: bool = False
    supports_pitch: bool = False
    supports_word_timestamps: bool = False
    supports_emotion: bool = False
    supports_emphasis: bool = False
    supports_explicit_pause: bool = False
    supported_voices: frozenset[str] = frozenset()

    def to_dict(self) -> dict[str, Any]:
        return {
            "providerName": self.provider_name,
            "supportsRate": self.supports_rate,
            "supportsPitch": self.supports_pitch,
            "supportsWordTimestamps": self.supports_word_timestamps,
            "supportsEmotion": self.supports_emotion,
            "supportsEmphasis": self.supports_emphasis,
            "supportsExplicitPause": self.supports_explicit_pause,
            "supportedVoiceCount": len(self.supported_voices),
        }


@dataclass(frozen=True)
class ProviderVoiceIdentity:
    """Identitas suara terikat-provider untuk satu channel.

    Memisahkan identitas suara (`voice_id`, `provider_name`) dari arahan prosody
    (`rate`, `pitch`) serta mencegah `voice_id` lintas provider tercampur.
    """

    channel_slug: str
    provider_name: str
    voice_id: str
    rate: str = "+0%"
    pitch: str = "+0Hz"
    profile_id: str = "default"
    metadata: Mapping[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "channelSlug": self.channel_slug,
            "providerName": self.provider_name,
            "voice": self.voice_id,
            "rate": self.rate,
            "pitch": self.pitch,
            "profileId": self.profile_id,
        }


@dataclass(frozen=True)
class TtsSynthesisRequest:
    """Permintaan sintesis standar yang diterima oleh seluruh `TtsProviderAdapter`."""

    script_text: str
    output_path: Path
    voice_identity: ProviderVoiceIdentity
    timeout_sec: float = 90.0


@dataclass(frozen=True)
class ProviderSynthesisResult:
    """Hasil sintesis terstandarisasi dari provider TTS (audio + word timestamps + metadata)."""

    audio_path: Path
    provider_name: str
    voice_id: str
    timestamps: tuple[WordTimestamp, ...]
    bytes_written: int
    metadata: Mapping[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "audioPath": str(self.audio_path),
            "providerName": self.provider_name,
            "voiceId": self.voice_id,
            "wordCount": len(self.timestamps),
            "bytesWritten": self.bytes_written,
            "metadata": dict(self.metadata),
        }


def validate_provider_voice_identity(
    identity: ProviderVoiceIdentity,
    capabilities: ProviderCapabilities,
) -> ProviderVoiceIdentity:
    """Memvalidasi identitas suara terhadap kapabilitas & allowlist provider target.

    Mencegah `voice_id` milik provider lain masuk ke adapter yang salah.
    """
    if not isinstance(identity, ProviderVoiceIdentity):
        raise PermanentJobError("Invalid voice identity: expected ProviderVoiceIdentity.")
    if not isinstance(capabilities, ProviderCapabilities):
        raise PermanentJobError("Invalid provider capabilities object.")

    clean_slug = validate_marika_channel_slug(identity.channel_slug)
    clean_provider = (
        identity.provider_name.strip().lower()
        if isinstance(identity.provider_name, str)
        else ""
    )
    expected_provider = capabilities.provider_name.strip().lower()
    if not clean_provider or clean_provider != expected_provider:
        raise PermanentJobError(
            f"Provider mismatch: voice identity targets '{clean_provider or 'empty'}', "
            f"but adapter is '{expected_provider}'."
        )

    clean_voice = (
        identity.voice_id.strip() if isinstance(identity.voice_id, str) else ""
    )
    if not clean_voice or len(clean_voice) > 128:
        raise PermanentJobError("Invalid voice_id in ProviderVoiceIdentity.")
    if (
        capabilities.supported_voices
        and clean_voice not in capabilities.supported_voices
    ):
        raise PermanentJobError(
            f"Voice ID '{clean_voice}' is not supported by provider '{expected_provider}'."
        )

    clean_rate, clean_pitch = validate_rate_pitch(identity.rate, identity.pitch)
    clean_profile_id = (
        identity.profile_id.strip()
        if isinstance(identity.profile_id, str) and identity.profile_id.strip()
        else "default"
    )
    safe_meta = dict(identity.metadata) if isinstance(identity.metadata, Mapping) else {}

    return ProviderVoiceIdentity(
        channel_slug=clean_slug,
        provider_name=expected_provider,
        voice_id=clean_voice,
        rate=clean_rate,
        pitch=clean_pitch,
        profile_id=clean_profile_id,
        metadata=safe_meta,
    )


def _require_finite_timestamp_number(value: Any, label: str) -> float:
    """Memastikan nilai numerik timestamp bertipe angka nyata (bukan bool) dan finite."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise PermanentJobError(f"Invalid {label}: expected finite number.")
    num = float(value)
    if not math.isfinite(num):
        raise PermanentJobError(f"Invalid {label}: NaN or Infinity is not allowed.")
    return num


def validate_synthesis_result(
    result: ProviderSynthesisResult,
    *,
    require_word_timestamps: bool = True,
    max_audio_duration_sec: float | None = None,
    duration_tolerance_sec: float = TIMESTAMP_AUDIO_DURATION_TOLERANCE_SEC,
) -> ProviderSynthesisResult:
    """Memvalidasi hasil sintesis provider sebelum dilanjutkan ke tahap FFmpeg/Storage.

    - Mendukung provider tanpa word timestamps melalui `require_word_timestamps=False`.
    - Memastikan seluruh nilai timestamp finite (menolak NaN/Infinity), non-negatif,
      berdurasi positif (`duration_sec > 0` dan `end_sec > start_sec`), serta terurut monotonik.
    - Jika `max_audio_duration_sec` (durasi aktual dari FFprobe) diberikan, memastikan
      tidak ada timestamp yang melampaui durasi audio aktual + `duration_tolerance_sec`.
    """
    if not isinstance(result, ProviderSynthesisResult):
        raise PermanentJobError("Invalid synthesis result: expected ProviderSynthesisResult.")
    if not isinstance(result.audio_path, Path):
        raise PermanentJobError("Synthesis result audio_path must be a Path.")
    if not result.audio_path.exists() or not result.audio_path.is_file():
        raise PermanentJobError(
            f"Synthesized audio file does not exist: {result.audio_path.name}"
        )
    actual_size = result.audio_path.stat().st_size
    if actual_size <= 0 or result.bytes_written <= 0:
        raise PermanentJobError("Synthesized audio file is empty (0 bytes).")
    if not isinstance(result.provider_name, str) or not result.provider_name.strip():
        raise PermanentJobError("Synthesis result missing provider_name.")
    if not isinstance(result.voice_id, str) or not result.voice_id.strip():
        raise PermanentJobError("Synthesis result missing voice_id.")

    max_allowed_end: float | None = None
    if max_audio_duration_sec is not None:
        clean_max_dur = _require_finite_timestamp_number(
            max_audio_duration_sec, "max_audio_duration_sec"
        )
        if clean_max_dur <= 0.0:
            raise PermanentJobError("max_audio_duration_sec must be greater than 0.")
        clean_tol = _require_finite_timestamp_number(
            duration_tolerance_sec, "duration_tolerance_sec"
        )
        if clean_tol < 0.0:
            raise PermanentJobError("duration_tolerance_sec cannot be negative.")
        max_allowed_end = clean_max_dur + clean_tol

    if require_word_timestamps and len(result.timestamps) == 0:
        raise PermanentJobError("Synthesis result missing required word timestamps.")

    prev_start = -1.0
    for idx, wt in enumerate(result.timestamps):
        if not isinstance(wt, WordTimestamp):
            raise PermanentJobError(
                f"Synthesis timestamp at index {idx} is not a WordTimestamp."
            )
        start_sec = _require_finite_timestamp_number(
            wt.start_sec, f"timestamps[{idx}].start_sec"
        )
        end_sec = _require_finite_timestamp_number(
            wt.end_sec, f"timestamps[{idx}].end_sec"
        )
        duration_sec = _require_finite_timestamp_number(
            wt.duration_sec, f"timestamps[{idx}].duration_sec"
        )
        if start_sec < 0.0 or end_sec < 0.0:
            raise PermanentJobError(
                f"Negative timestamp at index {idx} ({start_sec}..{end_sec})."
            )
        if duration_sec <= 0.0 or end_sec <= start_sec:
            raise PermanentJobError(
                f"Non-positive timestamp duration at index {idx} "
                f"(start={start_sec}, end={end_sec}, duration={duration_sec})."
            )
        if prev_start >= 0.0 and start_sec < prev_start:
            raise PermanentJobError(
                f"Out-of-order word timestamp at index {idx} ({start_sec} < {prev_start})."
            )
        if max_allowed_end is not None and end_sec > max_allowed_end:
            raise PermanentJobError(
                f"Word timestamp at index {idx} exceeds audio duration "
                f"({end_sec:.4f}s > {max_allowed_end:.4f}s)."
            )
        prev_start = start_sec

    return result


@runtime_checkable
class TtsProviderAdapter(Protocol):
    """Interface standar yang wajib diimplementasikan oleh setiap adapter provider TTS."""

    @property
    def name(self) -> str: ...

    @property
    def capabilities(self) -> ProviderCapabilities: ...

    def validate_config(
        self, identity: ProviderVoiceIdentity
    ) -> ProviderVoiceIdentity: ...

    def synthesize(self, request: TtsSynthesisRequest) -> ProviderSynthesisResult: ...


class TtsProviderRegistry:
    """Registry terpusat untuk pemilihan adapter TTS per channel dengan fallback aman."""

    def __init__(
        self,
        *,
        adapters: Mapping[str, TtsProviderAdapter] | None = None,
        channel_providers: Mapping[str, str] | None = None,
        default_provider: str = DEFAULT_TTS_PROVIDER_NAME,
    ) -> None:
        self._adapters: dict[str, TtsProviderAdapter] = {}
        self._channel_providers: dict[str, str] = {}
        self._default_provider = default_provider.strip().lower()

        if adapters:
            for adapter in adapters.values():
                self.register(adapter)
        if channel_providers:
            for slug, provider_name in channel_providers.items():
                self.set_channel_provider(slug, provider_name)

    def register(self, adapter: TtsProviderAdapter) -> None:
        """Mendaftarkan adapter provider baru ke registry."""
        if not isinstance(adapter, TtsProviderAdapter):
            raise PermanentJobError(
                "Adapter must implement the TtsProviderAdapter protocol."
            )
        key = adapter.name.strip().lower()
        if not key:
            raise PermanentJobError("Provider adapter name cannot be empty.")
        self._adapters[key] = adapter

    def set_channel_provider(self, channel_slug: str, provider_name: str) -> None:
        """Menetapkan provider target untuk channel tertentu (divalidasi terhadap allowlist)."""
        clean_slug = validate_marika_channel_slug(channel_slug)
        clean_provider = (
            provider_name.strip().lower() if isinstance(provider_name, str) else ""
        )
        if not clean_provider:
            raise PermanentJobError("Channel provider name cannot be empty.")
        self._channel_providers[clean_slug] = clean_provider

    def get_adapter(self, provider_name: str) -> TtsProviderAdapter:
        """Mengambil adapter berdasarkan nama provider; gagal tegas jika tidak terdaftar."""
        key = provider_name.strip().lower() if isinstance(provider_name, str) else ""
        adapter = self._adapters.get(key)
        if adapter is None:
            raise PermanentJobError(
                f"TTS provider '{key or 'empty'}' is not registered."
            )
        return adapter

    def resolve_provider_name_for_channel(self, channel_slug: str) -> str:
        """Mengembalikan nama provider aktif untuk channel (fallback ke `default_provider`)."""
        clean_slug = validate_marika_channel_slug(channel_slug)
        return self._channel_providers.get(clean_slug, self._default_provider)

    def resolve_adapter_for_channel(self, channel_slug: str) -> TtsProviderAdapter:
        """Memilih adapter TTS yang terdaftar untuk channel tervalidasi."""
        provider_name = self.resolve_provider_name_for_channel(channel_slug)
        return self.get_adapter(provider_name)

    def list_providers(self) -> tuple[str, ...]:
        """Daftar nama provider yang terdaftar secara deterministik."""
        return tuple(sorted(self._adapters.keys()))
