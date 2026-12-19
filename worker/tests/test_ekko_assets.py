"""Offline unit tests for Submilestone 2.3.3 Step 2 — WorkerConfig assets_dir & Ekko AssetResolver.

Validates:
- WorkerConfig `WORKER_ASSETS_DIR` deterministic path resolution
- Actual repository `assets/manifest.json` + all 24 Distriklol & LunaVault visual assets
- Free-form alias resolution & traceable deterministic fallbacks
- Security: path traversal, absolute path, URL, control chars, symlink escape, missing/empty/dir files
- Selective staging into `<work_dir>/assets/` and zero-copy-on-failure guarantee

Run from repository root:
    worker\\.venv\\Scripts\\python -m unittest discover -s worker/tests -v
"""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from worker.src.config import WorkerConfig
from worker.src.ekko.asset_resolver import (
    AssetResolver,
    _match_by_id_or_alias,
    load_asset_manifest,
    normalize_lookup_token,
)
from worker.src.ekko.contracts import StoryboardScene
from worker.src.errors import PermanentJobError

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
REAL_ASSETS_DIR = REPO_ROOT / "assets"


def _make_scene(
    *,
    index: int = 0,
    character: str = "Kiko",
    expression_or_pose: str = "datar",
    location: str = "Trotoar Distrik",
) -> StoryboardScene:
    return StoryboardScene(
        index=index,
        time_range="00:00-00:03",
        duration_sec=3.0,
        location=location,
        character=character,
        expression_or_pose=expression_or_pose,
        camera="medium close-up",
        highlight_text="TEST",
    )


def _write_minimal_manifest(
    assets_root: Path,
    *,
    schema_version: object = 1,
    asset_rel_path: str = "distriklol/kiko.svg",
    create_file: bool = True,
    file_bytes: bytes = b"<svg></svg>",
    make_dir_instead: bool = False,
) -> Path:
    assets_root.mkdir(parents=True, exist_ok=True)
    if create_file:
        target = assets_root / Path(*asset_rel_path.split("/"))
        if make_dir_instead:
            target.mkdir(parents=True, exist_ok=True)
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(file_bytes)

    manifest = {
        "schemaVersion": schema_version,
        "channels": {
            "distriklol": {
                "styleType": "hybrid_25d",
                "defaultCharacter": "kiko",
                "characters": {
                    "kiko": {
                        "name": "Kiko",
                        "role": "Lead",
                        "aliases": ["kiko"],
                        "defaultVariant": "datar",
                        "variantKind": "expression",
                        "variants": {
                            "datar": {
                                "path": asset_rel_path,
                                "format": "svg",
                                "width": 512,
                                "height": 768,
                                "aliases": ["datar"],
                            }
                        },
                    }
                },
                "elements": {},
            }
        },
    }
    manifest_path = assets_root / "manifest.json"
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    return manifest_path


