"""Offline unit tests + opt-in live local render verification for Milestone 2.3.3 Step 4.

Separation of concerns:
- `EkkoAssetSmokeOfflineTests`: 100% offline (zero Chromium, zero FFmpeg, zero network).
  Always runs under `worker\\.venv\\Scripts\\python -m unittest discover -s worker/tests -v`.
- `EkkoAssetSmokeLiveRenderTests`: Opt-in live local Chromium + FFmpeg render verification
  for Distriklol and LunaVault using `AssetSmokeComposition`.
  Enable via `CURIOHOUSE_RUN_LIVE_RENDER=1`.
  Optionally set `CURIOHOUSE_SMOKE_PREVIEW_DIR=<dir>` to save extracted PNG preview frames.
"""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from typing import Any

from worker.src.ekko import (
    AssetResolver,
    DEFAULT_STORAGE_BUCKET,
    HydratedMarikaArtifacts,
    build_render_props,
    normalize_scene_timeline,
    prepare_render_workspace,
    probe_video,
    render_remotion_video,
    validate_episode_render_input,
    validate_timestamps_document,
)
from worker.src.ekko.contracts import _validate_safe_relative_posix_path
from worker.src.errors import PermanentJobError
from worker.src.marika.ffmpeg_audio import AudioProbeMetadata, probe_audio

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
REAL_ASSETS_DIR = REPO_ROOT / "assets"
REAL_VIDEO_DIR = REPO_ROOT / "video"
ASSET_SMOKE_COMPOSITION_ID = "AssetSmokeComposition"

EPISODE_ID = "44444444-4444-4444-8444-444444444444"
CHANNEL_ID = "11111111-1111-4111-8111-111111111111"


def _distriklol_smoke_scenes() -> list[dict[str, Any]]:
    return [
        {
            "timeRange": "00:00-00:01.5",
            "durationSec": 1.5,
            "location": "Halaman depan rumah Kiko",
            "character": "Kiko",
            "expressionOrPose": "kaget melotot",
            "camera": "medium close-up",
            "highlightText": "LOH KOK BISA?!",
        },
        {
            "timeRange": "00:01.5-00:03.0",
            "durationSec": 1.5,
            "location": "Trotoar Distrik",
            "character": "Bara",
            "expressionOrPose": "sarkas",
            "camera": "close-up",
            "highlightText": "YA BEGITULAH.",
        },
        {
            "timeRange": "00:03.0-00:04.5",
            "durationSec": 1.5,
            "location": "Pos Penjagaan Distrik",
            "character": "Pak Kumis (Satpam)",
            "expressionOrPose": "jaga pos",
            "camera": "wide shot",
            "highlightText": "BAYAR PARKIR DULU!",
        },
    ]


def _lunavault_smoke_scenes() -> list[dict[str, Any]]:
    return [
        {
            "timeRange": "00:00-00:02.0",
            "durationSec": 2.0,
            "location": "Ruang Arsip Gelap",
            "character": "Sang Arsiparis",
            "expressionOrPose": "menunjuk papan bukti",
            "camera": "slow push-in",
            "highlightText": "BERKAS #042 DIBUKA...",
        },
        {
            "timeRange": "00:02.0-00:04.0",
            "durationSec": 2.0,
            "location": "Meja Investigasi",
            "character": "Sang Arsiparis",
            "expressionOrPose": "telunjuk di bibir",
            "camera": "close-up",
            "highlightText": "KEBETULAN ATAU DISEMBUNYIKAN?",
        },
    ]


def _make_episode_input(channel_slug: str, scenes: list[dict[str, Any]]):
    audio_uri = (
        f"storage://{DEFAULT_STORAGE_BUCKET}/{channel_slug}/{EPISODE_ID}/audio/final_audio.mp3"
    )
    return validate_episode_render_input(
        episode_id=EPISODE_ID,
        channel_id=CHANNEL_ID,
        channel_slug=channel_slug,
        episode_number=42 if channel_slug == "lunavault" else 7,
        status="rendering",
        audio_url=audio_uri,
        storyboard_json={"scenes": scenes},
        style_type="hybrid_25d" if channel_slug == "distriklol" else "documentary_collage",
    )


