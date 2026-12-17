"""Offline integration tests for Milestone 2.3.3 Step 3 — Ekko Asset Resolver Integration.

Covers:
- Distriklol (Kiko expression, Bara, Pak Kumis + accessory, character & variant fallback traceability)
- LunaVault (Sang Arsiparis pose, channel-level collage elements, selective staging)
- Schema contract (schemaVersion=1, Option A placement, storyboard immutability, staged_assets=None backward compatibility)
- Security (absolute path, traversal, URL scheme, symlink, missing file, zero-byte file, destination collision, channel mismatch, zero local paths/secrets in render_props.json)
- Failure handling (zero render_props.json written when staging or validation fails, PermanentJobError classification)

100% offline: zero network calls, zero Supabase calls, zero AI calls.

Run from repository root:
    worker\\.venv\\Scripts\\python -m unittest discover -s worker/tests -v
"""

from __future__ import annotations

import json
import os
import re
import tempfile
import unittest
from pathlib import Path
from typing import Any
from unittest.mock import patch

from worker.src.ekko import (
    AssetFileSpec,
    AssetResolver,
    DEFAULT_STORAGE_BUCKET,
    HydratedMarikaArtifacts,
    PreparedRenderWorkspace,
    ResolvedSceneAssets,
    StagedAssetsResult,
    build_render_props,
    normalize_scene_timeline,
    prepare_render_workspace,
    serialize_render_props,
    validate_episode_render_input,
    validate_timestamps_document,
)
from worker.src.errors import PermanentJobError
from worker.src.marika.ffmpeg_audio import AudioProbeMetadata

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
REAL_ASSETS_DIR = REPO_ROOT / "assets"

EPISODE_ID = "22222222-2222-4222-8222-222222222222"
OTHER_EPISODE_ID = "33333333-3333-4333-8333-333333333333"
CHANNEL_ID = "11111111-1111-4111-8111-111111111111"

WINDOWS_DRIVE_RE = re.compile(r"[A-Za-z]:\\")


def _make_episode_input(
    *,
    channel_slug: str,
    scenes: list[dict[str, Any]],
    episode_id: str = EPISODE_ID,
    episode_number: int = 7,
    style_type: str = "",
):
    audio_uri = f"storage://{DEFAULT_STORAGE_BUCKET}/{channel_slug}/{episode_id}/audio/final_audio.mp3"
    return validate_episode_render_input(
        episode_id=episode_id,
        channel_id=CHANNEL_ID,
        channel_slug=channel_slug,
        episode_number=episode_number,
        status="rendering",
        audio_url=audio_uri,
        storyboard_json={"scenes": scenes},
        style_type=style_type or ("hybrid_25d" if channel_slug == "distriklol" else "dark_documentary"),
    )


def _make_hydrated_artifacts(
    work_dir: Path,
    *,
    channel_slug: str,
    episode_id: str = EPISODE_ID,
    duration_sec: float = 12.0,
) -> HydratedMarikaArtifacts:
    audio_path = work_dir / "final_audio.mp3"
    audio_path.write_bytes(b"ID3-FAKE-MP3-PAYLOAD-FOR-OFFLINE-TEST")

    ts_raw = {
        "version": 1,
        "episodeId": episode_id,
        "channelSlug": channel_slug,
        "voiceId": "id-ID-ArdiNeural" if channel_slug == "distriklol" else "id-ID-GadisNeural",
        "durationSec": duration_sec,
        "voiceoverDurationSec": duration_sec,
        "wordCount": 2,
        "words": [
            {
                "word": "Halo",
                "offsetTicks": 0,
                "durationTicks": 3_000_000,
                "startSec": 0.0,
                "endSec": 0.3,
                "durationSec": 0.3,
            },
            {
                "word": "dunia",
                "offsetTicks": 4_000_000,
                "durationTicks": 4_000_000,
                "startSec": 0.4,
                "endSec": 0.8,
                "durationSec": 0.4,
            },
        ],
    }
    ts_path = work_dir / "timestamps.json"
    ts_path.write_text(json.dumps(ts_raw), encoding="utf-8")

    ts_doc = validate_timestamps_document(
        ts_raw,
        expected_episode_id=episode_id,
        expected_channel_slug=channel_slug,
    )
    audio_meta = AudioProbeMetadata(
        duration_sec=duration_sec,
        size_bytes=audio_path.stat().st_size,
        codec_name="mp3",
        sample_rate=44100,
        channels=2,
        bit_rate=192000,
    )
    return HydratedMarikaArtifacts(
        final_audio_path=audio_path,
        timestamps_path=ts_path,
        voiceover_path=None,
        audio_metadata=audio_meta,
        timestamps=ts_doc,
        final_audio_key=f"{channel_slug}/{episode_id}/audio/final_audio.mp3",
        timestamps_key=f"{channel_slug}/{episode_id}/audio/timestamps.json",
    )


