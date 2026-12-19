"""Offline unit tests for Milestone 2.3.6 Step 2B — Ekko Production Render Handler.

100% offline: zero live Remotion/Chromium/FFmpeg calls and zero network calls.
Uses in-memory Supabase DB/Storage/RPC simulators mirroring Migration 004 + 005.
"""

from __future__ import annotations

import json
import subprocess
import tempfile
import threading
import unittest
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from worker.src.config import WorkerConfig
from worker.src.dispatcher import JobDispatcher, JobExecutionContext
from worker.src.ekko import (
    create_ekko_render_handler,
    resolve_composition_id_for_channel,
    validate_production_video_metadata,
)
from worker.src.ekko.video_probe import VideoProbeMetadata
from worker.src.errors import (
    JobTimeoutError,
    LeaseLostError,
    PermanentJobError,
    RetryableJobError,
)
from worker.src.poller import WorkerPoller
from worker.src.supabase_queue import ClaimedJob, WorkerQueueClient

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
REAL_ASSETS_DIR = REPO_ROOT / "assets"
REAL_VIDEO_DIR = REPO_ROOT / "video"

EPISODE_ID = "77777777-7777-4777-8777-777777777777"
CHANNEL_ID_DISTRIK = "11111111-1111-4111-8111-111111111111"
CHANNEL_ID_LUNA = "22222222-2222-4222-8222-222222222222"
JOB_ID = "99999999-9999-4999-8999-999999999999"


@dataclass
class _FakeResponse:
    data: Any = None
    error: dict[str, str] | None = None


class _FakeTableQuery:
    def __init__(self, rows: list[dict[str, Any]]) -> None:
        self._rows = rows
        self._filters: list[tuple[str, Any]] = []

    def select(self, _cols: str) -> "_FakeTableQuery":
        return self

    def eq(self, col: str, val: Any) -> "_FakeTableQuery":
        self._filters.append((col, val))
        return self

    def execute(self) -> _FakeResponse:
        matched = [
            row
            for row in self._rows
            if all(row.get(c) == v for c, v in self._filters)
        ]
        return _FakeResponse(data=matched)


