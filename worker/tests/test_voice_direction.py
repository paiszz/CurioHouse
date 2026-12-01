"""Offline deterministic unit tests untuk Phase 3.10 Step 2B — Voice Direction & Speech Segmentation.

100% offline, deterministik, nol live TTS, nol Supabase, nol render video.
"""

from __future__ import annotations

import unittest

from worker.src.errors import PermanentJobError
from worker.src.marika.providers import (
    EDGE_TTS_CAPABILITIES,
    ProviderCapabilities,
    ProviderVoiceIdentity,
)
from worker.src.marika.voice_direction import (
    DISTRIKLOL_DIRECTION_PROFILE,
    LUNAVAULT_DIRECTION_PROFILE,
    MAX_PAUSE_MS,
    MIN_PAUSE_MS,
    DeliveryStylePreset,
    PlannedSpeechSegment,
    ProsodyController,
    ScriptAnalyzer,
    SpeechSegmenter,
    VoiceDirectionProfile,
    build_voice_direction_plan,
    resolve_voice_direction_profile,
)
from worker.src.marika.voice_profiles import resolve_provider_voice_identity


class VoiceDirectionStep2BTests(unittest.TestCase):
    def test_01_script_analyzer_both_channels_and_exact_char_integrity(self) -> None:
        analyzer = ScriptAnalyzer()

        distrik_script = (
            "  Di distrik ini, Kiko cuma mau beli es teh Rp. 5.000 di warung Pak. Kumis.\n"
            "Eh, pas sampai sana malah disuruh bayar parkir dulu!\n\n"
            "Bara cuma bilang... 'Ya wajar sih, gelasnya aja disewa.' "
            "Emangnya ini warung bapak sendiri?!  "
        )
        d_sentences = analyzer.analyze(distrik_script)
        self.assertGreaterEqual(len(d_sentences), 4)
        # Integritas karakter 100% identik (termasuk spasi awal/akhir, newline ganda, Rp. 5.000)
        self.assertEqual("".join(s.raw_text for s in d_sentences), distrik_script)
        self.assertEqual(d_sentences[0].position_role, "opening")
        self.assertEqual(d_sentences[-1].position_role, "closing")
        self.assertEqual(d_sentences[-1].punctuation_type, "exclam_question")
        # Singkatan & angka Rp. 5.000 tidak memotong kalimat pertama
        self.assertIn("Rp. 5.000", d_sentences[0].clean_text)

        luna_script = (
            "Berkas No. 001 dibuka malam ini.\n"
            "Pada tahun 1974, sebuah pulau menghilang dari peta arsip bawah tanah...\n"
            "Apakah ini sekadar kesalahan cetak, atau memang sengaja dihapus?"
        )
        l_sentences = analyzer.analyze(luna_script)
        self.assertEqual(len(l_sentences), 3)
        self.assertEqual("".join(s.raw_text for s in l_sentences), luna_script)
        self.assertTrue(l_sentences[0].has_numbers_or_dates)
        self.assertTrue(l_sentences[1].has_ellipsis_or_dash)
        self.assertTrue(l_sentences[2].has_question)

    def test_02_voice_direction_profile_selection_and_distinct_identities(self) -> None:
        d_prof = resolve_voice_direction_profile("distriklol")
        l_prof = resolve_voice_direction_profile("LunaVault")
        self.assertIs(d_prof, DISTRIKLOL_DIRECTION_PROFILE)
        self.assertIs(l_prof, LUNAVAULT_DIRECTION_PROFILE)
        self.assertNotEqual(d_prof.default_delivery, l_prof.default_delivery)
        self.assertEqual(d_prof.pause_bounds_ms, (140, 320))
        self.assertEqual(l_prof.pause_bounds_ms, (340, 520))
        self.assertEqual(d_prof.max_segments, 12)
        self.assertEqual(l_prof.max_segments, 12)

        for bad_slug in ("", "unknown_channel", None, 42):
            with self.assertRaises(PermanentJobError):
                resolve_voice_direction_profile(bad_slug)

    def test_03_segmentation_preserves_exact_script_and_enforces_max_12_segments(self) -> None:
        analyzer = ScriptAnalyzer()
        segmenter = SpeechSegmenter()

        # 20 kalimat dengan variasi tanda baca & spasi untuk menguji cap 12 segmen
        parts = []
        for i in range(1, 21):
            if i % 3 == 0:
                parts.append(f"Kiko kaget banget di titik {i}?!  ")
            elif i % 2 == 0:
                parts.append(f"Bara cuma menatap datar... lalu menghela napas ke-{i}.\n")
            else:
                parts.append(f"Di distrik ini kejadian aneh nomor {i} terjadi lagi. ")
        long_script = "".join(parts)

        sentences = analyzer.analyze(long_script)
        self.assertEqual(len(sentences), 20)
        segments = segmenter.segment(sentences, DISTRIKLOL_DIRECTION_PROFILE)

        self.assertLessEqual(len(segments), 12)
        self.assertGreaterEqual(len(segments), 2)
        # Jaminan karakter-per-karakter identik termasuk whitespace & newline
        self.assertEqual("".join(seg.text for seg in segments), long_script)
        # Indeks segmen berurutan & segmen terakhir jeda 0ms
        self.assertEqual([s.index for s in segments], list(range(len(segments))))
        self.assertEqual(segments[-1].pause_after_ms, 0)
        for seg in segments[:-1]:
            self.assertGreaterEqual(seg.pause_after_ms, 140)
            self.assertLessEqual(seg.pause_after_ms, 320)

    def test_04_prosody_controller_respects_provider_capabilities_and_degradation(self) -> None:
        controller = ProsodyController()

        # 1. Provider dengan kemampuan terbatas (seperti Edge-TTS: rate+pitch OK, emotion/emphasis/pause NOT supported)
        d_base = resolve_provider_voice_identity("distriklol", provider_name="edge_tts")
        distrik_script = (
            "Di distrik ini, Kiko beli es teh. "
            "Bara menatap datar... 'Gratis tapi bayar gelasnya.' "
            "Emangnya warung bapak sendiri?!"
        )
        d_plan = build_voice_direction_plan(
            script_text=distrik_script,
            channel_slug="distriklol",
            base_identity=d_base,
            capabilities=EDGE_TTS_CAPABILITIES,
        )
        self.assertEqual("".join(s.text for s in d_plan), distrik_script)
        self.assertTrue(any(s.delivery_style == "punchline_beat" for s in d_plan))
        for seg in d_plan:
            self.assertIn("rate", seg.applied_controls)
            self.assertIn("pitch", seg.applied_controls)
            self.assertIn("emotion", seg.degraded_controls)
            self.assertIsNone(seg.emotion_hint)
            self.assertIsNone(seg.emphasis_level)
            self.assertNotIn("emotion", seg.voice_identity.metadata)
            self.assertNotIn("emphasis", seg.voice_identity.metadata)
            if seg.pause_after_ms > 0:
                self.assertIn("pause", seg.degraded_controls)

        # 2. Provider dengan kapabilitas penuh (mock capability: semua kontrol didukung)
        full_caps = ProviderCapabilities(
            provider_name="mock_expressive",
            supports_rate=True,
            supports_pitch=True,
            supports_word_timestamps=True,
            supports_emotion=True,
            supports_emphasis=True,
            supports_explicit_pause=True,
            supported_voices=frozenset({"expr-narrator-1"}),
        )
        full_base = ProviderVoiceIdentity(
            channel_slug="lunavault",
            provider_name="mock_expressive",
            voice_id="expr-narrator-1",
            rate="-6%",
            pitch="-5Hz",
            profile_id="luna_expr",
        )
        luna_script = (
            "Berkas 001 dibuka. "
            "Pada tahun 1974 pulau itu menghilang... "
            "Apakah ini kebetulan?"
        )
        l_plan = build_voice_direction_plan(
            script_text=luna_script,
            channel_slug="lunavault",
            base_identity=full_base,
            capabilities=full_caps,
        )
        self.assertEqual("".join(s.text for s in l_plan), luna_script)
        self.assertEqual(l_plan[-1].delivery_style, "closing_question")
        self.assertTrue(any(s.emotion_hint is not None for s in l_plan))
        self.assertTrue(any("emotion" in s.applied_controls for s in l_plan))
        self.assertTrue(any("pause" in s.applied_controls for s in l_plan[:-1]))
        self.assertEqual(l_plan[0].degraded_controls, ())

        # 3. Provider yang bahkan tidak mendukung rate & pitch -> fallback ke +0% / +0Hz & catat degraded
        minimal_caps = ProviderCapabilities(
            provider_name="mock_minimal",
            supports_rate=False,
            supports_pitch=False,
            supports_word_timestamps=False,
            supported_voices=frozenset({"min-voice"}),
        )
        min_base = ProviderVoiceIdentity(
            channel_slug="distriklol",
            provider_name="mock_minimal",
            voice_id="min-voice",
            rate="+8%",
            pitch="+2Hz",
        )
        planned = PlannedSpeechSegment(
            index=0,
            text="Halo!",
            delivery_style="punchline_beat",
            pause_after_ms=200,
            emotion_hint="dramatic_comedy",
            emphasis_level="strong",
            sentence_indices=(0,),
        )
        resolved = controller.resolve_segment(
            planned,
            base_identity=min_base,
            capabilities=minimal_caps,
            profile=DISTRIKLOL_DIRECTION_PROFILE,
        )
        self.assertEqual(resolved.rate, "+0%")
        self.assertEqual(resolved.pitch, "+0Hz")
        self.assertIn("rate", resolved.degraded_controls)
        self.assertIn("pitch", resolved.degraded_controls)
        self.assertIn("emotion", resolved.degraded_controls)
        self.assertIn("emphasis", resolved.degraded_controls)
        self.assertIn("pause", resolved.degraded_controls)

    def test_05_out_of_bounds_parameter_clamping(self) -> None:
        controller = ProsodyController()
        extreme_profile = VoiceDirectionProfile(
            channel_slug="distriklol",
            default_delivery="extreme",
            delivery_presets={
                "extreme": DeliveryStylePreset(
                    style_name="extreme",
                    rate_delta_pct=95,
                    pitch_delta_hz=-95,
                    pause_after_ms=5000,
                    emotion_hint="chaotic",
                    emphasis_level="strong",
                )
            },
            rate_bounds_pct=(-60, 60),
            pitch_bounds_hz=(-60, 60),
            pause_bounds_ms=(0, 2000),
        )
        base = resolve_provider_voice_identity("distriklol", provider_name="edge_tts")
        seg = PlannedSpeechSegment(
            index=0,
            text="Tes batas ekstrem!",
            delivery_style="extreme",
            pause_after_ms=5000,
            emotion_hint="chaotic",
            emphasis_level="strong",
            sentence_indices=(0,),
        )
        resolved = controller.resolve_segment(
            seg,
            base_identity=base,
            capabilities=EDGE_TTS_CAPABILITIES,
            profile=extreme_profile,
        )
        # Clamped ketat ke batas global [-50%, +50%], [-50Hz, +50Hz], dan [0, 800ms]
        self.assertEqual(resolved.rate, "+50%")
        self.assertEqual(resolved.pitch, "-50Hz")
        self.assertEqual(resolved.pause_after_ms, MAX_PAUSE_MS)

        neg_seg = PlannedSpeechSegment(
            index=1,
            text="Jeda negatif.",
            delivery_style="extreme",
            pause_after_ms=-250,
            emotion_hint="chaotic",
            emphasis_level="none",
            sentence_indices=(1,),
        )
        resolved_neg = controller.resolve_segment(
            neg_seg,
            base_identity=base,
            capabilities=EDGE_TTS_CAPABILITIES,
            profile=extreme_profile,
        )
        self.assertEqual(resolved_neg.pause_after_ms, MIN_PAUSE_MS)

    def test_06_edge_cases_empty_single_sentence_and_unusual_punctuation(self) -> None:
        analyzer = ScriptAnalyzer()
        base = resolve_provider_voice_identity("distriklol", provider_name="edge_tts")

        # 1. Naskah kosong / whitespace ditolak
        for empty in ("", "   \n\t  ", None):
            with self.assertRaises(PermanentJobError):
                analyzer.analyze(empty)  # type: ignore[arg-type]

        # 2. Satu kalimat tanpa tanda baca akhir
        one_line = "Kiko langsung lari ke warung tanpa sandal"
        one_plan = build_voice_direction_plan(
            script_text=one_line,
            channel_slug="distriklol",
            base_identity=base,
            capabilities=EDGE_TTS_CAPABILITIES,
        )
        self.assertEqual(len(one_plan), 1)
        self.assertEqual(one_plan[0].text, one_line)
        self.assertEqual(one_plan[0].pause_after_ms, 0)

        # 3. Tanda baca tidak biasa (!!!, ???, ..., —, kutipan, tab & spasi ganda)
        weird = "APA-APAAN INI?!?!   Serius...   —\t\"Nggak masuk akal!!!\"\n\nTamat..."
        weird_plan = build_voice_direction_plan(
            script_text=weird,
            channel_slug="distriklol",
            base_identity=base,
            capabilities=EDGE_TTS_CAPABILITIES,
        )
        self.assertEqual("".join(s.text for s in weird_plan), weird)
        # Deterministik across repeated calls
        weird_plan_2 = build_voice_direction_plan(
            script_text=weird,
            channel_slug="distriklol",
            base_identity=base,
            capabilities=EDGE_TTS_CAPABILITIES,
        )
        self.assertEqual(weird_plan, weird_plan_2)

    def test_07_merge_prioritizes_same_style_and_protects_punchline_and_suspense(self) -> None:
        analyzer = ScriptAnalyzer()
        segmenter = SpeechSegmenter()

        # 1. Distriklol: pasangan same-style digabung lebih dulu & punchline_beat tetap utuh
        #    walau lebih pendek (3 kata) dibanding segmen casual_setup panjang (14 kata)
        distrik_parts = [
            f"Kalimat setup panjang nomor {i} di distrik ini diceritakan dengan santai sekali oleh Kiko hari ini. "
            for i in range(1, 13)
        ]
        # Sisipkan 1 punchline_beat sangat pendek (3 kata) di akhir
        distrik_parts.append("Kok bisa gitu?!")
        distrik_script = "".join(distrik_parts)

        d_sentences = analyzer.analyze(distrik_script)
        self.assertEqual(len(d_sentences), 13)
        d_segments = segmenter.segment(d_sentences, DISTRIKLOL_DIRECTION_PROFILE)
        self.assertLessEqual(len(d_segments), 12)
        self.assertEqual("".join(s.text for s in d_segments), distrik_script)
        # punchline_beat 3 kata tetap berdiri sendiri & tidak tertelan ke casual_setup
        self.assertEqual(d_segments[-1].delivery_style, "punchline_beat")
        self.assertEqual(d_segments[-1].text, "Kok bisa gitu?!")

        # 2. LunaVault: suspense_reveal tetap dipertahankan ketika ada pasangan alternatif aman
        luna_parts = [
            f"Catatan arsip biasa nomor {i} menjelaskan kondisi ruang bawah tanah yang tenang sepanjang malam. "
            for i in range(1, 12)
        ]
        # Sisipkan 1 suspense_reveal pendek di tengah + 1 penutup biasa
        luna_parts.insert(5, "Lalu semuanya gelap... ")
        luna_parts.append("Tidak ada catatan lanjutan.")
        luna_script = "".join(luna_parts)

        l_sentences = analyzer.analyze(luna_script)
        self.assertEqual(len(l_sentences), 13)
        l_segments = segmenter.segment(l_sentences, LUNAVAULT_DIRECTION_PROFILE)
        self.assertLessEqual(len(l_segments), 12)
        self.assertEqual("".join(s.text for s in l_segments), luna_script)
        suspense_segs = [s for s in l_segments if s.delivery_style == "suspense_reveal"]
        # Kedua segmen suspense_reveal (ellipsis di tengah & posisi climax) tetap terlindungi utuh
        self.assertEqual(len(suspense_segs), 2)
        self.assertIn("Lalu semuanya gelap... ", [s.text for s in suspense_segs])

        # 3. Kondisi ketika seluruh pasangan alternatif aman sudah habis (15 kalimat bergantian
        #    casual_setup panjang & punchline_beat pendek -> terpaksa Tier 3 untuk cap <= 12)
        exhausted_parts = []
        for i in range(1, 16):
            if i % 2 == 0:
                exhausted_parts.append(f"Loh {i}?! ")
            else:
                exhausted_parts.append(
                    f"Kiko berjalan cukup jauh melewati trotoar depan warung pada kejadian nomor {i} hari ini. "
                )
        exhausted_script = "".join(exhausted_parts)
        ex_sentences = analyzer.analyze(exhausted_script)
        self.assertEqual(len(ex_sentences), 15)
        ex_segments = segmenter.segment(ex_sentences, DISTRIKLOL_DIRECTION_PROFILE)

        self.assertEqual(len(ex_segments), 12)
        self.assertEqual("".join(s.text for s in ex_segments), exhausted_script)
        # Saat terpaksa merge Tier 3, punchline_beat tetap menang atas casual_setup yang lebih panjang
        self.assertTrue(any(s.delivery_style == "punchline_beat" for s in ex_segments))
        # Seluruh indeks kalimat asli 0..14 tetap utuh dan berurutan
        flat_indices = [idx for seg in ex_segments for idx in seg.sentence_indices]
        self.assertEqual(flat_indices, list(range(15)))


if __name__ == "__main__":
    unittest.main()
