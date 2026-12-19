"""Offline unit tests for Submilestone 2.3.1 — Ekko Data Contracts, Hydration & Video Probe.

100% offline: uses mock Supabase DB/Storage client and mock FFprobe subprocess runner.
Zero live network calls, zero remote DB/Storage mutations.

Run from repository root:
    worker\\.venv\\Scripts\\python -m unittest discover -s worker/tests -v
"""

from __future__ import annotations

import copy
import json
import math
import subprocess
import tempfile
import unittest
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from worker.src.ekko.contracts import (
    DEFAULT_STORAGE_BUCKET,
    DEFAULT_VIDEO_FPS,
    DEFAULT_VIDEO_HEIGHT,
    DEFAULT_VIDEO_WIDTH,
    NormalizedSceneTimelineItem,
    SpeakerTimelineSegment,
    StoryboardScene,
    _sanitize_camera_plan,
    build_render_props,
    normalize_distriklol_actor_id,
    normalize_scene_timeline,
    parse_canonical_storage_uri,
    serialize_render_props,
    validate_episode_render_input,
    validate_speaker_timeline,
    validate_storyboard,
    validate_timestamps_document,
    write_render_props_json,
)
from worker.src.ekko.storage_repo import (
    download_private_media_file,
    fetch_episode_render_input,
    hydrate_marika_artifacts,
)
from worker.src.ekko.video_probe import probe_video
from worker.src.errors import JobTimeoutError, PermanentJobError, RetryableJobError

EPISODE_ID = "22222222-2222-4222-8222-222222222222"
OTHER_EPISODE_ID = "33333333-3333-4333-8333-333333333333"
CHANNEL_ID = "11111111-1111-4111-8111-111111111111"


def _sample_storyboard() -> list[dict[str, Any]]:
    return [
        {
            "timeRange": "00:00-00:03",
            "durationSec": 3.0,
            "location": "Halaman depan rumah Kiko",
            "character": "Kiko",
            "expressionOrPose": "kaget melotot",
            "camera": "medium close-up",
            "highlightText": "DI DISTRIK INI...",
        },
        {
            "timeRange": "00:03-00:06",
            "durationSec": 3.0,
            "location": "Warung Pak Kumis",
            "character": "Pak Kumis",
            "expressionOrPose": "senyum pede",
            "camera": "wide shot",
            "highlightText": "ES TEH GRATIS?!",
        },
        {
            "timeRange": "00:06-00:10",
            "durationSec": 4.0,
            "location": "Trotoar Distrik",
            "character": "Bara",
            "expressionOrPose": "datar",
            "camera": "close-up",
            "highlightText": "YA TETEP BAYAR GELASNYA.",
        },
    ]


def _sample_timestamps_doc(
    episode_id: str = EPISODE_ID,
    channel_slug: str = "distriklol",
) -> dict[str, Any]:
    return {
        "version": 1,
        "episodeId": episode_id,
        "channelSlug": channel_slug,
        "voiceId": "id-ID-ArdiNeural",
        "durationSec": 10.0,
        "voiceoverDurationSec": 10.0,
        "wordCount": 3,
        "words": [
            {
                "word": "Di",
                "offsetTicks": 0,
                "durationTicks": 2_000_000,
                "startSec": 0.0,
                "endSec": 0.2,
                "durationSec": 0.2,
            },
            {
                "word": "distrik",
                "offsetTicks": 2_500_000,
                "durationTicks": 4_000_000,
                "startSec": 0.25,
                "endSec": 0.65,
                "durationSec": 0.4,
            },
            {
                "word": "ini",
                "offsetTicks": 7_000_000,
                "durationTicks": 3_000_000,
                "startSec": 0.7,
                "endSec": 1.0,
                "durationSec": 0.3,
            },
        ],
    }