def _make_offline_hydrated(
    work_dir: Path,
    *,
    channel_slug: str,
    duration_sec: float,
) -> HydratedMarikaArtifacts:
    audio_path = work_dir / "final_audio.mp3"
    audio_path.write_bytes(b"ID3-OFFLINE-SMOKE-AUDIO-BYTES")
    ts_raw = {
        "version": 1,
        "episodeId": EPISODE_ID,
        "channelSlug": channel_slug,
        "voiceId": "id-ID-ArdiNeural" if channel_slug == "distriklol" else "id-ID-GadisNeural",
        "durationSec": duration_sec,
        "voiceoverDurationSec": duration_sec,
        "wordCount": 2,
        "words": [
            {
                "word": "Halo" if channel_slug == "distriklol" else "Berkas",
                "offsetTicks": 0,
                "durationTicks": 4_000_000,
                "startSec": 0.0,
                "endSec": 0.4,
                "durationSec": 0.4,
            },
            {
                "word": "Distrik" if channel_slug == "distriklol" else "Rahasia",
                "offsetTicks": 5_000_000,
                "durationTicks": 5_000_000,
                "startSec": 0.5,
                "endSec": 1.0,
                "durationSec": 0.5,
            },
        ],
    }
    ts_path = work_dir / "timestamps.json"
    ts_path.write_text(json.dumps(ts_raw), encoding="utf-8")
    ts_doc = validate_timestamps_document(
        ts_raw,
        expected_episode_id=EPISODE_ID,
        expected_channel_slug=channel_slug,
    )
    meta = AudioProbeMetadata(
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
        audio_metadata=meta,
        timestamps=ts_doc,
        final_audio_key=f"{channel_slug}/{EPISODE_ID}/audio/final_audio.mp3",
        timestamps_key=f"{channel_slug}/{EPISODE_ID}/audio/timestamps.json",
    )


class _FakeCompletedProcess:
    def __init__(self, output_path: Path) -> None:
        self.pid = 99999
        self._output_path = output_path
        self._output_path.parent.mkdir(parents=True, exist_ok=True)
        self._output_path.write_bytes(b"\x00\x00\x00\x18ftypmp42FAKE-MP4-BYTES")

    def poll(self) -> int:
        return 0

    def wait(self, timeout: float | None = None) -> int:
        return 0