class _FakeStorageBucket:
    def __init__(self, store: dict[str, bytes], parent: "_FakeSupabase") -> None:
        self._store = store
        self._parent = parent

    def download(self, key: str) -> bytes:
        if key not in self._store:
            raise FileNotFoundError(f"Not found: {key}")
        return self._store[key]

    def upload(
        self,
        *,
        path: str,
        file: bytes,
        file_options: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        self._parent.upload_calls.append(
            {"path": path, "size": len(file), "options": dict(file_options or {})}
        )
        if self._parent.upload_error is not None:
            raise self._parent.upload_error
        self._store[path] = file
        return {"Key": path}


class _FakeStorage:
    def __init__(self, store: dict[str, bytes], parent: "_FakeSupabase") -> None:
        self._store = store
        self._parent = parent

    def from_(self, _bucket: str) -> _FakeStorageBucket:
        return _FakeStorageBucket(self._store, self._parent)


class _FakeRpcCall:
    def __init__(self, fn) -> None:
        self._fn = fn

    def execute(self) -> _FakeResponse:
        return self._fn()


class _FakeSupabase:
    """In-memory simulator of Supabase tables, private Storage, and Migration 004/005 RPCs."""

    def __init__(self, channel_slug: str = "distriklol") -> None:
        self.channel_slug = channel_slug
        channel_id = (
            CHANNEL_ID_DISTRIK if channel_slug == "distriklol" else CHANNEL_ID_LUNA
        )
        style_type = (
            "hybrid_25d" if channel_slug == "distriklol" else "documentary_collage"
        )
        storyboard = (
            [
                {
                    "timeRange": "00:00-00:05",
                    "durationSec": 5.0,
                    "location": "Halaman depan rumah Kiko",
                    "character": "Kiko",
                    "expressionOrPose": "kaget melotot",
                    "camera": "Close-Up",
                    "highlightText": "LOH?!",
                }
            ]
            if channel_slug == "distriklol"
            else [
                {
                    "timeRange": "00:00-00:05",
                    "durationSec": 5.0,
                    "location": "Papan arsip gelap",
                    "character": "Sang Arsiparis",
                    "expressionOrPose": "memegang map arsip",
                    "camera": "Slow Zoom-In",
                    "highlightText": "BERKAS #007",
                }
            ]
        )

        self.audio_key = f"{channel_slug}/{EPISODE_ID}/audio/final_audio.mp3"
        self.ts_key = f"{channel_slug}/{EPISODE_ID}/audio/timestamps.json"
        self.video_key = f"{channel_slug}/{EPISODE_ID}/video/final_video.mp4"

        self.episodes: list[dict[str, Any]] = [
            {
                "id": EPISODE_ID,
                "channel_id": channel_id,
                "episode_number": 7,
                "status": "rendering",
                "audio_url": f"storage://curiohouse-media/{self.audio_key}",
                "video_url": None,
                "storyboard_json": storyboard,
            }
        ]
        self.channels: list[dict[str, Any]] = [
            {
                "id": channel_id,
                "slug": channel_slug,
                "style_type": style_type,
            }
        ]
        self.agent_states: dict[str, dict[str, Any]] = {
            "ekko": {"state": "on_fire", "current_episode_id": EPISODE_ID}
        }
        self.storage_objects: dict[str, bytes] = {
            self.audio_key: b"ID3-fake-mp3-audio-payload",
            self.ts_key: json.dumps(
                {
                    "version": 1,
                    "episodeId": EPISODE_ID,
                    "channelSlug": channel_slug,
                    "voiceId": "id-ID-ArdiNeural",
                    "durationSec": 5.0,
                    "voiceoverDurationSec": 4.3,
                    "wordCount": 1,
                    "words": [
                        {
                            "word": "Halo",
                            "offsetTicks": 1_000_000,
                            "durationTicks": 5_000_000,
                            "startSec": 0.1,
                            "endSec": 0.6,
                            "durationSec": 0.5,
                        }
                    ],
                }
            ).encode("utf-8"),
        }
        self.storage = _FakeStorage(self.storage_objects, self)
        self.upload_calls: list[dict[str, Any]] = []
        self.upload_error: Exception | None = None
        self.rpc_calls: list[tuple[str, dict[str, Any]]] = []
        self.render_finalize_error: dict[str, str] | None = None
        self.render_finalize_exception: Exception | None = None
        self.job_claimed = False
        self.job_status = "running"
        self.job_locked_by: str | None = "worker-test-1"
        self.fail_calls: list[dict[str, Any]] = []

    def table(self, name: str) -> _FakeTableQuery:
        if name == "episodes":
            return _FakeTableQuery(self.episodes)
        if name == "channels":
            return _FakeTableQuery(self.channels)
        raise AssertionError(f"Unexpected table: {name}")

    def rpc(self, fn_name: str, params: dict[str, Any]) -> _FakeRpcCall:
        self.rpc_calls.append((fn_name, dict(params)))

        def _run() -> _FakeResponse:
            if fn_name == "worker_recover_stale_jobs":
                return _FakeResponse(
                    data={"requeued_count": 0, "failed_count": 0, "recovered_job_ids": []}
                )
            if fn_name in {"worker_claim_next_job", "worker_claim_heavy_job"}:
                if self.job_claimed:
                    return _FakeResponse(data=None)
                self.job_claimed = True
                ttl = int(params.get("p_lease_ttl_seconds") or 90)
                lease_exp = (datetime.now(timezone.utc) + timedelta(seconds=ttl)).isoformat()
                pinned_comp = resolve_composition_id_for_channel(
                    self.channel_slug,
                    distriklol_hybrid25d_enabled=bool(
                        params.get("p_distriklol_hybrid25d_enabled", False)
                    ),
                )
                return _FakeResponse(
                    data={
                        "id": JOB_ID,
                        "episode_id": EPISODE_ID,
                        "channel_slug": self.channel_slug,
                        "job_type": "render",
                        "payload_json": {},
                        "composition_id": pinned_comp,
                        "status": "running",
                        "locked_by": params["p_worker_id"],
                        "locked_at": "2026-11-29T12:00:00Z",
                        "heartbeat_at": "2026-11-29T12:00:00Z",
                        "attempts": 1,
                        "max_attempts": 3,
                        "fencing_token": 1,
                        "lease_expires_at": lease_exp,
                    }
                )
            if fn_name == "worker_claim_light_job":
                return _FakeResponse(data=None)
            if fn_name in {"worker_heartbeat_job", "worker_heartbeat_heavy_job"}:
                ttl = int(params.get("p_lease_ttl_seconds") or 90)
                lease_exp = (datetime.now(timezone.utc) + timedelta(seconds=ttl)).isoformat()
                return _FakeResponse(
                    data={
                        "job_id": JOB_ID,
                        "status": "running",
                        "locked_by": params["p_worker_id"],
                        "fencing_token": params.get("p_fencing_token", 1),
                        "lease_expires_at": lease_exp,
                    }
                )
            if fn_name == "worker_complete_render_job":
                if self.render_finalize_exception is not None:
                    raise self.render_finalize_exception
                if self.render_finalize_error is not None:
                    return _FakeResponse(error=self.render_finalize_error)
                self.episodes[0]["video_url"] = params["p_video_url"]
                self.episodes[0]["status"] = "waiting_final_approval"
                self.job_status = "completed"
                self.job_locked_by = None
                self.agent_states["ekko"]["state"] = "done"
                return _FakeResponse(
                    data={
                        "job_id": params["p_job_id"],
                        "episode_id": EPISODE_ID,
                        "job_type": "render",
                        "status": "completed",
                        "episode_status": "waiting_final_approval",
                        "video_url": params["p_video_url"],
                        "attempts": 1,
                    }
                )
            if fn_name == "worker_complete_job":
                raise AssertionError(
                    "worker_complete_job MUST NOT be called for render jobs!"
                )
            if fn_name in {"worker_fail_job", "worker_fail_heavy_job"}:
                self.fail_calls.append(dict(params))
                next_status = "queued" if params.get("p_retryable") else "failed"
                self.job_status = next_status
                return _FakeResponse(data={"job_id": JOB_ID, "status": next_status})
            if fn_name == "worker_report_quarantine":
                return _FakeResponse(
                    data={
                        "active_quarantine_id": params.get("p_quarantine_id"),
                        "active_quarantine_epoch": 1,
                    }
                )
            if fn_name == "worker_get_job_finalization_status":
                return _FakeResponse(data={"status": "not_found_or_mismatch"})
            raise AssertionError(f"Unexpected RPC: {fn_name}")

        return _FakeRpcCall(_run)


class _FakePopen:
    def __init__(
        self,
        cmd: list[str],
        *,
        exit_code: int = 0,
        write_output: bool = True,
        on_start=None,
        hang: bool = False,
        **_kwargs: Any,
    ) -> None:
        self.cmd = cmd
        self.pid = 424242
        self._exit_code = exit_code
        self._hang = hang
        self._terminated = False
        if on_start:
            on_start(cmd)
        if write_output and exit_code == 0 and not hang:
            out_path = Path(cmd[5])
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_bytes(b"\x00\x00\x00\x18ftypmp42fake-mp4-video-data")

    def poll(self) -> int | None:
        if self._terminated:
            return -1
        if self._hang:
            return None
        return self._exit_code

    def wait(self, timeout: float | None = None) -> int:
        return self._exit_code

    def terminate(self) -> None:
        self._terminated = True

    def kill(self) -> None:
        self._terminated = True


def _make_ffprobe_runner(
    *,
    video_codec: str = "h264",
    pix_fmt: str = "yuv420p",
    color_space: str = "bt709",
    width: int = 1080,
    height: int = 1920,
    fps: str = "30/1",
    video_duration: float = 5.02,
    audio_codec: str = "aac",
    sample_rate: str = "48000",
    audio_duration: float = 5.0,
):
    def _runner(cmd: list[str], **_kwargs: Any) -> subprocess.CompletedProcess[str]:
        target = str(cmd[-1]).lower()
        if target.endswith(".mp3"):
            payload = {
                "format": {"duration": str(audio_duration), "size": "12345", "bit_rate": "192000"},
                "streams": [
                    {
                        "codec_type": "audio",
                        "codec_name": "mp3",
                        "sample_rate": "24000",
                        "channels": 1,
                    }
                ],
            }
        else:
            payload = {
                "format": {"duration": str(video_duration), "size": "54321", "bit_rate": "2500000"},
                "streams": [
                    {
                        "codec_type": "video",
                        "codec_name": video_codec,
                        "width": width,
                        "height": height,
                        "pix_fmt": pix_fmt,
                        "color_space": color_space,
                        "avg_frame_rate": fps,
                        "r_frame_rate": fps,
                    },
                    {
                        "codec_type": "audio",
                        "codec_name": audio_codec,
                        "sample_rate": sample_rate,
                    },
                ],
            }
        return subprocess.CompletedProcess(cmd, 0, stdout=json.dumps(payload), stderr="")

    return _runner


def _make_config(temp_root: Path, **overrides: Any) -> WorkerConfig:
    base = dict(
        supabase_url="https://example.supabase.co",
        supabase_secret_key="secret-test-key",
        worker_id="worker-test-1",
        poll_interval_sec=0.05,
        heartbeat_interval_sec=0.05,
        lease_timeout_sec=300,
        job_timeout_sec=120.0,
        render_timeout_sec=90,
        render_concurrency=1,
        temp_root=temp_root,
        state_dir=temp_root / "_state",
        video_dir=REAL_VIDEO_DIR,
        assets_dir=REAL_ASSETS_DIR,
    )
    base.update(overrides)
    return WorkerConfig(**base)


_UNSET = object()


def _make_ctx(
    work_dir: Path,
    *,
    channel_slug: str = "distriklol",
    payload_json: Any = None,
    lease_lost: bool = False,
    composition_id: Any = _UNSET,
) -> JobExecutionContext:
    lease_ev = threading.Event()
    if lease_lost:
        lease_ev.set()
    resolved_comp: str | None
    if composition_id is _UNSET:
        resolved_comp = (
            "LunaVaultComposition"
            if channel_slug.strip().lower() == "lunavault"
            else "Distriklol"
        )
    else:
        resolved_comp = composition_id
    return JobExecutionContext(
        job=ClaimedJob(
            id=JOB_ID,
            episode_id=EPISODE_ID,
            channel_slug=channel_slug,
            job_type="render",
            payload_json={} if payload_json is None else payload_json,
            status="running",
            locked_by="worker-test-1",
            locked_at="2026-11-29T12:00:00Z",
            heartbeat_at="2026-11-29T12:00:00Z",
            attempts=1,
            max_attempts=3,
            composition_id=resolved_comp,
        ),
        work_dir=work_dir,
        lease_lost_event=lease_ev,
        shutdown_event=threading.Event(),
        log=lambda _line: None,
    )


class EkkoRenderHandlerTests(unittest.TestCase):
    def test_01_composition_resolver_and_config_default(self) -> None:
        self.assertEqual(resolve_composition_id_for_channel("distriklol"), "Distriklol")
        self.assertEqual(
            resolve_composition_id_for_channel("  LUNAVAULT "), "LunaVaultComposition"
        )
        for bad in ["", "   ", "unknown_channel", None]:
            with self.assertRaises(PermanentJobError):
                resolve_composition_id_for_channel(bad)  # type: ignore[arg-type]

    def test_02_successful_end_to_end_poller_flow_distriklol_and_lunavault(self) -> None:
        for slug, expected_comp in (
            ("distriklol", "Distriklol"),
            ("lunavault", "LunaVaultComposition"),
        ):
            with self.subTest(channel=slug):
                with tempfile.TemporaryDirectory() as tmp:
                    fake_sb = _FakeSupabase(channel_slug=slug)
                    cfg = _make_config(Path(tmp))
                    captured_cmds: list[list[str]] = []

                    def _popen(cmd: list[str], **kw: Any) -> _FakePopen:
                        captured_cmds.append(list(cmd))
                        return _FakePopen(cmd, **kw)

                    dispatcher = JobDispatcher(register_default_stubs=True)
                    dispatcher.register(
                        "render",
                        create_ekko_render_handler(
                            fake_sb,
                            cfg,
                            popen_factory=_popen,
                            subprocess_runner=_make_ffprobe_runner(),
                        ),
                    )
                    poller = WorkerPoller(
                        config=cfg,
                        queue=WorkerQueueClient(fake_sb),
                        dispatcher=dispatcher,
                    )
                    processed = poller.poll_once()
                    self.assertTrue(processed)
                    self.assertEqual(len(captured_cmds), 1)
                    self.assertIn(expected_comp, captured_cmds[0])
                    self.assertIn("--concurrency=1", captured_cmds[0])

                    expected_uri = f"storage://curiohouse-media/{fake_sb.video_key}"
                    self.assertEqual(fake_sb.episodes[0]["video_url"], expected_uri)
                    self.assertEqual(fake_sb.episodes[0]["status"], "waiting_final_approval")
                    self.assertEqual(fake_sb.job_status, "completed")
                    self.assertEqual(fake_sb.agent_states["ekko"]["state"], "done")
                    self.assertEqual(len(fake_sb.upload_calls), 1)
                    self.assertEqual(fake_sb.upload_calls[0]["path"], fake_sb.video_key)
                    self.assertEqual(
                        fake_sb.upload_calls[0]["options"].get("upsert"), "true"
                    )
                    # Atomic RPC called; generic worker_complete_job never called
                    rpc_names = [name for name, _ in fake_sb.rpc_calls]
                    self.assertIn("worker_complete_render_job", rpc_names)
                    self.assertNotIn("worker_complete_job", rpc_names)
                    # Temp work_dir cleaned up
                    self.assertEqual(list(Path(tmp).iterdir()), [])

    def test_03_invalid_payload_and_channel_mismatch_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            fake_sb = _FakeSupabase("distriklol")
            cfg = _make_config(Path(tmp))
            handler = create_ekko_render_handler(
                fake_sb,
                cfg,
                popen_factory=lambda cmd, **kw: _FakePopen(cmd, **kw),
                subprocess_runner=_make_ffprobe_runner(),
            )
            with self.assertRaises(PermanentJobError):
                handler(_make_ctx(Path(tmp), payload_json={"command": "rm -rf /"}))
            with self.assertRaises(PermanentJobError):
                handler(_make_ctx(Path(tmp), channel_slug="lunavault"))

    def test_04_missing_audio_or_timestamps_fails_permanently(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            fake_sb = _FakeSupabase("distriklol")
            del fake_sb.storage_objects[fake_sb.audio_key]
            cfg = _make_config(Path(tmp))
            handler = create_ekko_render_handler(
                fake_sb,
                cfg,
                popen_factory=lambda cmd, **kw: _FakePopen(cmd, **kw),
                subprocess_runner=_make_ffprobe_runner(),
            )
            with self.assertRaises(PermanentJobError):
                handler(_make_ctx(Path(tmp)))

            fake_sb2 = _FakeSupabase("distriklol")
            del fake_sb2.storage_objects[fake_sb2.ts_key]
            handler2 = create_ekko_render_handler(
                fake_sb2,
                cfg,
                popen_factory=lambda cmd, **kw: _FakePopen(cmd, **kw),
                subprocess_runner=_make_ffprobe_runner(),
            )
            with self.assertRaises(PermanentJobError):
                handler2(_make_ctx(Path(tmp)))

    def test_05_render_exit_failure_and_timeout_enforcement(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            fake_sb = _FakeSupabase("distriklol")
            cfg = _make_config(Path(tmp), job_timeout_sec=10.0, render_timeout_sec=100)
            handler_fail = create_ekko_render_handler(
                fake_sb,
                cfg,
                popen_factory=lambda cmd, **kw: _FakePopen(cmd, exit_code=1, **kw),
                subprocess_runner=_make_ffprobe_runner(),
            )
            with self.assertRaises(RetryableJobError):
                handler_fail(_make_ctx(Path(tmp)))

            killed: list[int] = []
            cfg_fast = _make_config(Path(tmp), job_timeout_sec=2.0, render_timeout_sec=100)
            handler_timeout = create_ekko_render_handler(
                fake_sb,
                cfg_fast,
                popen_factory=lambda cmd, **kw: _FakePopen(cmd, hang=True, **kw),
                tree_killer=lambda proc: (killed.append(proc.pid), proc.kill()),
                subprocess_runner=_make_ffprobe_runner(),
            )
            with self.assertRaises(JobTimeoutError):
                handler_timeout(_make_ctx(Path(tmp)))
            self.assertEqual(len(killed), 1)

    def test_06_strict_ffprobe_rejection_blocks_upload(self) -> None:
        bad_cases = [
            {"video_codec": "vp9"},
            {"pix_fmt": "yuv444p"},
            {"color_space": "smpte170m"},
            {"fps": "24/1"},
            {"audio_codec": "mp3"},
            {"video_duration": 7.5},  # > 0.5s diff vs 5.0s audio
        ]
        for overrides in bad_cases:
            with self.subTest(overrides=overrides):
                with tempfile.TemporaryDirectory() as tmp:
                    fake_sb = _FakeSupabase("distriklol")
                    cfg = _make_config(Path(tmp))
                    handler = create_ekko_render_handler(
                        fake_sb,
                        cfg,
                        popen_factory=lambda cmd, **kw: _FakePopen(cmd, **kw),
                        subprocess_runner=_make_ffprobe_runner(**overrides),
                    )
                    with self.assertRaises(PermanentJobError):
                        handler(_make_ctx(Path(tmp)))
                    self.assertEqual(fake_sb.upload_calls, [])

        # Direct unit check for oversized video
        with self.assertRaises(PermanentJobError):
            validate_production_video_metadata(
                VideoProbeMetadata(
                    duration_sec=5.0,
                    width=1080,
                    height=1920,
                    video_codec="h264",
                    pixel_format="yuv420p",
                    color_space="bt709",
                    frame_rate=30.0,
                    size_bytes=200_000_000,
                    has_video_stream=True,
                    has_audio_stream=True,
                    audio_codec="aac",
                    audio_sample_rate=48000,
                ),
                expected_audio_duration_sec=5.0,
            )

    def test_07_upload_failure_is_retryable(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            fake_sb = _FakeSupabase("distriklol")
            fake_sb.upload_error = RuntimeError("503 Service Unavailable")
            cfg = _make_config(Path(tmp))
            handler = create_ekko_render_handler(
                fake_sb,
                cfg,
                popen_factory=lambda cmd, **kw: _FakePopen(cmd, **kw),
                subprocess_runner=_make_ffprobe_runner(),
            )
            with self.assertRaises(RetryableJobError):
                handler(_make_ctx(Path(tmp)))

    def test_08_lease_lost_at_start_and_during_render_never_calls_fail_job(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            fake_sb = _FakeSupabase("distriklol")
            cfg = _make_config(Path(tmp))
            handler = create_ekko_render_handler(
                fake_sb,
                cfg,
                popen_factory=lambda cmd, **kw: _FakePopen(cmd, **kw),
                subprocess_runner=_make_ffprobe_runner(),
            )
            with self.assertRaises(LeaseLostError):
                handler(_make_ctx(Path(tmp), lease_lost=True))
            self.assertEqual(fake_sb.upload_calls, [])

        # Lease lost mid-render via poller -> process killed, no upload, no fail_job
        with tempfile.TemporaryDirectory() as tmp:
            fake_sb = _FakeSupabase("distriklol")
            cfg = _make_config(Path(tmp))
            killed: list[int] = []

            def _make_handler(sb: _FakeSupabase) -> Any:
                active_lease_lost: list[threading.Event] = []

                def _popen_and_lose_lease(cmd: list[str], **kw: Any) -> _FakePopen:
                    proc = _FakePopen(cmd, hang=True, **kw)
                    if active_lease_lost:
                        active_lease_lost[0].set()
                    return proc

                base = create_ekko_render_handler(
                    sb,
                    cfg,
                    popen_factory=_popen_and_lose_lease,
                    tree_killer=lambda proc: (killed.append(proc.pid), proc.kill()),
                    subprocess_runner=_make_ffprobe_runner(),
                )

                def _wrapped(ctx: JobExecutionContext) -> dict[str, Any]:
                    active_lease_lost.append(ctx.lease_lost_event)
                    return base(ctx)

                return _wrapped

            dispatcher = JobDispatcher(register_default_stubs=True)
            dispatcher.register("render", _make_handler(fake_sb))
            poller = WorkerPoller(
                config=cfg,
                queue=WorkerQueueClient(fake_sb),
                dispatcher=dispatcher,
            )
            self.assertTrue(poller.poll_once())
            self.assertEqual(len(killed), 1)
            self.assertEqual(fake_sb.upload_calls, [])
            self.assertEqual(fake_sb.fail_calls, [])

    def test_09_migration_005_rpc_error_mapping_and_no_auto_delete(self) -> None:
        cases = [
            ({"code": "P0409", "message": "CONFLICT_LEASE_LOST"}, "lease_lost"),
            ({"code": "P0409", "message": "CONFLICT_INVALID_RENDER_STATUS"}, "permanent"),
            ({"code": "22023", "message": "INVALID_COMPLETE_ARGS"}, "permanent"),
            ({"code": "22023", "message": "INVALID_VIDEO_URL"}, "permanent"),
            ({"code": "22023", "message": "INVALID_RESULT_JSON"}, "permanent"),
            ({"code": "P0002", "message": "EPISODE_NOT_FOUND"}, "permanent"),
            ({"code": "P0001", "message": "EKKO_STATE_NOT_FOUND"}, "permanent"),
            ({"code": "08006", "message": "connection_failure"}, "retryable"),
        ]
        for err_obj, expected_kind in cases:
            with self.subTest(error=err_obj["message"]):
                with tempfile.TemporaryDirectory() as tmp:
                    fake_sb = _FakeSupabase("distriklol")
                    fake_sb.render_finalize_error = err_obj
                    cfg = _make_config(Path(tmp))
                    dispatcher = JobDispatcher(register_default_stubs=True)
                    dispatcher.register(
                        "render",
                        create_ekko_render_handler(
                            fake_sb,
                            cfg,
                            popen_factory=lambda cmd, **kw: _FakePopen(cmd, **kw),
                            subprocess_runner=_make_ffprobe_runner(),
                        ),
                    )
                    poller = WorkerPoller(
                        config=cfg,
                        queue=WorkerQueueClient(fake_sb),
                        dispatcher=dispatcher,
                    )
                    self.assertTrue(poller.poll_once())
                    # Uploaded MP4 is NEVER auto-deleted on finalization error
                    self.assertIn(fake_sb.video_key, fake_sb.storage_objects)

                    if expected_kind == "lease_lost":
                        self.assertEqual(fake_sb.fail_calls, [])
                    elif expected_kind == "permanent":
                        self.assertEqual(len(fake_sb.fail_calls), 1)
                        self.assertFalse(fake_sb.fail_calls[0]["p_retryable"])
                    else:
                        self.assertEqual(len(fake_sb.fail_calls), 1)
                        self.assertTrue(fake_sb.fail_calls[0]["p_retryable"])

    def test_10_heartbeat_shutdown_safety_and_in_flight_coordination(self) -> None:
        import logging
        from worker.src.heartbeat import HeartbeatRunner

        # (1 & 2) stop() waits for an in-flight heartbeat and thread is guaranteed dead on return
        hb_entered = threading.Event()
        hb_release = threading.Event()
        events_log: list[str] = []

        class _SlowHeartbeatQueue:
            def heartbeat_job(self, job_id: str, worker_id: str) -> dict[str, Any]:
                events_log.append("hb_start")
                hb_entered.set()
                hb_release.wait(timeout=2.0)
                events_log.append("hb_end")
                return {"job_id": job_id, "status": "running"}

        hb = HeartbeatRunner(
            queue=_SlowHeartbeatQueue(),  # type: ignore[arg-type]
            job_id=JOB_ID,
            worker_id="worker-test-1",
            interval_sec=0.02,
            logger=logging.getLogger("test.hb"),
            stop_timeout_sec=2.0,
        )
        hb.start()
        self.assertTrue(hb_entered.wait(timeout=1.0))
        threading.Timer(0.12, hb_release.set).start()
        hb.stop()
        self.assertFalse(hb.is_alive)
        self.assertEqual(events_log, ["hb_start", "hb_end"])

        # (3) In-flight heartbeat finishes strictly BEFORE complete_render_job() starts
        with tempfile.TemporaryDirectory() as tmp:
            fake_sb = _FakeSupabase("distriklol")
            order: list[str] = []
            hb_started = threading.Event()
            hb_allow_finish = threading.Event()

            orig_rpc = fake_sb.rpc

            def _ordered_rpc(fn_name: str, params: dict[str, Any]) -> _FakeRpcCall:
                if fn_name in {"worker_heartbeat_job", "worker_heartbeat_heavy_job"}:
                    def _hb() -> _FakeResponse:
                        order.append("hb_start")
                        hb_started.set()
                        hb_allow_finish.wait(timeout=2.0)
                        order.append("hb_end")
                        lease_exp = (datetime.now(timezone.utc) + timedelta(seconds=90)).isoformat()
                        return _FakeResponse(
                            data={
                                "job_id": JOB_ID,
                                "status": "running",
                                "lease_expires_at": lease_exp,
                            }
                        )
                    return _FakeRpcCall(_hb)
                if fn_name == "worker_complete_render_job":
                    order.append("complete_render_job")
                return orig_rpc(fn_name, params)

            fake_sb.rpc = _ordered_rpc  # type: ignore[method-assign]
            cfg = _make_config(Path(tmp), heartbeat_interval_sec=0.02)

            def _wait_for_hb_handler(ctx: JobExecutionContext) -> dict[str, Any]:
                self.assertTrue(hb_started.wait(timeout=1.0))
                threading.Timer(0.1, hb_allow_finish.set).start()
                return {
                    "videoUrl": f"storage://curiohouse-media/{fake_sb.video_key}",
                    "compositionId": "Distriklol",
                }

            dispatcher = JobDispatcher(register_default_stubs=True)
            dispatcher.register("render", _wait_for_hb_handler)
            poller = WorkerPoller(
                config=cfg,
                queue=WorkerQueueClient(fake_sb),
                dispatcher=dispatcher,
                heartbeat_stop_timeout_sec=2.0,
            )
            self.assertTrue(poller.poll_once())
            self.assertEqual(order, ["hb_start", "hb_end", "complete_render_job"])

        # (4) Hung heartbeat thread failing stop() aborts finalization: NO complete_render_job, NO fail_job
        with tempfile.TemporaryDirectory() as tmp:
            fake_sb = _FakeSupabase("distriklol")
            hb_entered_hung = threading.Event()
            hb_unblock_cleanup = threading.Event()
            orig_rpc = fake_sb.rpc

            def _hung_hb_rpc(fn_name: str, params: dict[str, Any]) -> _FakeRpcCall:
                if fn_name in {"worker_heartbeat_job", "worker_heartbeat_heavy_job"}:
                    def _hung() -> _FakeResponse:
                        hb_entered_hung.set()
                        hb_unblock_cleanup.wait(timeout=5.0)
                        return _FakeResponse(data={"job_id": JOB_ID, "status": "running"})
                    return _FakeRpcCall(_hung)
                return orig_rpc(fn_name, params)

            fake_sb.rpc = _hung_hb_rpc  # type: ignore[method-assign]
            cfg = _make_config(Path(tmp), heartbeat_interval_sec=0.02)

            def _fast_render_handler(_ctx: JobExecutionContext) -> dict[str, Any]:
                self.assertTrue(hb_entered_hung.wait(timeout=1.0))
                return {
                    "videoUrl": f"storage://curiohouse-media/{fake_sb.video_key}",
                    "compositionId": "Distriklol",
                }

            dispatcher = JobDispatcher(register_default_stubs=True)
            dispatcher.register("render", _fast_render_handler)
            poller = WorkerPoller(
                config=cfg,
                queue=WorkerQueueClient(fake_sb),
                dispatcher=dispatcher,
                heartbeat_stop_timeout_sec=0.08,
            )
            try:
                self.assertTrue(poller.poll_once())
                rpc_names = [name for name, _ in fake_sb.rpc_calls]
                self.assertNotIn("worker_complete_render_job", rpc_names)
                self.assertNotIn("worker_complete_job", rpc_names)
                self.assertEqual(fake_sb.fail_calls, [])
            finally:
                hb_unblock_cleanup.set()

        # (5) Lease loss returned by in-flight heartbeat during stop() -> NO complete_render_job, NO fail_job
        with tempfile.TemporaryDirectory() as tmp:
            fake_sb = _FakeSupabase("distriklol")
            hb_entered_lost = threading.Event()
            hb_release_lost = threading.Event()
            orig_rpc = fake_sb.rpc

            def _lost_hb_rpc(fn_name: str, params: dict[str, Any]) -> _FakeRpcCall:
                if fn_name in {"worker_heartbeat_job", "worker_heartbeat_heavy_job"}:
                    def _lost() -> _FakeResponse:
                        hb_entered_lost.set()
                        hb_release_lost.wait(timeout=2.0)
                        return _FakeResponse(
                            error={"code": "P0409", "message": "CONFLICT_LEASE_LOST"}
                        )
                    return _FakeRpcCall(_lost)
                return orig_rpc(fn_name, params)

            fake_sb.rpc = _lost_hb_rpc  # type: ignore[method-assign]
            cfg = _make_config(Path(tmp), heartbeat_interval_sec=0.02)

            def _render_returns_while_hb_inflight(_ctx: JobExecutionContext) -> dict[str, Any]:
                self.assertTrue(hb_entered_lost.wait(timeout=1.0))
                threading.Timer(0.08, hb_release_lost.set).start()
                return {
                    "videoUrl": f"storage://curiohouse-media/{fake_sb.video_key}",
                    "compositionId": "Distriklol",
                }

            dispatcher = JobDispatcher(register_default_stubs=True)
            dispatcher.register("render", _render_returns_while_hb_inflight)
            poller = WorkerPoller(
                config=cfg,
                queue=WorkerQueueClient(fake_sb),
                dispatcher=dispatcher,
                heartbeat_stop_timeout_sec=2.0,
            )
            self.assertTrue(poller.poll_once())
            rpc_names = [name for name, _ in fake_sb.rpc_calls]
            self.assertNotIn("worker_complete_render_job", rpc_names)
            self.assertEqual(fake_sb.fail_calls, [])

    def test_11_audio_job_still_uses_worker_complete_job(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            rpc_called: list[str] = []

            class _AudioOnlyRpc:
                def __init__(self) -> None:
                    self.claimed = False

                def rpc(self, fn_name: str, params: dict[str, Any]) -> _FakeRpcCall:
                    rpc_called.append(fn_name)
                    if fn_name == "worker_recover_stale_jobs":
                        return _FakeRpcCall(
                            lambda: _FakeResponse(
                                data={"requeued_count": 0, "failed_count": 0, "recovered_job_ids": []}
                            )
                        )
                    if fn_name == "worker_claim_heavy_job":
                        return _FakeRpcCall(lambda: _FakeResponse(data=None))
                    if fn_name in {"worker_claim_next_job", "worker_claim_light_job"}:
                        if self.claimed:
                            return _FakeRpcCall(lambda: _FakeResponse(data=None))
                        self.claimed = True
                        return _FakeRpcCall(
                            lambda: _FakeResponse(
                                data={
                                    "id": JOB_ID,
                                    "episode_id": EPISODE_ID,
                                    "channel_slug": "distriklol",
                                    "job_type": "audio",
                                    "payload_json": {},
                                    "status": "running",
                                    "locked_by": params["p_worker_id"],
                                    "locked_at": "2026-11-29T12:00:00Z",
                                    "heartbeat_at": "2026-11-29T12:00:00Z",
                                    "attempts": 1,
                                    "max_attempts": 3,
                                }
                            )
                        )
                    if fn_name == "worker_complete_job":
                        return _FakeRpcCall(
                            lambda: _FakeResponse(
                                data={"job_id": JOB_ID, "status": "completed"}
                            )
                        )
                    if fn_name == "worker_complete_render_job":
                        raise AssertionError("Audio job MUST NOT call worker_complete_render_job!")
                    return _FakeRpcCall(lambda: _FakeResponse(data={}))

            cfg = _make_config(Path(tmp))
            dispatcher = JobDispatcher(register_default_stubs=True)
            dispatcher.register("audio", lambda _ctx: {"audioUrl": "storage://curiohouse-media/ok.mp3"})
            poller = WorkerPoller(
                config=cfg,
                queue=WorkerQueueClient(_AudioOnlyRpc()),  # type: ignore[arg-type]
                dispatcher=dispatcher,
            )
            self.assertTrue(poller.poll_once())
            self.assertIn("worker_complete_job", rpc_called)
            self.assertNotIn("worker_complete_render_job", rpc_called)

    def test_12_heartbeat_stops_before_fail_job_and_blocks_fail_on_shutdown_error(self) -> None:
        # (1) Retryable failure while heartbeat is in-flight -> heartbeat finishes strictly BEFORE fail_job()
        with tempfile.TemporaryDirectory() as tmp:
            fake_sb = _FakeSupabase("distriklol")
            order: list[str] = []
            hb_started = threading.Event()
            hb_release = threading.Event()
            orig_rpc = fake_sb.rpc

            def _ordered_fail_rpc(fn_name: str, params: dict[str, Any]) -> _FakeRpcCall:
                if fn_name in {"worker_heartbeat_job", "worker_heartbeat_heavy_job"}:
                    def _hb() -> _FakeResponse:
                        order.append("hb_start")
                        hb_started.set()
                        hb_release.wait(timeout=2.0)
                        order.append("hb_end")
                        lease_exp = (datetime.now(timezone.utc) + timedelta(seconds=90)).isoformat()
                        return _FakeResponse(
                            data={
                                "job_id": JOB_ID,
                                "status": "running",
                                "lease_expires_at": lease_exp,
                            }
                        )
                    return _FakeRpcCall(_hb)
                if fn_name in {"worker_fail_job", "worker_fail_heavy_job"}:
                    order.append("fail_job")
                return orig_rpc(fn_name, params)

            fake_sb.rpc = _ordered_fail_rpc  # type: ignore[method-assign]
            cfg = _make_config(Path(tmp), heartbeat_interval_sec=0.02)

            def _retryable_fail_handler(_ctx: JobExecutionContext) -> dict[str, Any]:
                self.assertTrue(hb_started.wait(timeout=1.0))
                threading.Timer(0.08, hb_release.set).start()
                raise RetryableJobError("transient error while heartbeat in-flight")

            dispatcher = JobDispatcher(register_default_stubs=True)
            dispatcher.register("render", _retryable_fail_handler)
            poller = WorkerPoller(
                config=cfg,
                queue=WorkerQueueClient(fake_sb),
                dispatcher=dispatcher,
                heartbeat_stop_timeout_sec=2.0,
            )
            self.assertTrue(poller.poll_once())
            self.assertEqual(order, ["hb_start", "hb_end", "fail_job"])
            self.assertEqual(len(fake_sb.fail_calls), 1)
            self.assertTrue(fake_sb.fail_calls[0]["p_retryable"])

        # (2 & 3) Heartbeat shutdown failure on retryable AND permanent error paths -> ZERO fail_job() calls
        for exc_to_raise in (
            RetryableJobError("retryable boom"),
            PermanentJobError("permanent boom"),
        ):
            with self.subTest(exc_type=type(exc_to_raise).__name__):
                with tempfile.TemporaryDirectory() as tmp:
                    fake_sb = _FakeSupabase("distriklol")
                    hb_entered = threading.Event()
                    hb_unblock = threading.Event()
                    orig_rpc = fake_sb.rpc

                    def _hung_rpc(fn_name: str, params: dict[str, Any]) -> _FakeRpcCall:
                        if fn_name in {"worker_heartbeat_job", "worker_heartbeat_heavy_job"}:
                            def _hung() -> _FakeResponse:
                                hb_entered.set()
                                hb_unblock.wait(timeout=5.0)
                                return _FakeResponse(data={"job_id": JOB_ID, "status": "running"})
                            return _FakeRpcCall(_hung)
                        return orig_rpc(fn_name, params)

                    fake_sb.rpc = _hung_rpc  # type: ignore[method-assign]
                    cfg = _make_config(Path(tmp), heartbeat_interval_sec=0.02)

                    def _failing_handler(
                        _ctx: JobExecutionContext, err: Exception = exc_to_raise
                    ) -> dict[str, Any]:
                        self.assertTrue(hb_entered.wait(timeout=1.0))
                        raise err

                    dispatcher = JobDispatcher(register_default_stubs=True)
                    dispatcher.register("render", _failing_handler)
                    poller = WorkerPoller(
                        config=cfg,
                        queue=WorkerQueueClient(fake_sb),
                        dispatcher=dispatcher,
                        heartbeat_stop_timeout_sec=0.08,
                    )
                    try:
                        self.assertTrue(poller.poll_once())
                        self.assertEqual(fake_sb.fail_calls, [])
                        rpc_names = [name for name, _ in fake_sb.rpc_calls]
                        self.assertNotIn("worker_complete_render_job", rpc_names)
                        self.assertNotIn("worker_complete_job", rpc_names)
                    finally:
                        hb_unblock.set()

    def test_13_poller_timeout_kills_render_blocks_upload_and_waits_before_cleanup(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            fake_sb = _FakeSupabase("distriklol")
            # Poller job_timeout_sec=0.25s fires while render subprocess is hanging
            cfg = _make_config(
                Path(tmp),
                job_timeout_sec=0.25,
                render_timeout_sec=60,
                heartbeat_interval_sec=0.05,
            )
            lifecycle: list[str] = []
            work_dir_existed_during_kill: list[bool] = []
            captured_work_dir: list[Path] = []

            def _popen(cmd: list[str], **kw: Any) -> _FakePopen:
                captured_work_dir.append(Path(cmd[5]).parent)
                lifecycle.append("render_started")
                return _FakePopen(cmd, hang=True, **kw)

            def _tree_killer(proc: Any) -> None:
                # Workspace MUST still exist while the render process is being terminated
                work_dir_existed_during_kill.append(
                    bool(captured_work_dir) and captured_work_dir[0].exists()
                )
                lifecycle.append("process_killed")
                proc.kill()

            dispatcher = JobDispatcher(register_default_stubs=True)
            dispatcher.register(
                "render",
                create_ekko_render_handler(
                    fake_sb,
                    cfg,
                    popen_factory=_popen,
                    tree_killer=_tree_killer,
                    subprocess_runner=_make_ffprobe_runner(),
                ),
            )
            poller = WorkerPoller(
                config=cfg,
                queue=WorkerQueueClient(fake_sb),
                dispatcher=dispatcher,
                heartbeat_stop_timeout_sec=2.0,
            )
            self.assertTrue(poller.poll_once())
            # Subprocess & child tree terminated
            self.assertEqual(lifecycle, ["render_started", "process_killed"])
            # Workspace was NOT cleaned up before render process exited
            self.assertEqual(work_dir_existed_during_kill, [True])
            # Workspace IS cleaned up cleanly after handler thread finished
            self.assertEqual(list(Path(tmp).iterdir()), [])
            # Zero upload after timeout
            self.assertEqual(fake_sb.upload_calls, [])
            # Reported as retryable timeout failure (after heartbeat stopped)
            self.assertEqual(len(fake_sb.fail_calls), 1)
            self.assertTrue(fake_sb.fail_calls[0]["p_retryable"])

    def test_14_fail_closed_process_tree_termination_windows_and_posix(self) -> None:
        from worker.src.ekko.remotion_runner import _default_terminate_process_tree
        from worker.src.errors import ProcessTerminationError

        class _MockProc:
            def __init__(
                self,
                *,
                pid: int = 12345,
                die_on_taskkill: bool = False,
                die_on_terminate: bool = False,
                die_on_kill: bool = False,
                wait_raises_timeout: bool = False,
            ) -> None:
                self.pid = pid
                self.alive = True
                self.die_on_taskkill = die_on_taskkill
                self.die_on_terminate = die_on_terminate
                self.die_on_kill = die_on_kill
                self.wait_raises_timeout = wait_raises_timeout
                self.terminated_called = False
                self.killed_called = False

            def poll(self) -> int | None:
                return None if self.alive else -1

            def wait(self, timeout: float | None = None) -> int:
                if self.wait_raises_timeout or self.alive:
                    raise subprocess.TimeoutExpired("node", timeout or 1.0)
                return -1

            def terminate(self) -> None:
                self.terminated_called = True
                if self.die_on_terminate:
                    self.alive = False

            def kill(self) -> None:
                self.killed_called = True
                if self.die_on_kill:
                    self.alive = False

        # (1) Windows taskkill succeeds and entire tree stops
        p1 = _MockProc(die_on_taskkill=True)

        def _tk_ok(cmd: list[str], **_kw: Any) -> subprocess.CompletedProcess[str]:
            if p1.die_on_taskkill:
                p1.alive = False
            return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

        _default_terminate_process_tree(
            p1,
            os_name="nt",
            subprocess_runner=_tk_ok,
            child_pids_provider=lambda _pid: [],
        )
        self.assertFalse(p1.alive)

        # (2) Windows taskkill fails -> fallback terminate/kill succeeds
        p2 = _MockProc(die_on_kill=True)
        _default_terminate_process_tree(
            p2,
            os_name="nt",
            subprocess_runner=lambda cmd, **_kw: subprocess.CompletedProcess(cmd, 1, "", ""),
            child_pids_provider=lambda _pid: [],
        )
        self.assertTrue(p2.terminated_called)
        self.assertTrue(p2.killed_called)
        self.assertFalse(p2.alive)

        # (3) Windows parent stopped, but child process STILL alive -> fail-closed ProcessTerminationError
        p3 = _MockProc(die_on_taskkill=True)
        p3.alive = False
        child_tk_calls: list[list[str]] = []

        def _tk_child(cmd: list[str], **_kw: Any) -> subprocess.CompletedProcess[str]:
            child_tk_calls.append(list(cmd))
            return subprocess.CompletedProcess(cmd, 1, "", "")

        with self.assertRaises(ProcessTerminationError):
            _default_terminate_process_tree(
                p3,
                os_name="nt",
                subprocess_runner=_tk_child,
                child_pids_provider=lambda _pid: [55555],
            )
        self.assertTrue(any("55555" in c for c in child_tk_calls))

        # (4) Final proc.wait() timeout / unkillable parent -> fail-closed ProcessTerminationError
        p4 = _MockProc(wait_raises_timeout=True)
        with self.assertRaises(ProcessTerminationError):
            _default_terminate_process_tree(
                p4,
                os_name="nt",
                subprocess_runner=lambda cmd, **_kw: subprocess.CompletedProcess(cmd, 1, "", ""),
                child_pids_provider=lambda _pid: [],
            )

        # (5) POSIX SIGTERM fails to stop group -> escalates to SIGKILL & verifies group dead
        p5 = _MockProc(pid=22222)
        group_alive = {"v": True}
        signals_sent: list[int] = []

        def _fake_killpg(pgid: int, sig: int) -> None:
            if sig == 0:
                if not group_alive["v"]:
                    raise ProcessLookupError()
                return
            signals_sent.append(sig)
            if sig == 9:
                p5.alive = False
                group_alive["v"] = False

        _default_terminate_process_tree(
            p5,
            os_name="posix",
            posix_getpgid=lambda pid: pid,
            posix_killpg=_fake_killpg,
        )
        self.assertIn(15, signals_sent)
        self.assertIn(9, signals_sent)
        self.assertFalse(p5.alive)

        # (5b) POSIX group STILL alive after SIGKILL -> fail-closed ProcessTerminationError
        p5b = _MockProc(pid=33333)
        with self.assertRaises(ProcessTerminationError):
            _default_terminate_process_tree(
                p5b,
                os_name="posix",
                posix_getpgid=lambda pid: pid,
                posix_killpg=lambda _pgid, _sig: None,
            )

    def test_15_failed_termination_preserves_workspace_and_blocks_upload(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            fake_sb = _FakeSupabase("distriklol")
            cfg = _make_config(
                Path(tmp),
                job_timeout_sec=0.25,
                render_timeout_sec=60,
                heartbeat_interval_sec=0.05,
            )
            captured_work_dir: list[Path] = []

            def _popen(cmd: list[str], **kw: Any) -> _FakePopen:
                captured_work_dir.append(Path(cmd[5]).parent)
                return _FakePopen(cmd, hang=True, **kw)

            # Broken tree_killer that fails to stop the process (proc.poll() stays None)
            def _failing_tree_killer(_proc: Any) -> None:
                return None

            dispatcher = JobDispatcher(register_default_stubs=True)
            dispatcher.register(
                "render",
                create_ekko_render_handler(
                    fake_sb,
                    cfg,
                    popen_factory=_popen,
                    tree_killer=_failing_tree_killer,
                    subprocess_runner=_make_ffprobe_runner(),
                ),
            )
            poller = WorkerPoller(
                config=cfg,
                queue=WorkerQueueClient(fake_sb),
                dispatcher=dispatcher,
                heartbeat_stop_timeout_sec=2.0,
            )
            self.assertTrue(poller.poll_once())
            # (6 & 7) Fail-closed: termination failure NOT treated as success, workspace preserved!
            self.assertEqual(len(captured_work_dir), 1)
            self.assertTrue(captured_work_dir[0].exists())
            # (8) Zero Storage upload, zero completion RPCs; marked terminally failed (retryable=False)
            self.assertEqual(fake_sb.upload_calls, [])
            rpc_names = [name for name, _ in fake_sb.rpc_calls]
            self.assertNotIn("worker_complete_render_job", rpc_names)
            self.assertNotIn("worker_complete_job", rpc_names)
            self.assertEqual(len(fake_sb.fail_calls), 1)
            self.assertFalse(fake_sb.fail_calls[0]["p_retryable"])
            self.assertIn(
                "WORKER_QUARANTINED_TERMINATION_FAILED",
                fake_sb.fail_calls[0]["p_error"],
            )
            self.assertEqual(fake_sb.job_status, "failed")
            # Worker entered quarantine with terminal_marked=True and refuses new jobs
            self.assertTrue(poller.is_quarantined)
            self.assertTrue(poller.shutdown_requested)
            qinfo = poller.quarantine_info
            self.assertIsNotNone(qinfo)
            assert qinfo is not None
            self.assertEqual(qinfo["job_id"], JOB_ID)
            self.assertEqual(qinfo["worker_id"], cfg.worker_id)
            self.assertEqual(qinfo["workspace"], str(captured_work_dir[0]))
            self.assertTrue(qinfo["terminal_marked"])
            self.assertTrue(bool(qinfo["reason"]))
            fake_sb.job_claimed = False
            self.assertFalse(poller.poll_once())

    def test_16_fix31_descendants_snapshot_errors_and_posix_group_fallback(self) -> None:
        from worker.src.ekko.remotion_runner import (
            _default_terminate_process_tree,
            _list_windows_child_pids,
        )
        from worker.src.errors import ProcessTerminationError

        # (1) Windows BFS collects direct child + grandchild + great-grandchild,
        #     filters out verified PID reuse (ctime < parent), and keeps unverifiable PIDs.
        snapshot_pairs = [
            (100, 1),    # parent
            (200, 100),  # direct child
            (300, 200),  # grandchild
            (400, 300),  # great-grandchild
            (500, 100),  # PID-reused process that predates parent
            (600, 999),  # unrelated process
        ]
        ctimes = {
            200: 1005,
            300: 1010,
            400: None,   # unverifiable -> conservatively kept
            500: 900,    # strictly earlier than parent (1000) -> filtered out
        }
        descendants = _list_windows_child_pids(
            100,
            min_creation_time=1000,
            snapshot_provider=lambda: snapshot_pairs,
            creation_time_provider=lambda pid: ctimes.get(pid),
        )
        self.assertEqual(descendants, [200, 300, 400])

        # (2) Snapshot failure raises ProcessTerminationError (never returns [])
        with self.assertRaises(ProcessTerminationError):
            _list_windows_child_pids(
                100,
                snapshot_provider=lambda: (_ for _ in ()).throw(
                    ProcessTerminationError("CreateToolhelp32Snapshot failed")
                ),
            )

        # (3) Enumeration failure inside _default_terminate_process_tree raises ProcessTerminationError
        class _DeadProc:
            pid = 100

            def poll(self) -> int:
                return 0

            def wait(self, timeout: float | None = None) -> int:
                return 0

            def terminate(self) -> None:
                pass

            def kill(self) -> None:
                pass

        with self.assertRaises(ProcessTerminationError):
            _default_terminate_process_tree(
                _DeadProc(),
                os_name="nt",
                child_pids_provider=lambda _p: (_ for _ in ()).throw(RuntimeError("enum crash")),
            )

        # (4) Parent dead, grandchild still alive after taskkill -> ProcessTerminationError
        with self.assertRaises(ProcessTerminationError):
            _default_terminate_process_tree(
                _DeadProc(),
                os_name="nt",
                subprocess_runner=lambda cmd, **_kw: subprocess.CompletedProcess(cmd, 1, "", ""),
                child_pids_provider=lambda _p: [300],
            )

        # (5) POSIX parent gone (getpgid raises ProcessLookupError), but known_pgid group still alive ->
        #     uses known_pgid, sends SIGTERM then SIGKILL, verifies dead
        group_state = {"alive": True}
        sent_sigs: list[tuple[int, int]] = []

        def _posix_killpg(pgid: int, sig: int) -> None:
            if sig == 0:
                if not group_state["alive"]:
                    raise ProcessLookupError()
                return
            sent_sigs.append((pgid, sig))
            if sig == 9:
                group_state["alive"] = False

        _default_terminate_process_tree(
            _DeadProc(),
            known_pgid=100,
            os_name="posix",
            posix_getpgid=lambda _pid: (_ for _ in ()).throw(ProcessLookupError()),
            posix_killpg=_posix_killpg,
        )
        self.assertEqual(sent_sigs, [(100, 15), (100, 9)])

        # (6) POSIX killpg(pgid, 0) raises unknown OSError -> conservatively treated as alive -> ProcessTerminationError
        with self.assertRaises(ProcessTerminationError):
            _default_terminate_process_tree(
                _DeadProc(),
                known_pgid=100,
                os_name="posix",
                posix_getpgid=lambda _pid: 100,
                posix_killpg=lambda _pgid, sig: (
                    (_ for _ in ()).throw(OSError("unexpected kernel error"))
                    if sig == 0
                    else None
                ),
            )

    def test_17_terminal_quarantine_lease_heartbeat_and_rpc_failure_matrix(self) -> None:
        from worker.src.errors import ProcessTerminationError

        # (A) ProcessTerminationError + lease already lost -> NO fail_job, still quarantined + workspace preserved
        with tempfile.TemporaryDirectory() as tmp:
            fake_sb = _FakeSupabase("distriklol")
            cfg = _make_config(Path(tmp))
            captured_dirs: list[Path] = []

            def _handler_lease_lost(ctx: JobExecutionContext) -> dict[str, Any]:
                captured_dirs.append(ctx.work_dir)
                ctx.lease_lost_event.set()
                raise ProcessTerminationError("child still alive after lease loss")

            dispatcher = JobDispatcher(register_default_stubs=True)
            dispatcher.register("render", _handler_lease_lost)
            poller = WorkerPoller(
                config=cfg,
                queue=WorkerQueueClient(fake_sb),
                dispatcher=dispatcher,
            )
            self.assertTrue(poller.poll_once())
            self.assertEqual(fake_sb.fail_calls, [])
            self.assertTrue(poller.is_quarantined)
            assert poller.quarantine_info is not None
            self.assertFalse(poller.quarantine_info["terminal_marked"])
            self.assertTrue(captured_dirs[0].exists())

        # (B) ProcessTerminationError + heartbeat.stop() fails -> NO fail_job, still quarantined + workspace preserved
        with tempfile.TemporaryDirectory() as tmp:
            fake_sb = _FakeSupabase("distriklol")
            hb_entered = threading.Event()
            hb_unblock = threading.Event()
            orig_rpc = fake_sb.rpc

            def _hung_hb_rpc(fn_name: str, params: dict[str, Any]) -> _FakeRpcCall:
                if fn_name in {"worker_heartbeat_job", "worker_heartbeat_heavy_job"}:
                    def _hung() -> _FakeResponse:
                        hb_entered.set()
                        hb_unblock.wait(timeout=5.0)
                        return _FakeResponse(data={"job_id": JOB_ID, "status": "running"})
                    return _FakeRpcCall(_hung)
                return orig_rpc(fn_name, params)

            fake_sb.rpc = _hung_hb_rpc  # type: ignore[method-assign]
            cfg = _make_config(Path(tmp), heartbeat_interval_sec=0.02)
            captured_dirs_b: list[Path] = []

            def _handler_term_err(ctx: JobExecutionContext) -> dict[str, Any]:
                captured_dirs_b.append(ctx.work_dir)
                self.assertTrue(hb_entered.wait(timeout=1.0))
                raise ProcessTerminationError("child stuck while heartbeat hung")

            dispatcher = JobDispatcher(register_default_stubs=True)
            dispatcher.register("render", _handler_term_err)
            poller = WorkerPoller(
                config=cfg,
                queue=WorkerQueueClient(fake_sb),
                dispatcher=dispatcher,
                heartbeat_stop_timeout_sec=0.08,
            )
            try:
                self.assertTrue(poller.poll_once())
                self.assertEqual(fake_sb.fail_calls, [])
                self.assertTrue(poller.is_quarantined)
                assert poller.quarantine_info is not None
                self.assertFalse(poller.quarantine_info["terminal_marked"])
                self.assertTrue(captured_dirs_b[0].exists())
            finally:
                hb_unblock.set()

        # (C) ProcessTerminationError + fail_job RPC fails -> worker STILL quarantined,
        #     terminal_marked=False (does not assume terminal), workspace preserved
        with tempfile.TemporaryDirectory() as tmp:
            fake_sb = _FakeSupabase("distriklol")
            orig_rpc = fake_sb.rpc

            def _failing_fail_rpc(fn_name: str, params: dict[str, Any]) -> _FakeRpcCall:
                if fn_name in {"worker_fail_job", "worker_fail_heavy_job"}:
                    return _FakeRpcCall(
                        lambda: _FakeResponse(error={"code": "08006", "message": "db_down"})
                    )
                return orig_rpc(fn_name, params)

            fake_sb.rpc = _failing_fail_rpc  # type: ignore[method-assign]
            cfg = _make_config(Path(tmp))
            captured_dirs_c: list[Path] = []

            def _handler_term_err_c(ctx: JobExecutionContext) -> dict[str, Any]:
                captured_dirs_c.append(ctx.work_dir)
                raise ProcessTerminationError("child stuck and fail_job RPC unavailable")

            dispatcher = JobDispatcher(register_default_stubs=True)
            dispatcher.register("render", _handler_term_err_c)
            poller = WorkerPoller(
                config=cfg,
                queue=WorkerQueueClient(fake_sb),
                dispatcher=dispatcher,
            )
            self.assertTrue(poller.poll_once())
            self.assertTrue(poller.is_quarantined)
            assert poller.quarantine_info is not None
            self.assertFalse(poller.quarantine_info["terminal_marked"])
            self.assertTrue(captured_dirs_c[0].exists())
            self.assertEqual(fake_sb.upload_calls, [])

        # (D) Terminal 'failed' job is NEVER requeued by Migration 004 worker_recover_stale_jobs
        #     (verified directly against FakeSupabaseRpcClient mirroring Migration 004 SQL)
        from worker.tests.test_worker_queue_and_poller import (
            EPISODE_ID as Q_EP_ID,
            FakeSupabaseRpcClient,
        )
        from datetime import timedelta

        q_sb = FakeSupabaseRpcClient()
        q_sb.episodes[Q_EP_ID]["status"] = "producing_audio"
        q_sb.episodes[Q_EP_ID]["audio_url"] = (
            f"storage://curiohouse-media/distriklol/{Q_EP_ID}/audio/final_audio.mp3"
        )
        q_sb.rpc(
            "worker_enqueue_job",
            {"p_episode_id": Q_EP_ID, "p_job_type": "render", "p_max_attempts": 3},
        ).execute()
        claimed = WorkerQueueClient(q_sb).claim_next_job("worker-A", ("render",))
        assert claimed is not None
        res = WorkerQueueClient(q_sb).fail_job(
            job_id=claimed.id,
            worker_id="worker-A",
            error="WORKER_QUARANTINED_TERMINATION_FAILED",
            retryable=False,
        )
        self.assertEqual(res["status"], "failed")
        q_sb.now = q_sb.now + timedelta(seconds=600)
        rec = WorkerQueueClient(q_sb).recover_stale_jobs(300)
        self.assertEqual(rec["requeued_count"], 0)
        self.assertIsNone(WorkerQueueClient(q_sb).claim_next_job("worker-B", ("render",)))


class WindowsProcessTreeOSIntegrationTests(unittest.TestCase):
    """Real OS-level Windows verification of 3-level process tree (Parent -> Child -> Grandchild)."""

    @unittest.skipUnless(
        __import__("os").name == "nt",
        "Windows-only real OS process tree test.",
    )
    def test_os_windows_job_object_and_descendant_termination(self) -> None:
        import ctypes
        import sys
        import time
        from worker.src.ekko.remotion_runner import (
            _WindowsJobObject,
            _default_terminate_process_tree,
            _get_windows_process_creation_time_from_handle,
            _list_windows_child_pids,
        )

        def _is_windows_pid_alive(target_pid: int) -> bool:
            kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
            kernel32.OpenProcess.restype = ctypes.c_void_p
            handle = kernel32.OpenProcess(0x1000, False, int(target_pid))
            if not handle:
                return False
            try:
                exit_code = ctypes.c_uint32(0)
                if not kernel32.GetExitCodeProcess(
                    ctypes.c_void_p(handle), ctypes.byref(exit_code)
                ):
                    return False
                return int(exit_code.value) == 259  # STILL_ACTIVE
            finally:
                kernel32.CloseHandle(ctypes.c_void_p(handle))

        # Real 3-level tree: Parent Python -> Child Python -> Grandchild Python (all sleep 60s)
        grandchild_code = "import time; time.sleep(60)"
        child_code = (
            "import os, subprocess, sys, time; "
            f"g = subprocess.Popen([sys.executable, '-c', {grandchild_code!r}]); "
            "print(f'{os.getpid()} {g.pid}', flush=True); "
            "time.sleep(60)"
        )
        parent_code = (
            "import subprocess, sys, time; "
            f"c = subprocess.Popen([sys.executable, '-c', {child_code!r}], stdout=subprocess.PIPE, text=True); "
            "line = c.stdout.readline().strip(); "
            "print(line, flush=True); "
            "time.sleep(60)"
        )

        proc = subprocess.Popen(
            [sys.executable, "-c", parent_code],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            creationflags=getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0),
        )
        job_obj = _WindowsJobObject()
        child_pid: int | None = None
        grandchild_pid: int | None = None
        try:
            self.assertTrue(job_obj.is_active)
            raw_handle = getattr(proc, "_handle", None)
            self.assertIsInstance(raw_handle, int)
            parent_ctime = _get_windows_process_creation_time_from_handle(int(raw_handle))
            self.assertIsNotNone(parent_ctime)
            self.assertTrue(job_obj.assign_process(int(raw_handle)))

            assert proc.stdout is not None
            pid_line = proc.stdout.readline().strip()
            proc.stdout.close()
            parts = pid_line.split()
            self.assertEqual(len(parts), 2, f"Expected '<child_pid> <grandchild_pid>', got: {pid_line!r}")
            child_pid = int(parts[0])
            grandchild_pid = int(parts[1])

            # Verify BOTH real child AND real grandchild are alive & discovered via Toolhelp32 BFS
            self.assertTrue(_is_windows_pid_alive(child_pid))
            self.assertTrue(_is_windows_pid_alive(grandchild_pid))
            live_descendants = _list_windows_child_pids(proc.pid, min_creation_time=parent_ctime)
            self.assertIn(child_pid, live_descendants)
            self.assertIn(grandchild_pid, live_descendants)

            # Terminate entire 3-level tree via real Job Object + taskkill + BFS verification
            _default_terminate_process_tree(
                proc,
                job_object=job_obj,
                parent_creation_time=parent_ctime,
            )

            # Verify parent, child, AND grandchild are genuinely dead on Windows OS
            self.assertIsNotNone(proc.poll())
            time.sleep(0.05)
            self.assertFalse(_is_windows_pid_alive(child_pid))
            self.assertFalse(_is_windows_pid_alive(grandchild_pid))
            remaining = _list_windows_child_pids(proc.pid, min_creation_time=parent_ctime)
            self.assertEqual(remaining, [])
        finally:
            job_obj.close()
            if proc.poll() is None:
                try:
                    subprocess.run(
                        ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                        shell=False,
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                        timeout=5.0,
                        check=False,
                    )
                except Exception:
                    pass
                try:
                    proc.kill()
                    proc.wait(timeout=5.0)
                except Exception:
                    pass
            for leftover_pid in (grandchild_pid, child_pid):
                if leftover_pid is not None and _is_windows_pid_alive(leftover_pid):
                    try:
                        subprocess.run(
                            ["taskkill", "/F", "/T", "/PID", str(leftover_pid)],
                            shell=False,
                            stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL,
                            timeout=5.0,
                            check=False,
                        )
                    except Exception:
                        pass


class TestStage3H71TimeoutAndStageTimings(unittest.TestCase):
    """Stage 3H.7.1: timeout configuration (1200s/1500s/concurrency=1) & stage timing logs."""

    def test_effective_render_timeout_respects_1200_and_1500_config(self) -> None:
        from worker.src.ekko.handler import _compute_effective_render_timeout

        with tempfile.TemporaryDirectory() as tmp:
            cfg = _make_config(
                Path(tmp),
                render_timeout_sec=1200,
                job_timeout_sec=1500.0,
                render_concurrency=1,
            )
            self.assertEqual(cfg.render_timeout_sec, 1200)
            self.assertEqual(cfg.job_timeout_sec, 1500.0)
            self.assertEqual(cfg.render_concurrency, 1)
            self.assertEqual(_compute_effective_render_timeout(cfg), 1200.0)

            # Still strictly caps below job_timeout - 30s if render_timeout exceeds it
            cfg_capped = _make_config(
                Path(tmp),
                render_timeout_sec=1600,
                job_timeout_sec=1500.0,
            )
            self.assertEqual(_compute_effective_render_timeout(cfg_capped), 1470.0)

    def test_stage_timings_logged_on_success_without_secrets(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            work_dir = tmp_path / "work"
            work_dir.mkdir()
            supabase = _FakeSupabase()
            cfg = _make_config(
                tmp_path,
                render_timeout_sec=1200,
                job_timeout_sec=1500.0,
                render_concurrency=1,
            )
            logs: list[str] = []
            ctx = _make_ctx(work_dir)
            ctx = JobExecutionContext(
                job=ctx.job,
                work_dir=ctx.work_dir,
                lease_lost_event=ctx.lease_lost_event,
                shutdown_event=ctx.shutdown_event,
                log=logs.append,
            )

            captured_popen_cmds: list[list[str]] = []

            def _fake_popen(cmd: list[str], **kwargs: Any) -> Any:
                return _FakePopen(cmd, on_start=captured_popen_cmds.append, **kwargs)

            handler = create_ekko_render_handler(
                supabase,
                cfg,
                popen_factory=_fake_popen,
                subprocess_runner=_make_ffprobe_runner(),
            )
            result = handler(ctx)
            self.assertEqual(result["compositionId"], "Distriklol")
            self.assertTrue(any("--concurrency=1" in arg for arg in captured_popen_cmds[0]))

            timing_lines = [line for line in logs if line.startswith("Ekko stage timings:")]
            self.assertEqual(len(timing_lines), 1)
            line = timing_lines[0]
            for stage in ("hydrate=", "prepare_workspace=", "remotion=", "probe=", "upload=", "total="):
                self.assertIn(stage, line)
                self.assertNotIn(f"{stage}n/a", line)
            self.assertNotIn("secret-test-key", line)

    def test_stage_timings_logged_on_remotion_timeout_preserving_exception(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            work_dir = tmp_path / "work"
            work_dir.mkdir()
            supabase = _FakeSupabase()
            cfg = _make_config(
                tmp_path,
                render_timeout_sec=1,
                job_timeout_sec=1500.0,
                render_concurrency=1,
            )
            logs: list[str] = []
            ctx = _make_ctx(work_dir)
            ctx = JobExecutionContext(
                job=ctx.job,
                work_dir=ctx.work_dir,
                lease_lost_event=ctx.lease_lost_event,
                shutdown_event=ctx.shutdown_event,
                log=logs.append,
            )

            from unittest import mock

            with mock.patch(
                "worker.src.ekko.handler.render_remotion_video",
                side_effect=JobTimeoutError("Remotion render timed out after 1200.0s."),
            ):
                handler = create_ekko_render_handler(
                    supabase,
                    cfg,
                    subprocess_runner=_make_ffprobe_runner(),
                )
                with self.assertRaises(JobTimeoutError) as err:
                    handler(ctx)
                self.assertIn("1200.0s", str(err.exception))

            timing_lines = [line for line in logs if line.startswith("Ekko stage timings:")]
            self.assertEqual(len(timing_lines), 1)
            line = timing_lines[0]
            self.assertNotIn("hydrate=n/a", line)
            self.assertNotIn("prepare_workspace=n/a", line)
            self.assertNotIn("remotion=n/a", line)
            self.assertIn("probe=n/a", line)
            self.assertIn("upload=n/a", line)
            self.assertNotIn("total=n/a", line)


class Hybrid25DRoutingAndFeatureFlagTests(unittest.TestCase):
    """Increment 3.6M-F-B — Feature flag parsing, composition routing, pinning & observability."""

    def _base_env(self, **extra: str) -> dict[str, str]:
        env = {
            "SUPABASE_URL": "https://example.supabase.co",
            "SUPABASE_SECRET_KEY": "secret-test-key",
            "WORKER_ID": "worker-flag-test",
        }
        env.update(extra)
        return env

    def test_01_flag_defaults_false_and_rejects_invalid_env_values(self) -> None:
        cfg_default = WorkerConfig.from_env(env=self._base_env())
        self.assertFalse(cfg_default.distriklol_hybrid25d_enabled)
        self.assertFalse(cfg_default.speaker_aware_synthesis_enabled)

        for raw in ("false", "0", "no", "off", "FALSE", ""):
            cfg = WorkerConfig.from_env(
                env=self._base_env(WORKER_DISTRIKLOL_HYBRID25D_ENABLED=raw)
            )
            self.assertFalse(cfg.distriklol_hybrid25d_enabled, f"Expected False for {raw!r}")

        for raw in ("true", "1", "yes", "on", "TRUE"):
            cfg = WorkerConfig.from_env(
                env=self._base_env(WORKER_DISTRIKLOL_HYBRID25D_ENABLED=raw)
            )
            self.assertTrue(cfg.distriklol_hybrid25d_enabled, f"Expected True for {raw!r}")

        for bad in ("maybe", "2", "hybrid", "enabled"):
            with self.assertRaises(ValueError):
                WorkerConfig.from_env(
                    env=self._base_env(WORKER_DISTRIKLOL_HYBRID25D_ENABLED=bad)
                )

    def test_02_flags_are_independent(self) -> None:
        cfg_a = WorkerConfig.from_env(
            env=self._base_env(
                WORKER_DISTRIKLOL_HYBRID25D_ENABLED="true",
                WORKER_SPEAKER_AWARE_SYNTHESIS_ENABLED="false",
            )
        )
        self.assertTrue(cfg_a.distriklol_hybrid25d_enabled)
        self.assertFalse(cfg_a.speaker_aware_synthesis_enabled)

        cfg_b = WorkerConfig.from_env(
            env=self._base_env(
                WORKER_DISTRIKLOL_HYBRID25D_ENABLED="false",
                WORKER_SPEAKER_AWARE_SYNTHESIS_ENABLED="true",
            )
        )
        self.assertFalse(cfg_b.distriklol_hybrid25d_enabled)
        self.assertTrue(cfg_b.speaker_aware_synthesis_enabled)

    def test_03_composition_routing_matrix_and_fail_closed(self) -> None:
        from worker.src.ekko.contracts import (
            CHANNEL_COMPOSITION_MAP,
            DISTRIKLOL_HYBRID25D_COMPOSITION_ID,
        )

        # Default map must stay legacy
        self.assertEqual(CHANNEL_COMPOSITION_MAP["distriklol"], "Distriklol")
        self.assertEqual(CHANNEL_COMPOSITION_MAP["lunavault"], "LunaVaultComposition")
        self.assertEqual(DISTRIKLOL_HYBRID25D_COMPOSITION_ID, "DistriklolHybrid25D")

        # Distriklol OFF vs ON
        self.assertEqual(resolve_composition_id_for_channel("distriklol"), "Distriklol")
        self.assertEqual(
            resolve_composition_id_for_channel(
                "distriklol", distriklol_hybrid25d_enabled=False
            ),
            "Distriklol",
        )
        self.assertEqual(
            resolve_composition_id_for_channel(
                "distriklol", distriklol_hybrid25d_enabled=True
            ),
            "DistriklolHybrid25D",
        )

        # LunaVault never routed to Hybrid 2.5D
        self.assertEqual(
            resolve_composition_id_for_channel(
                "lunavault", distriklol_hybrid25d_enabled=False
            ),
            "LunaVaultComposition",
        )
        self.assertEqual(
            resolve_composition_id_for_channel(
                "lunavault", distriklol_hybrid25d_enabled=True
            ),
            "LunaVaultComposition",
        )

        # Unknown channel and non-bool flag fail closed
        for unknown in ("unknown", "other_channel", "", "   "):
            with self.assertRaises(PermanentJobError):
                resolve_composition_id_for_channel(
                    unknown, distriklol_hybrid25d_enabled=True
                )
        with self.assertRaises(PermanentJobError):
            resolve_composition_id_for_channel(
                "distriklol", distriklol_hybrid25d_enabled="true"  # type: ignore[arg-type]
            )

    def test_04_handler_distriklol_default_off_uses_legacy_and_logs_routing(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            work_dir = tmp_path / "work"
            work_dir.mkdir()
            supabase = _FakeSupabase(channel_slug="distriklol")
            cfg = _make_config(tmp_path)
            self.assertFalse(cfg.distriklol_hybrid25d_enabled)

            logs: list[str] = []
            base_ctx = _make_ctx(work_dir, channel_slug="distriklol", composition_id="Distriklol")
            ctx = JobExecutionContext(
                job=base_ctx.job,
                work_dir=base_ctx.work_dir,
                lease_lost_event=base_ctx.lease_lost_event,
                shutdown_event=base_ctx.shutdown_event,
                log=logs.append,
            )

            captured_cmds: list[list[str]] = []

            def _fake_popen(cmd: list[str], **kwargs: Any) -> Any:
                return _FakePopen(cmd, on_start=captured_cmds.append, **kwargs)

            handler = create_ekko_render_handler(
                supabase,
                cfg,
                popen_factory=_fake_popen,
                subprocess_runner=_make_ffprobe_runner(),
            )
            result = handler(ctx)

            self.assertEqual(result["compositionId"], "Distriklol")
            self.assertFalse(result["hybrid25dEnabled"])
            self.assertIn("Distriklol", captured_cmds[0])
            self.assertNotIn("DistriklolHybrid25D", captured_cmds[0])

            routing_logs = [l for l in logs if l.startswith("Ekko render routing pinned:")]
            self.assertEqual(len(routing_logs), 1)
            rlog = routing_logs[0]
            self.assertIn(f"episode_id={EPISODE_ID}", rlog)
            self.assertIn("channel_slug=distriklol", rlog)
            self.assertIn("composition_id=Distriklol", rlog)
            self.assertIn("hybrid25d_enabled=false", rlog)
            self.assertIn("speaker_aware_synthesis_enabled=false", rlog)
            self.assertNotIn("secret-test-key", rlog)

    def test_05_handler_distriklol_flag_on_routes_hybrid25d_and_pins_mid_job(self) -> None:
        import os

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            work_dir = tmp_path / "work"
            work_dir.mkdir()
            supabase = _FakeSupabase(channel_slug="distriklol")
            cfg = _make_config(
                tmp_path,
                distriklol_hybrid25d_enabled=True,
                speaker_aware_synthesis_enabled=False,
            )

            logs: list[str] = []
            base_ctx = _make_ctx(
                work_dir,
                channel_slug="distriklol",
                composition_id="DistriklolHybrid25D",
            )
            ctx = JobExecutionContext(
                job=base_ctx.job,
                work_dir=base_ctx.work_dir,
                lease_lost_event=base_ctx.lease_lost_event,
                shutdown_event=base_ctx.shutdown_event,
                log=logs.append,
            )

            captured_cmds: list[list[str]] = []
            prev_env = os.environ.get("WORKER_DISTRIKLOL_HYBRID25D_ENABLED")

            def _fake_popen(cmd: list[str], **kwargs: Any) -> Any:
                # Mutate env mid-job to prove composition_id stays pinned
                os.environ["WORKER_DISTRIKLOL_HYBRID25D_ENABLED"] = "false"
                return _FakePopen(cmd, on_start=captured_cmds.append, **kwargs)

            try:
                handler = create_ekko_render_handler(
                    supabase,
                    cfg,
                    popen_factory=_fake_popen,
                    subprocess_runner=_make_ffprobe_runner(),
                )
                result = handler(ctx)
            finally:
                if prev_env is None:
                    os.environ.pop("WORKER_DISTRIKLOL_HYBRID25D_ENABLED", None)
                else:
                    os.environ["WORKER_DISTRIKLOL_HYBRID25D_ENABLED"] = prev_env

            self.assertEqual(result["compositionId"], "DistriklolHybrid25D")
            self.assertTrue(result["hybrid25dEnabled"])
            self.assertIn("DistriklolHybrid25D", captured_cmds[0])

            routing_logs = [l for l in logs if l.startswith("Ekko render routing pinned:")]
            self.assertEqual(len(routing_logs), 1)
            rlog = routing_logs[0]
            self.assertIn("composition_id=DistriklolHybrid25D", rlog)
            self.assertIn("hybrid25d_enabled=true", rlog)
            self.assertIn("speaker_aware_synthesis_enabled=false", rlog)

    def test_06_handler_lunavault_stays_lunavault_even_when_hybrid_flag_on(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            work_dir = tmp_path / "work"
            work_dir.mkdir()
            supabase = _FakeSupabase(channel_slug="lunavault")
            cfg = _make_config(tmp_path, distriklol_hybrid25d_enabled=True)

            captured_cmds: list[list[str]] = []

            def _fake_popen(cmd: list[str], **kwargs: Any) -> Any:
                return _FakePopen(cmd, on_start=captured_cmds.append, **kwargs)

            handler = create_ekko_render_handler(
                supabase,
                cfg,
                popen_factory=_fake_popen,
                subprocess_runner=_make_ffprobe_runner(),
            )
            result = handler(_make_ctx(work_dir, channel_slug="lunavault"))

            self.assertEqual(result["compositionId"], "LunaVaultComposition")
            self.assertIn("LunaVaultComposition", captured_cmds[0])
            self.assertNotIn("DistriklolHybrid25D", captured_cmds[0])


class DurableCompositionPinningTests(unittest.TestCase):
    """Increment 3.6M-F-C.2-B — Durable composition pinning unit tests."""

    def test_01_validate_pinned_composition_for_channel_matrix(self) -> None:
        from worker.src.ekko.contracts import validate_pinned_composition_for_channel

        self.assertEqual(
            validate_pinned_composition_for_channel("distriklol", "Distriklol"),
            "Distriklol",
        )
        self.assertEqual(
            validate_pinned_composition_for_channel("distriklol", "DistriklolHybrid25D"),
            "DistriklolHybrid25D",
        )
        self.assertEqual(
            validate_pinned_composition_for_channel("lunavault", "LunaVaultComposition"),
            "LunaVaultComposition",
        )

        # Channel mismatches & invalid/unknown values fail closed
        for channel, comp in (
            ("lunavault", "Distriklol"),
            ("lunavault", "DistriklolHybrid25D"),
            ("distriklol", "LunaVaultComposition"),
            ("distriklol", "UnknownComp"),
            ("distriklol", ""),
            ("distriklol", None),
            ("distriklol", 123),
            ("unknown_ch", "Distriklol"),
        ):
            with self.assertRaises(PermanentJobError, msg=f"Should fail for {channel}/{comp!r}"):
                validate_pinned_composition_for_channel(channel, comp)

    def test_02_parse_claimed_job_composition_id_validation(self) -> None:
        from worker.src.supabase_queue import _parse_claimed_job

        base = {
            "id": JOB_ID,
            "episode_id": EPISODE_ID,
            "channel_slug": "distriklol",
            "job_type": "render",
            "payload_json": {},
            "status": "running",
            "locked_by": "worker-1",
            "locked_at": "2026-12-19T00:00:00Z",
            "heartbeat_at": "2026-12-19T00:00:00Z",
            "attempts": 1,
            "max_attempts": 1,
            "fencing_token": 7,
        }
        # Legacy omitted key & explicit None -> None
        self.assertIsNone(_parse_claimed_job(dict(base)).composition_id)  # type: ignore[union-attr]
        self.assertIsNone(_parse_claimed_job({**base, "composition_id": None}).composition_id)  # type: ignore[union-attr]

        # Valid render pinned compositions
        for comp in ("Distriklol", "DistriklolHybrid25D", "LunaVaultComposition"):
            parsed = _parse_claimed_job({**base, "composition_id": comp})
            self.assertIsNotNone(parsed)
            self.assertEqual(parsed.composition_id, comp)  # type: ignore[union-attr]

        # Fail-closed on unknown, empty, non-string, or non-render with composition_id
        for bad in (
            {**base, "composition_id": "UnknownComp"},
            {**base, "composition_id": ""},
            {**base, "composition_id": 42},
            {**base, "job_type": "ai_text", "composition_id": "Distriklol"},
        ):
            with self.assertRaises(PermanentJobError):
                _parse_claimed_job(bad)

    def test_03_claim_heavy_job_forwards_hybrid_flag_and_rejects_non_bool(self) -> None:
        captured_calls: list[tuple[str, dict[str, Any]]] = []

        class _CaptureRpcClient:
            def rpc(self, fn_name: str, params: dict[str, Any]) -> Any:
                captured_calls.append((fn_name, dict(params)))
                return _FakeRpcCall(lambda: _FakeResponse(data=None))

        q = WorkerQueueClient(_CaptureRpcClient())  # type: ignore[arg-type]
        q.claim_heavy_job("w-1", ("render",), 90)
        q.claim_heavy_job("w-1", ("render",), 90, distriklol_hybrid25d_enabled=True)

        self.assertEqual(captured_calls[0][0], "worker_claim_heavy_job")
        self.assertIs(captured_calls[0][1]["p_distriklol_hybrid25d_enabled"], False)
        self.assertIs(captured_calls[1][1]["p_distriklol_hybrid25d_enabled"], True)

        with self.assertRaises(PermanentJobError):
            q.claim_heavy_job(
                "w-1", ("render",), 90, distriklol_hybrid25d_enabled="true"  # type: ignore[arg-type]
            )

    def test_04_handler_pinned_hybrid_wins_over_config_off_and_logs_override(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            work_dir = tmp_path / "work"
            work_dir.mkdir()
            supabase = _FakeSupabase(channel_slug="distriklol")
            # WorkerConfig has flag OFF, but job is durably pinned to Hybrid
            cfg = _make_config(tmp_path, distriklol_hybrid25d_enabled=False)

            logs: list[str] = []
            base_ctx = _make_ctx(work_dir, channel_slug="distriklol")
            pinned_job = ClaimedJob(
                **{**base_ctx.job.__dict__, "composition_id": "DistriklolHybrid25D"}
            )
            ctx = JobExecutionContext(
                job=pinned_job,
                work_dir=base_ctx.work_dir,
                lease_lost_event=base_ctx.lease_lost_event,
                shutdown_event=base_ctx.shutdown_event,
                log=logs.append,
            )

            captured_cmds: list[list[str]] = []

            def _fake_popen(cmd: list[str], **kwargs: Any) -> Any:
                return _FakePopen(cmd, on_start=captured_cmds.append, **kwargs)

            handler = create_ekko_render_handler(
                supabase,
                cfg,
                popen_factory=_fake_popen,
                subprocess_runner=_make_ffprobe_runner(),
            )
            result = handler(ctx)

            self.assertEqual(result["compositionId"], "DistriklolHybrid25D")
            self.assertEqual(result["compositionSource"], "job_durable_pin")
            self.assertTrue(result["hybrid25dEnabled"])
            self.assertIn("DistriklolHybrid25D", captured_cmds[0])

            rlog = next(l for l in logs if l.startswith("Ekko render routing pinned:"))
            self.assertIn("composition_source=job_durable_pin", rlog)
            self.assertIn("pinned_override_active=true", rlog)
            self.assertIn("worker_config_composition=Distriklol", rlog)

    def test_05_handler_pinned_legacy_wins_over_config_on_and_logs_override(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            work_dir = tmp_path / "work"
            work_dir.mkdir()
            supabase = _FakeSupabase(channel_slug="distriklol")
            # WorkerConfig has flag ON, but job is durably pinned to Legacy Distriklol
            cfg = _make_config(tmp_path, distriklol_hybrid25d_enabled=True)

            logs: list[str] = []
            base_ctx = _make_ctx(work_dir, channel_slug="distriklol")
            pinned_job = ClaimedJob(
                **{**base_ctx.job.__dict__, "composition_id": "Distriklol"}
            )
            ctx = JobExecutionContext(
                job=pinned_job,
                work_dir=base_ctx.work_dir,
                lease_lost_event=base_ctx.lease_lost_event,
                shutdown_event=base_ctx.shutdown_event,
                log=logs.append,
            )

            captured_cmds: list[list[str]] = []

            def _fake_popen(cmd: list[str], **kwargs: Any) -> Any:
                return _FakePopen(cmd, on_start=captured_cmds.append, **kwargs)

            handler = create_ekko_render_handler(
                supabase,
                cfg,
                popen_factory=_fake_popen,
                subprocess_runner=_make_ffprobe_runner(),
            )
            result = handler(ctx)

            self.assertEqual(result["compositionId"], "Distriklol")
            self.assertEqual(result["compositionSource"], "job_durable_pin")
            self.assertFalse(result["hybrid25dEnabled"])
            self.assertIn("Distriklol", captured_cmds[0])
            self.assertNotIn("DistriklolHybrid25D", captured_cmds[0])

            rlog = next(l for l in logs if l.startswith("Ekko render routing pinned:"))
            self.assertIn("pinned_override_active=true", rlog)
            self.assertIn("worker_config_composition=DistriklolHybrid25D", rlog)

    def test_06_handler_pinned_channel_mismatch_fails_closed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            work_dir = tmp_path / "work"
            work_dir.mkdir()
            supabase = _FakeSupabase(channel_slug="lunavault")
            cfg = _make_config(tmp_path, distriklol_hybrid25d_enabled=True)

            base_ctx = _make_ctx(work_dir, channel_slug="lunavault")
            bad_job = ClaimedJob(
                **{**base_ctx.job.__dict__, "composition_id": "DistriklolHybrid25D"}
            )
            ctx = JobExecutionContext(
                job=bad_job,
                work_dir=base_ctx.work_dir,
                lease_lost_event=base_ctx.lease_lost_event,
                shutdown_event=base_ctx.shutdown_event,
                log=lambda _msg: None,
            )

            called_render = False

            def _should_not_run(cmd: list[str], **kwargs: Any) -> Any:
                nonlocal called_render
                called_render = True
                return _FakePopen(cmd, **kwargs)

            handler = create_ekko_render_handler(
                supabase,
                cfg,
                popen_factory=_should_not_run,
                subprocess_runner=_make_ffprobe_runner(),
            )
            with self.assertRaises(PermanentJobError):
                handler(ctx)
            self.assertFalse(called_render)

    def test_07_missing_durable_pin_fails_closed_before_hydrate_stage_or_render(self) -> None:
        from unittest import mock

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            work_dir = tmp_path / "work"
            work_dir.mkdir()
            supabase = _FakeSupabase(channel_slug="distriklol")
            cfg = _make_config(tmp_path, distriklol_hybrid25d_enabled=True)
            ctx = _make_ctx(work_dir, channel_slug="distriklol", composition_id=None)

            handler = create_ekko_render_handler(
                supabase,
                cfg,
                subprocess_runner=_make_ffprobe_runner(),
            )
            with (
                mock.patch("worker.src.ekko.handler.resolve_composition_id_for_channel") as m_resolve,
                mock.patch("worker.src.ekko.handler.hydrate_marika_artifacts") as m_hydrate,
                mock.patch("worker.src.ekko.handler.prepare_render_workspace") as m_prepare,
                mock.patch("worker.src.ekko.handler.render_remotion_video") as m_render,
            ):
                with self.assertRaises(PermanentJobError) as err:
                    handler(ctx)
                self.assertIn("MISSING_DURABLE_COMPOSITION_PIN", str(err.exception))
                m_resolve.assert_not_called()
                m_hydrate.assert_not_called()
                m_prepare.assert_not_called()
                m_render.assert_not_called()


if __name__ == "__main__":
    unittest.main()