class EkkoAssetResolverTests(unittest.TestCase):
    # =========================================================================
    # 1. WorkerConfig WORKER_ASSETS_DIR Tests
    # =========================================================================

    def test_01_worker_config_assets_dir_default_and_custom_resolution(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            fake_worker_root = Path(tmp) / "project" / "worker"
            fake_worker_root.mkdir(parents=True, exist_ok=True)

            cfg = WorkerConfig.from_env(
                env={
                    "SUPABASE_URL": "https://example.supabase.co",
                    "SUPABASE_SECRET_KEY": "sb_secret_dummy_key_for_unit_test",
                },
                worker_root=fake_worker_root,
            )
            self.assertEqual(cfg.assets_dir, (fake_worker_root / "../assets").resolve())

            cfg2 = WorkerConfig.from_env(
                env={
                    "SUPABASE_URL": "https://example.supabase.co",
                    "SUPABASE_SECRET_KEY": "sb_secret_dummy_key_for_unit_test",
                    "WORKER_ASSETS_DIR": "../custom-assets",
                },
                worker_root=fake_worker_root,
            )
            self.assertEqual(
                cfg2.assets_dir, (fake_worker_root / "../custom-assets").resolve()
            )

    # =========================================================================
    # 2. Full Real Asset Pack Coverage (Distriklol & LunaVault)
    # =========================================================================

    def test_02_distriklol_all_kiko_expressions_bara_and_pak_kumis_accessories(self) -> None:
        resolver = AssetResolver.from_assets_dir(REAL_ASSETS_DIR)

        kiko_expressions = [
            "datar",
            "kaget_melotot",
            "mata_bintang",
            "nangis_1_tetes",
            "marah_berapi",
            "keringat_dingin",
            "senyum_pede",
            "pasrah",
        ]
        for expr in kiko_expressions:
            res = resolver.resolve_scene(
                "distriklol", _make_scene(character="Kiko", expression_or_pose=expr)
            )
            self.assertEqual(res.character_id, "kiko")
            self.assertEqual(res.variant_id, expr)
            self.assertEqual(
                res.character_asset.relative_path,
                f"distriklol/characters/kiko/{expr}.svg",
            )
            self.assertFalse(res.used_character_fallback)
            self.assertFalse(res.used_variant_fallback)

        # Bara
        bara = resolver.resolve_scene(
            "distriklol", _make_scene(character="Bara", expression_or_pose="sarkas")
        )
        self.assertEqual(bara.character_id, "bara")
        self.assertEqual(bara.variant_id, "datar")
        self.assertEqual(
            bara.character_asset.relative_path, "distriklol/characters/bara/datar.svg"
        )
        self.assertFalse(bara.used_character_fallback)
        self.assertFalse(bara.used_variant_fallback)

        # Pak Kumis base without accessory
        pk_base = resolver.resolve_scene(
            "distriklol",
            _make_scene(character="Pak Kumis", expression_or_pose="datar"),
        )
        self.assertEqual(pk_base.character_id, "pak_kumis")
        self.assertEqual(pk_base.variant_id, "base")
        self.assertIsNone(pk_base.accessory_id)
        self.assertEqual(
            pk_base.character_asset.relative_path,
            "distriklol/characters/pak_kumis/base.svg",
        )

        # Pak Kumis + all 4 accessories
        acc_cases = [
            ("Pak RT", "wibawa", "pak_rt"),
            ("Pak Kumis (Penjual)", "senyum", "penjual"),
            ("Satpam", "siaga", "satpam"),
            ("Pak Kumis", "kasir", "bos_kasir"),
        ]
        for char_text, expr_text, expected_acc in acc_cases:
            res = resolver.resolve_scene(
                "distriklol",
                _make_scene(character=char_text, expression_or_pose=expr_text),
            )
            self.assertEqual(res.character_id, "pak_kumis")
            self.assertEqual(res.variant_id, "base")
            self.assertEqual(res.accessory_id, expected_acc)
            assert res.accessory_asset is not None
            self.assertEqual(
                res.accessory_asset.relative_path,
                f"distriklol/accessories/{expected_acc}.svg",
            )
            self.assertFalse(res.used_character_fallback)

    def test_03_lunavault_all_sang_arsiparis_poses_and_all_collage_elements(self) -> None:
        resolver = AssetResolver.from_assets_dir(REAL_ASSETS_DIR)

        poses = [
            "memegang_map_arsip",
            "membenarkan_kacamata",
            "menunjuk_papan_bukti",
            "telunjuk_di_bibir",
            "siluet_gelap",
        ]
        for pose in poses:
            res = resolver.resolve_scene(
                "lunavault",
                _make_scene(character="Sang Arsiparis", expression_or_pose=pose),
            )
            self.assertEqual(res.character_id, "sang_arsiparis")
            self.assertEqual(res.variant_id, pose)
            self.assertEqual(res.character_asset.format, "png")
            self.assertTrue(res.character_asset.has_alpha)
            self.assertEqual(
                res.character_asset.relative_path,
                f"lunavault/characters/sang_arsiparis/{pose}.png",
            )
            self.assertFalse(res.used_character_fallback)
            self.assertFalse(res.used_variant_fallback)

        # All 5 LunaVault collage/texture/stamp elements
        expected_elements = {
            "archive_board": "lunavault/textures/archive_board.svg",
            "newspaper_clipping": "lunavault/collage/newspaper_clipping.svg",
            "sepia_map": "lunavault/collage/sepia_map.svg",
            "rahasia": "lunavault/stamps/rahasia.svg",
            "redacted": "lunavault/stamps/redacted.svg",
        }
        listed = {el.asset_id: el.relative_path for el in resolver.list_channel_elements("lunavault")}
        self.assertEqual(listed, expected_elements)

        # Resolve elements by Indonesian aliases
        self.assertEqual(
            resolver.resolve_element("lunavault", "kliping koran").asset_id,  # type: ignore[union-attr]
            "newspaper_clipping",
        )
        self.assertEqual(
            resolver.resolve_element("lunavault", "peta sepia").asset_id,  # type: ignore[union-attr]
            "sepia_map",
        )
        self.assertEqual(
            resolver.resolve_element("lunavault", "stempel rahasia").asset_id,  # type: ignore[union-attr]
            "rahasia",
        )
        self.assertEqual(
            resolver.resolve_element("lunavault", "kotak sensor").asset_id,  # type: ignore[union-attr]
            "redacted",
        )

    # =========================================================================
    # 3. Alias Normalization & Traceable Deterministic Fallbacks
    # =========================================================================

    def test_04_alias_resolution_and_traceable_fallbacks(self) -> None:
        self.assertEqual(normalize_lookup_token("  Marah Berapi-Api!! "), "marah berapi api")
        resolver = AssetResolver.from_assets_dir(REAL_ASSETS_DIR)

        # Free-form alias matches
        res_alias = resolver.resolve_scene(
            "distriklol",
            _make_scene(character="Si Polos", expression_or_pose="marah berapi-api"),
        )
        self.assertEqual(res_alias.character_id, "kiko")
        self.assertEqual(res_alias.variant_id, "marah_berapi")
        self.assertFalse(res_alias.used_character_fallback)
        self.assertFalse(res_alias.used_variant_fallback)
        self.assertEqual(res_alias.fallback_reasons, ())

        res_lv_alias = resolver.resolve_scene(
            "lunavault",
            _make_scene(character="Narator", expression_or_pose="jari telunjuk di bibir"),
        )
        self.assertEqual(res_lv_alias.character_id, "sang_arsiparis")
        self.assertEqual(res_lv_alias.variant_id, "telunjuk_di_bibir")
        self.assertFalse(res_lv_alias.used_character_fallback)
        self.assertFalse(res_lv_alias.used_variant_fallback)

        # Unknown character + unknown expression -> deterministic fallback with traceable reasons
        res_fb = resolver.resolve_scene(
            "distriklol",
            _make_scene(character="Alien Misterius", expression_or_pose="terbang melayang"),
        )
        self.assertEqual(res_fb.character_id, "kiko")
        self.assertEqual(res_fb.variant_id, "datar")
        self.assertTrue(res_fb.used_character_fallback)
        self.assertTrue(res_fb.used_variant_fallback)
        self.assertIn("unknown_character:Alien Misterius", res_fb.fallback_reasons)
        self.assertIn("unknown_variant:terbang melayang", res_fb.fallback_reasons)

    # =========================================================================
    # 4. Security & Manifest Validation Tests
    # =========================================================================

    def test_05_rejects_invalid_manifest_schema_missing_empty_dir_and_bad_paths(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)

            # Unsupported schemaVersion
            _write_minimal_manifest(root / "bad_ver", schema_version=2)
            with self.assertRaises(PermanentJobError):
                load_asset_manifest(root / "bad_ver")

            # Missing asset file
            _write_minimal_manifest(root / "missing_file", create_file=False)
            with self.assertRaises(PermanentJobError):
                load_asset_manifest(root / "missing_file")

            # Empty 0-byte asset file
            _write_minimal_manifest(root / "empty_file", file_bytes=b"")
            with self.assertRaises(PermanentJobError):
                load_asset_manifest(root / "empty_file")

            # Directory instead of regular file
            _write_minimal_manifest(root / "dir_asset", make_dir_instead=True)
            with self.assertRaises(PermanentJobError):
                load_asset_manifest(root / "dir_asset")

            # Forbidden paths: traversal, encoded traversal, absolute, URL, control chars
            bad_paths = [
                "../escape.svg",
                "distriklol/%2e%2e/escape.svg",
                "/etc/passwd",
                "C:/Windows/System32/calc.exe",
                "https://evil.example/a.svg",
                "file:///C:/temp/a.svg",
                "distriklol/kiko\x00.svg",
                "distriklol/kiko\n.svg",
            ]
            for idx, bad_rel in enumerate(bad_paths):
                case_dir = root / f"bad_path_{idx}"
                _write_minimal_manifest(case_dir, asset_rel_path=bad_rel, create_file=False)
                with self.assertRaises(PermanentJobError):
                    load_asset_manifest(case_dir)

            # Symlink escape rejected
            sym_dir = root / "symlink_case"
            _write_minimal_manifest(sym_dir, asset_rel_path="distriklol/kiko.svg")
            with mock.patch.object(Path, "is_symlink", return_value=True):
                with self.assertRaises(PermanentJobError):
                    load_asset_manifest(sym_dir)

    # =========================================================================
    # 5. Selective Asset Staging Tests
    # =========================================================================

    def test_06_selective_staging_success_containment_and_zero_copy_on_failure(self) -> None:
        resolver = AssetResolver.from_assets_dir(REAL_ASSETS_DIR)
        scenes = [
            _make_scene(index=0, character="Kiko", expression_or_pose="kaget_melotot"),
            _make_scene(index=1, character="Pak RT", expression_or_pose="datar"),
        ]

        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp) / "job_work"
            work_dir.mkdir(parents=True, exist_ok=True)

            staged = resolver.stage_for_render(
                channel_slug="distriklol",
                storyboard=scenes,
                work_dir=work_dir,
            )

            # Only the 3 needed files were staged (NOT all 24 assets!)
            expected_keys = {
                "distriklol/characters/kiko/kaget_melotot.svg",
                "distriklol/characters/pak_kumis/base.svg",
                "distriklol/accessories/pak_rt.svg",
            }
            self.assertEqual(set(staged.staged_files.keys()), expected_keys)
            for rel, dst in staged.staged_files.items():
                self.assertTrue(dst.is_file())
                self.assertGreater(dst.stat().st_size, 0)
                dst.relative_to(work_dir.resolve() / "assets")
            # Unreferenced asset (e.g. bara or lunavault) was NOT copied
            self.assertFalse(
                (work_dir / "assets" / "distriklol" / "characters" / "bara" / "datar.svg").exists()
            )
            self.assertFalse((work_dir / "assets" / "lunavault").exists())

            # Staging destination escaping work_dir rejected
            work_dir_bad = Path(tmp) / "job_bad"
            work_dir_bad.mkdir(parents=True, exist_ok=True)
            with self.assertRaises(PermanentJobError):
                resolver.stage_for_render(
                    channel_slug="distriklol",
                    storyboard=scenes,
                    work_dir=work_dir_bad,
                    staging_subdir="../escape",
                )
            self.assertEqual(list(work_dir_bad.iterdir()), [])

            # Zero files copied if resolution fails (unknown channel)
            work_dir_fail = Path(tmp) / "job_fail"
            work_dir_fail.mkdir(parents=True, exist_ok=True)
            with self.assertRaises(PermanentJobError):
                resolver.stage_for_render(
                    channel_slug="unknown_channel",
                    storyboard=scenes,
                    work_dir=work_dir_fail,
                )
            self.assertEqual(list(work_dir_fail.iterdir()), [])

    # =========================================================================
    # 6. Hardening Tests (MINOR-1..4, INFO-2 & LunaVault Selective Staging)
    # =========================================================================

    def test_07_hardening_pak_kumis_accessory_priority_character_expr_location(self) -> None:
        resolver = AssetResolver.from_assets_dir(REAL_ASSETS_DIR)

        # Priority 1: character beats location ("Satpam" vs "Warung Kopi")
        r1 = resolver.resolve_scene(
            "distriklol",
            _make_scene(
                character="Pak Kumis (Satpam)",
                expression_or_pose="datar",
                location="Warung Kopi",
            ),
        )
        self.assertEqual(r1.character_id, "pak_kumis")
        self.assertEqual(r1.accessory_id, "satpam")

        # Priority 2: expression_or_pose beats location when character gives no accessory hint
        r2 = resolver.resolve_scene(
            "distriklol",
            _make_scene(
                character="Pak Kumis",
                expression_or_pose="Penjual",
                location="Pos Satpam",
            ),
        )
        self.assertEqual(r2.character_id, "pak_kumis")
        self.assertEqual(r2.accessory_id, "penjual")

        # Priority 3: location fallback when neither character nor expression gives a hint
        r3 = resolver.resolve_scene(
            "distriklol",
            _make_scene(
                character="Pak Kumis",
                expression_or_pose="datar",
                location="Warung Kopi",
            ),
        )
        self.assertEqual(r3.character_id, "pak_kumis")
        self.assertEqual(r3.accessory_id, "penjual")

    def test_08_hardening_case_collisions_duplicate_ids_alias_conflicts_and_has_alpha(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)

            # MINOR-2: case-only path collision rejected (e.g. Kiko.svg vs kiko.svg)
            case_dir = root / "case_path"
            (case_dir / "distriklol").mkdir(parents=True, exist_ok=True)
            (case_dir / "distriklol" / "kiko.svg").write_bytes(b"<svg/>")
            (case_dir / "manifest.json").write_text(
                json.dumps(
                    {
                        "schemaVersion": 1,
                        "channels": {
                            "distriklol": {
                                "defaultCharacter": "kiko",
                                "characters": {
                                    "kiko": {
                                        "name": "Kiko",
                                        "defaultVariant": "datar",
                                        "variantKind": "expression",
                                        "variants": {
                                            "datar": {
                                                "path": "distriklol/kiko.svg",
                                                "format": "svg",
                                                "width": 512,
                                                "height": 768,
                                                "aliases": ["datar"],
                                            },
                                            "pasrah": {
                                                "path": "distriklol/Kiko.svg",
                                                "format": "svg",
                                                "width": 512,
                                                "height": 768,
                                                "aliases": ["pasrah"],
                                            },
                                        },
                                    }
                                },
                                "elements": {},
                            }
                        },
                    }
                ),
                encoding="utf-8",
            )
            with self.assertRaises(PermanentJobError):
                load_asset_manifest(case_dir)

            # MINOR-3: case-folded duplicate IDs ("Kiko" vs "kiko") rejected
            dup_id_dir = root / "dup_id"
            (dup_id_dir / "distriklol").mkdir(parents=True, exist_ok=True)
            (dup_id_dir / "distriklol" / "a.svg").write_bytes(b"<svg/>")
            (dup_id_dir / "distriklol" / "b.svg").write_bytes(b"<svg/>")
            (dup_id_dir / "manifest.json").write_text(
                json.dumps(
                    {
                        "schemaVersion": 1,
                        "channels": {
                            "distriklol": {
                                "defaultCharacter": "kiko",
                                "characters": {
                                    "Kiko": {
                                        "name": "Kiko",
                                        "defaultVariant": "datar",
                                        "variantKind": "expression",
                                        "variants": {
                                            "datar": {
                                                "path": "distriklol/a.svg",
                                                "format": "svg",
                                                "width": 512,
                                                "height": 768,
                                            }
                                        },
                                    },
                                    "kiko": {
                                        "name": "Kiko 2",
                                        "defaultVariant": "datar",
                                        "variantKind": "expression",
                                        "variants": {
                                            "datar": {
                                                "path": "distriklol/b.svg",
                                                "format": "svg",
                                                "width": 512,
                                                "height": 768,
                                            }
                                        },
                                    },
                                },
                                "elements": {},
                            }
                        },
                    }
                ),
                encoding="utf-8",
            )
            with self.assertRaises(PermanentJobError):
                load_asset_manifest(dup_id_dir)

            # MINOR-4: alias conflict across two candidates in same namespace rejected
            conflict_dir = root / "alias_conflict"
            (conflict_dir / "distriklol").mkdir(parents=True, exist_ok=True)
            (conflict_dir / "distriklol" / "a.svg").write_bytes(b"<svg/>")
            (conflict_dir / "distriklol" / "b.svg").write_bytes(b"<svg/>")
            (conflict_dir / "manifest.json").write_text(
                json.dumps(
                    {
                        "schemaVersion": 1,
                        "channels": {
                            "distriklol": {
                                "defaultCharacter": "kiko",
                                "characters": {
                                    "kiko": {
                                        "name": "Kiko",
                                        "aliases": ["kiko", "shared_alias"],
                                        "defaultVariant": "datar",
                                        "variantKind": "expression",
                                        "variants": {
                                            "datar": {
                                                "path": "distriklol/a.svg",
                                                "format": "svg",
                                                "width": 512,
                                                "height": 768,
                                            }
                                        },
                                    },
                                    "bara": {
                                        "name": "Bara",
                                        "aliases": ["bara", "shared_alias"],
                                        "defaultVariant": "datar",
                                        "variantKind": "expression",
                                        "variants": {
                                            "datar": {
                                                "path": "distriklol/b.svg",
                                                "format": "svg",
                                                "width": 512,
                                                "height": 768,
                                            }
                                        },
                                    },
                                },
                                "elements": {},
                            }
                        },
                    }
                ),
                encoding="utf-8",
            )
            with self.assertRaises(PermanentJobError):
                load_asset_manifest(conflict_dir)

            # MINOR-4: order-independent deterministic matching even if candidate dict is reversed
            cands_ab = {"alpha": ("same",), "beta": ("same",)}
            cands_ba = {"beta": ("same",), "alpha": ("same",)}
            self.assertEqual(
                _match_by_id_or_alias("same", cands_ab),
                _match_by_id_or_alias("same", cands_ba),
            )
            self.assertEqual(_match_by_id_or_alias("same", cands_ba), "alpha")

            # INFO-2: hasAlpha strictly requires native bool
            for bad_alpha in ("false", "true", 1, 0, None):
                bad_alpha_dir = root / f"bad_alpha_{repr(bad_alpha)}"
                (bad_alpha_dir / "distriklol").mkdir(parents=True, exist_ok=True)
                (bad_alpha_dir / "distriklol" / "k.svg").write_bytes(b"<svg/>")
                (bad_alpha_dir / "manifest.json").write_text(
                    json.dumps(
                        {
                            "schemaVersion": 1,
                            "channels": {
                                "distriklol": {
                                    "defaultCharacter": "kiko",
                                    "characters": {
                                        "kiko": {
                                            "name": "Kiko",
                                            "defaultVariant": "datar",
                                            "variantKind": "expression",
                                            "variants": {
                                                "datar": {
                                                    "path": "distriklol/k.svg",
                                                    "format": "svg",
                                                    "width": 512,
                                                    "height": 768,
                                                    "hasAlpha": bad_alpha,
                                                }
                                            },
                                        }
                                    },
                                    "elements": {},
                                }
                            },
                        }
                    ),
                    encoding="utf-8",
                )
                with self.assertRaises(PermanentJobError):
                    load_asset_manifest(bad_alpha_dir)

    def test_09_hardening_lunavault_selective_staging_missing_dir_and_corrupt_manifest(self) -> None:
        resolver = AssetResolver.from_assets_dir(REAL_ASSETS_DIR)
        lv_scenes = [
            _make_scene(
                index=0,
                character="Sang Arsiparis",
                expression_or_pose="membenarkan_kacamata",
                location="Papan Arsip",
            )
        ]

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            work_dir = root / "lv_work"
            work_dir.mkdir(parents=True, exist_ok=True)

            staged = resolver.stage_for_render(
                channel_slug="lunavault",
                storyboard=lv_scenes,
                work_dir=work_dir,
            )

            # Exactly 1 pose PNG + 5 collage SVGs staged (other 4 poses NOT copied!)
            expected_lv = {
                "lunavault/characters/sang_arsiparis/membenarkan_kacamata.png",
                "lunavault/textures/archive_board.svg",
                "lunavault/collage/newspaper_clipping.svg",
                "lunavault/collage/sepia_map.svg",
                "lunavault/stamps/rahasia.svg",
                "lunavault/stamps/redacted.svg",
            }
            self.assertEqual(set(staged.staged_files.keys()), expected_lv)
            self.assertFalse(
                (work_dir / "assets" / "lunavault" / "characters" / "sang_arsiparis" / "siluet_gelap.png").exists()
            )
            self.assertFalse((work_dir / "assets" / "distriklol").exists())

            # Missing assets_dir -> PermanentJobError
            with self.assertRaises(PermanentJobError):
                load_asset_manifest(root / "does_not_exist")

            # Corrupt manifest.json -> PermanentJobError
            corrupt_dir = root / "corrupt_manifest"
            corrupt_dir.mkdir(parents=True, exist_ok=True)
            (corrupt_dir / "manifest.json").write_text("{corrupt-json", encoding="utf-8")
            with self.assertRaises(PermanentJobError):
                load_asset_manifest(corrupt_dir)

    def test_10_multi_character_visible_actors_staging_and_strict_errors(self) -> None:
        resolver = AssetResolver.from_assets_dir(REAL_ASSETS_DIR)

        # 1. Solo, duo, trio, different orderings, empty [], and legacy (None)
        scenes = (
            StoryboardScene(
                index=0,
                time_range="00:00-00:02",
                duration_sec=2.0,
                location="Pos Satpam Portal Komplek",
                character="Kiko",
                expression_or_pose="kaget",
                camera="Medium Shot",
                highlight_text="SOLO",
                visible_actors=("kiko",),
            ),
            StoryboardScene(
                index=1,
                time_range="00:02-00:04",
                duration_sec=2.0,
                location="Pos Satpam Portal Komplek",
                character="Pak Kumis",
                expression_or_pose="satpam",
                camera="Medium Shot",
                highlight_text="DUO",
                visible_actors=("pak_kumis", "kiko"),
            ),
            StoryboardScene(
                index=2,
                time_range="00:04-00:06",
                duration_sec=2.0,
                location="Pos Satpam Portal Komplek",
                character="Pak Kumis",
                expression_or_pose="satpam",
                camera="Wide Shot",
                highlight_text="TRIO_ORDERED",
                visible_actors=("bara", "pak_kumis", "kiko"),
            ),
            StoryboardScene(
                index=3,
                time_range="00:06-00:08",
                duration_sec=2.0,
                location="Pos Satpam Portal Komplek",
                character="Kiko",
                expression_or_pose="datar",
                camera="Wide Shot",
                highlight_text="EMPTY",
                visible_actors=(),
            ),
            StoryboardScene(
                index=4,
                time_range="00:08-00:10",
                duration_sec=2.0,
                location="Trotoar",
                character="Bara",
                expression_or_pose="santai",
                camera="Medium Shot",
                highlight_text="LEGACY",
                visible_actors=None,
            ),
        )

        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp) / "multi-char"
            work_dir.mkdir(parents=True, exist_ok=True)
            staged = resolver.stage_for_render(
                channel_slug="distriklol",
                storyboard=scenes,
                work_dir=work_dir,
            )

            # Solo
            r0 = staged.scene_resolutions[0]
            assert r0.visible_actor_assets is not None
            self.assertEqual([a.actor_id for a in r0.visible_actor_assets], ["kiko"])
            self.assertEqual(r0.visible_actor_assets[0].variant_id, "kaget_melotot")

            # Duo (exact order preserved: pak_kumis, kiko)
            r1 = staged.scene_resolutions[1]
            assert r1.visible_actor_assets is not None
            self.assertEqual([a.actor_id for a in r1.visible_actor_assets], ["pak_kumis", "kiko"])
            self.assertEqual(r1.visible_actor_assets[0].accessory_id, "satpam")

            # Trio (exact non-default order preserved: bara, pak_kumis, kiko)
            r2 = staged.scene_resolutions[2]
            assert r2.visible_actor_assets is not None
            self.assertEqual(
                [a.actor_id for a in r2.visible_actor_assets],
                ["bara", "pak_kumis", "kiko"],
            )

            # Empty visibleActors: [] -> ZERO actors resolved, NO fallback to Kiko
            r3 = staged.scene_resolutions[3]
            self.assertEqual(r3.visible_actor_assets, ())
            self.assertIsNone(r3.character_id)
            self.assertIsNone(r3.character_asset)
            self.assertFalse(r3.used_character_fallback)

            # Legacy (visible_actors=None) -> exact legacy behavior
            r4 = staged.scene_resolutions[4]
            self.assertIsNone(r4.visible_actor_assets)
            self.assertEqual(r4.character_id, "bara")

            # Shared assets across multiple scenes are deduplicated cleanly in staged_files
            for res in staged.scene_resolutions:
                if res.visible_actor_assets is not None:
                    for a in res.visible_actor_assets:
                        self.assertIn(a.character_asset.relative_path, staged.staged_files)
                        self.assertTrue(staged.staged_files[a.character_asset.relative_path].exists())
                        if a.accessory_asset is not None:
                            self.assertIn(a.accessory_asset.relative_path, staged.staged_files)

        # 2. Scene with ONLY visibleActors=[] stages ZERO character files
        with tempfile.TemporaryDirectory() as tmp:
            empty_work = Path(tmp) / "empty-cast"
            empty_work.mkdir(parents=True, exist_ok=True)
            staged_empty = resolver.stage_for_render(
                channel_slug="distriklol",
                storyboard=(scenes[3],),
                work_dir=empty_work,
                include_channel_elements=False,
            )
            self.assertEqual(staged_empty.staged_files, {})
            self.assertFalse((empty_work / "assets").exists())

        # 3. Unknown actor in visibleActors -> explicit PermanentJobError (zero silent fallback to Kiko)
        bad_actor_scene = StoryboardScene(
            index=0,
            time_range="00:00-00:02",
            duration_sec=2.0,
            location="Pos Satpam",
            character="Kiko",
            expression_or_pose="datar",
            camera="Medium Shot",
            highlight_text="BAD",
            visible_actors=("kiko", "unknown_npc"),
        )
        with tempfile.TemporaryDirectory() as tmp:
            fail_work = Path(tmp) / "fail-unknown"
            fail_work.mkdir(parents=True, exist_ok=True)
            with self.assertRaises(PermanentJobError) as ctx:
                resolver.stage_for_render(
                    channel_slug="distriklol",
                    storyboard=(bad_actor_scene,),
                    work_dir=fail_work,
                )
            self.assertIn("unknown_npc", str(ctx.exception))
            self.assertFalse((fail_work / "assets").exists())

        # 4. Missing asset file for one actor in multi-char cast -> explicit failure, zero partial staging
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            mini_assets = root / "mini_assets"
            (mini_assets / "distriklol").mkdir(parents=True, exist_ok=True)
            kiko_svg = mini_assets / "distriklol" / "kiko.svg"
            bara_svg = mini_assets / "distriklol" / "bara.svg"
            kiko_svg.write_bytes(b"<svg>kiko</svg>")
            bara_svg.write_bytes(b"<svg>bara</svg>")
            (mini_assets / "manifest.json").write_text(
                json.dumps(
                    {
                        "schemaVersion": 1,
                        "channels": {
                            "distriklol": {
                                "defaultCharacter": "kiko",
                                "characters": {
                                    "kiko": {
                                        "name": "Kiko",
                                        "defaultVariant": "datar",
                                        "variantKind": "expression",
                                        "variants": {
                                            "datar": {
                                                "path": "distriklol/kiko.svg",
                                                "format": "svg",
                                                "width": 512,
                                                "height": 768,
                                            }
                                        },
                                    },
                                    "bara": {
                                        "name": "Bara",
                                        "defaultVariant": "datar",
                                        "variantKind": "expression",
                                        "variants": {
                                            "datar": {
                                                "path": "distriklol/bara.svg",
                                                "format": "svg",
                                                "width": 512,
                                                "height": 768,
                                            }
                                        },
                                    },
                                },
                                "elements": {},
                            }
                        },
                    }
                ),
                encoding="utf-8",
            )
            mini_resolver = AssetResolver.from_assets_dir(mini_assets)
            # Remove bara.svg after manifest load to simulate missing asset at resolution/staging time
            bara_svg.unlink()
            missing_work = root / "missing-work"
            missing_work.mkdir(parents=True, exist_ok=True)
            two_char_scene = StoryboardScene(
                index=0,
                time_range="00:00-00:02",
                duration_sec=2.0,
                location="Trotoar",
                character="Kiko",
                expression_or_pose="datar",
                camera="Medium Shot",
                highlight_text="MISS",
                visible_actors=("kiko", "bara"),
            )
            with self.assertRaises(PermanentJobError) as ctx:
                mini_resolver.stage_for_render(
                    channel_slug="distriklol",
                    storyboard=(two_char_scene,),
                    work_dir=missing_work,
                )
            self.assertIn("bara", str(ctx.exception))
            self.assertFalse((missing_work / "assets").exists())

        # 5. LunaVault isolation: completely unaffected even if visible_actors were present on dataclass
        lv_scene = StoryboardScene(
            index=0,
            time_range="00:00-00:03",
            duration_sec=3.0,
            location="Arsip",
            character="Sang Arsiparis",
            expression_or_pose="pointing",
            camera="Close-Up",
            highlight_text="BERKAS",
            visible_actors=("kiko", "bara"),
        )
        lv_res = resolver.resolve_scene("lunavault", lv_scene)
        self.assertIsNone(lv_res.visible_actor_assets)
        self.assertEqual(lv_res.character_id, "sang_arsiparis")

    def test_10_all_empty_cast_staging_without_channel_assets_and_mixed_regression(self) -> None:
        """Increment 3.6M-E-B.1: All-scenes empty-cast episode stages & serializes cleanly."""
        from worker.src.ekko.contracts import (
            DEFAULT_STORAGE_BUCKET,
            build_render_props,
            normalize_scene_timeline,
            validate_episode_render_input,
            validate_timestamps_document,
        )

        resolver = AssetResolver.from_assets_dir(REAL_ASSETS_DIR)
        ep_id = "22222222-2222-4222-8222-222222222222"
        ch_id = "11111111-1111-4111-8111-111111111111"

        empty_storyboard_raw = [
            {
                "timeRange": "00:00-00:02",
                "durationSec": 2.0,
                "location": "Pos Satpam",
                "character": "Kiko",
                "expressionOrPose": "datar",
                "camera": "Medium Shot",
                "highlightText": "EMPTY 1",
                "visibleActors": [],
            },
            {
                "timeRange": "00:02-00:04",
                "durationSec": 2.0,
                "location": "Pos Satpam",
                "character": "Pak Kumis",
                "expressionOrPose": "marah",
                "camera": "Wide Shot",
                "highlightText": "EMPTY 2",
                "visibleActors": [],
            },
            {
                "timeRange": "00:04-00:06",
                "durationSec": 2.0,
                "location": "Pos Satpam",
                "character": "Bara",
                "expressionOrPose": "kaget",
                "camera": "Wide Shot",
                "highlightText": "EMPTY 3",
                "visibleActors": [],
            },
        ]
        ep_input = validate_episode_render_input(
            episode_id=ep_id,
            channel_id=ch_id,
            channel_slug="distriklol",
            episode_number=9200,
            status="rendering",
            audio_url=f"storage://{DEFAULT_STORAGE_BUCKET}/distriklol/{ep_id}/audio/final_audio.mp3",
            storyboard_json=empty_storyboard_raw,
            style_type="hybrid_25d",
        )
        timeline = normalize_scene_timeline(ep_input.storyboard, 6.0)
        ts_doc = validate_timestamps_document(
            {
                "version": 1,
                "episodeId": ep_id,
                "channelSlug": "distriklol",
                "voiceId": "id-ID-ArdiNeural",
                "durationSec": 6.0,
                "voiceoverDurationSec": 6.0,
                "wordCount": 1,
                "words": [
                    {
                        "word": "Halo",
                        "offsetTicks": 0,
                        "durationTicks": 5_000_000,
                        "startSec": 0.0,
                        "endSec": 0.5,
                        "durationSec": 0.5,
                    }
                ],
            },
            expected_episode_id=ep_id,
            expected_channel_slug="distriklol",
        )

        # 1. All-scenes empty-cast WITHOUT channel elements -> 0 files staged, 0 fake dirs, 0 fallback
        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp) / "all-empty-no-elements"
            work_dir.mkdir(parents=True, exist_ok=True)
            staged = resolver.stage_for_render(
                channel_slug="distriklol",
                storyboard=ep_input.storyboard,
                work_dir=work_dir,
                include_channel_elements=False,
            )
            self.assertFalse(staged.staging_root.exists())
            self.assertEqual(staged.staged_files, {})
            for res in staged.scene_resolutions:
                self.assertEqual(res.visible_actor_assets, ())
                self.assertIsNone(res.character_id)
                self.assertIsNone(res.character_asset)

            props = build_render_props(
                episode_input=ep_input,
                normalized_timeline=timeline,
                final_audio_local_path=work_dir / "final_audio.mp3",
                timestamps_local_path=work_dir / "timestamps.json",
                audio_duration_sec=6.0,
                timestamps=ts_doc,
                staged_assets=staged,
            )
            self.assertEqual(props["schemaVersion"], 1)
            for tl_scene in props["timeline"]:
                self.assertEqual(tl_scene["visibleActors"], [])
                self.assertEqual(tl_scene["assets"]["visibleActorAssets"], [])
                self.assertIsNone(tl_scene["assets"]["characterId"])
                self.assertNotIn("character", tl_scene["assets"])

        # 2. Mixed empty-cast + character scene -> only requested character staged
        mixed_raw = [dict(s) for s in empty_storyboard_raw]
        mixed_raw[1]["visibleActors"] = ["bara"]
        ep_mixed = validate_episode_render_input(
            episode_id=ep_id,
            channel_id=ch_id,
            channel_slug="distriklol",
            episode_number=9201,
            status="rendering",
            audio_url=f"storage://{DEFAULT_STORAGE_BUCKET}/distriklol/{ep_id}/audio/final_audio.mp3",
            storyboard_json=mixed_raw,
            style_type="hybrid_25d",
        )
        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp) / "mixed-empty-and-bara"
            work_dir.mkdir(parents=True, exist_ok=True)
            staged_mixed = resolver.stage_for_render(
                channel_slug="distriklol",
                storyboard=ep_mixed.storyboard,
                work_dir=work_dir,
                include_channel_elements=False,
            )
            self.assertTrue(staged_mixed.staging_root.is_dir())
            self.assertEqual(len(staged_mixed.staged_files), 1)
            self.assertTrue(all("bara" in k for k in staged_mixed.staged_files.keys()))
            self.assertEqual(staged_mixed.scene_resolutions[0].visible_actor_assets, ())
            self.assertEqual(len(staged_mixed.scene_resolutions[1].visible_actor_assets or ()), 1)
            self.assertEqual(staged_mixed.scene_resolutions[2].visible_actor_assets, ())


if __name__ == "__main__":
    unittest.main()