def _fake_ffprobe_valid_video(
    duration_sec: float,
):
    def _runner(cmd: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        assert kwargs.get("shell") is False
        payload = json.dumps(
            {
                "streams": [
                    {
                        "codec_type": "video",
                        "codec_name": "h264",
                        "width": 1080,
                        "height": 1920,
                        "pix_fmt": "yuv420p",
                        "avg_frame_rate": "30/1",
                        "r_frame_rate": "30/1",
                    },
                    {"codec_type": "audio", "codec_name": "aac"},
                ],
                "format": {
                    "duration": f"{duration_sec:.3f}",
                    "size": "524288",
                    "bit_rate": "2100000",
                },
            }
        )
        return subprocess.CompletedProcess(cmd, 0, payload, "")

    return _runner


class EkkoAssetSmokeOfflineTests(unittest.TestCase):
    """100% offline unit tests (no Chromium, no FFmpeg)."""

    def test_01_valid_and_invalid_asset_paths(self) -> None:
        valid_paths = (
            "assets/distriklol/characters/kiko/kaget_melotot.svg",
            "assets/distriklol/accessories/satpam.svg",
            "assets/lunavault/characters/sang_arsiparis/menunjuk_papan_bukti.png",
            "assets/lunavault/stamps/rahasia.svg",
        )
        for vp in valid_paths:
            self.assertEqual(_validate_safe_relative_posix_path(vp, "publicPath"), vp)

        invalid_paths = (
            "",
            "/etc/passwd.svg",
            "C:/Windows/win.ini",
            "../secret.svg",
            "assets/%2e%2e/secret.svg",
            "assets\\distriklol\\kiko.svg",
            "https://evil.example/kiko.svg",
            "file:///C:/kiko.svg",
            "assets/kiko.svg?foo=1",
            "assets/kiko.svg#bar",
            "assets/kiko\x00.svg",
        )
        for bad in invalid_paths:
            with self.assertRaises(PermanentJobError, msg=f"Should reject: {bad!r}"):
                _validate_safe_relative_posix_path(bad, "publicPath")

    def test_02_props_without_assets_and_scenes_with_and_without_accessory(self) -> None:
        ep_input = _make_episode_input("distriklol", _distriklol_smoke_scenes())
        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp) / "work"
            work_dir.mkdir(parents=True, exist_ok=True)
            hydrated = _make_offline_hydrated(
                work_dir, channel_slug="distriklol", duration_sec=4.5
            )
            timeline = normalize_scene_timeline(ep_input.storyboard, 4.5)

            # Props without assets (backward compatibility)
            legacy_props = build_render_props(
                episode_input=ep_input,
                normalized_timeline=timeline,
                final_audio_local_path=hydrated.final_audio_path,
                timestamps_local_path=hydrated.timestamps_path,
                audio_duration_sec=4.5,
                timestamps=hydrated.timestamps,
                staged_assets=None,
            )
            self.assertEqual(legacy_props["schemaVersion"], 1)
            self.assertNotIn("assets", legacy_props)
            for item in legacy_props["timeline"]:
                self.assertNotIn("assets", item)

            # Props with assets: Scene 0 & 1 without accessory, Scene 2 with accessory
            prepared = prepare_render_workspace(
                episode_input=ep_input,
                hydrated_artifacts=hydrated,
                work_dir=work_dir,
                assets_dir=REAL_ASSETS_DIR,
            )
            tl = prepared.render_props["timeline"]
            self.assertIsNone(tl[0]["assets"]["accessoryId"])
            self.assertIsNone(tl[0]["assets"]["accessoryAsset"])
            self.assertIsNone(tl[1]["assets"]["accessoryId"])
            self.assertIsNone(tl[1]["assets"]["accessoryAsset"])
            self.assertEqual(tl[2]["assets"]["accessoryId"], "satpam")
            self.assertEqual(
                tl[2]["assets"]["accessoryAsset"]["publicPath"],
                "assets/distriklol/accessories/satpam.svg",
            )

    def test_03_missing_character_asset_and_missing_channel_element_rejected(self) -> None:
        resolver = AssetResolver.from_assets_dir(REAL_ASSETS_DIR)

        # Missing character asset -> PermanentJobError
        ep_dl = _make_episode_input("distriklol", _distriklol_smoke_scenes())
        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp) / "dl"
            work_dir.mkdir(parents=True, exist_ok=True)
            hydrated = _make_offline_hydrated(work_dir, channel_slug="distriklol", duration_sec=4.5)
            timeline = normalize_scene_timeline(ep_dl.storyboard, 4.5)
            staged = resolver.stage_for_render(
                channel_slug="distriklol",
                storyboard=ep_dl.storyboard,
                work_dir=work_dir,
            )
            char_rel = staged.scene_resolutions[0].character_asset.relative_path
            staged.staged_files[char_rel].unlink()
            with self.assertRaises(PermanentJobError):
                build_render_props(
                    episode_input=ep_dl,
                    normalized_timeline=timeline,
                    final_audio_local_path=hydrated.final_audio_path,
                    timestamps_local_path=hydrated.timestamps_path,
                    audio_duration_sec=4.5,
                    timestamps=hydrated.timestamps,
                    staged_assets=staged,
                )

        # Missing channel element -> PermanentJobError
        ep_lv = _make_episode_input("lunavault", _lunavault_smoke_scenes())
        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp) / "lv"
            work_dir.mkdir(parents=True, exist_ok=True)
            hydrated = _make_offline_hydrated(work_dir, channel_slug="lunavault", duration_sec=4.0)
            timeline = normalize_scene_timeline(ep_lv.storyboard, 4.0)
            staged = resolver.stage_for_render(
                channel_slug="lunavault",
                storyboard=ep_lv.storyboard,
                work_dir=work_dir,
            )
            el_rel = staged.element_assets[0].relative_path
            staged.staged_files[el_rel].unlink()
            with self.assertRaises(PermanentJobError):
                build_render_props(
                    episode_input=ep_lv,
                    normalized_timeline=timeline,
                    final_audio_local_path=hydrated.final_audio_path,
                    timestamps_local_path=hydrated.timestamps_path,
                    audio_duration_sec=4.0,
                    timestamps=hydrated.timestamps,
                    staged_assets=staged,
                )

    def test_04_offline_mock_render_distriklol_and_lunavault_asset_smoke(self) -> None:
        scenarios = [
            ("distriklol", _distriklol_smoke_scenes(), 4.5),
            ("lunavault", _lunavault_smoke_scenes(), 4.0),
        ]
        for channel_slug, scenes, duration_sec in scenarios:
            ep_input = _make_episode_input(channel_slug, scenes)
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                video_dir = root / "video"
                cli_path = video_dir / "node_modules" / "@remotion" / "cli" / "remotion-cli.js"
                cli_path.parent.mkdir(parents=True, exist_ok=True)
                cli_path.write_text("// fake cli\n", encoding="utf-8")
                entry_path = video_dir / "src" / "index.ts"
                entry_path.parent.mkdir(parents=True, exist_ok=True)
                entry_path.write_text("// fake entry\n", encoding="utf-8")
                fake_node = root / "node.exe"
                fake_node.write_bytes(b"FAKE-NODE")

                work_dir = root / "work"
                work_dir.mkdir(parents=True, exist_ok=True)
                hydrated = _make_offline_hydrated(
                    work_dir, channel_slug=channel_slug, duration_sec=duration_sec
                )
                prepared = prepare_render_workspace(
                    episode_input=ep_input,
                    hydrated_artifacts=hydrated,
                    work_dir=work_dir,
                    assets_dir=REAL_ASSETS_DIR,
                )
                out_mp4 = work_dir / "smoke_out.mp4"
                captured_cmd: list[str] = []

                def _fake_popen(cmd: list[str], **kwargs: Any):
                    assert kwargs.get("shell") is False
                    captured_cmd.extend(cmd)
                    return _FakeCompletedProcess(out_mp4)

                res = render_remotion_video(
                    video_dir=video_dir,
                    work_dir=work_dir,
                    render_props_path=prepared.render_props_path,
                    output_video_path=out_mp4,
                    composition_id=ASSET_SMOKE_COMPOSITION_ID,
                    node_bin=str(fake_node),
                    popen_factory=_fake_popen,
                    ffprobe_runner=_fake_ffprobe_valid_video(duration_sec),
                )
                self.assertEqual(res.composition_id, ASSET_SMOKE_COMPOSITION_ID)
                self.assertEqual(res.exit_code, 0)
                self.assertIn(ASSET_SMOKE_COMPOSITION_ID, captured_cmd)
                self.assertIn(f"--public-dir={work_dir.resolve()}", captured_cmd)
                self.assertIn("--pixel-format=yuv420p", captured_cmd)
                self.assertIn("--color-space=bt709", captured_cmd)


