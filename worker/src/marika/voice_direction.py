"""Voice Direction Engine & Speech Segmentation untuk Marika (Phase 3.10 Step 2B).

Fondasi deterministik & provider-agnostic yang mengubah `selected_script` menjadi
daftar segmen suara terarah (`DirectedSpeechSegment`) yang kompatibel langsung dengan
kontrak Provider Abstraction Step 2A (`ProviderCapabilities`, `ProviderVoiceIdentity`).

Jaminan desain:
- Nol logika spesifik Edge-TTS di dalam `ScriptAnalyzer`, `VoiceDirectionProfile`,
  `SpeechSegmenter`, maupun `ProsodyController`.
- Integritas teks mutlak: `"".join(seg.text for seg in segments) == selected_script`
  termasuk seluruh whitespace, newline, dan tanda baca.
- `pause_after_ms` pada Step 2B hanya metadata rencana jeda (tidak menyisipkan silence
  atau mengubah audio).
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Mapping, Sequence

from worker.src.errors import PermanentJobError
from worker.src.marika.providers.base import (
    ProviderCapabilities,
    ProviderVoiceIdentity,
    validate_provider_voice_identity,
)
from worker.src.marika.voice_profiles import (
    MAX_ABS_PITCH_HZ,
    MAX_ABS_RATE_PCT,
    validate_marika_channel_slug,
)

# Batas global parameter prosody & jeda (Step 2B).
MIN_PAUSE_MS = 0
MAX_PAUSE_MS = 800
DEFAULT_MAX_SEGMENTS = 12
DEFAULT_TARGET_SEGMENT_WORDS = 20

ALLOWED_TURN_SPEAKERS: frozenset[str] = frozenset(
    {"kiko", "pak_kumis", "bara", "narrator"}
)
VISUAL_DISTRIKLOL_SPEAKERS: frozenset[str] = frozenset(
    {"kiko", "pak_kumis", "bara"}
)

# Singkatan umum Bahasa Indonesia yang titiknya bukan akhir kalimat.
_PROTECTED_ABBREVIATIONS = frozenset(
    {
        "rp",
        "no",
        "dr",
        "jl",
        "pak",
        "bu",
        "sdr",
        "st",
        "mr",
        "mrs",
        "ms",
        "prof",
        "dsb",
        "dll",
        "dkk",
        "yth",
    }
)

_NUMBER_OR_DATE_RE = re.compile(r"\b\d{2,4}\b")
_QUOTED_DIALOGUE_RE = re.compile(r'["“”\'‘’][^"“”\'‘’]{2,}["“”\'‘’]')
_RATE_INT_RE = re.compile(r"^([+-])(\d{1,3})%$")
_PITCH_INT_RE = re.compile(r"^([+-])(\d{1,3})Hz$")


def _parse_rate_pct(rate: str) -> int:
    match = _RATE_INT_RE.match(rate.strip())
    if not match:
        raise PermanentJobError(f"Invalid base rate format: '{rate}'.")
    sign = 1 if match.group(1) == "+" else -1
    return sign * int(match.group(2))


def _parse_pitch_hz(pitch: str) -> int:
    match = _PITCH_INT_RE.match(pitch.strip())
    if not match:
        raise PermanentJobError(f"Invalid base pitch format: '{pitch}'.")
    sign = 1 if match.group(1) == "+" else -1
    return sign * int(match.group(2))


def _format_rate_pct(value: int) -> str:
    clamped = max(-MAX_ABS_RATE_PCT, min(MAX_ABS_RATE_PCT, int(value)))
    return f"+{clamped}%" if clamped >= 0 else f"{clamped}%"


def _format_pitch_hz(value: int) -> str:
    clamped = max(-MAX_ABS_PITCH_HZ, min(MAX_ABS_PITCH_HZ, int(value)))
    return f"+{clamped}Hz" if clamped >= 0 else f"{clamped}Hz"


def _clamp_int(value: int, low: int, high: int) -> int:
    return max(low, min(high, int(value)))


# =============================================================================
# A. ScriptAnalyzer — Analisis Struktur Kalimat & Konteks Naskah
# =============================================================================


@dataclass(frozen=True)
class SentenceAnalysis:
    """Metadata analisis deterministik untuk satu kalimat dalam naskah."""

    index: int
    raw_text: str
    clean_text: str
    start_char: int
    end_char: int
    word_count: int
    char_count: int
    punctuation_type: str  # "exclamation" | "question" | "exclam_question" | "ellipsis" | "period" | "other"
    position_role: str  # "opening" | "body" | "pre_climax" | "climax" | "closing"
    has_question: bool
    has_exclamation: bool
    has_ellipsis_or_dash: bool
    has_quoted_dialogue: bool
    has_numbers_or_dates: bool
    is_short_punch: bool


class ScriptAnalyzer:
    """Menganalisis naskah berdasarkan struktur kalimat, tanda baca, panjang, dan posisi.

    Menjamin `"".join(s.raw_text for s in result) == script_text` secara karakter.
    """

    def _is_protected_period(self, text: str, dot_idx: int) -> bool:
        """Menghindari pemotongan kalimat pada angka desimal/ribuan atau singkatan umum."""
        # Angka desimal / pemisah ribuan (mis. 5.000 atau 3.14)
        if (
            dot_idx > 0
            and dot_idx + 1 < len(text)
            and text[dot_idx - 1].isdigit()
            and text[dot_idx + 1].isdigit()
        ):
            return True

        # Singkatan umum sebelum titik (mis. "No.", "Rp.", "Dr.")
        start = dot_idx - 1
        while start >= 0 and text[start].isalpha():
            start -= 1
        token = text[start + 1 : dot_idx].lower()
        if token in _PROTECTED_ABBREVIATIONS:
            return True

        return False

    def _split_sentence_spans(self, script_text: str) -> list[tuple[int, int]]:
        """Memecah teks menjadi span `(start_char, end_char)` yang menyambung persis."""
        n = len(script_text)
        spans: list[tuple[int, int]] = []
        seg_start = 0
        i = 0

        while i < n:
            ch = script_text[i]

            # Batas newline eksplisit (setelah ada konten non-whitespace pada segmen saat ini)
            if ch in ("\r", "\n"):
                if script_text[seg_start:i].strip():
                    j = i
                    while j < n and script_text[j] in (" ", "\t", "\r", "\n"):
                        j += 1
                    spans.append((seg_start, j))
                    seg_start = j
                    i = j
                    continue
                i += 1
                continue

            # Batas tanda baca akhir kalimat (., !, ?)
            if ch in (".", "!", "?"):
                if ch == "." and self._is_protected_period(script_text, i):
                    i += 1
                    continue

                # Konsumsi rangkaian tanda baca berurutan (mis. "...", "?!", "!!")
                j = i + 1
                while j < n and script_text[j] in (".", "!", "?"):
                    j += 1
                is_ellipsis = script_text[i:j] == "..." or (j - i >= 3 and set(script_text[i:j]) == {"."})
                # Konsumsi tanda kutip/kurung penutup yang menempel di akhir kalimat
                while j < n and script_text[j] in ('"', "'", "”", "’", ")", "]"):
                    j += 1

                # Pastikan diikuti spasi/newline atau akhir teks agar tidak memotong URL/token tengah
                if j == n or script_text[j].isspace():
                    ws_end = j
                    has_newline = False
                    while ws_end < n and script_text[ws_end].isspace():
                        if script_text[ws_end] in ("\r", "\n"):
                            has_newline = True
                        ws_end += 1
                    # Jika ellipsis "..." diikuti kata huruf kecil pada baris yang sama, pertahankan dalam 1 kalimat
                    if (
                        is_ellipsis
                        and not has_newline
                        and ws_end < n
                        and script_text[ws_end].islower()
                    ):
                        i = ws_end
                        continue
                    if script_text[seg_start:ws_end].strip():
                        spans.append((seg_start, ws_end))
                        seg_start = ws_end
                    i = ws_end
                    continue

                i = j
                continue

            i += 1

        if seg_start < n:
            if spans and not script_text[seg_start:n].strip():
                # Lampirkan sisa whitespace akhir ke span terakhir agar tidak ada segmen kosong
                prev_start, _ = spans[-1]
                spans[-1] = (prev_start, n)
            else:
                spans.append((seg_start, n))

        return spans

    def _classify_punctuation(self, clean_text: str) -> str:
        stripped = clean_text.rstrip('"\'”’)] ')
        if stripped.endswith(("?!", "!?")):
            return "exclam_question"
        if stripped.endswith("...") or stripped.endswith("…"):
            return "ellipsis"
        if stripped.endswith("!"):
            return "exclamation"
        if stripped.endswith("?"):
            return "question"
        if stripped.endswith("."):
            return "period"
        return "other"

    def _classify_position(self, idx: int, total: int) -> str:
        if total <= 1:
            return "opening"
        if idx == 0:
            return "opening"
        if idx == total - 1:
            return "closing"
        if total >= 4 and idx == total - 2:
            return "climax"
        if total >= 5 and idx == total - 3:
            return "pre_climax"
        return "body"

    def analyze(self, script_text: str) -> list[SentenceAnalysis]:
        """Menganalisis seluruh kalimat dalam `script_text` secara deterministik."""
        if not isinstance(script_text, str):
            raise PermanentJobError("Script text for voice direction must be a string.")
        if not script_text.strip():
            raise PermanentJobError("Script text for voice direction cannot be empty.")

        spans = self._split_sentence_spans(script_text)
        total = len(spans)
        analyses: list[SentenceAnalysis] = []

        for idx, (start_char, end_char) in enumerate(spans):
            raw_text = script_text[start_char:end_char]
            clean_text = raw_text.strip()
            words = [w for w in clean_text.split() if w]
            word_count = len(words)
            punct = self._classify_punctuation(clean_text)

            analyses.append(
                SentenceAnalysis(
                    index=idx,
                    raw_text=raw_text,
                    clean_text=clean_text,
                    start_char=start_char,
                    end_char=end_char,
                    word_count=word_count,
                    char_count=len(clean_text),
                    punctuation_type=punct,
                    position_role=self._classify_position(idx, total),
                    has_question="?" in clean_text,
                    has_exclamation="!" in clean_text,
                    has_ellipsis_or_dash=(
                        "..." in clean_text
                        or "…" in clean_text
                        or "—" in clean_text
                        or " - " in clean_text
                    ),
                    has_quoted_dialogue=bool(_QUOTED_DIALOGUE_RE.search(clean_text)),
                    has_numbers_or_dates=bool(_NUMBER_OR_DATE_RE.search(clean_text)),
                    is_short_punch=(0 < word_count <= 6),
                )
            )

        return analyses


# =============================================================================
# B. VoiceDirectionProfile — Identitas Delivery per Channel
# =============================================================================


@dataclass(frozen=True)
class DeliveryStylePreset:
    """Arahan prosody relatif untuk satu gaya penyampaian (`delivery_style`)."""

    style_name: str
    rate_delta_pct: int
    pitch_delta_hz: int
    pause_after_ms: int
    emotion_hint: str
    emphasis_level: str  # "none" | "moderate" | "strong"


@dataclass(frozen=True)
class VoiceDirectionProfile:
    """Profil arahan suara per channel (independen dari kontrak provider)."""

    channel_slug: str
    default_delivery: str
    delivery_presets: Mapping[str, DeliveryStylePreset]
    rate_bounds_pct: tuple[int, int]
    pitch_bounds_hz: tuple[int, int]
    pause_bounds_ms: tuple[int, int]
    max_segments: int = DEFAULT_MAX_SEGMENTS
    target_segment_words: int = DEFAULT_TARGET_SEGMENT_WORDS

    def get_preset(self, delivery_style: str) -> DeliveryStylePreset:
        preset = self.delivery_presets.get(delivery_style)
        if preset is None:
            return self.delivery_presets[self.default_delivery]
        return preset


DISTRIKLOL_DIRECTION_PROFILE = VoiceDirectionProfile(
    channel_slug="distriklol",
    default_delivery="casual_setup",
    delivery_presets={
        "casual_setup": DeliveryStylePreset(
            style_name="casual_setup",
            rate_delta_pct=0,
            pitch_delta_hz=0,
            pause_after_ms=160,
            emotion_hint="playful",
            emphasis_level="none",
        ),
        "playful_escalation": DeliveryStylePreset(
            style_name="playful_escalation",
            rate_delta_pct=4,
            pitch_delta_hz=2,
            pause_after_ms=140,
            emotion_hint="energetic",
            emphasis_level="moderate",
        ),
        "sarcastic_deadpan": DeliveryStylePreset(
            style_name="sarcastic_deadpan",
            rate_delta_pct=-8,
            pitch_delta_hz=-3,
            pause_after_ms=240,
            emotion_hint="sarcastic",
            emphasis_level="moderate",
        ),
        "punchline_beat": DeliveryStylePreset(
            style_name="punchline_beat",
            rate_delta_pct=-2,
            pitch_delta_hz=3,
            pause_after_ms=320,
            emotion_hint="dramatic_comedy",
            emphasis_level="strong",
        ),
    },
    rate_bounds_pct=(-10, 20),
    pitch_bounds_hz=(-6, 10),
    pause_bounds_ms=(140, 320),
    max_segments=DEFAULT_MAX_SEGMENTS,
    target_segment_words=DEFAULT_TARGET_SEGMENT_WORDS,
)

LUNAVAULT_DIRECTION_PROFILE = VoiceDirectionProfile(
    channel_slug="lunavault",
    default_delivery="calm_investigative",
    delivery_presets={
        "calm_investigative": DeliveryStylePreset(
            style_name="calm_investigative",
            rate_delta_pct=0,
            pitch_delta_hz=0,
            pause_after_ms=340,
            emotion_hint="calm_serious",
            emphasis_level="none",
        ),
        "deliberate_emphasis": DeliveryStylePreset(
            style_name="deliberate_emphasis",
            rate_delta_pct=-4,
            pitch_delta_hz=-1,
            pause_after_ms=420,
            emotion_hint="investigative",
            emphasis_level="strong",
        ),
        "suspense_reveal": DeliveryStylePreset(
            style_name="suspense_reveal",
            rate_delta_pct=-4,
            pitch_delta_hz=-2,
            pause_after_ms=520,
            emotion_hint="mysterious_suspense",
            emphasis_level="strong",
        ),
        "closing_question": DeliveryStylePreset(
            style_name="closing_question",
            rate_delta_pct=-2,
            pitch_delta_hz=0,
            pause_after_ms=450,
            emotion_hint="reflective_mystery",
            emphasis_level="moderate",
        ),
    },
    rate_bounds_pct=(-18, 0),
    pitch_bounds_hz=(-12, 0),
    pause_bounds_ms=(340, 520),
    max_segments=DEFAULT_MAX_SEGMENTS,
    target_segment_words=DEFAULT_TARGET_SEGMENT_WORDS,
)

CHANNEL_DIRECTION_PROFILES: dict[str, VoiceDirectionProfile] = {
    "distriklol": DISTRIKLOL_DIRECTION_PROFILE,
    "lunavault": LUNAVAULT_DIRECTION_PROFILE,
}


def resolve_voice_direction_profile(channel_slug: Any) -> VoiceDirectionProfile:
    """Memilih `VoiceDirectionProfile` berdasarkan `channel_slug` tervalidasi."""
    clean_slug = validate_marika_channel_slug(channel_slug)
    profile = CHANNEL_DIRECTION_PROFILES.get(clean_slug)
    if profile is None:
        raise PermanentJobError(
            f"No VoiceDirectionProfile configured for channel '{clean_slug}'."
        )
    return profile


# =============================================================================
# C. SpeechSegmenter — Segmentasi Kalimat & Strategi Jeda Eksplisit
# =============================================================================


@dataclass(frozen=True)
class PlannedSpeechSegment:
    """Segmen teks terarah sebelum resolusi kapabilitas provider."""

    index: int
    text: str
    delivery_style: str
    pause_after_ms: int
    emotion_hint: str
    emphasis_level: str
    sentence_indices: tuple[int, ...]


# Gaya penyampaian klimaks yang dilindungi agar tidak tercampur saat merge > max_segments.
PROTECTED_DELIVERY_STYLES: frozenset[str] = frozenset(
    {"punchline_beat", "suspense_reveal"}
)

# Prioritas ekspresi deterministik (bukan semata jumlah kata) saat fallback cross-style merge.
_DELIVERY_STYLE_PRIORITY: dict[str, int] = {
    # Distriklol
    "punchline_beat": 4,
    "sarcastic_deadpan": 3,
    "playful_escalation": 2,
    "casual_setup": 1,
    # LunaVault
    "suspense_reveal": 4,
    "closing_question": 3,
    "deliberate_emphasis": 2,
    "calm_investigative": 1,
}


class SpeechSegmenter:
    """Membagi kalimat menjadi segmen suara utuh tanpa kehilangan/duplikasi karakter."""

    def _merge_pair_tier(self, left: Mapping[str, Any], right: Mapping[str, Any]) -> int:
        """Menentukan tier prioritas penggabungan (lebih kecil = lebih diprioritaskan):

        - Tier 0: Pasangan bersebelahan dengan `delivery_style` sama (non-protected).
        - Tier 1: Pasangan bersebelahan dengan `delivery_style` sama (protected).
        - Tier 2: Pasangan beda gaya yang TIDAK menyentuh `punchline_beat`/`suspense_reveal`.
        - Tier 3: Fallback terakhir yang terpaksa menyentuh gaya protected hanya jika
          seluruh pasangan alternatif aman sudah habis.
        """
        same_style = left["delivery_style"] == right["delivery_style"]
        touches_protected = (
            left["delivery_style"] in PROTECTED_DELIVERY_STYLES
            or right["delivery_style"] in PROTECTED_DELIVERY_STYLES
        )
        if same_style and not touches_protected:
            return 0
        if same_style and touches_protected:
            return 1
        if not touches_protected:
            return 2
        return 3

    def _select_dominant_group(
        self, left: Mapping[str, Any], right: Mapping[str, Any]
    ) -> Mapping[str, Any]:
        """Memilih gaya dominan berdasarkan prioritas ekspresi, bukan semata jumlah kata."""
        left_prio = _DELIVERY_STYLE_PRIORITY.get(left["delivery_style"], 0)
        right_prio = _DELIVERY_STYLE_PRIORITY.get(right["delivery_style"], 0)
        if right_prio > left_prio:
            return right
        if left_prio > right_prio:
            return left
        return right if right["word_count"] > left["word_count"] else left

    def _select_delivery_for_sentence(
        self,
        sentence: SentenceAnalysis,
        profile: VoiceDirectionProfile,
    ) -> str:
        if profile.channel_slug == "distriklol":
            if sentence.punctuation_type == "exclam_question":
                return "punchline_beat"
            if sentence.position_role in ("climax", "closing") and (
                sentence.has_exclamation or sentence.is_short_punch
            ):
                return "punchline_beat"
            if sentence.has_ellipsis_or_dash or (
                sentence.has_quoted_dialogue and not sentence.has_exclamation
            ):
                return "sarcastic_deadpan"
            if sentence.has_exclamation or sentence.has_question:
                return "playful_escalation"
            return "casual_setup"

        if profile.channel_slug == "lunavault":
            if sentence.position_role == "closing" and sentence.has_question:
                return "closing_question"
            if sentence.has_ellipsis_or_dash or sentence.position_role == "climax":
                return "suspense_reveal"
            if sentence.has_numbers_or_dates or sentence.has_quoted_dialogue:
                return "deliberate_emphasis"
            return "calm_investigative"

        return profile.default_delivery

    def segment(
        self,
        sentences: Sequence[SentenceAnalysis],
        profile: VoiceDirectionProfile,
    ) -> list[PlannedSpeechSegment]:
        """Menghasilkan daftar segmen berurutan dengan jaminan integritas karakter 100%."""
        if not sentences:
            raise PermanentJobError("Cannot segment an empty sentence list.")

        # 1. Petakan setiap kalimat ke delivery style awal
        raw_groups: list[dict[str, Any]] = []
        for s in sentences:
            style = self._select_delivery_for_sentence(s, profile)
            preset = profile.get_preset(style)
            raw_groups.append(
                {
                    "text": s.raw_text,
                    "word_count": s.word_count,
                    "delivery_style": preset.style_name,
                    "pause_after_ms": preset.pause_after_ms,
                    "emotion_hint": preset.emotion_hint,
                    "emphasis_level": preset.emphasis_level,
                    "sentence_indices": [s.index],
                }
            )

        # 2. Gabungkan kalimat berurutan dengan delivery_style identik bila tidak melampaui target kata
        merged: list[dict[str, Any]] = []
        for grp in raw_groups:
            if (
                merged
                and merged[-1]["delivery_style"] == grp["delivery_style"]
                and merged[-1]["word_count"] + grp["word_count"]
                <= profile.target_segment_words
            ):
                merged[-1]["text"] += grp["text"]
                merged[-1]["word_count"] += grp["word_count"]
                merged[-1]["sentence_indices"].extend(grp["sentence_indices"])
                merged[-1]["pause_after_ms"] = grp["pause_after_ms"]
            else:
                merged.append(grp)

        # 3. Hormati batas max_segments (default 12) tanpa kehilangan/duplikasi/perubahan urutan teks:
        #    Tier 0 (same-style non-protected) -> Tier 1 (same-style protected) ->
        #    Tier 2 (cross-style non-protected) -> Tier 3 (fallback terakhir menyentuh protected,
        #    dengan mempertahankan gaya berprioritas ekspresi lebih tinggi).
        max_segs = max(1, int(profile.max_segments))
        while len(merged) > max_segs:
            best_idx = min(
                range(len(merged) - 1),
                key=lambda i: (
                    self._merge_pair_tier(merged[i], merged[i + 1]),
                    merged[i]["word_count"] + merged[i + 1]["word_count"],
                    i,
                ),
            )
            left = merged[best_idx]
            right = merged[best_idx + 1]
            dominant = self._select_dominant_group(left, right)
            combined = {
                "text": left["text"] + right["text"],
                "word_count": left["word_count"] + right["word_count"],
                "delivery_style": dominant["delivery_style"],
                "pause_after_ms": right["pause_after_ms"],
                "emotion_hint": dominant["emotion_hint"],
                "emphasis_level": dominant["emphasis_level"],
                "sentence_indices": left["sentence_indices"] + right["sentence_indices"],
            }
            merged[best_idx : best_idx + 2] = [combined]

        # 4. Penyesuaian comedic timing: segmen tepat sebelum punchline_beat mendapat jeda antisipasi
        for i in range(len(merged) - 1):
            if (
                profile.channel_slug == "distriklol"
                and merged[i + 1]["delivery_style"] == "punchline_beat"
            ):
                merged[i]["pause_after_ms"] = max(merged[i]["pause_after_ms"], 260)

        # 5. Bangun PlannedSpeechSegment final (jeda segmen terakhir = 0 ms)
        planned: list[PlannedSpeechSegment] = []
        last_idx = len(merged) - 1
        for idx, grp in enumerate(merged):
            pause_ms = (
                0
                if idx == last_idx
                else _clamp_int(
                    grp["pause_after_ms"],
                    profile.pause_bounds_ms[0],
                    profile.pause_bounds_ms[1],
                )
            )
            planned.append(
                PlannedSpeechSegment(
                    index=idx,
                    text=grp["text"],
                    delivery_style=grp["delivery_style"],
                    pause_after_ms=pause_ms,
                    emotion_hint=grp["emotion_hint"],
                    emphasis_level=grp["emphasis_level"],
                    sentence_indices=tuple(grp["sentence_indices"]),
                )
            )

        return planned


# =============================================================================
# D. ProsodyController — Resolusi Parameter Berbasis ProviderCapabilities
# =============================================================================


@dataclass(frozen=True)
class DirectedSpeechSegment:
    """Segmen suara final siap sintesis yang tervalidasi terhadap kapabilitas provider Step 2A."""

    index: int
    text: str
    delivery_style: str
    rate: str
    pitch: str
    pause_after_ms: int
    emotion_hint: str | None
    emphasis_level: str | None
    applied_controls: tuple[str, ...]
    degraded_controls: tuple[str, ...]
    voice_identity: ProviderVoiceIdentity
    speaker: str | None = None
    turn_index: int | None = None

    def to_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "index": self.index,
            "text": self.text,
            "deliveryStyle": self.delivery_style,
            "rate": self.rate,
            "pitch": self.pitch,
            "pauseAfterMs": self.pause_after_ms,
            "emotionHint": self.emotion_hint,
            "emphasisLevel": self.emphasis_level,
            "appliedControls": list(self.applied_controls),
            "degradedControls": list(self.degraded_controls),
            "voiceIdentity": self.voice_identity.to_dict(),
        }
        if self.speaker is not None:
            payload["speaker"] = self.speaker
        if self.turn_index is not None:
            payload["turnIndex"] = self.turn_index
        return payload


class ProsodyController:
    """Mengubah `PlannedSpeechSegment` menjadi parameter prosody tervalidasi per provider.

    Seluruh kontrol (`rate`, `pitch`, `emotion`, `emphasis`, `pause`) tunduk pada
    `ProviderCapabilities` Step 2A. Kontrol yang tidak didukung dicatat pada
    `degraded_controls` dan tidak dikirim sebagai parameter provider.
    """

    def resolve_segment(
        self,
        segment: PlannedSpeechSegment,
        *,
        base_identity: ProviderVoiceIdentity,
        capabilities: ProviderCapabilities,
        profile: VoiceDirectionProfile,
    ) -> DirectedSpeechSegment:
        validated_base = validate_provider_voice_identity(base_identity, capabilities)
        preset = profile.get_preset(segment.delivery_style)

        base_rate_val = _parse_rate_pct(validated_base.rate)
        base_pitch_val = _parse_pitch_hz(validated_base.pitch)

        applied: list[str] = []
        degraded: list[str] = []

        # 1. Rate (clamp ke batas profil & batas global; degradasi jika provider tidak mendukung)
        if capabilities.supports_rate:
            target_rate = _clamp_int(
                base_rate_val + preset.rate_delta_pct,
                max(-MAX_ABS_RATE_PCT, profile.rate_bounds_pct[0]),
                min(MAX_ABS_RATE_PCT, profile.rate_bounds_pct[1]),
            )
            resolved_rate = _format_rate_pct(target_rate)
            applied.append("rate")
        else:
            resolved_rate = "+0%"
            degraded.append("rate")

        # 2. Pitch (clamp ke batas profil & batas global; degradasi jika provider tidak mendukung)
        if capabilities.supports_pitch:
            target_pitch = _clamp_int(
                base_pitch_val + preset.pitch_delta_hz,
                max(-MAX_ABS_PITCH_HZ, profile.pitch_bounds_hz[0]),
                min(MAX_ABS_PITCH_HZ, profile.pitch_bounds_hz[1]),
            )
            resolved_pitch = _format_pitch_hz(target_pitch)
            applied.append("pitch")
        else:
            resolved_pitch = "+0Hz"
            degraded.append("pitch")

        # 3. Emotion (hanya dikirim jika provider mendukung)
        if capabilities.supports_emotion:
            resolved_emotion: str | None = segment.emotion_hint
            applied.append("emotion")
        else:
            resolved_emotion = None
            degraded.append("emotion")

        # 4. Emphasis (hanya dikirim jika provider mendukung)
        if capabilities.supports_emphasis and segment.emphasis_level != "none":
            resolved_emphasis: str | None = segment.emphasis_level
            applied.append("emphasis")
        elif segment.emphasis_level != "none":
            resolved_emphasis = None
            degraded.append("emphasis")
        else:
            resolved_emphasis = None

        # 5. Pause (metadata rencana jeda; clamp global 0..800ms; catat degradasi bila provider tak dukung)
        clamped_pause_ms = _clamp_int(segment.pause_after_ms, MIN_PAUSE_MS, MAX_PAUSE_MS)
        if clamped_pause_ms > 0:
            if capabilities.supports_explicit_pause:
                applied.append("pause")
            else:
                degraded.append("pause")

        # Bangun metadata identitas hanya dengan kontrol yang benar-benar didukung provider
        identity_meta: dict[str, Any] = {
            **dict(validated_base.metadata),
            "deliveryStyle": segment.delivery_style,
            "segmentIndex": segment.index,
            "pauseAfterMs": clamped_pause_ms,
        }
        if resolved_emotion is not None:
            identity_meta["emotion"] = resolved_emotion
        if resolved_emphasis is not None:
            identity_meta["emphasis"] = resolved_emphasis

        segment_identity = validate_provider_voice_identity(
            ProviderVoiceIdentity(
                channel_slug=validated_base.channel_slug,
                provider_name=validated_base.provider_name,
                voice_id=validated_base.voice_id,
                rate=resolved_rate,
                pitch=resolved_pitch,
                profile_id=f"{validated_base.profile_id}:{segment.delivery_style}",
                metadata=identity_meta,
            ),
            capabilities,
        )

        return DirectedSpeechSegment(
            index=segment.index,
            text=segment.text,
            delivery_style=segment.delivery_style,
            rate=resolved_rate,
            pitch=resolved_pitch,
            pause_after_ms=clamped_pause_ms,
            emotion_hint=resolved_emotion,
            emphasis_level=resolved_emphasis,
            applied_controls=tuple(applied),
            degraded_controls=tuple(degraded),
            voice_identity=segment_identity,
        )

    def resolve_segments(
        self,
        segments: Sequence[PlannedSpeechSegment],
        *,
        base_identity: ProviderVoiceIdentity,
        capabilities: ProviderCapabilities,
        profile: VoiceDirectionProfile,
    ) -> list[DirectedSpeechSegment]:
        if not segments:
            raise PermanentJobError("Cannot resolve prosody for an empty segment list.")
        return [
            self.resolve_segment(
                seg,
                base_identity=base_identity,
                capabilities=capabilities,
                profile=profile,
            )
            for seg in segments
        ]


def build_voice_direction_plan(
    *,
    script_text: str,
    channel_slug: str,
    base_identity: ProviderVoiceIdentity,
    capabilities: ProviderCapabilities,
    analyzer: ScriptAnalyzer | None = None,
    segmenter: SpeechSegmenter | None = None,
    prosody_controller: ProsodyController | None = None,
) -> list[DirectedSpeechSegment]:
    """Pipeline terpadu Step 2B: `script_text` → `list[DirectedSpeechSegment]`."""
    profile = resolve_voice_direction_profile(channel_slug)
    active_analyzer = analyzer or ScriptAnalyzer()
    active_segmenter = segmenter or SpeechSegmenter()
    active_controller = prosody_controller or ProsodyController()

    sentences = active_analyzer.analyze(script_text)
    planned = active_segmenter.segment(sentences, profile)
    return active_controller.resolve_segments(
        planned,
        base_identity=base_identity,
        capabilities=capabilities,
        profile=profile,
    )


def build_speaker_directed_plan(
    *,
    dialogue_turns: Sequence[Any],
    channel_slug: str,
    base_identity: ProviderVoiceIdentity,
    capabilities: ProviderCapabilities,
    analyzer: ScriptAnalyzer | None = None,
    segmenter: SpeechSegmenter | None = None,
    prosody_controller: ProsodyController | None = None,
) -> list[DirectedSpeechSegment]:
    """Builds a deterministic speaker-aware `DirectedSpeechSegment` plan for Distriklol.

    Guarantees:
    - Strictly restricted to channel `distriklol` (LunaVault is rejected fail-closed).
    - Preserves exact `dialogue_turns` ordering.
    - Never merges text across different turns/speakers.
    - Every sub-segment produced from a long turn inherits the parent `speaker` and `turn_index`.
    - `narrator` remains a valid audio synthesis speaker (filtered later from visual `speakerSegments`).
    - Uses `preprocess_script_for_tts()` per turn and keeps the single locked `base_identity` voice ID.
    """
    from worker.src.marika.tts import preprocess_script_for_tts

    clean_channel = validate_marika_channel_slug(channel_slug)
    if clean_channel != "distriklol":
        raise PermanentJobError(
            f"Speaker-aware synthesis is strictly restricted to 'distriklol', got '{clean_channel}'."
        )

    if not dialogue_turns or not isinstance(dialogue_turns, Sequence) or isinstance(
        dialogue_turns, (str, bytes)
    ):
        raise PermanentJobError(
            "Cannot build speaker-directed plan from empty or invalid dialogue_turns."
        )

    profile = resolve_voice_direction_profile(clean_channel)
    active_analyzer = analyzer or ScriptAnalyzer()
    active_segmenter = segmenter or SpeechSegmenter()
    active_controller = prosody_controller or ProsodyController()

    default_turn_pause_ms = _clamp_int(
        profile.get_preset(profile.default_delivery).pause_after_ms,
        profile.pause_bounds_ms[0],
        profile.pause_bounds_ms[1],
    )

    directed_segments: list[DirectedSpeechSegment] = []
    global_seg_index = 0
    total_turns = len(dialogue_turns)

    for turn_idx, raw_turn in enumerate(dialogue_turns):
        if isinstance(raw_turn, Mapping):
            raw_speaker = raw_turn.get("speaker")
            raw_text = raw_turn.get("text")
        else:
            raw_speaker = getattr(raw_turn, "speaker", None)
            raw_text = getattr(raw_turn, "text", None)

        if not isinstance(raw_speaker, str):
            raise PermanentJobError(
                f"Invalid dialogue_turns[{turn_idx}].speaker: expected canonical speaker string."
            )
        clean_speaker = raw_speaker.strip().lower()
        if clean_speaker not in ALLOWED_TURN_SPEAKERS:
            raise PermanentJobError(
                f"Unsupported speaker in dialogue_turns[{turn_idx}]: {raw_speaker!r}."
            )

        if not isinstance(raw_text, str) or not raw_text.strip():
            raise PermanentJobError(
                f"Empty text in dialogue_turns[{turn_idx}] for speaker '{clean_speaker}'."
            )

        cleaned_turn_text = preprocess_script_for_tts(raw_text)
        sentences = active_analyzer.analyze(cleaned_turn_text)
        planned_sub_segments = active_segmenter.segment(sentences, profile)

        is_last_turn = turn_idx == total_turns - 1
        last_sub_idx = len(planned_sub_segments) - 1

        for sub_idx, planned_seg in enumerate(planned_sub_segments):
            is_final_overall = is_last_turn and sub_idx == last_sub_idx
            if is_final_overall:
                effective_pause_ms = 0
            elif sub_idx == last_sub_idx:
                # Deterministic inter-turn pause (never 0 unless profile clamps it to 0)
                effective_pause_ms = _clamp_int(
                    max(planned_seg.pause_after_ms, default_turn_pause_ms),
                    profile.pause_bounds_ms[0],
                    profile.pause_bounds_ms[1],
                )
            else:
                effective_pause_ms = planned_seg.pause_after_ms

            reindexed_planned = PlannedSpeechSegment(
                index=global_seg_index,
                text=planned_seg.text,
                delivery_style=planned_seg.delivery_style,
                pause_after_ms=effective_pause_ms,
                emotion_hint=planned_seg.emotion_hint,
                emphasis_level=planned_seg.emphasis_level,
                sentence_indices=planned_seg.sentence_indices,
            )
            resolved = active_controller.resolve_segment(
                reindexed_planned,
                base_identity=base_identity,
                capabilities=capabilities,
                profile=profile,
            )
            directed_segments.append(
                DirectedSpeechSegment(
                    index=resolved.index,
                    text=resolved.text,
                    delivery_style=resolved.delivery_style,
                    rate=resolved.rate,
                    pitch=resolved.pitch,
                    pause_after_ms=resolved.pause_after_ms,
                    emotion_hint=resolved.emotion_hint,
                    emphasis_level=resolved.emphasis_level,
                    applied_controls=resolved.applied_controls,
                    degraded_controls=resolved.degraded_controls,
                    voice_identity=resolved.voice_identity,
                    speaker=clean_speaker,
                    turn_index=turn_idx,
                )
            )
            global_seg_index += 1

    if not directed_segments:
        raise PermanentJobError("Speaker-directed plan produced 0 segments.")

    return directed_segments
