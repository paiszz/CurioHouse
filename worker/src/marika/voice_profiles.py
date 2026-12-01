"""Centralized per-channel Edge-TTS voice profiles for Marika Audio Engine (Phase 3.10 Step 1).

Design guarantees:
- Single source of truth for per-channel `voice`, `rate`, and `pitch` parameters.
- Production resolution validates `channel_slug` against `ALLOWED_CHANNELS`
  (never trusts raw untrusted payload strings).
- Preserves `BASELINE_VOICE_PROFILE` (`+0%`, `+0Hz`) for backward compatibility
  and A/B comparison.
- Validates prosody syntax strictly so misconfiguration never causes silent corruption.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from worker.src.errors import PermanentJobError
from worker.src.temp_storage import ALLOWED_CHANNELS

DEFAULT_VOICE_ID = "id-ID-ArdiNeural"

_RATE_PATTERN = re.compile(r"^([+-])(\d{1,3})%$")
_PITCH_PATTERN = re.compile(r"^([+-])(\d{1,3})Hz$")
MAX_ABS_RATE_PCT = 50
MAX_ABS_PITCH_HZ = 50


@dataclass(frozen=True)
class VoiceProfile:
    """Validated Edge-TTS prosody configuration for a channel."""

    voice: str
    rate: str
    pitch: str
    profile_id: str = "default"

    def to_dict(self) -> dict[str, str]:
        return {
            "profileId": self.profile_id,
            "voice": self.voice,
            "rate": self.rate,
            "pitch": self.pitch,
        }


# Preserved baseline profile (`+0%`, `+0Hz`) for backward compatibility & A/B comparison.
BASELINE_VOICE_PROFILE = VoiceProfile(
    voice=DEFAULT_VOICE_ID,
    rate="+0%",
    pitch="+0Hz",
    profile_id="baseline_default",
)

# Experimental per-channel candidates (Phase 3.10 Step 1 — subject to CEO A/B evaluation).
CHANNEL_VOICE_PROFILES: dict[str, VoiceProfile] = {
    "distriklol": VoiceProfile(
        voice=DEFAULT_VOICE_ID,
        rate="+8%",
        pitch="+2Hz",
        profile_id="distriklol_candidate_a",
    ),
    "lunavault": VoiceProfile(
        voice=DEFAULT_VOICE_ID,
        rate="-6%",
        pitch="-5Hz",
        profile_id="lunavault_candidate_b",
    ),
}


def validate_rate_pitch(rate: Any, pitch: Any) -> tuple[str, str]:
    """Strictly validates Edge-TTS `rate` (e.g. `+8%`, `-6%`) and `pitch` (e.g. `+2Hz`, `-5Hz`)."""
    if not isinstance(rate, str):
        raise PermanentJobError("Invalid TTS rate: expected string like '+0%' or '+8%'.")
    clean_rate = rate.strip()
    rate_match = _RATE_PATTERN.match(clean_rate)
    if not rate_match or int(rate_match.group(2)) > MAX_ABS_RATE_PCT:
        raise PermanentJobError(
            f"Invalid TTS rate '{rate}': must match [+-]0..{MAX_ABS_RATE_PCT}%."
        )

    if not isinstance(pitch, str):
        raise PermanentJobError("Invalid TTS pitch: expected string like '+0Hz' or '-5Hz'.")
    clean_pitch = pitch.strip()
    pitch_match = _PITCH_PATTERN.match(clean_pitch)
    if not pitch_match or int(pitch_match.group(2)) > MAX_ABS_PITCH_HZ:
        raise PermanentJobError(
            f"Invalid TTS pitch '{pitch}': must match [+-]0..{MAX_ABS_PITCH_HZ}Hz."
        )

    return clean_rate, clean_pitch


def validate_voice_profile(profile: VoiceProfile) -> VoiceProfile:
    """Validates all fields of a `VoiceProfile` to prevent silent misconfiguration."""
    if not isinstance(profile, VoiceProfile):
        raise PermanentJobError("Invalid voice profile: expected VoiceProfile.")
    clean_voice = profile.voice.strip() if isinstance(profile.voice, str) else ""
    if not clean_voice or len(clean_voice) > 128:
        raise PermanentJobError("Invalid TTS voice ID in voice profile.")
    clean_rate, clean_pitch = validate_rate_pitch(profile.rate, profile.pitch)
    clean_id = (
        profile.profile_id.strip()
        if isinstance(profile.profile_id, str) and profile.profile_id.strip()
        else "default"
    )
    return VoiceProfile(
        voice=clean_voice,
        rate=clean_rate,
        pitch=clean_pitch,
        profile_id=clean_id,
    )


def validate_marika_channel_slug(channel_slug: Any) -> str:
    """Validates and normalizes a channel slug using the shared `ALLOWED_CHANNELS` allowlist."""
    if not isinstance(channel_slug, str) or not channel_slug.strip():
        raise PermanentJobError("Invalid channel_slug: expected non-empty string.")
    clean = channel_slug.strip().lower()
    if clean not in ALLOWED_CHANNELS:
        raise PermanentJobError(
            f"Invalid channel_slug for Marika voice profile: unsupported channel '{clean}'."
        )
    return clean


def resolve_voice_profile(
    channel_slug: Any,
    *,
    voice_id_override: str | None = None,
    strict_channel: bool = True,
) -> VoiceProfile:
    """Resolves the validated `VoiceProfile` for a channel.

    - `strict_channel=True` (production default): rejects unknown/invalid `channel_slug`
      with `PermanentJobError` via `validate_marika_channel_slug()`.
    - `strict_channel=False`: safely falls back to `BASELINE_VOICE_PROFILE` if
      `channel_slug` is missing or not found in `CHANNEL_VOICE_PROFILES`.
    - `voice_id_override`: optional DB-configured `channels.voice_id` (not client payload)
      that replaces `profile.voice` if non-empty.
    """
    if strict_channel:
        clean_slug = validate_marika_channel_slug(channel_slug)
        base = CHANNEL_VOICE_PROFILES.get(clean_slug, BASELINE_VOICE_PROFILE)
    else:
        clean_slug = (
            channel_slug.strip().lower()
            if isinstance(channel_slug, str) and channel_slug.strip()
            else ""
        )
        base = CHANNEL_VOICE_PROFILES.get(clean_slug, BASELINE_VOICE_PROFILE)

    resolved_voice = (
        voice_id_override.strip()
        if isinstance(voice_id_override, str) and voice_id_override.strip()
        else base.voice
    )
    return validate_voice_profile(
        VoiceProfile(
            voice=resolved_voice,
            rate=base.rate,
            pitch=base.pitch,
            profile_id=base.profile_id,
        )
    )


# Konfigurasi default provider per channel (Step 2A: seluruh channel tetap memakai `edge_tts`).
CHANNEL_DEFAULT_PROVIDERS: dict[str, str] = {
    "distriklol": "edge_tts",
    "lunavault": "edge_tts",
}


def resolve_provider_voice_identity(
    channel_slug: Any,
    *,
    provider_name: str = "edge_tts",
    legacy_db_voice_id: str | None = None,
    strict_channel: bool = True,
):
    """Menghasilkan `ProviderVoiceIdentity` terikat-provider untuk satu channel.

    Aturan isolasi `channels.voice_id`:
    - `legacy_db_voice_id` (dari kolom `channels.voice_id` di DB) HANYA digunakan
      ketika `provider_name == "edge_tts"` agar tidak menimpa identitas suara milik
      provider alternatif pada tahap mendatang.
    """
    from worker.src.marika.providers.base import ProviderVoiceIdentity

    clean_provider = (
        provider_name.strip().lower() if isinstance(provider_name, str) else ""
    )
    if not clean_provider:
        raise PermanentJobError("Invalid TTS provider_name: expected non-empty string.")

    # Hanya teruskan `channels.voice_id` legacy untuk jalur Edge-TTS.
    scoped_voice_override = (
        legacy_db_voice_id if clean_provider == "edge_tts" else None
    )
    profile = resolve_voice_profile(
        channel_slug,
        voice_id_override=scoped_voice_override,
        strict_channel=strict_channel,
    )
    clean_slug = (
        validate_marika_channel_slug(channel_slug)
        if strict_channel
        else (
            channel_slug.strip().lower()
            if isinstance(channel_slug, str) and channel_slug.strip()
            else "unknown"
        )
    )
    return ProviderVoiceIdentity(
        channel_slug=clean_slug,
        provider_name=clean_provider,
        voice_id=profile.voice,
        rate=profile.rate,
        pitch=profile.pitch,
        profile_id=profile.profile_id,
        metadata={"source": "channel_voice_profiles"},
    )