def _generate_valid_local_mp3(dest: Path, duration_sec: float) -> Path:
    cmd = [
        "ffmpeg",
        "-y",
        "-f",
        "lavfi",
        "-i",
        f"sine=frequency=440:duration={duration_sec:.2f}",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "128k",
        str(dest),
    ]
    res = subprocess.run(
        cmd,
        shell=False,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        text=True,
        check=False,
        timeout=30,
    )
    if res.returncode != 0 or not dest.is_file() or dest.stat().st_size <= 0:
        raise RuntimeError(f"Failed to generate local MP3 fixture: {res.stderr}")
    return dest


def _extract_preview_frame(video_path: Path, timestamp_sec: float, out_png: Path) -> None:
    out_png.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-ss",
            f"{timestamp_sec:.2f}",
            "-i",
            str(video_path),
            "-frames:v",
            "1",
            str(out_png),
        ],
        shell=False,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=True,
        timeout=30,
    )


def _ffprobe_color_and_stream_details(video_path: Path) -> dict[str, Any]:
    proc = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_streams",
            "-show_format",
            "-of",
            "json",
            str(video_path),
        ],
        shell=False,
        capture_output=True,
        text=True,
        check=True,
        timeout=30,
    )
    return json.loads(proc.stdout)


@unittest.skipUnless(
    os.environ.get("CURIOHOUSE_RUN_LIVE_RENDER") == "1",
    "Opt-in live Remotion Chromium + FFmpeg render test (set CURIOHOUSE_RUN_LIVE_RENDER=1).",
)
class EkkoAssetSmokeLiveRenderTests(unittest.TestCase):
    """Live local Remotion + Chromium + FFprobe verification for Distriklol & LunaVault."""

    def _run_live_scenario(
        self,
        *,
        channel_slug: str,
        scenes: list[dict[str, Any]],
        duration_sec: float,
        preview_timestamps: list[tuple[str, float]],
    ) -> None:
        ep_input = _make_episode_input(channel_slug, scenes)
        preview_dir_raw = os.environ.get("CURIOHOUSE_SMOKE_PREVIEW_DIR", "").strip()
        preview_dir = Path(preview_dir_raw) if preview_dir_raw else None

        with tempfile.TemporaryDirectory(prefix=f"curiohouse-live-{channel_slug}-") as tmp:
            work_dir = Path(tmp)
            audio_path = _generate_valid_local_mp3(work_dir / "final_audio.mp3", duration_sec)
            audio_meta = probe_audio(audio_path)

            ts_raw = {
                "version": 1,
                "episodeId": EPISODE_ID,
                "channelSlug": channel_slug,
                "voiceId": "id-ID-ArdiNeural" if channel_slug == "distriklol" else "id-ID-GadisNeural",
                "durationSec": audio_meta.duration_sec,
                "voiceoverDurationSec": audio_meta.duration_sec,
                "wordCount": 2,
                "words": [
                    {
                        "word": "DISTRIKLOL" if channel_slug == "distriklol" else "LUNAVAULT",
                        "offsetTicks": 0,
                        "durationTicks": 10_000_000,
                        "startSec": 0.0,
                        "endSec": 1.0,
                        "durationSec": 1.0,
                    },
                    {
                        "word": "SMOKE" if channel_slug == "distriklol" else "RAHASIA",
                        "offsetTicks": 15_000_000,
                        "durationTicks": 10_000_000,
                        "startSec": 1.5,
                        "endSec": 2.5,
                        "durationSec": 1.0,
                    },
                ],
            }
            ts_path = work_dir / "timestamps.json"
            ts_path.write_text(json.dumps(ts_raw), encoding="utf-8")
            ts_doc = validate_timestamps_document(
                ts_raw,
                expected_episode_id=EPISODE_ID,
                expected_channel_slug=channel_slug,
            )
            hydrated = HydratedMarikaArtifacts(
                final_audio_path=audio_path,
                timestamps_path=ts_path,
                voiceover_path=None,
                audio_metadata=audio_meta,
                timestamps=ts_doc,
                final_audio_key=f"{channel_slug}/{EPISODE_ID}/audio/final_audio.mp3",
                timestamps_key=f"{channel_slug}/{EPISODE_ID}/audio/timestamps.json",
            )

            prepared = prepare_render_workspace(
                episode_input=ep_input,
                hydrated_artifacts=hydrated,
                work_dir=work_dir,
                assets_dir=REAL_ASSETS_DIR,
            )
            # Confirm every referenced staged asset exists on disk before render
            for rel_path, staged_path in prepared.staged_assets.staged_files.items():
                self.assertTrue(staged_path.is_file(), f"Missing staged asset: {rel_path}")
                self.assertGreater(staged_path.stat().st_size, 0)

            output_mp4 = work_dir / f"{channel_slug}_asset_smoke.mp4"
            result = render_remotion_video(
                video_dir=REAL_VIDEO_DIR,
                work_dir=work_dir,
                render_props_path=prepared.render_props_path,
                output_video_path=output_mp4,
                composition_id=ASSET_SMOKE_COMPOSITION_ID,
                concurrency=2,
                timeout_sec=180.0,
                validate_with_ffprobe=True,
                strict_resolution=True,
                require_audio=True,
            )

            self.assertEqual(result.exit_code, 0)
            self.assertTrue(result.output_path.is_file())
            self.assertGreater(result.size_bytes, 0)
            self.assertIsNotNone(result.video_metadata)

            # Re-probe independently and verify strict BT.709 + yuv420p + 1080x1920 + 30fps + AAC
            vmeta = probe_video(result.output_path, strict_resolution=True, require_audio=True)
            self.assertEqual(vmeta.video_codec, "h264")
            self.assertEqual(vmeta.pixel_format, "yuv420p")
            self.assertEqual(vmeta.width, 1080)
            self.assertEqual(vmeta.height, 1920)
            self.assertAlmostEqual(vmeta.frame_rate, 30.0, delta=0.5)
            self.assertTrue(vmeta.has_audio_stream)
            self.assertEqual(vmeta.audio_codec, "aac")
            self.assertAlmostEqual(vmeta.duration_sec, audio_meta.duration_sec, delta=0.5)

            raw_probe = _ffprobe_color_and_stream_details(result.output_path)
            video_stream = next(
                s for s in raw_probe["streams"] if s.get("codec_type") == "video"
            )
            self.assertEqual(video_stream.get("pix_fmt"), "yuv420p")
            self.assertEqual(video_stream.get("color_space"), "bt709")

            if preview_dir is not None:
                for label, ts_sec in preview_timestamps:
                    _extract_preview_frame(
                        result.output_path,
                        ts_sec,
                        preview_dir / f"{channel_slug}_{label}.png",
                    )

            print(
                f"LIVE_SMOKE_OK channel={channel_slug} size={result.size_bytes}B "
                f"elapsed={result.elapsed_sec}s codec={vmeta.video_codec} "
                f"pix_fmt={vmeta.pixel_format} color_space={video_stream.get('color_space')} "
                f"res={vmeta.width}x{vmeta.height} fps={vmeta.frame_rate} "
                f"audio={vmeta.audio_codec} duration={vmeta.duration_sec:.3f}s"
            )

    def test_live_01_distriklol_asset_smoke_render(self) -> None:
        self._run_live_scenario(
            channel_slug="distriklol",
            scenes=_distriklol_smoke_scenes(),
            duration_sec=4.5,
            preview_timestamps=[
                ("scene1_kiko", 0.6),
                ("scene2_bara", 2.1),
                ("scene3_pak_kumis_satpam", 3.6),
            ],
        )

    def test_live_02_lunavault_asset_smoke_render(self) -> None:
        self._run_live_scenario(
            channel_slug="lunavault",
            scenes=_lunavault_smoke_scenes(),
            duration_sec=4.0,
            preview_timestamps=[
                ("scene1_arsiparis_bukti", 0.8),
                ("scene2_arsiparis_bibir", 2.8),
            ],
        )


if __name__ == "__main__":
    unittest.main()