def _fake_audio_ffprobe_runner(duration: float = 10.0):
    def runner(cmd: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        assert kwargs.get("shell") is False
        stdout = json.dumps(
            {
                "streams": [
                    {
                        "codec_type": "audio",
                        "codec_name": "mp3",
                        "sample_rate": "44100",
                        "channels": 2,
                    }
                ],
                "format": {
                    "duration": str(duration),
                    "size": "109758",
                    "bit_rate": "192000",
                },
            }
        )
        return subprocess.CompletedProcess(cmd, 0, stdout, "")

    return runner


def _fake_video_ffprobe_stdout(
    *,
    duration: str = "10.0",
    width: int = 1080,
    height: int = 1920,
    video_codec: str = "h264",
    pix_fmt: str = "yuv420p",
    avg_frame_rate: str = "30/1",
    include_video: bool = True,
    include_audio: bool = True,
    audio_codec: str = "aac",
    size: str = "4200000",
) -> str:
    streams: list[dict[str, Any]] = []
    if include_video:
        streams.append(
            {
                "codec_type": "video",
                "codec_name": video_codec,
                "width": width,
                "height": height,
                "pix_fmt": pix_fmt,
                "avg_frame_rate": avg_frame_rate,
                "r_frame_rate": avg_frame_rate,
            }
        )
    if include_audio:
        streams.append(
            {
                "codec_type": "audio",
                "codec_name": audio_codec,
            }
        )
    return json.dumps(
        {
            "streams": streams,
            "format": {
                "duration": duration,
                "size": size,
                "bit_rate": "3360000",
            },
        }
    )


@dataclass
class _TableResponse:
    data: Any = None
    error: dict[str, str] | None = None


class _FakeTableQuery:
    def __init__(self, rows: list[dict[str, Any]]):
        self._rows = rows
        self._filters: list[tuple[str, Any]] = []

    def select(self, *_args: Any) -> "_FakeTableQuery":
        return self

    def eq(self, col: str, val: Any) -> "_FakeTableQuery":
        self._filters.append((col, val))
        return self

    def execute(self) -> _TableResponse:
        matched = [
            dict(r)
            for r in self._rows
            if all(r.get(col) == val for col, val in self._filters)
        ]
        return _TableResponse(data=matched, error=None)


class _FakePrivateBucket:
    def __init__(self, objects: dict[str, bytes], fail_keys: set[str], calls: list[str]):
        self._objects = objects
        self._fail_keys = fail_keys
        self._calls = calls

    def download(self, key: str) -> bytes:
        self._calls.append(f"download:{key}")
        if key in self._fail_keys or "*" in self._fail_keys:
            raise ConnectionError("Simulated Storage download failure")
        if key not in self._objects:
            raise FileNotFoundError(f"Object not found: {key}")
        return self._objects[key]

    def get_public_url(self, *_args: Any, **_kwargs: Any) -> str:
        raise AssertionError("Public Storage URL must NEVER be requested!")

    def create_signed_url(self, *_args: Any, **_kwargs: Any) -> str:
        raise AssertionError("Signed URL not expected for server-side private download!")


class _FakeStorage:
    def __init__(self, objects: dict[str, bytes] | None = None) -> None:
        self.objects: dict[str, bytes] = dict(objects or {})
        self.fail_keys: set[str] = set()
        self.calls: list[str] = []

    def from_(self, bucket: str) -> _FakePrivateBucket:
        assert bucket == DEFAULT_STORAGE_BUCKET
        return _FakePrivateBucket(self.objects, self.fail_keys, self.calls)


class _FakeSupabaseClient:
    def __init__(
        self,
        episodes: list[dict[str, Any]],
        channels: list[dict[str, Any]],
        storage_objects: dict[str, bytes] | None = None,
    ) -> None:
        self._episodes = episodes
        self._channels = channels
        self.storage = _FakeStorage(storage_objects)

    def table(self, name: str) -> _FakeTableQuery:
        if name == "episodes":
            return _FakeTableQuery(self._episodes)
        if name == "channels":
            return _FakeTableQuery(self._channels)
        raise AssertionError(f"Unexpected table: {name}")


class EkkoContractsTests(unittest.TestCase):
    # =========================================================================
    # 1. Contracts Tests
    # =========================================================================

    def test_01_valid_episode_input_and_render_props(self) -> None:
        audio_uri = f"storage://{DEFAULT_STORAGE_BUCKET}/distriklol/{EPISODE_ID}/audio/final_audio.mp3"
        ep_input = validate_episode_render_input(
            episode_id=EPISODE_ID,
            channel_id=CHANNEL_ID,
            channel_slug="distriklol",
            episode_number=4,
            status="rendering",
            audio_url=audio_uri,
            storyboard_json={"scenes": _sample_storyboard()},
            style_type="hybrid_2_5d",
        )
        self.assertEqual(ep_input.episode_id, EPISODE_ID)
        self.assertEqual(ep_input.channel_slug, "distriklol")
        self.assertEqual(len(ep_input.storyboard), 3)
        self.assertEqual(
            ep_input.audio_storage_key,
            f"distriklol/{EPISODE_ID}/audio/final_audio.mp3",
        )

        ts_doc = validate_timestamps_document(
            _sample_timestamps_doc(),
            expected_episode_id=EPISODE_ID,
            expected_channel_slug="distriklol",
        )
        timeline = normalize_scene_timeline(ep_input.storyboard, 10.0)

        with tempfile.TemporaryDirectory() as tmp:
            props_path = Path(tmp) / "render_props.json"
            props = build_render_props(
                episode_input=ep_input,
                normalized_timeline=timeline,
                final_audio_local_path=Path(tmp) / "final_audio.mp3",
                timestamps_local_path=Path(tmp) / "timestamps.json",
                audio_duration_sec=10.0,
                timestamps=ts_doc,
            )
            write_render_props_json(props, props_path)
            raw_json = props_path.read_text(encoding="utf-8")
            self.assertEqual(raw_json, serialize_render_props(props))
            parsed = json.loads(raw_json)
            self.assertEqual(parsed["video"]["width"], DEFAULT_VIDEO_WIDTH)
            self.assertEqual(parsed["video"]["height"], DEFAULT_VIDEO_HEIGHT)
            self.assertEqual(parsed["video"]["fps"], DEFAULT_VIDEO_FPS)
            self.assertEqual(parsed["video"]["totalFrames"], 300)
            self.assertEqual(len(parsed["storyboard"]), 3)
            self.assertEqual(len(parsed["timeline"]), 3)
            self.assertEqual(len(parsed["words"]), 3)
            # Ensure no secret/credential keys or URLs leak into render_props.json
            self.assertNotIn("SUPABASE", raw_json.upper())
            self.assertNotIn("http://", raw_json.lower())
            self.assertNotIn("https://", raw_json.lower())

    def test_02_rejects_invalid_uuid_channel_and_audio_uris(self) -> None:
        valid_uri = f"storage://{DEFAULT_STORAGE_BUCKET}/distriklol/{EPISODE_ID}/audio/final_audio.mp3"

        # Invalid episode UUID
        with self.assertRaises(PermanentJobError):
            validate_episode_render_input(
                episode_id="not-a-uuid",
                channel_id=CHANNEL_ID,
                channel_slug="distriklol",
                episode_number=1,
                status="rendering",
                audio_url=valid_uri,
                storyboard_json=_sample_storyboard(),
            )

        # Unknown channel
        with self.assertRaises(PermanentJobError):
            validate_episode_render_input(
                episode_id=EPISODE_ID,
                channel_id=CHANNEL_ID,
                channel_slug="unknown_channel",
                episode_number=1,
                status="rendering",
                audio_url=valid_uri,
                storyboard_json=_sample_storyboard(),
            )

        # Public HTTPS URL forbidden
        with self.assertRaises(PermanentJobError):
            parse_canonical_storage_uri(
                f"https://project.supabase.co/storage/v1/object/public/curiohouse-media/distriklol/{EPISODE_ID}/audio/final_audio.mp3"
            )

        # Wrong bucket
        with self.assertRaises(PermanentJobError):
            parse_canonical_storage_uri(
                f"storage://other-bucket/distriklol/{EPISODE_ID}/audio/final_audio.mp3"
            )

        # URI belonging to another episode
        with self.assertRaises(PermanentJobError):
            parse_canonical_storage_uri(
                f"storage://{DEFAULT_STORAGE_BUCKET}/distriklol/{OTHER_EPISODE_ID}/audio/final_audio.mp3",
                expected_channel_slug="distriklol",
                expected_episode_id=EPISODE_ID,
                expected_asset_kind="final_audio",
            )

        # URI belonging to another channel
        with self.assertRaises(PermanentJobError):
            parse_canonical_storage_uri(
                f"storage://{DEFAULT_STORAGE_BUCKET}/lunavault/{EPISODE_ID}/audio/final_audio.mp3",
                expected_channel_slug="distriklol",
                expected_episode_id=EPISODE_ID,
                expected_asset_kind="final_audio",
            )

    def test_03_rejects_empty_corrupt_and_invalid_duration_storyboards(self) -> None:
        with self.assertRaises(PermanentJobError):
            validate_storyboard([])
        with self.assertRaises(PermanentJobError):
            validate_storyboard({"scenes": []})
        with self.assertRaises(PermanentJobError):
            validate_storyboard("not-a-list")

        # Missing required RohanSceneItem field
        corrupt = _sample_storyboard()
        del corrupt[0]["highlightText"]
        with self.assertRaises(PermanentJobError):
            validate_storyboard(corrupt)

        # Invalid durations: 0, negative, NaN, inf, bool
        for bad_dur in (0, -2.5, math.nan, math.inf, True, "3.0"):
            bad_sb = _sample_storyboard()
            bad_sb[0]["durationSec"] = bad_dur
            with self.assertRaises(PermanentJobError):
                validate_storyboard(bad_sb)

    def test_04_timestamps_validation_valid_corrupt_negative_and_unordered(self) -> None:
        doc = validate_timestamps_document(
            _sample_timestamps_doc(),
            expected_episode_id=EPISODE_ID,
            expected_channel_slug="distriklol",
        )
        self.assertEqual(doc.word_count, 3)

        # Corrupt: empty words
        bad = _sample_timestamps_doc()
        bad["words"] = []
        with self.assertRaises(PermanentJobError):
            validate_timestamps_document(bad)

        # Negative timestamp
        neg = _sample_timestamps_doc()
        neg["words"][0]["startSec"] = -0.1
        with self.assertRaises(PermanentJobError):
            validate_timestamps_document(neg)

        # endSec < startSec
        inv_end = _sample_timestamps_doc()
        inv_end["words"][1]["endSec"] = 0.1
        with self.assertRaises(PermanentJobError):
            validate_timestamps_document(inv_end)

        # Out-of-order timestamps
        unordered = _sample_timestamps_doc()
        unordered["words"][1]["startSec"] = 0.8
        unordered["words"][1]["endSec"] = 0.9
        unordered["words"][2]["startSec"] = 0.5
        unordered["words"][2]["endSec"] = 0.6
        with self.assertRaises(PermanentJobError):
            validate_timestamps_document(unordered)

        # Cross-episode timestamps rejected
        with self.assertRaises(PermanentJobError):
            validate_timestamps_document(
                _sample_timestamps_doc(episode_id=OTHER_EPISODE_ID),
                expected_episode_id=EPISODE_ID,
                expected_channel_slug="distriklol",
            )

    # =========================================================================
    # 2. Storage Hydration Tests
    # =========================================================================

    def test_05_storage_hydration_success_and_optional_voiceover(self) -> None:
        audio_key = f"distriklol/{EPISODE_ID}/audio/final_audio.mp3"
        ts_key = f"distriklol/{EPISODE_ID}/audio/timestamps.json"
        vo_key = f"distriklol/{EPISODE_ID}/audio/voiceover.mp3"

        fake_client = _FakeSupabaseClient(
            episodes=[
                {
                    "id": EPISODE_ID,
                    "channel_id": CHANNEL_ID,
                    "episode_number": 7,
                    "status": "rendering",
                    "audio_url": f"storage://{DEFAULT_STORAGE_BUCKET}/{audio_key}",
                    "storyboard_json": _sample_storyboard(),
                }
            ],
            channels=[
                {
                    "id": CHANNEL_ID,
                    "slug": "distriklol",
                    "style_type": "hybrid_2_5d",
                }
            ],
            storage_objects={
                audio_key: b"ID3-FAKE-FINAL-AUDIO-BYTES",
                ts_key: json.dumps(_sample_timestamps_doc()).encode("utf-8"),
                vo_key: b"ID3-FAKE-VOICEOVER-BYTES",
            },
        )

        ep_input = fetch_episode_render_input(fake_client, EPISODE_ID)
        with tempfile.TemporaryDirectory() as tmp:
            hydrated = hydrate_marika_artifacts(
                fake_client,
                episode_input=ep_input,
                work_dir=Path(tmp),
                include_voiceover=True,
                subprocess_runner=_fake_audio_ffprobe_runner(duration=10.0),
            )
            self.assertTrue(hydrated.final_audio_path.is_file())
            self.assertTrue(hydrated.timestamps_path.is_file())
            self.assertIsNotNone(hydrated.voiceover_path)
            assert hydrated.voiceover_path is not None
            self.assertTrue(hydrated.voiceover_path.is_file())
            self.assertEqual(hydrated.audio_metadata.duration_sec, 10.0)
            self.assertEqual(hydrated.timestamps.word_count, 3)
            # Only private download calls occurred; zero public URL requests
            self.assertEqual(
                fake_client.storage.calls,
                [f"download:{audio_key}", f"download:{ts_key}", f"download:{vo_key}"],
            )

    def test_06_storage_hydration_errors_empty_file_traversal_and_invalid_key(self) -> None:
        audio_key = f"distriklol/{EPISODE_ID}/audio/final_audio.mp3"
        ts_key = f"distriklol/{EPISODE_ID}/audio/timestamps.json"
        ep_input = validate_episode_render_input(
            episode_id=EPISODE_ID,
            channel_id=CHANNEL_ID,
            channel_slug="distriklol",
            episode_number=1,
            status="rendering",
            audio_url=f"storage://{DEFAULT_STORAGE_BUCKET}/{audio_key}",
            storyboard_json=_sample_storyboard(),
        )

        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp)

            # Empty downloaded file -> PermanentJobError
            empty_client = _FakeSupabaseClient(
                [], [], {audio_key: b"", ts_key: b"{}"}
            )
            with self.assertRaises(PermanentJobError):
                hydrate_marika_artifacts(
                    empty_client,
                    episode_input=ep_input,
                    work_dir=work_dir,
                    subprocess_runner=_fake_audio_ffprobe_runner(),
                )

            # Network/download failure -> RetryableJobError
            failing_client = _FakeSupabaseClient([], [], {})
            failing_client.storage.fail_keys.add("*")
            with self.assertRaises(RetryableJobError):
                hydrate_marika_artifacts(
                    failing_client,
                    episode_input=ep_input,
                    work_dir=work_dir,
                    subprocess_runner=_fake_audio_ffprobe_runner(),
                )

            # Invalid storage key (traversal / URL) -> PermanentJobError
            ok_client = _FakeSupabaseClient([], [], {})
            for bad_key in (
                "../secret.mp3",
                "https://example.com/file.mp3",
                "storage://curiohouse-media/a/b.mp3",
                "/leading/slash.mp3",
            ):
                with self.assertRaises(PermanentJobError):
                    download_private_media_file(
                        ok_client,
                        bucket=DEFAULT_STORAGE_BUCKET,
                        storage_key=bad_key,
                        destination_path=work_dir / "out.bin",
                    )

            # Local path traversal rejected
            valid_client = _FakeSupabaseClient(
                [],
                [],
                {
                    audio_key: b"FAKE-MP3",
                    ts_key: json.dumps(_sample_timestamps_doc()).encode("utf-8"),
                },
            )
            with self.assertRaises(PermanentJobError):
                hydrate_marika_artifacts(
                    valid_client,
                    episode_input=ep_input,
                    work_dir=work_dir,
                    audio_filename="../escape.mp3",
                    subprocess_runner=_fake_audio_ffprobe_runner(),
                )

    # =========================================================================
    # 3. Timeline Normalization Tests
    # =========================================================================

    def test_07_timeline_normalization_exact_longer_shorter_single_and_immutable(self) -> None:
        raw_sb = _sample_storyboard()
        raw_snapshot = copy.deepcopy(raw_sb)
        scenes = validate_storyboard(raw_sb)  # total = 10.0s (3 + 3 + 4)

        # Equal duration (10.0s == 10.0s)
        tl_equal = normalize_scene_timeline(scenes, 10.0)
        self.assertEqual(len(tl_equal), 3)
        self.assertEqual(tl_equal[0].start_sec, 0.0)
        self.assertEqual(tl_equal[-1].end_sec, 10.0)
        self.assertAlmostEqual(sum(s.duration_sec for s in tl_equal), 10.0, places=3)

        # Storyboard longer than audio (10.0s -> 6.543s)
        tl_shorter_audio = normalize_scene_timeline(scenes, 6.543)
        self.assertEqual(tl_shorter_audio[0].start_sec, 0.0)
        self.assertEqual(tl_shorter_audio[-1].end_sec, 6.543)
        self.assertAlmostEqual(
            sum(s.duration_sec for s in tl_shorter_audio), 6.543, places=3
        )
        for idx in range(1, len(tl_shorter_audio)):
            self.assertEqual(
                tl_shorter_audio[idx].start_sec, tl_shorter_audio[idx - 1].end_sec
            )
            self.assertGreater(tl_shorter_audio[idx].duration_sec, 0.0)

        # Storyboard shorter than audio (10.0s -> 47.812s)
        tl_longer_audio = normalize_scene_timeline(scenes, 47.812)
        self.assertEqual(tl_longer_audio[-1].end_sec, 47.812)
        self.assertAlmostEqual(
            sum(s.duration_sec for s in tl_longer_audio), 47.812, places=3
        )

        # Single scene
        single = validate_storyboard([_sample_storyboard()[0]])
        tl_single = normalize_scene_timeline(single, 12.345)
        self.assertEqual(len(tl_single), 1)
        self.assertEqual(tl_single[0].start_sec, 0.0)
        self.assertEqual(tl_single[0].end_sec, 12.345)
        self.assertEqual(tl_single[0].duration_sec, 12.345)

        # Many scenes (25 scenes -> 52.125s)
        many_raw = []
        for i in range(25):
            item = dict(_sample_storyboard()[i % 3])
            item["durationSec"] = 2.0 + (i % 3) * 0.5
            many_raw.append(item)
        many_scenes = validate_storyboard(many_raw)
        tl_many = normalize_scene_timeline(many_scenes, 52.125)
        self.assertEqual(len(tl_many), 25)
        self.assertEqual(tl_many[-1].end_sec, 52.125)
        self.assertAlmostEqual(
            sum(s.duration_sec for s in tl_many), 52.125, places=3
        )
        self.assertTrue(all(s.duration_sec >= 0.05 for s in tl_many))

        # Invalid audio duration
        with self.assertRaises(PermanentJobError):
            normalize_scene_timeline(scenes, 0.0)
        with self.assertRaises(PermanentJobError):
            normalize_scene_timeline(scenes, math.nan)

        # Original storyboard untouched
        self.assertEqual(raw_sb, raw_snapshot)
        self.assertEqual([s.duration_sec for s in scenes], [3.0, 3.0, 4.0])

    # =========================================================================
    # 4. Video Probe Tests
    # =========================================================================

    def test_08_video_probe_valid_and_all_failure_modes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)

            # Missing file
            with self.assertRaises(PermanentJobError):
                probe_video(root / "missing.mp4")

            # Empty file
            empty = root / "empty.mp4"
            empty.write_bytes(b"")
            with self.assertRaises(PermanentJobError):
                probe_video(empty)

            sample_mp4 = root / "final_video.mp4"
            sample_mp4.write_bytes(b"FAKE-MP4-BYTES")

            # Valid 1080x1920 MP4 (strict_resolution=True)
            def valid_runner(cmd: list[str], **kwargs: Any):
                assert kwargs.get("shell") is False
                return subprocess.CompletedProcess(
                    cmd, 0, _fake_video_ffprobe_stdout(), ""
                )

            meta = probe_video(
                sample_mp4, strict_resolution=True, runner=valid_runner
            )
            self.assertEqual(meta.width, 1080)
            self.assertEqual(meta.height, 1920)
            self.assertEqual(meta.video_codec, "h264")
            self.assertEqual(meta.pixel_format, "yuv420p")
            self.assertEqual(meta.frame_rate, 30.0)
            self.assertEqual(meta.duration_sec, 10.0)
            self.assertTrue(meta.has_video_stream)
            self.assertTrue(meta.has_audio_stream)
            self.assertEqual(meta.audio_codec, "aac")

            # FFprobe non-zero exit
            with self.assertRaises(PermanentJobError):
                probe_video(
                    sample_mp4,
                    runner=lambda cmd, **_kw: subprocess.CompletedProcess(
                        cmd, 1, "", "Invalid data"
                    ),
                )

            # Corrupt JSON
            with self.assertRaises(PermanentJobError):
                probe_video(
                    sample_mp4,
                    runner=lambda cmd, **_kw: subprocess.CompletedProcess(
                        cmd, 0, "{not-valid-json", ""
                    ),
                )

            # Missing video stream
            with self.assertRaises(PermanentJobError):
                probe_video(
                    sample_mp4,
                    runner=lambda cmd, **_kw: subprocess.CompletedProcess(
                        cmd,
                        0,
                        _fake_video_ffprobe_stdout(include_video=False),
                        "",
                    ),
                )

            # Missing audio stream
            with self.assertRaises(PermanentJobError):
                probe_video(
                    sample_mp4,
                    runner=lambda cmd, **_kw: subprocess.CompletedProcess(
                        cmd,
                        0,
                        _fake_video_ffprobe_stdout(include_audio=False),
                        "",
                    ),
                )

            # Wrong resolution in strict mode
            with self.assertRaises(PermanentJobError):
                probe_video(
                    sample_mp4,
                    strict_resolution=True,
                    runner=lambda cmd, **_kw: subprocess.CompletedProcess(
                        cmd,
                        0,
                        _fake_video_ffprobe_stdout(width=720, height=1280),
                        "",
                    ),
                )

            # Timeout -> JobTimeoutError
            def timeout_runner(cmd: list[str], **_kw: Any):
                raise subprocess.TimeoutExpired(cmd=cmd, timeout=1.0)

            with self.assertRaises(JobTimeoutError):
                probe_video(sample_mp4, runner=timeout_runner)

    # =========================================================================
    # 5. Hardening Edge-Case Tests (MINOR-1..4 & INFO-1)
    # =========================================================================

    def test_09_hardening_video_probe_bitrate_na_bool_dims_and_fps_fallback(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            sample_mp4 = Path(tmp) / "final_video.mp4"
            sample_mp4.write_bytes(b"FAKE-MP4-BYTES")

            # bit_rate="N/A" & avg_frame_rate="0/0" falling back to r_frame_rate="30000/1001"
            def na_and_fallback_runner(cmd: list[str], **kwargs: Any):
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
                                "avg_frame_rate": "0/0",
                                "r_frame_rate": "30000/1001",
                            },
                            {"codec_type": "audio", "codec_name": "aac"},
                        ],
                        "format": {
                            "duration": "12.5",
                            "size": "2500000",
                            "bit_rate": "N/A",
                        },
                    }
                )
                return subprocess.CompletedProcess(cmd, 0, payload, "")

            meta = probe_video(
                sample_mp4, strict_resolution=True, runner=na_and_fallback_runner
            )
            self.assertIsNone(meta.bit_rate)
            self.assertEqual(meta.frame_rate, 29.97)
            self.assertEqual(meta.width, 1080)
            self.assertEqual(meta.height, 1920)

            # Boolean width or height rejected even when strict_resolution=False
            for bad_w, bad_h in ((True, 1920), (1080, True)):
                with self.assertRaises(PermanentJobError):
                    probe_video(
                        sample_mp4,
                        strict_resolution=False,
                        runner=lambda cmd, bw=bad_w, bh=bad_h, **_kw: subprocess.CompletedProcess(
                            cmd,
                            0,
                            _fake_video_ffprobe_stdout(width=bw, height=bh),  # type: ignore[arg-type]
                            "",
                        ),
                    )

    def test_10_hardening_render_props_fps_dims_timeline_and_duration_bounds(self) -> None:
        audio_uri = f"storage://{DEFAULT_STORAGE_BUCKET}/distriklol/{EPISODE_ID}/audio/final_audio.mp3"
        ep_input = validate_episode_render_input(
            episode_id=EPISODE_ID,
            channel_id=CHANNEL_ID,
            channel_slug="distriklol",
            episode_number=2,
            status="rendering",
            audio_url=audio_uri,
            storyboard_json=_sample_storyboard(),
        )
        ts_doc = validate_timestamps_document(
            _sample_timestamps_doc(),
            expected_episode_id=EPISODE_ID,
            expected_channel_slug="distriklol",
        )
        timeline = normalize_scene_timeline(ep_input.storyboard, 10.0)

        with tempfile.TemporaryDirectory() as tmp:
            vo_p = Path(tmp) / "final_audio.mp3"
            ts_p = Path(tmp) / "timestamps.json"

            # fps invalid: inf, NaN, bool, negative, 0
            for bad_fps in (math.inf, math.nan, True, -30, 0, 29.97):
                with self.assertRaises(PermanentJobError):
                    build_render_props(
                        episode_input=ep_input,
                        normalized_timeline=timeline,
                        final_audio_local_path=vo_p,
                        timestamps_local_path=ts_p,
                        audio_duration_sec=10.0,
                        timestamps=ts_doc,
                        fps=bad_fps,  # type: ignore[arg-type]
                    )

            # width/height boolean rejected
            for bad_w, bad_h in ((True, 1920), (1080, True)):
                with self.assertRaises(PermanentJobError):
                    build_render_props(
                        episode_input=ep_input,
                        normalized_timeline=timeline,
                        final_audio_local_path=vo_p,
                        timestamps_local_path=ts_p,
                        audio_duration_sec=10.0,
                        timestamps=ts_doc,
                        width=bad_w,  # type: ignore[arg-type]
                        height=bad_h,  # type: ignore[arg-type]
                    )

            # Mismatched timeline length vs storyboard count rejected
            with self.assertRaises(PermanentJobError):
                build_render_props(
                    episode_input=ep_input,
                    normalized_timeline=timeline[:2],
                    final_audio_local_path=vo_p,
                    timestamps_local_path=ts_p,
                    audio_duration_sec=10.0,
                    timestamps=ts_doc,
                )

        # Audio shorter than minimum total scene floor (3 * 0.05s = 0.15s)
        with self.assertRaises(PermanentJobError):
            normalize_scene_timeline(ep_input.storyboard, 0.10)

        # Audio longer than 600s rejected
        with self.assertRaises(PermanentJobError):
            normalize_scene_timeline(ep_input.storyboard, 601.0)

    def test_11_hardening_uri_query_fragment_encoded_traversal_and_storage_404_vs_5xx(self) -> None:
        # INFO-1: URI with query, fragment, or encoded traversal rejected even without expected_asset_kind
        for bad_uri in (
            f"storage://{DEFAULT_STORAGE_BUCKET}/distriklol/{EPISODE_ID}/audio/final_audio.mp3?download=1",
            f"storage://{DEFAULT_STORAGE_BUCKET}/distriklol/{EPISODE_ID}/audio/final_audio.mp3#section",
            f"storage://{DEFAULT_STORAGE_BUCKET}/distriklol/{EPISODE_ID}/audio/%2e%2e/secret.mp3",
            f"storage://{DEFAULT_STORAGE_BUCKET}/distriklol/{EPISODE_ID}/audio/%252e%252e/secret.mp3",
        ):
            with self.assertRaises(PermanentJobError):
                parse_canonical_storage_uri(
                    bad_uri,
                    expected_channel_slug="distriklol",
                    expected_episode_id=EPISODE_ID,
                    expected_asset_kind=None,
                )

        # MINOR-3: Storage 404 (StorageApiError) -> PermanentJobError vs 500/network -> RetryableJobError
        from storage3.exceptions import StorageApiError

        audio_key = f"distriklol/{EPISODE_ID}/audio/final_audio.mp3"
        ts_key = f"distriklol/{EPISODE_ID}/audio/timestamps.json"

        class _ErrorBucket:
            def __init__(self, exc: Exception):
                self._exc = exc

            def download(self, _key: str) -> bytes:
                raise self._exc

        class _ErrorClient:
            def __init__(self, exc: Exception):
                self._exc = exc

            @property
            def storage(self):
                exc = self._exc

                class _S:
                    def from_(self, _b: str):
                        return _ErrorBucket(exc)

                return _S()

        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp) / "out.mp3"

            # Definitive 404 -> PermanentJobError
            with self.assertRaises(PermanentJobError):
                download_private_media_file(
                    _ErrorClient(StorageApiError("Object not found", "not_found", 404)),
                    bucket=DEFAULT_STORAGE_BUCKET,
                    storage_key=audio_key,
                    destination_path=dest,
                )

            # Supabase Storage HTTP 400 + "Object not found" -> PermanentJobError
            with self.assertRaises(PermanentJobError):
                download_private_media_file(
                    _ErrorClient(StorageApiError("Object not found", "404", "400")),
                    bucket=DEFAULT_STORAGE_BUCKET,
                    storage_key=audio_key,
                    destination_path=dest,
                )

            # Server 500 -> RetryableJobError
            with self.assertRaises(RetryableJobError):
                download_private_media_file(
                    _ErrorClient(StorageApiError("Internal Server Error", "internal_error", 500)),
                    bucket=DEFAULT_STORAGE_BUCKET,
                    storage_key=audio_key,
                    destination_path=dest,
                )

            # Network error -> RetryableJobError
            with self.assertRaises(RetryableJobError):
                download_private_media_file(
                    _ErrorClient(ConnectionError("reset by peer")),
                    bucket=DEFAULT_STORAGE_BUCKET,
                    storage_key=audio_key,
                    destination_path=dest,
                )

            # Corrupt timestamps.json during hydrate_marika_artifacts -> PermanentJobError
            ep_input = validate_episode_render_input(
                episode_id=EPISODE_ID,
                channel_id=CHANNEL_ID,
                channel_slug="distriklol",
                episode_number=1,
                status="rendering",
                audio_url=f"storage://{DEFAULT_STORAGE_BUCKET}/{audio_key}",
                storyboard_json=_sample_storyboard(),
            )
            corrupt_ts_client = _FakeSupabaseClient(
                [],
                [],
                {
                    audio_key: b"FAKE-MP3-BYTES",
                    ts_key: b"{not-valid-json",
                },
            )
            with self.assertRaises(PermanentJobError):
                hydrate_marika_artifacts(
                    corrupt_ts_client,
                    episode_input=ep_input,
                    work_dir=Path(tmp),
                    subprocess_runner=_fake_audio_ffprobe_runner(),
                )

    # =========================================================================
    # 6. Phase 3.9 Step 4B — Worker cameraPlan Sanitization, Isolation & Passthrough
    # =========================================================================

    def test_12_camera_plan_sanitizer_rules(self) -> None:
        # 1. Valid full cameraPlan (all 9 canonical keys + 2 valid subBeats)
        valid_raw: dict[str, Any] = {
            "preset": "snap_zoom_in",
            "shotType": "reaction",
            "target": "character_face",
            "movementDurationSec": 0.45,
            "easing": "snap_out",
            "holdRatio": 0.72,
            "characterFraming": "center",
            "transition": "punch_cut",
            "subBeats": [
                {"atProgress": 0.35, "preset": "reaction_shake", "durationSec": 0.4},
                {"atProgress": 0.75, "preset": "close_up", "durationSec": 10.0},
            ],
        }
        self.assertEqual(_sanitize_camera_plan(valid_raw), valid_raw)

        # 2. Invalid root types -> None (never raises)
        for bad_root in (None, "snap_zoom_in", 42, 3.14, True, False, [], [{"preset": "static"}]):
            self.assertIsNone(_sanitize_camera_plan(bad_root))

        # 3. Unknown extra fields & unknown enums dropped per-field; valid siblings preserved
        mixed = _sanitize_camera_plan(
            {
                "preset": "orbit_360_unknown",
                "shotType": "close_up",
                "target": "ceiling_fan",
                "easing": "bounce_extreme",
                "characterFraming": "upside_down",
                "transition": "star_wipe",
                "lensFlare": True,
                "extraNested": {"foo": "bar"},
                "holdRatio": 0.5,
            }
        )
        self.assertEqual(mixed, {"shotType": "close_up", "holdRatio": 0.5})

        # 4. Booleans as numbers, NaN, +Inf, -Inf rejected
        non_finite = _sanitize_camera_plan(
            {
                "preset": "medium_shot",
                "movementDurationSec": True,
                "holdRatio": False,
                "subBeats": [
                    {"atProgress": True, "preset": "close_up"},
                    {"atProgress": math.nan, "preset": "close_up"},
                    {"atProgress": math.inf, "preset": "close_up"},
                    {"atProgress": -math.inf, "preset": "close_up"},
                ],
            }
        )
        self.assertEqual(non_finite, {"preset": "medium_shot"})

        for bad_num in (math.nan, math.inf, -math.inf, True, False, "0.5"):
            self.assertEqual(
                _sanitize_camera_plan(
                    {
                        "preset": "static",
                        "movementDurationSec": bad_num,
                        "holdRatio": bad_num,
                    }
                ),
                {"preset": "static"},
            )

        # 5. holdRatio clamping (< 0 -> 0.0, > 1 -> 1.0)
        self.assertEqual(_sanitize_camera_plan({"holdRatio": -0.5}), {"holdRatio": 0.0})
        self.assertEqual(_sanitize_camera_plan({"holdRatio": 1.75}), {"holdRatio": 1.0})

        # 6. movementDurationSec bounds (0, negative, > 10 dropped; 0 < v <= 10 kept)
        for bad_dur in (0, 0.0, -1.25, 10.0001, 25.0):
            self.assertIsNone(_sanitize_camera_plan({"movementDurationSec": bad_dur}))
        self.assertEqual(
            _sanitize_camera_plan({"movementDurationSec": 10.0}),
            {"movementDurationSec": 10.0},
        )

        # 7. subBeats: max 2 valid items, skips corrupt items in between, clamps atProgress,
        #    and drops invalid subBeats.durationSec without losing the valid sub-beat
        sub_beats_res = _sanitize_camera_plan(
            {
                "subBeats": [
                    "not-a-dict",
                    {"atProgress": -0.2, "preset": "pan_left", "durationSec": -1.0, "extra": 1},
                    {"atProgress": 0.4, "preset": "invalid_preset"},
                    {"atProgress": 1.8, "preset": "snap_zoom_in", "durationSec": 0.35},
                    {"atProgress": 0.9, "preset": "wide_shot", "durationSec": 0.5},
                ]
            }
        )
        self.assertEqual(
            sub_beats_res,
            {
                "subBeats": [
                    {"atProgress": 0.0, "preset": "pan_left"},
                    {"atProgress": 1.0, "preset": "snap_zoom_in", "durationSec": 0.35},
                ]
            },
        )

        # subBeats with invalid durationSec values (>10, 0, bool, NaN) drop only durationSec
        sub_dur_res = _sanitize_camera_plan(
            {
                "subBeats": [
                    {"atProgress": 0.2, "preset": "close_up", "durationSec": 12.0},
                    {"atProgress": 0.6, "preset": "wide_shot", "durationSec": True},
                ]
            }
        )
        self.assertEqual(
            sub_dur_res,
            {
                "subBeats": [
                    {"atProgress": 0.2, "preset": "close_up"},
                    {"atProgress": 0.6, "preset": "wide_shot"},
                ]
            },
        )

        # 8. Empty result returns None
        self.assertIsNone(_sanitize_camera_plan({}))
        self.assertIsNone(
            _sanitize_camera_plan(
                {
                    "preset": "unknown",
                    "movementDurationSec": 0,
                    "holdRatio": math.nan,
                    "unknownKey": "abc",
                    "subBeats": [{"atProgress": 0.5, "preset": "unknown"}],
                }
            )
        )

    def test_13_camera_plan_backward_compatibility(self) -> None:
        # 1. Legacy positional & keyword constructors still work with default camera_plan=None
        pos_scene = StoryboardScene(
            0, "00:00-00:03", 3.0, "Warung", "Kiko", "datar", "Static", "HALO"
        )
        self.assertIsNone(pos_scene.camera_plan)
        self.assertNotIn("cameraPlan", pos_scene.to_dict())

        pos_tl = NormalizedSceneTimelineItem(
            0, 0.0, 3.0, 3.0, 3.0, "00:00-00:03", "Warung", "Kiko", "datar", "Static", "HALO"
        )
        self.assertIsNone(pos_tl.camera_plan)
        self.assertNotIn("cameraPlan", pos_tl.to_dict())

        # 2. Legacy storyboard without cameraPlan keeps exact legacy shape & schemaVersion=1
        audio_uri = f"storage://{DEFAULT_STORAGE_BUCKET}/distriklol/{EPISODE_ID}/audio/final_audio.mp3"
        ep_input = validate_episode_render_input(
            episode_id=EPISODE_ID,
            channel_id=CHANNEL_ID,
            channel_slug="distriklol",
            episode_number=7,
            status="rendering",
            audio_url=audio_uri,
            storyboard_json=_sample_storyboard(),
        )
        timeline = normalize_scene_timeline(ep_input.storyboard, 10.0)
        ts_doc = validate_timestamps_document(
            _sample_timestamps_doc(),
            expected_episode_id=EPISODE_ID,
            expected_channel_slug="distriklol",
        )
        with tempfile.TemporaryDirectory() as tmp:
            props = build_render_props(
                episode_input=ep_input,
                normalized_timeline=timeline,
                final_audio_local_path=Path(tmp) / "final_audio.mp3",
                timestamps_local_path=Path(tmp) / "timestamps.json",
                audio_duration_sec=10.0,
                timestamps=ts_doc,
            )
        self.assertEqual(props["schemaVersion"], 1)
        for sb_item in props["storyboard"]:
            self.assertNotIn("cameraPlan", sb_item)
        for tl_item in props["timeline"]:
            self.assertNotIn("cameraPlan", tl_item)

        # 3. Malformed cameraPlan on a valid 7-field storyboard must NOT fail validation
        raw_malformed = _sample_storyboard()
        raw_malformed[0]["cameraPlan"] = ["not-an-object"]
        raw_malformed[1]["cameraPlan"] = {"preset": "bad", "movementDurationSec": -99}
        raw_malformed[2]["cameraPlan"] = None
        scenes = validate_storyboard(raw_malformed, channel_slug="distriklol")
        self.assertEqual(len(scenes), 3)
        self.assertTrue(all(s.camera_plan is None for s in scenes))

    def test_14_camera_plan_channel_isolation(self) -> None:
        raw_with_plan = _sample_storyboard()
        raw_with_plan[0]["cameraPlan"] = {
            "preset": "snap_zoom_in",
            "easing": "snap_out",
            "holdRatio": 0.7,
        }

        # 1. Production Distriklol (even with mixed casing/whitespace) retains sanitized cameraPlan
        distrik_uri = f"storage://{DEFAULT_STORAGE_BUCKET}/distriklol/{EPISODE_ID}/audio/final_audio.mp3"
        distrik_input = validate_episode_render_input(
            episode_id=EPISODE_ID,
            channel_id=CHANNEL_ID,
            channel_slug="  DISTRIKLOL ",
            episode_number=8,
            status="rendering",
            audio_url=distrik_uri,
            storyboard_json=raw_with_plan,
        )
        self.assertEqual(
            distrik_input.storyboard[0].camera_plan,
            {"preset": "snap_zoom_in", "easing": "snap_out", "holdRatio": 0.7},
        )

        # 2. Production LunaVault with injected cameraPlan MUST strip it completely
        luna_uri = f"storage://{DEFAULT_STORAGE_BUCKET}/lunavault/{EPISODE_ID}/audio/final_audio.mp3"
        luna_input = validate_episode_render_input(
            episode_id=EPISODE_ID,
            channel_id=CHANNEL_ID,
            channel_slug="LunaVault",
            episode_number=9,
            status="rendering",
            audio_url=luna_uri,
            storyboard_json=raw_with_plan,
        )
        self.assertTrue(all(s.camera_plan is None for s in luna_input.storyboard))
        luna_tl = normalize_scene_timeline(luna_input.storyboard, 10.0)
        self.assertTrue(all(s.camera_plan is None for s in luna_tl))
        luna_ts = validate_timestamps_document(
            _sample_timestamps_doc(channel_slug="lunavault"),
            expected_episode_id=EPISODE_ID,
            expected_channel_slug="lunavault",
        )
        with tempfile.TemporaryDirectory() as tmp:
            luna_props = build_render_props(
                episode_input=luna_input,
                normalized_timeline=luna_tl,
                final_audio_local_path=Path(tmp) / "final_audio.mp3",
                timestamps_local_path=Path(tmp) / "timestamps.json",
                audio_duration_sec=10.0,
                timestamps=luna_ts,
            )
        for item in luna_props["storyboard"]:
            self.assertNotIn("cameraPlan", item)
        for item in luna_props["timeline"]:
            self.assertNotIn("cameraPlan", item)

        # 3. Direct unit-level validate_storyboard(raw) with channel_slug=None retains sanitized cameraPlan
        unit_scenes = validate_storyboard(raw_with_plan)
        self.assertEqual(
            unit_scenes[0].camera_plan,
            {"preset": "snap_zoom_in", "easing": "snap_out", "holdRatio": 0.7},
        )

        # 4. Direct validate_storyboard with invalid channel_slug rejects via shared helper
        with self.assertRaises(PermanentJobError):
            validate_storyboard(raw_with_plan, channel_slug="unknown_channel")

    def test_15_camera_plan_passthrough_and_serialize_allow_nan_false(self) -> None:
        raw_sb = _sample_storyboard()
        raw_sb[0]["cameraPlan"] = {
            "preset": "snap_zoom_in",
            "shotType": "reaction",
            "target": "character_face",
            "movementDurationSec": 0.4,
            "easing": "snap_out",
            "holdRatio": 1.25,  # clamped -> 1.0
            "characterFraming": "left",
            "transition": "punch_cut",
            "unknownField": "dropped",
            "subBeats": [
                {"atProgress": 0.55, "preset": "reaction_shake", "durationSec": 0.35},
                {"atProgress": 0.85, "preset": "close_up"},
                {"atProgress": 0.95, "preset": "wide_shot"},  # 3rd dropped (max 2)
            ],
        }
        raw_sb[1]["cameraPlan"] = {
            "preset": "off_center_left",
            "movementDurationSec": math.nan,
            "holdRatio": math.inf,
            "subBeats": [{"atProgress": -math.inf, "preset": "close_up"}],
        }
        # Scene 2 intentionally has no cameraPlan

        audio_uri = f"storage://{DEFAULT_STORAGE_BUCKET}/distriklol/{EPISODE_ID}/audio/final_audio.mp3"
        ep_input = validate_episode_render_input(
            episode_id=EPISODE_ID,
            channel_id=CHANNEL_ID,
            channel_slug="distriklol",
            episode_number=10,
            status="rendering",
            audio_url=audio_uri,
            storyboard_json=raw_sb,
        )

        expected_s0_plan = {
            "preset": "snap_zoom_in",
            "shotType": "reaction",
            "target": "character_face",
            "movementDurationSec": 0.4,
            "easing": "snap_out",
            "holdRatio": 1.0,
            "characterFraming": "left",
            "transition": "punch_cut",
            "subBeats": [
                {"atProgress": 0.55, "preset": "reaction_shake", "durationSec": 0.35},
                {"atProgress": 0.85, "preset": "close_up"},
            ],
        }
        expected_s1_plan = {"preset": "off_center_left"}

        # 1. Present on StoryboardScene
        self.assertEqual(ep_input.storyboard[0].camera_plan, expected_s0_plan)
        self.assertEqual(ep_input.storyboard[1].camera_plan, expected_s1_plan)
        self.assertIsNone(ep_input.storyboard[2].camera_plan)

        # 2. Forwarded to NormalizedSceneTimelineItem
        timeline = normalize_scene_timeline(ep_input.storyboard, 10.0)
        self.assertEqual(timeline[0].camera_plan, expected_s0_plan)
        self.assertEqual(timeline[1].camera_plan, expected_s1_plan)
        self.assertIsNone(timeline[2].camera_plan)

        # 3. Present in build_render_props() on both storyboard[i] and timeline[i],
        #    and serializes cleanly with allow_nan=False
        ts_doc = validate_timestamps_document(
            _sample_timestamps_doc(),
            expected_episode_id=EPISODE_ID,
            expected_channel_slug="distriklol",
        )
        with tempfile.TemporaryDirectory() as tmp:
            props = build_render_props(
                episode_input=ep_input,
                normalized_timeline=timeline,
                final_audio_local_path=Path(tmp) / "final_audio.mp3",
                timestamps_local_path=Path(tmp) / "timestamps.json",
                audio_duration_sec=10.0,
                timestamps=ts_doc,
            )
            serialized = serialize_render_props(props)
            parsed = json.loads(serialized)

        self.assertEqual(parsed["schemaVersion"], 1)
        self.assertEqual(parsed["storyboard"][0]["cameraPlan"], expected_s0_plan)
        self.assertEqual(parsed["timeline"][0]["cameraPlan"], expected_s0_plan)
        self.assertEqual(parsed["storyboard"][1]["cameraPlan"], expected_s1_plan)
        self.assertEqual(parsed["timeline"][1]["cameraPlan"], expected_s1_plan)
        self.assertNotIn("cameraPlan", parsed["storyboard"][2])
        self.assertNotIn("cameraPlan", parsed["timeline"][2])

        # Defensive copy check: mutating returned to_dict() does not mutate dataclass state
        mutated = ep_input.storyboard[0].to_dict()
        mutated["cameraPlan"]["preset"] = "static"
        self.assertEqual(ep_input.storyboard[0].camera_plan["preset"], "snap_zoom_in")  # type: ignore[index]

    def test_16_visible_actors_contract_and_isolation(self) -> None:
        # 1. Solo, duo, trio, aliases, deduplication (order preserved), explicit [], and omitted
        raw_sb = [
            {
                "timeRange": "00:00-00:02",
                "durationSec": 2,
                "location": "Pos Satpam",
                "character": "Kiko",
                "expressionOrPose": "Datar",
                "camera": "Medium Shot",
                "highlightText": "SOLO",
                "visibleActors": ["Kiko"],
            },
            {
                "timeRange": "00:02-00:04",
                "durationSec": 2,
                "location": "Pos Satpam",
                "character": "Pak Kumis",
                "expressionOrPose": "Tegas",
                "camera": "Medium Shot",
                "highlightText": "DUO",
                "visibleActors": ["Pak Kumis", "Kiko", "pak-kumis", "kiko"],
            },
            {
                "timeRange": "00:04-00:06",
                "durationSec": 2,
                "location": "Pos Satpam",
                "character": "Bara",
                "expressionOrPose": "Santai",
                "camera": "Wide Shot",
                "highlightText": "TRIO",
                "visibleActors": ["kiko", "pakkumis", "BARA"],
            },
            {
                "timeRange": "00:06-00:08",
                "durationSec": 2,
                "location": "Pos Satpam",
                "character": "Kiko",
                "expressionOrPose": "Datar",
                "camera": "Wide Shot",
                "highlightText": "EMPTY",
                "visibleActors": [],
            },
            {
                "timeRange": "00:08-00:10",
                "durationSec": 2,
                "location": "Pos Satpam",
                "character": "Kiko",
                "expressionOrPose": "Datar",
                "camera": "Static",
                "highlightText": "OMITTED",
            },
        ]
        scenes = validate_storyboard(raw_sb, channel_slug="distriklol")
        self.assertEqual(scenes[0].visible_actors, ("kiko",))
        self.assertEqual(scenes[1].visible_actors, ("pak_kumis", "kiko"))
        self.assertEqual(scenes[2].visible_actors, ("kiko", "pak_kumis", "bara"))
        self.assertEqual(scenes[3].visible_actors, ())
        self.assertIsNone(scenes[4].visible_actors)

        # Propagates cleanly through normalize_scene_timeline & build_render_props
        audio_uri = f"storage://{DEFAULT_STORAGE_BUCKET}/distriklol/{EPISODE_ID}/audio/final_audio.mp3"
        ep_input = validate_episode_render_input(
            episode_id=EPISODE_ID,
            channel_id=CHANNEL_ID,
            channel_slug="distriklol",
            episode_number=9,
            status="rendering",
            audio_url=audio_uri,
            storyboard_json=raw_sb,
        )
        timeline = normalize_scene_timeline(ep_input.storyboard, 10.0)
        ts_doc = validate_timestamps_document(
            _sample_timestamps_doc(),
            expected_episode_id=EPISODE_ID,
            expected_channel_slug="distriklol",
        )
        with tempfile.TemporaryDirectory() as tmp:
            props = build_render_props(
                episode_input=ep_input,
                normalized_timeline=timeline,
                final_audio_local_path=Path(tmp) / "final_audio.mp3",
                timestamps_local_path=Path(tmp) / "timestamps.json",
                audio_duration_sec=10.0,
                timestamps=ts_doc,
            )
        self.assertEqual(props["schemaVersion"], 1)
        self.assertEqual(props["timeline"][0]["visibleActors"], ["kiko"])
        self.assertEqual(props["timeline"][1]["visibleActors"], ["pak_kumis", "kiko"])
        self.assertEqual(props["timeline"][2]["visibleActors"], ["kiko", "pak_kumis", "bara"])
        self.assertEqual(props["timeline"][3]["visibleActors"], [])
        self.assertNotIn("visibleActors", props["timeline"][4])
        self.assertNotIn("visibleActors", props["storyboard"][4])

        # 2. Unknown / narrator / malformed visibleActors MUST raise PermanentJobError
        for bad_val in (["narrator"], ["unknown_npc"], ["kiko", "sang arsiparis"], "kiko", [123]):
            bad_sb = copy.deepcopy(_sample_storyboard())
            bad_sb[0]["visibleActors"] = bad_val
            with self.assertRaises(PermanentJobError):
                validate_storyboard(bad_sb, channel_slug="distriklol")

        # 3. LunaVault isolation: never receives or emits visibleActors
        luna_sb = copy.deepcopy(_sample_storyboard())
        luna_sb[0]["visibleActors"] = ["kiko", "pak_kumis"]
        luna_scenes = validate_storyboard(luna_sb, channel_slug="lunavault")
        self.assertTrue(all(s.visible_actors is None for s in luna_scenes))
        self.assertTrue(all("visibleActors" not in s.to_dict() for s in luna_scenes))

    def test_17_speaker_timeline_contract_validation(self) -> None:
        # 1. Valid verified=True and explicit verified=False segments
        valid_segs = validate_speaker_timeline(
            [
                {"speaker": "Pak Kumis", "startSec": 0.1, "endSec": 4.75, "verified": True},
                {"speaker": "kiko", "startSec": 5.0, "endSec": 8.5, "verified": False},
            ],
            audio_duration_sec=10.0,
            channel_slug="distriklol",
        )
        assert valid_segs is not None
        self.assertEqual(len(valid_segs), 2)
        self.assertEqual(valid_segs[0], SpeakerTimelineSegment("pak_kumis", 0.1, 4.75, True))
        self.assertEqual(valid_segs[1], SpeakerTimelineSegment("kiko", 5.0, 8.5, False))

        # 2. Narrator & unknown speakers NEVER map to Kiko -> rejected with PermanentJobError
        self.assertIsNone(normalize_distriklol_actor_id("narrator"))
        self.assertIsNone(normalize_distriklol_actor_id("narator"))
        self.assertIsNone(normalize_distriklol_actor_id("unknown"))
        for bad_speaker in ("narrator", "narator", "voiceover", "unknown", "kiko dan bara", ""):
            with self.assertRaises(PermanentJobError):
                validate_speaker_timeline(
                    [{"speaker": bad_speaker, "startSec": 0.0, "endSec": 2.0, "verified": True}],
                    audio_duration_sec=10.0,
                    channel_slug="distriklol",
                )

        # 3. Missing or non-bool verified MUST be rejected
        for bad_verified in (None, "true", 1, 0):
            with self.assertRaises(PermanentJobError):
                validate_speaker_timeline(
                    [{"speaker": "kiko", "startSec": 0.0, "endSec": 2.0, "verified": bad_verified}],
                    audio_duration_sec=10.0,
                    channel_slug="distriklol",
                )

        # 4. Invalid timestamps: NaN, Infinity, negative, zero duration, end < start, exceeding audio
        bad_time_cases = [
            (math.nan, 2.0),
            (0.0, math.inf),
            (-0.1, 2.0),
            (2.0, 2.0),
            (3.0, 2.0),
            (1.0, 10.5),
            (True, 2.0),
        ]
        for s_sec, e_sec in bad_time_cases:
            with self.assertRaises(PermanentJobError):
                validate_speaker_timeline(
                    [{"speaker": "kiko", "startSec": s_sec, "endSec": e_sec, "verified": True}],
                    audio_duration_sec=10.0,
                    channel_slug="distriklol",
                )

        # 5. LunaVault isolation: speakerTimeline is never emitted for LunaVault
        self.assertIsNone(
            validate_speaker_timeline(
                [{"speaker": "kiko", "startSec": 0.0, "endSec": 2.0, "verified": True}],
                audio_duration_sec=10.0,
                channel_slug="lunavault",
            )
        )

    def test_18_build_render_props_speaker_timeline_and_legacy_compat(self) -> None:
        distrik_uri = f"storage://{DEFAULT_STORAGE_BUCKET}/distriklol/{EPISODE_ID}/audio/final_audio.mp3"
        ep_input = validate_episode_render_input(
            episode_id=EPISODE_ID,
            channel_id=CHANNEL_ID,
            channel_slug="distriklol",
            episode_number=10,
            status="rendering",
            audio_url=distrik_uri,
            storyboard_json=_sample_storyboard(),
        )
        timeline = normalize_scene_timeline(ep_input.storyboard, 10.0)
        ts_doc = validate_timestamps_document(
            _sample_timestamps_doc(),
            expected_episode_id=EPISODE_ID,
            expected_channel_slug="distriklol",
        )
        with tempfile.TemporaryDirectory() as tmp:
            # Without speaker_timeline -> omitted (legacy compat)
            legacy_props = build_render_props(
                episode_input=ep_input,
                normalized_timeline=timeline,
                final_audio_local_path=Path(tmp) / "final_audio.mp3",
                timestamps_local_path=Path(tmp) / "timestamps.json",
                audio_duration_sec=10.0,
                timestamps=ts_doc,
            )
            self.assertNotIn("speakerTimeline", legacy_props)

            # With verified speaker_timeline -> emitted cleanly
            with_spk = build_render_props(
                episode_input=ep_input,
                normalized_timeline=timeline,
                final_audio_local_path=Path(tmp) / "final_audio.mp3",
                timestamps_local_path=Path(tmp) / "timestamps.json",
                audio_duration_sec=10.0,
                timestamps=ts_doc,
                speaker_timeline=[
                    SpeakerTimelineSegment("pak_kumis", 0.1, 4.7, True),
                    SpeakerTimelineSegment("kiko", 5.0, 9.0, False),
                ],
            )
            self.assertEqual(
                with_spk["speakerTimeline"],
                [
                    {"speaker": "pak_kumis", "startSec": 0.1, "endSec": 4.7, "verified": True},
                    {"speaker": "kiko", "startSec": 5.0, "endSec": 9.0, "verified": False},
                ],
            )

        # LunaVault build_render_props never emits speakerTimeline even if passed
        luna_uri = f"storage://{DEFAULT_STORAGE_BUCKET}/lunavault/{EPISODE_ID}/audio/final_audio.mp3"
        luna_input = validate_episode_render_input(
            episode_id=EPISODE_ID,
            channel_id=CHANNEL_ID,
            channel_slug="lunavault",
            episode_number=11,
            status="rendering",
            audio_url=luna_uri,
            storyboard_json=_sample_storyboard(),
        )
        luna_tl = normalize_scene_timeline(luna_input.storyboard, 10.0)
        luna_ts = validate_timestamps_document(
            _sample_timestamps_doc(channel_slug="lunavault"),
            expected_episode_id=EPISODE_ID,
            expected_channel_slug="lunavault",
        )
        with tempfile.TemporaryDirectory() as tmp:
            luna_props = build_render_props(
                episode_input=luna_input,
                normalized_timeline=luna_tl,
                final_audio_local_path=Path(tmp) / "final_audio.mp3",
                timestamps_local_path=Path(tmp) / "timestamps.json",
                audio_duration_sec=10.0,
                timestamps=luna_ts,
                speaker_timeline=[SpeakerTimelineSegment("kiko", 0.1, 2.0, True)],
            )
        self.assertNotIn("speakerTimeline", luna_props)
        for s in luna_props["timeline"]:
            self.assertNotIn("visibleActors", s)

    # =========================================================================
    # Increment 3.6M-D-B — Ekko Speaker Timeline Handoff Contract & Prep Tests
    # =========================================================================

    def test_19_timestamps_speaker_segments_validation_matrix(self) -> None:
        base_distrik = _sample_timestamps_doc(channel_slug="distriklol")
        base_distrik["durationSec"] = 10.0

        # A.1 Distriklol valid speakerSegments
        valid_segments = [
            {"speaker": "pak_kumis", "startSec": 0.5, "endSec": 3.25, "verified": True},
            {"speaker": "kiko", "startSec": 3.5, "endSec": 6.8, "verified": True},
            {"speaker": "bara", "startSec": 7.0, "endSec": 9.95, "verified": True},
        ]
        doc_valid = validate_timestamps_document(
            {**base_distrik, "speakerSegments": valid_segments},
            expected_episode_id=EPISODE_ID,
            expected_channel_slug="distriklol",
        )
        self.assertIsNotNone(doc_valid.speaker_segments)
        assert doc_valid.speaker_segments is not None
        self.assertEqual(
            [s.to_dict() for s in doc_valid.speaker_segments],
            valid_segments,
        )

        # A.2 Distriklol without speakerSegments -> None (legacy)
        doc_absent = validate_timestamps_document(
            base_distrik,
            expected_episode_id=EPISODE_ID,
            expected_channel_slug="distriklol",
        )
        self.assertIsNone(doc_absent.speaker_segments)

        # A.3 Distriklol with speakerSegments: null -> None (legacy)
        doc_null = validate_timestamps_document(
            {**base_distrik, "speakerSegments": None},
            expected_episode_id=EPISODE_ID,
            expected_channel_slug="distriklol",
        )
        self.assertIsNone(doc_null.speaker_segments)

        # A.4–A.15 All invalid Distriklol speakerSegments must fail-closed with PermanentJobError
        invalid_distrik_cases: list[Any] = [
            [],  # A.4 empty array
            "not-a-list",  # wrong root type
            ["not-an-object"],  # wrong item type
            [{"speaker": "narrator", "startSec": 0.0, "endSec": 2.0, "verified": True}],  # A.5 narrator
            [{"speaker": "alien", "startSec": 0.0, "endSec": 2.0, "verified": True}],  # A.6 unknown speaker
            [{"speaker": "Pak Kumis", "startSec": 0.0, "endSec": 2.0, "verified": True}],  # alias rejected (no silent normalization)
            [{"speaker": "kiko", "startSec": 0.0, "endSec": 2.0, "verified": False}],  # A.7 verified: false
            [{"speaker": "kiko", "startSec": 0.0, "endSec": 2.0, "verified": 1}],  # A.8 verified: 1
            [{"speaker": "kiko", "endSec": 2.0, "verified": True}],  # A.9 missing startSec
            [{"speaker": "kiko", "startSec": 0.0, "verified": True}],  # A.9 missing endSec
            [{"speaker": "kiko", "startSec": True, "endSec": 2.0, "verified": True}],  # bool timestamp
            [{"speaker": "kiko", "startSec": float("nan"), "endSec": 2.0, "verified": True}],  # A.10 NaN
            [{"speaker": "kiko", "startSec": 0.0, "endSec": float("inf"), "verified": True}],  # A.10 Infinity
            [{"speaker": "kiko", "startSec": -0.1, "endSec": 2.0, "verified": True}],  # A.11 negative start
            [{"speaker": "kiko", "startSec": 2.0, "endSec": 2.0, "verified": True}],  # A.12 endSec == startSec
            [{"speaker": "kiko", "startSec": 3.0, "endSec": 2.0, "verified": True}],  # A.12 endSec < startSec
            [  # A.13 overlap
                {"speaker": "kiko", "startSec": 0.0, "endSec": 3.0, "verified": True},
                {"speaker": "bara", "startSec": 2.5, "endSec": 4.0, "verified": True},
            ],
            [  # A.14 out-of-order
                {"speaker": "kiko", "startSec": 4.0, "endSec": 6.0, "verified": True},
                {"speaker": "bara", "startSec": 1.0, "endSec": 2.0, "verified": True},
            ],
            [{"speaker": "kiko", "startSec": 0.0, "endSec": 10.5, "verified": True}],  # A.15 endSec > durationSec
        ]
        for bad_segs in invalid_distrik_cases:
            with self.assertRaises(PermanentJobError):
                validate_timestamps_document(
                    {**base_distrik, "speakerSegments": bad_segs},
                    expected_episode_id=EPISODE_ID,
                    expected_channel_slug="distriklol",
                )

        # A.16–A.18 LunaVault isolation
        base_luna = _sample_timestamps_doc(channel_slug="lunavault")
        base_luna["durationSec"] = 10.0
        self.assertIsNone(
            validate_timestamps_document(
                base_luna,
                expected_episode_id=EPISODE_ID,
                expected_channel_slug="lunavault",
            ).speaker_segments
        )
        self.assertIsNone(
            validate_timestamps_document(
                {**base_luna, "speakerSegments": None},
                expected_episode_id=EPISODE_ID,
                expected_channel_slug="lunavault",
            ).speaker_segments
        )
        with self.assertRaises(PermanentJobError):
            validate_timestamps_document(
                {**base_luna, "speakerSegments": valid_segments},
                expected_episode_id=EPISODE_ID,
                expected_channel_slug="lunavault",
            )

    def test_20_prepare_render_workspace_speaker_timeline_handoff(self) -> None:
        from worker.src.ekko.render_prep import prepare_render_workspace

        repo_assets_dir = Path(__file__).resolve().parents[2] / "assets"
        audio_key = f"distriklol/{EPISODE_ID}/audio/final_audio.mp3"
        ts_key = f"distriklol/{EPISODE_ID}/audio/timestamps.json"

        storyboard_with_visible = _sample_storyboard()
        storyboard_with_visible[0]["visibleActors"] = ["kiko", "pak_kumis", "bara"]

        ep_input = validate_episode_render_input(
            episode_id=EPISODE_ID,
            channel_id=CHANNEL_ID,
            channel_slug="distriklol",
            episode_number=9010,
            status="rendering",
            audio_url=f"storage://{DEFAULT_STORAGE_BUCKET}/{audio_key}",
            storyboard_json=storyboard_with_visible,
            style_type="hybrid_25d",
        )

        valid_segments = [
            {"speaker": "pak_kumis", "startSec": 0.4, "endSec": 2.1, "verified": True},
            {"speaker": "kiko", "startSec": 2.3, "endSec": 4.9, "verified": True},
        ]

        # B.1, B.2, B.6, B.7: Valid speakerSegments flows hydrate -> prepare -> render_props.json
        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp) / "work_valid"
            work_dir.mkdir(parents=True, exist_ok=True)
            ts_payload = {
                **_sample_timestamps_doc(channel_slug="distriklol"),
                "durationSec": 5.0,
                "voiceoverDurationSec": 5.0,
                "speakerSegments": valid_segments,
            }
            fake_sb = _FakeSupabaseClient(
                [],
                [],
                {
                    audio_key: b"FAKE-MP3-BYTES",
                    ts_key: json.dumps(ts_payload).encode("utf-8"),
                },
            )
            hydrated = hydrate_marika_artifacts(
                fake_sb,
                episode_input=ep_input,
                work_dir=work_dir,
                subprocess_runner=_fake_audio_ffprobe_runner(duration=5.0),
            )
            prepared = prepare_render_workspace(
                episode_input=ep_input,
                hydrated_artifacts=hydrated,
                work_dir=work_dir,
                assets_dir=repo_assets_dir,
            )
            written_props = json.loads(prepared.render_props_path.read_text(encoding="utf-8"))
            self.assertEqual(written_props["schemaVersion"], 1)
            self.assertEqual(written_props["speakerTimeline"], valid_segments)
            self.assertEqual(
                written_props["timeline"][0]["visibleActors"],
                ["kiko", "pak_kumis", "bara"],
            )
            self.assertIn("visibleActorAssets", written_props["timeline"][0]["assets"])

        # B.3 & B.4: Legacy without speakerSegments and explicit null -> omitted from render_props.json
        for extra_ts in ({}, {"speakerSegments": None}):
            with tempfile.TemporaryDirectory() as tmp:
                work_dir = Path(tmp) / "work_legacy"
                work_dir.mkdir(parents=True, exist_ok=True)
                ts_payload = {
                    **_sample_timestamps_doc(channel_slug="distriklol"),
                    "durationSec": 5.0,
                    "voiceoverDurationSec": 5.0,
                    **extra_ts,
                }
                fake_sb = _FakeSupabaseClient(
                    [],
                    [],
                    {
                        audio_key: b"FAKE-MP3-BYTES",
                        ts_key: json.dumps(ts_payload).encode("utf-8"),
                    },
                )
                hydrated = hydrate_marika_artifacts(
                    fake_sb,
                    episode_input=ep_input,
                    work_dir=work_dir,
                    subprocess_runner=_fake_audio_ffprobe_runner(duration=5.0),
                )
                prepared = prepare_render_workspace(
                    episode_input=ep_input,
                    hydrated_artifacts=hydrated,
                    work_dir=work_dir,
                    assets_dir=repo_assets_dir,
                )
                written_props = json.loads(prepared.render_props_path.read_text(encoding="utf-8"))
                self.assertEqual(written_props["schemaVersion"], 1)
                self.assertNotIn("speakerTimeline", written_props)

        # B.5: FFprobe audio duration shorter than speakerSegment endSec -> PermanentJobError, zero render_props.json
        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp) / "work_invalid_dur"
            work_dir.mkdir(parents=True, exist_ok=True)
            ts_payload = {
                **_sample_timestamps_doc(channel_slug="distriklol"),
                "durationSec": 6.0,
                "voiceoverDurationSec": 6.0,
                "speakerSegments": [
                    {"speaker": "kiko", "startSec": 0.5, "endSec": 5.8, "verified": True}
                ],
            }
            fake_sb = _FakeSupabaseClient(
                [],
                [],
                {
                    audio_key: b"FAKE-MP3-BYTES",
                    ts_key: json.dumps(ts_payload).encode("utf-8"),
                },
            )
            hydrated = hydrate_marika_artifacts(
                fake_sb,
                episode_input=ep_input,
                work_dir=work_dir,
                subprocess_runner=_fake_audio_ffprobe_runner(duration=4.5),
            )
            with self.assertRaises(PermanentJobError):
                prepare_render_workspace(
                    episode_input=ep_input,
                    hydrated_artifacts=hydrated,
                    work_dir=work_dir,
                    assets_dir=repo_assets_dir,
                )
            self.assertFalse((work_dir / "render_props.json").exists())


if __name__ == "__main__":
    unittest.main()