def _distriklol_scenes() -> list[dict[str, Any]]:
    return [
        {
            "timeRange": "00:00-00:03",
            "durationSec": 3.0,
            "location": "Halaman depan rumah",
            "character": "Kiko",
            "expressionOrPose": "kaget melotot",
            "camera": "medium close-up",
            "highlightText": "LOH KOK BISA?!",
        },
        {
            "timeRange": "00:03-00:06",
            "durationSec": 3.0,
            "location": "Trotoar Distrik",
            "character": "Bara",
            "expressionOrPose": "sarkas",
            "camera": "close-up",
            "highlightText": "YA BEGITULAH.",
        },
        {
            "timeRange": "00:06-00:09",
            "durationSec": 3.0,
            "location": "Warung Kopi",
            "character": "Pak Kumis (Satpam)",
            "expressionOrPose": "jaga pos",
            "camera": "wide shot",
            "highlightText": "BAYAR PARKIR DULU!",
        },
        {
            "timeRange": "00:09-00:12",
            "durationSec": 3.0,
            "location": "Gang Sempit",
            "character": "Tukang Parkir Misterius",
            "expressionOrPose": "salto di udara",
            "camera": "medium shot",
            "highlightText": "APAAN NIH?!",
        },
    ]


def _lunavault_scenes() -> list[dict[str, Any]]:
    return [
        {
            "timeRange": "00:00-00:04",
            "durationSec": 4.0,
            "location": "Ruang Arsip Gelap",
            "character": "Sang Arsiparis",
            "expressionOrPose": "menunjuk papan bukti",
            "camera": "slow push-in",
            "highlightText": "BERKAS INI HILANG 40 TAHUN...",
        },
        {
            "timeRange": "00:04-00:08",
            "durationSec": 4.0,
            "location": "Meja Investigasi",
            "character": "Sang Arsiparis",
            "expressionOrPose": "telunjuk di bibir",
            "camera": "close-up",
            "highlightText": "LIHAT STEMPEL RAHASIA INI.",
        },
    ]


class EkkoAssetIntegrationTests(unittest.TestCase):
    # =========================================================================
    # 1. Distriklol Full Integration (Kiko, Bara, Pak Kumis + Accessory, Fallbacks)
    # =========================================================================

    def test_01_distriklol_full_preparation_and_fallback_traceability(self) -> None:
        scenes = _distriklol_scenes()
        ep_input = _make_episode_input(channel_slug="distriklol", scenes=scenes)

        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp) / "job-work"
            work_dir.mkdir(parents=True, exist_ok=True)
            hydrated = _make_hydrated_artifacts(
                work_dir, channel_slug="distriklol", duration_sec=12.0
            )

            prepared = prepare_render_workspace(
                episode_input=ep_input,
                hydrated_artifacts=hydrated,
                work_dir=work_dir,
                assets_dir=REAL_ASSETS_DIR,
            )

            self.assertIsInstance(prepared, PreparedRenderWorkspace)
            self.assertTrue(prepared.render_props_path.is_file())

            raw_json = prepared.render_props_path.read_text(encoding="utf-8")
            self.assertEqual(raw_json, serialize_render_props(prepared.render_props))
            parsed = json.loads(raw_json)

            # Schema version & top-level keys
            self.assertEqual(parsed["schemaVersion"], 1)
            self.assertIn("assets", parsed)
            self.assertEqual(parsed["assets"]["stagingSubdir"], "assets")
            self.assertEqual(parsed["assets"]["elements"], {})

            # Storyboard remains untouched raw Rohan data (no 'assets' injected)
            self.assertEqual(len(parsed["storyboard"]), 4)
            for idx, sb in enumerate(parsed["storyboard"]):
                self.assertNotIn("assets", sb)
                self.assertEqual(sb["index"], idx)
                self.assertEqual(sb["character"], scenes[idx]["character"])

            # Timeline per-scene assets
            timeline = parsed["timeline"]
            self.assertEqual(len(timeline), 4)

            # Scene 0: Kiko kaget_melotot
            s0 = timeline[0]["assets"]
            self.assertEqual(s0["characterId"], "kiko")
            self.assertEqual(s0["characterName"], "Kiko")
            self.assertEqual(s0["variantId"], "kaget_melotot")
            self.assertEqual(
                s0["characterAsset"]["publicPath"],
                "assets/distriklol/characters/kiko/kaget_melotot.svg",
            )
            self.assertEqual(s0["characterAsset"]["format"], "svg")
            self.assertGreater(s0["characterAsset"]["width"], 0)
            self.assertGreater(s0["characterAsset"]["height"], 0)
            self.assertIsNone(s0["accessoryId"])
            self.assertIsNone(s0["accessoryAsset"])
            self.assertFalse(s0["usedCharacterFallback"])
            self.assertFalse(s0["usedVariantFallback"])
            self.assertEqual(s0["fallbackReasons"], [])

            # Scene 1: Bara (alias 'sarkas' -> variant 'datar')
            s1 = timeline[1]["assets"]
            self.assertEqual(s1["characterId"], "bara")
            self.assertEqual(s1["characterName"], "Bara")
            self.assertEqual(s1["variantId"], "datar")
            self.assertEqual(
                s1["characterAsset"]["publicPath"],
                "assets/distriklol/characters/bara/datar.svg",
            )
            self.assertFalse(s1["usedCharacterFallback"])
            self.assertFalse(s1["usedVariantFallback"])

            # Scene 2: Pak Kumis + Satpam accessory (character priority beats location 'Warung Kopi')
            s2 = timeline[2]["assets"]
            self.assertEqual(s2["characterId"], "pak_kumis")
            self.assertEqual(s2["variantId"], "base")
            self.assertEqual(
                s2["characterAsset"]["publicPath"],
                "assets/distriklol/characters/pak_kumis/base.svg",
            )
            self.assertEqual(s2["accessoryId"], "satpam")
            self.assertIsNotNone(s2["accessoryAsset"])
            self.assertEqual(
                s2["accessoryAsset"]["publicPath"],
                "assets/distriklol/accessories/satpam.svg",
            )
            self.assertFalse(s2["usedCharacterFallback"])
            self.assertFalse(s2["usedVariantFallback"])

            # Scene 3: Character fallback + Variant fallback
            s3 = timeline[3]["assets"]
            self.assertEqual(s3["characterId"], "kiko")
            self.assertEqual(s3["variantId"], "datar")
            self.assertTrue(s3["usedCharacterFallback"])
            self.assertTrue(s3["usedVariantFallback"])
            self.assertEqual(len(s3["fallbackReasons"]), 2)
            self.assertTrue(any("unknown_character" in r for r in s3["fallbackReasons"]))
            self.assertTrue(any("unknown_variant" in r for r in s3["fallbackReasons"]))

            # Selective staging: only 5 Distriklol files copied, zero LunaVault files
            staged_files = list((work_dir / "assets").rglob("*"))
            staged_regular = [p for p in staged_files if p.is_file()]
            self.assertEqual(len(staged_regular), 5)
            self.assertFalse((work_dir / "assets" / "lunavault").exists())

            # Zero absolute local paths or secrets in render_props.json
            self.assertEqual(parsed["audio"]["localPath"], "final_audio.mp3")
            self.assertEqual(parsed["audio"]["timestampsPath"], "timestamps.json")
            self.assertNotIn(str(work_dir), raw_json)
            self.assertNotIn(str(REAL_ASSETS_DIR), raw_json)
            self.assertIsNone(WINDOWS_DRIVE_RE.search(raw_json))
            self.assertNotIn("file://", raw_json.lower())
            self.assertNotIn("http://", raw_json.lower())
            self.assertNotIn("https://", raw_json.lower())
            self.assertNotIn("SUPABASE", raw_json.upper())

    # =========================================================================
    # 2. LunaVault Integration (Sang Arsiparis PNG + Collage Elements + Selective Staging)
    # =========================================================================

    def test_02_lunavault_poses_collage_elements_and_selective_staging(self) -> None:
        ep_input = _make_episode_input(
            channel_slug="lunavault", scenes=_lunavault_scenes()
        )

        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp) / "lv-work"
            work_dir.mkdir(parents=True, exist_ok=True)
            hydrated = _make_hydrated_artifacts(
                work_dir, channel_slug="lunavault", duration_sec=8.0
            )

            prepared = prepare_render_workspace(
                episode_input=ep_input,
                hydrated_artifacts=hydrated,
                work_dir=work_dir,
                assets_dir=REAL_ASSETS_DIR,
            )
            parsed = json.loads(prepared.render_props_path.read_text(encoding="utf-8"))

            self.assertEqual(parsed["schemaVersion"], 1)
            self.assertEqual(parsed["episode"]["channelSlug"], "lunavault")

            # Scene 0 & 1: Sang Arsiparis transparent PNG poses
            s0 = parsed["timeline"][0]["assets"]
            s1 = parsed["timeline"][1]["assets"]
            self.assertEqual(s0["characterId"], "sang_arsiparis")
            self.assertEqual(s0["variantId"], "menunjuk_papan_bukti")
            self.assertEqual(s0["characterAsset"]["format"], "png")
            self.assertTrue(s0["characterAsset"]["hasAlpha"])
            self.assertEqual(
                s0["characterAsset"]["publicPath"],
                "assets/lunavault/characters/sang_arsiparis/menunjuk_papan_bukti.png",
            )

            self.assertEqual(s1["characterId"], "sang_arsiparis")
            self.assertEqual(s1["variantId"], "telunjuk_di_bibir")
            self.assertEqual(s1["characterAsset"]["format"], "png")
            self.assertTrue(s1["characterAsset"]["hasAlpha"])
            self.assertEqual(
                s1["characterAsset"]["publicPath"],
                "assets/lunavault/characters/sang_arsiparis/telunjuk_di_bibir.png",
            )

            # Channel-level collage elements present, non-empty, no duplicates
            elements = parsed["assets"]["elements"]
            expected_ids = {
                "archive_board",
                "newspaper_clipping",
                "sepia_map",
                "rahasia",
                "redacted",
            }
            self.assertEqual(set(elements.keys()), expected_ids)
            for el_id, el_ref in elements.items():
                self.assertEqual(el_ref["assetId"], el_id)
                self.assertTrue(el_ref["publicPath"].startswith("assets/lunavault/"))
                self.assertEqual(el_ref["format"], "svg")
                self.assertTrue(bool(el_ref.get("kind")))
                staged_disk = work_dir / Path(*el_ref["publicPath"].split("/"))
                self.assertTrue(staged_disk.is_file())
                self.assertGreater(staged_disk.stat().st_size, 0)

            # Selective staging: 2 poses + 5 elements = 7 files; unused poses & Distriklol absent
            staged_regular = [
                p for p in (work_dir / "assets").rglob("*") if p.is_file()
            ]
            self.assertEqual(len(staged_regular), 7)
            self.assertFalse((work_dir / "assets" / "distriklol").exists())
            self.assertFalse(
                (
                    work_dir
                    / "assets"
                    / "lunavault"
                    / "characters"
                    / "sang_arsiparis"
                    / "siluet_gelap.png"
                ).exists()
            )

    # =========================================================================
    # 3. Backward Compatibility (staged_assets=None preserves exact legacy output)
    # =========================================================================

    def test_03_backward_compatibility_when_staged_assets_is_none(self) -> None:
        ep_input = _make_episode_input(
            channel_slug="distriklol", scenes=_distriklol_scenes()[:2]
        )
        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp)
            hydrated = _make_hydrated_artifacts(
                work_dir, channel_slug="distriklol", duration_sec=6.0
            )
            timeline = normalize_scene_timeline(ep_input.storyboard, 6.0)

            props = build_render_props(
                episode_input=ep_input,
                normalized_timeline=timeline,
                final_audio_local_path=hydrated.final_audio_path,
                timestamps_local_path=hydrated.timestamps_path,
                audio_duration_sec=6.0,
                timestamps=hydrated.timestamps,
                staged_assets=None,
            )

            self.assertEqual(props["schemaVersion"], 1)
            self.assertNotIn("assets", props)
            self.assertEqual(
                set(props.keys()),
                {"schemaVersion", "episode", "video", "audio", "storyboard", "timeline", "words"},
            )
            for item in props["timeline"]:
                self.assertNotIn("assets", item)
            self.assertEqual(props["audio"]["localPath"], str(hydrated.final_audio_path))

    # =========================================================================
    # 4. Security & Contract Validation Rejections
    # =========================================================================

    def test_04_security_rejects_missing_zero_byte_mismatch_collision_and_bad_paths(
        self,
    ) -> None:
        ep_input = _make_episode_input(
            channel_slug="distriklol", scenes=_distriklol_scenes()[:2]
        )
        resolver = AssetResolver.from_assets_dir(REAL_ASSETS_DIR)

        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp) / "sec-work"
            work_dir.mkdir(parents=True, exist_ok=True)
            hydrated = _make_hydrated_artifacts(
                work_dir, channel_slug="distriklol", duration_sec=6.0
            )
            timeline = normalize_scene_timeline(ep_input.storyboard, 6.0)
            staged = resolver.stage_for_render(
                channel_slug="distriklol",
                storyboard=ep_input.storyboard,
                work_dir=work_dir,
            )

            # A. Missing staged file before serialization -> PermanentJobError
            first_rel = staged.scene_resolutions[0].character_asset.relative_path
            first_staged_path = staged.staged_files[first_rel]
            backup_bytes = first_staged_path.read_bytes()
            first_staged_path.unlink()
            with self.assertRaises(PermanentJobError):
                build_render_props(
                    episode_input=ep_input,
                    normalized_timeline=timeline,
                    final_audio_local_path=hydrated.final_audio_path,
                    timestamps_local_path=hydrated.timestamps_path,
                    audio_duration_sec=6.0,
                    timestamps=hydrated.timestamps,
                    staged_assets=staged,
                )

            # B. Zero-byte staged file -> PermanentJobError
            first_staged_path.write_bytes(b"")
            with self.assertRaises(PermanentJobError):
                build_render_props(
                    episode_input=ep_input,
                    normalized_timeline=timeline,
                    final_audio_local_path=hydrated.final_audio_path,
                    timestamps_local_path=hydrated.timestamps_path,
                    audio_duration_sec=6.0,
                    timestamps=hydrated.timestamps,
                    staged_assets=staged,
                )
            # Restore valid bytes
            first_staged_path.write_bytes(backup_bytes)

            # C. Channel mismatch -> PermanentJobError
            wrong_channel_res = ResolvedSceneAssets(
                scene_index=0,
                channel_slug="lunavault",
                character_id=staged.scene_resolutions[0].character_id,
                character_name=staged.scene_resolutions[0].character_name,
                variant_id=staged.scene_resolutions[0].variant_id,
                character_asset=staged.scene_resolutions[0].character_asset,
            )
            bad_channel_staged = StagedAssetsResult(
                work_dir=staged.work_dir,
                staging_root=staged.staging_root,
                staged_files=staged.staged_files,
                scene_resolutions=(wrong_channel_res, staged.scene_resolutions[1]),
                element_assets=staged.element_assets,
            )
            with self.assertRaises(PermanentJobError):
                build_render_props(
                    episode_input=ep_input,
                    normalized_timeline=timeline,
                    final_audio_local_path=hydrated.final_audio_path,
                    timestamps_local_path=hydrated.timestamps_path,
                    audio_duration_sec=6.0,
                    timestamps=hydrated.timestamps,
                    staged_assets=bad_channel_staged,
                )

            # D. Scene count & scene_index mismatch -> PermanentJobError
            bad_len_staged = StagedAssetsResult(
                work_dir=staged.work_dir,
                staging_root=staged.staging_root,
                staged_files=staged.staged_files,
                scene_resolutions=(staged.scene_resolutions[0],),
                element_assets=staged.element_assets,
            )
            with self.assertRaises(PermanentJobError):
                build_render_props(
                    episode_input=ep_input,
                    normalized_timeline=timeline,
                    final_audio_local_path=hydrated.final_audio_path,
                    timestamps_local_path=hydrated.timestamps_path,
                    audio_duration_sec=6.0,
                    timestamps=hydrated.timestamps,
                    staged_assets=bad_len_staged,
                )

            bad_idx_res = ResolvedSceneAssets(
                scene_index=99,
                channel_slug="distriklol",
                character_id=staged.scene_resolutions[0].character_id,
                character_name=staged.scene_resolutions[0].character_name,
                variant_id=staged.scene_resolutions[0].variant_id,
                character_asset=staged.scene_resolutions[0].character_asset,
            )
            bad_idx_staged = StagedAssetsResult(
                work_dir=staged.work_dir,
                staging_root=staged.staging_root,
                staged_files=staged.staged_files,
                scene_resolutions=(bad_idx_res, staged.scene_resolutions[1]),
                element_assets=staged.element_assets,
            )
            with self.assertRaises(PermanentJobError):
                build_render_props(
                    episode_input=ep_input,
                    normalized_timeline=timeline,
                    final_audio_local_path=hydrated.final_audio_path,
                    timestamps_local_path=hydrated.timestamps_path,
                    audio_duration_sec=6.0,
                    timestamps=hydrated.timestamps,
                    staged_assets=bad_idx_staged,
                )

            # E. Unsafe paths (absolute, traversal, URL, backslash, query/fragment) -> PermanentJobError
            for bad_rel in (
                "/etc/passwd.svg",
                "C:/Windows/secret.svg",
                "../escape.svg",
                "distriklol/%2e%2e/escape.svg",
                "distriklol\\kiko.svg",
                "https://evil.example/kiko.svg",
                "file:///C:/kiko.svg",
                "distriklol/kiko.svg?token=1",
                "distriklol/kiko.svg#frag",
            ):
                bad_spec = AssetFileSpec(
                    asset_id="kaget_melotot",
                    relative_path=bad_rel,
                    absolute_path=first_staged_path,
                    format="svg",
                    width=512,
                    height=768,
                    aliases=(),
                )
                bad_res = ResolvedSceneAssets(
                    scene_index=0,
                    channel_slug="distriklol",
                    character_id="kiko",
                    character_name="Kiko",
                    variant_id="kaget_melotot",
                    character_asset=bad_spec,
                )
                bad_staged = StagedAssetsResult(
                    work_dir=staged.work_dir,
                    staging_root=staged.staging_root,
                    staged_files={**staged.staged_files, bad_rel: first_staged_path},
                    scene_resolutions=(bad_res, staged.scene_resolutions[1]),
                    element_assets=staged.element_assets,
                )
                with self.assertRaises(PermanentJobError, msg=f"Failed to reject: {bad_rel}"):
                    build_render_props(
                        episode_input=ep_input,
                        normalized_timeline=timeline,
                        final_audio_local_path=hydrated.final_audio_path,
                        timestamps_local_path=hydrated.timestamps_path,
                        audio_duration_sec=6.0,
                        timestamps=hydrated.timestamps,
                        staged_assets=bad_staged,
                    )

            # F. Destination collision in staged_files -> PermanentJobError
            colliding_key = first_rel.upper()
            colliding_staged = StagedAssetsResult(
                work_dir=staged.work_dir,
                staging_root=staged.staging_root,
                staged_files={**staged.staged_files, colliding_key: first_staged_path},
                scene_resolutions=staged.scene_resolutions,
                element_assets=staged.element_assets,
            )
            with self.assertRaises(PermanentJobError):
                build_render_props(
                    episode_input=ep_input,
                    normalized_timeline=timeline,
                    final_audio_local_path=hydrated.final_audio_path,
                    timestamps_local_path=hydrated.timestamps_path,
                    audio_duration_sec=6.0,
                    timestamps=hydrated.timestamps,
                    staged_assets=colliding_staged,
                )

            # G. Symlink rejection (deterministic via Path.is_symlink patch + real OS symlink if permitted)
            orig_is_symlink = Path.is_symlink

            def _fake_symlink(self_path: Path) -> bool:
                if self_path.resolve() == first_staged_path.resolve():
                    return True
                return orig_is_symlink(self_path)

            with patch.object(Path, "is_symlink", _fake_symlink):
                with self.assertRaises(PermanentJobError):
                    build_render_props(
                        episode_input=ep_input,
                        normalized_timeline=timeline,
                        final_audio_local_path=hydrated.final_audio_path,
                        timestamps_local_path=hydrated.timestamps_path,
                        audio_duration_sec=6.0,
                        timestamps=hydrated.timestamps,
                        staged_assets=staged,
                    )

            # H. Audio path outside work_dir -> PermanentJobError
            outside_audio = Path(tmp) / "outside_audio.mp3"
            outside_audio.write_bytes(b"OUTSIDE")
            with self.assertRaises(PermanentJobError):
                build_render_props(
                    episode_input=ep_input,
                    normalized_timeline=timeline,
                    final_audio_local_path=outside_audio,
                    timestamps_local_path=hydrated.timestamps_path,
                    audio_duration_sec=6.0,
                    timestamps=hydrated.timestamps,
                    staged_assets=staged,
                )

    # =========================================================================
    # 5. Failure Handling (Zero partial render_props.json written on any failure)
    # =========================================================================

    def test_05_failure_handling_writes_zero_render_props_on_error(self) -> None:
        ep_input = _make_episode_input(
            channel_slug="distriklol", scenes=_distriklol_scenes()[:2]
        )

        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp) / "fail-work"
            work_dir.mkdir(parents=True, exist_ok=True)
            hydrated = _make_hydrated_artifacts(
                work_dir, channel_slug="distriklol", duration_sec=6.0
            )
            props_file = work_dir / "render_props.json"

            # 1. Missing assets_dir -> PermanentJobError, no render_props.json written
            with self.assertRaises(PermanentJobError):
                prepare_render_workspace(
                    episode_input=ep_input,
                    hydrated_artifacts=hydrated,
                    work_dir=work_dir,
                    assets_dir=Path(tmp) / "nonexistent-assets",
                )
            self.assertFalse(props_file.exists())

            # 2. Cross-episode timestamps mismatch -> PermanentJobError, no render_props.json
            wrong_hydrated = _make_hydrated_artifacts(
                work_dir,
                channel_slug="distriklol",
                episode_id=OTHER_EPISODE_ID,
                duration_sec=6.0,
            )
            with self.assertRaises(PermanentJobError):
                prepare_render_workspace(
                    episode_input=ep_input,
                    hydrated_artifacts=wrong_hydrated,
                    work_dir=work_dir,
                    assets_dir=REAL_ASSETS_DIR,
                )
            self.assertFalse(props_file.exists())

            # 3. Missing hydrated audio file -> PermanentJobError, no render_props.json
            hydrated.final_audio_path.unlink()
            with self.assertRaises(PermanentJobError):
                prepare_render_workspace(
                    episode_input=ep_input,
                    hydrated_artifacts=hydrated,
                    work_dir=work_dir,
                    assets_dir=REAL_ASSETS_DIR,
                )
            self.assertFalse(props_file.exists())

            # 4. Unsafe render_props_filename traversal -> PermanentJobError
            hydrated = _make_hydrated_artifacts(
                work_dir, channel_slug="distriklol", duration_sec=6.0
            )
            with self.assertRaises(PermanentJobError):
                prepare_render_workspace(
                    episode_input=ep_input,
                    hydrated_artifacts=hydrated,
                    work_dir=work_dir,
                    assets_dir=REAL_ASSETS_DIR,
                    render_props_filename="../escape.json",
                )
            self.assertFalse((Path(tmp) / "escape.json").exists())

    def test_06_multi_character_visible_actors_prepare_render_workspace(self) -> None:
        multi_scenes = [
            {
                "timeRange": "00:00-00:02",
                "durationSec": 2.0,
                "location": "Pos Satpam Portal Komplek",
                "character": "Pak Kumis",
                "expressionOrPose": "satpam",
                "camera": "Medium Shot",
                "highlightText": "TRIO",
                "visibleActors": ["kiko", "pak_kumis", "bara"],
            },
            {
                "timeRange": "00:02-00:04",
                "durationSec": 2.0,
                "location": "Pos Satpam Portal Komplek",
                "character": "Kiko",
                "expressionOrPose": "datar",
                "camera": "Wide Shot",
                "highlightText": "EMPTY",
                "visibleActors": [],
            },
            {
                "timeRange": "00:04-00:06",
                "durationSec": 2.0,
                "location": "Trotoar",
                "character": "Kiko",
                "expressionOrPose": "kaget",
                "camera": "Close-Up",
                "highlightText": "LEGACY",
            },
        ]
        ep_input = _make_episode_input(channel_slug="distriklol", scenes=multi_scenes)

        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp) / "prep-multi"
            work_dir.mkdir(parents=True, exist_ok=True)
            hydrated = _make_hydrated_artifacts(
                work_dir, channel_slug="distriklol", duration_sec=6.0
            )
            prepared = prepare_render_workspace(
                episode_input=ep_input,
                hydrated_artifacts=hydrated,
                work_dir=work_dir,
                assets_dir=REAL_ASSETS_DIR,
            )

            props = json.loads(prepared.render_props_path.read_text(encoding="utf-8"))
            self.assertEqual(props["schemaVersion"], 1)

            # Scene 0: all 3 visible actors serialized in exact order and staged on disk
            s0_assets = props["timeline"][0]["assets"]
            self.assertEqual(
                [a["actorId"] for a in s0_assets["visibleActorAssets"]],
                ["kiko", "pak_kumis", "bara"],
            )
            for actor_entry in s0_assets["visibleActorAssets"]:
                rel = actor_entry["characterAsset"]["publicPath"]
                self.assertTrue((work_dir / Path(*rel.split("/"))).exists())

            # Scene 1: visibleActors=[] -> empty visibleActorAssets, null primary characterAsset
            s1_assets = props["timeline"][1]["assets"]
            self.assertEqual(s1_assets["visibleActorAssets"], [])
            self.assertIsNone(s1_assets["characterId"])
            self.assertIsNone(s1_assets["characterAsset"])

            # Scene 2: legacy scene -> no visibleActorAssets key, legacy characterId intact
            s2_assets = props["timeline"][2]["assets"]
            self.assertNotIn("visibleActorAssets", s2_assets)
            self.assertEqual(s2_assets["characterId"], "kiko")


if __name__ == "__main__":
    unittest.main()
