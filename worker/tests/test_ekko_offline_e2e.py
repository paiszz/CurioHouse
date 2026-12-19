"""Controlled Offline E2E test harness for Milestone 2.3.6 Phase 3.2 (Ekko Render Pipeline).

Strict safety & isolation guarantees:
- NEVER instantiates a real Supabase client or touches remote DB/Storage.
- Installs a hard runtime guard blocking `create_supabase_worker_client` and `supabase.create_client`.
- Uses an isolated in-memory Supabase adapter mirroring Migration 004 + Migration 005 contracts.
- Never runs the production `main()` poller loop; executes single controlled jobs in isolated temp dirs.

Test suites:
1. `EkkoOfflineE2EFailureAndIsolationTests` (always runs offline, fast):
   - Verifies dispatcher integration (`build_worker_dispatcher`), all 8 failure paths,
     workspace cleanup vs quarantine preservation, process tree termination, and remote mutation guard.
2. `EkkoOfflineE2ERealRenderTests` (opt-in via `CURIOHOUSE_RUN_OFFLINE_E2E=1`):
   - Runs REAL FFmpeg audio fixture generation, REAL Remotion CLI (`concurrency=1`), and REAL FFprobe
     strict validation for BOTH `distriklol` (`Distriklol`) and `lunavault` (`LunaVaultComposition`),
     sequentially (never concurrently), capturing real render and resource telemetry.
"""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
import threading
import time
import unittest
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from unittest import mock

import worker.main as worker_main
import worker.src.supabase_queue as supabase_queue_mod
from worker.src.config import WorkerConfig
from worker.src.dispatcher import JobExecutionContext
from worker.src.ekko import (
    DEFAULT_STORAGE_BUCKET,
    create_ekko_render_handler,
    probe_video,
    validate_production_video_metadata,
)
from worker.src.ekko.remotion_runner import _list_windows_child_pids
from worker.src.errors import (
    LeaseLostError,
    PermanentJobError,
    ProcessTerminationError,
    RetryableJobError,
)
from worker.src.marika.ffmpeg_audio import probe_audio
from worker.src.poller import WorkerPoller
from worker.src.supabase_queue import WorkerQueueClient
from worker.src.temp_storage import build_media_storage_key

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
REAL_ASSETS_DIR = REPO_ROOT / "assets"
REAL_VIDEO_DIR = REPO_ROOT / "video"

DISTRIK_CHANNEL_ID = "11111111-1111-4111-8111-111111111111"
LUNA_CHANNEL_ID = "22222222-2222-4222-8222-222222222222"
DISTRIK_EPISODE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
LUNA_EPISODE_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
DISTRIK_JOB_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
LUNA_JOB_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"


def _block_remote_supabase(*_args: Any, **_kwargs: Any) -> Any:
    raise AssertionError(
        "REMOTE_SUPABASE_MUTATION_BLOCKED: Offline E2E harness must never create a real Supabase client."
    )


def _generate_real_mp3_fixture(
    dest_path: Path,
    *,
    duration_sec: float,
    frequency_hz: int = 440,
) -> tuple[bytes, float]:
    """Generates a genuine local MP3 audio file (44.1 kHz, 128 kbps) via local FFmpeg."""
    cmd = [
        "ffmpeg",
        "-y",
        "-f",
        "lavfi",
        "-i",
        f"sine=frequency={frequency_hz}:sample_rate=44100:duration={duration_sec:.2f}",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "128k",
        "-ar",
        "44100",
        str(dest_path),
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
    if res.returncode != 0 or not dest_path.is_file() or dest_path.stat().st_size <= 0:
        raise RuntimeError(f"Failed to generate local MP3 fixture: {res.stderr[:300]}")
    meta = probe_audio(dest_path)
    return dest_path.read_bytes(), meta.duration_sec


def _build_channel_fixture(
    channel_slug: str,
    *,
    audio_bytes: bytes,
    audio_duration_sec: float,
) -> dict[str, Any]:
    """Builds isolated channel-specific storyboard + timestamps consistent with `audio_duration_sec`."""
    if channel_slug == "distriklol":
        episode_id = DISTRIK_EPISODE_ID
        channel_id = DISTRIK_CHANNEL_ID
        job_id = DISTRIK_JOB_ID
        episode_number = 101
        style_type = "hybrid_25d"
        voice_id = "id-ID-ArdiNeural"
        d1 = round(audio_duration_sec / 3.0, 2)
        d2 = round(audio_duration_sec / 3.0, 2)
        d3 = round(max(0.5, audio_duration_sec - d1 - d2), 2)
        scenes = [
            {
                "timeRange": f"00:00-00:{d1:04.1f}",
                "durationSec": d1,
                "location": "Halaman depan rumah Kiko",
                "character": "Kiko",
                "expressionOrPose": "kaget melotot",
                "camera": "medium close-up",
                "highlightText": "LOH KOK BISA?!",
            },
            {
                "timeRange": f"00:{d1:04.1f}-00:{d1 + d2:04.1f}",
                "durationSec": d2,
                "location": "Trotoar Distrik",
                "character": "Bara",
                "expressionOrPose": "sarkas",
                "camera": "close-up",
                "highlightText": "YA BEGITULAH.",
            },
            {
                "timeRange": f"00:{d1 + d2:04.1f}-00:{audio_duration_sec:04.1f}",
                "durationSec": d3,
                "location": "Pos Penjagaan Distrik",
                "character": "Pak Kumis (Satpam)",
                "expressionOrPose": "jaga pos",
                "camera": "wide shot",
                "highlightText": "BAYAR PARKIR!",
            },
        ]
        words = [
            {"word": "LOH", "startSec": 0.10, "endSec": 0.55},
            {"word": "KOK", "startSec": 0.60, "endSec": 1.00},
            {"word": "BISA", "startSec": 1.05, "endSec": 1.55},
            {"word": "PARKIR", "startSec": 2.00, "endSec": min(2.80, audio_duration_sec - 0.1)},
        ]
    elif channel_slug == "lunavault":
        episode_id = LUNA_EPISODE_ID
        channel_id = LUNA_CHANNEL_ID
        job_id = LUNA_JOB_ID
        episode_number = 202
        style_type = "documentary_collage"
        voice_id = "id-ID-GadisNeural"
        d1 = round(audio_duration_sec / 2.0, 2)
        d2 = round(max(0.5, audio_duration_sec - d1), 2)
        scenes = [
            {
                "timeRange": f"00:00-00:{d1:04.1f}",
                "durationSec": d1,
                "location": "Ruang Arsip Gelap",
                "character": "Sang Arsiparis",
                "expressionOrPose": "memegang map arsip",
                "camera": "slow push-in",
                "highlightText": "BERKAS #202 DIBUKA",
            },
            {
                "timeRange": f"00:{d1:04.1f}-00:{audio_duration_sec:04.1f}",
                "durationSec": d2,
                "location": "Meja Investigasi",
                "character": "Sang Arsiparis",
                "expressionOrPose": "menunjuk papan bukti",
                "camera": "close-up",
                "highlightText": "KEBETULAN ATAU RAHASIA?",
            },
        ]
        words = [
            {"word": "BERKAS", "startSec": 0.10, "endSec": 0.65},
            {"word": "RAHASIA", "startSec": 0.75, "endSec": 1.45},
            {"word": "DIBUKA", "startSec": 1.65, "endSec": min(2.50, audio_duration_sec - 0.1)},
        ]
    else:
        raise ValueError(f"Unsupported channel_slug: {channel_slug}")

    formatted_words = [
        {
            "word": w["word"],
            "offsetTicks": int(round(w["startSec"] * 10_000_000)),
            "durationTicks": int(round((w["endSec"] - w["startSec"]) * 10_000_000)),
            "startSec": round(w["startSec"], 3),
            "endSec": round(w["endSec"], 3),
            "durationSec": round(w["endSec"] - w["startSec"], 3),
        }
        for w in words
    ]

    timestamps_doc = {
        "version": 1,
        "episodeId": episode_id,
        "channelSlug": channel_slug,
        "voiceId": voice_id,
        "durationSec": round(audio_duration_sec, 3),
        "voiceoverDurationSec": round(audio_duration_sec, 3),
        "wordCount": len(formatted_words),
        "words": formatted_words,
    }

    return {
        "channel_slug": channel_slug,
        "channel_id": channel_id,
        "episode_id": episode_id,
        "job_id": job_id,
        "episode_number": episode_number,
        "style_type": style_type,
        "scenes": scenes,
        "audio_bytes": audio_bytes,
        "audio_duration_sec": audio_duration_sec,
        "timestamps_doc": timestamps_doc,
    }


@dataclass
class _MockResp:
    data: Any = None
    error: dict[str, str] | None = None


class _MockTableQuery:
    def __init__(self, rows: list[dict[str, Any]]) -> None:
        self._rows = rows
        self._filters: list[tuple[str, Any]] = []

    def select(self, _cols: str) -> "_MockTableQuery":
        return self

    def eq(self, col: str, val: Any) -> "_MockTableQuery":
        self._filters.append((col, val))
        return self

    def execute(self) -> _MockResp:
        matched = [
            row for row in self._rows if all(row.get(c) == v for c, v in self._filters)
        ]
        return _MockResp(data=matched)


class _MockStorageBucket:
    def __init__(self, adapter: "OfflineSupabaseAdapter") -> None:
        self._adapter = adapter

    def download(self, key: str) -> bytes:
        self._adapter.download_calls.append(key)
        if key not in self._adapter.storage_objects:
            raise FileNotFoundError(f"Mock Storage object not found: {key}")
        return self._adapter.storage_objects[key]

    def upload(
        self,
        *,
        path: str,
        file: bytes,
        file_options: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        self._adapter.upload_calls.append(
            {"path": path, "size": len(file), "options": dict(file_options or {})}
        )
        if self._adapter.upload_error is not None:
            raise self._adapter.upload_error
        self._adapter.storage_objects[path] = file
        return {"Key": path}


class _MockStorage:
    def __init__(self, adapter: "OfflineSupabaseAdapter") -> None:
        self._adapter = adapter

    def from_(self, bucket: str) -> _MockStorageBucket:
        if bucket != DEFAULT_STORAGE_BUCKET:
            raise ValueError(f"Unexpected bucket: {bucket}")
        return _MockStorageBucket(self._adapter)


class _MockRpcCall:
    def __init__(self, fn) -> None:
        self._fn = fn

    def execute(self) -> _MockResp:
        return self._fn()


class OfflineSupabaseAdapter:
    """Strictly offline in-memory Supabase adapter mirroring Migration 004 & 005."""

    def __init__(self, fixture: dict[str, Any], worker_id: str = "worker-offline-e2e") -> None:
        self.fixture = fixture
        self.channel_slug = fixture["channel_slug"]
        self.episode_id = fixture["episode_id"]
        self.job_id = fixture["job_id"]
        self.worker_id = worker_id

        self.audio_key = build_media_storage_key(
            self.channel_slug, self.episode_id, "final_audio"
        )
        self.ts_key = build_media_storage_key(
            self.channel_slug, self.episode_id, "timestamps"
        )
        self.expected_video_key = build_media_storage_key(
            self.channel_slug, self.episode_id, "final_video"
        )
        self.expected_video_uri = f"storage://{DEFAULT_STORAGE_BUCKET}/{self.expected_video_key}"

        self.episodes: list[dict[str, Any]] = [
            {
                "id": self.episode_id,
                "channel_id": fixture["channel_id"],
                "episode_number": fixture["episode_number"],
                "status": "rendering",
                "audio_url": f"storage://{DEFAULT_STORAGE_BUCKET}/{self.audio_key}",
                "video_url": None,
                "storyboard_json": {"scenes": fixture["scenes"]},
            }
        ]
        self.channels: list[dict[str, Any]] = [
            {
                "id": fixture["channel_id"],
                "slug": self.channel_slug,
                "style_type": fixture["style_type"],
            }
        ]
        self.agent_states: dict[str, dict[str, Any]] = {
            "ekko": {"state": "on_fire", "current_episode_id": self.episode_id}
        }
        self.storage_objects: dict[str, bytes] = {
            self.audio_key: fixture["audio_bytes"],
            self.ts_key: json.dumps(fixture["timestamps_doc"]).encode("utf-8"),
        }
        self.storage = _MockStorage(self)

        # Telemetry & injectable faults
        self.download_calls: list[str] = []
        self.upload_calls: list[dict[str, Any]] = []
        self.rpc_calls: list[tuple[str, dict[str, Any]]] = []
        self.fail_calls: list[dict[str, Any]] = []
        self.heartbeat_count: int = 0
        self.upload_error: Exception | None = None
        self.finalize_error: dict[str, str] | None = None
        self.job_claimed: bool = False
        self.job_status: str = "queued"
        self.job_locked_by: str | None = None
        self.job_result: dict[str, Any] | None = None

    def table(self, name: str) -> _MockTableQuery:
        if name == "episodes":
            return _MockTableQuery(self.episodes)
        if name == "channels":
            return _MockTableQuery(self.channels)
        raise AssertionError(f"Unexpected table access in offline E2E: {name}")

    def rpc(self, fn_name: str, params: dict[str, Any]) -> _MockRpcCall:
        self.rpc_calls.append((fn_name, dict(params)))

        def _run() -> _MockResp:
            if fn_name == "worker_recover_stale_jobs":
                return _MockResp(data={"requeued_count": 0, "failed_count": 0})

            if fn_name in {"worker_claim_next_job", "worker_claim_heavy_job"}:
                if self.job_claimed:
                    return _MockResp(data=None)
                self.job_claimed = True
                self.job_status = "running"
                self.job_locked_by = params["p_worker_id"]
                ttl = int(params.get("p_lease_ttl_seconds") or 90)
                lease_exp = (datetime.now(timezone.utc) + timedelta(seconds=ttl)).isoformat()
                pinned_comp = (
                    "LunaVaultComposition"
                    if self.channel_slug == "lunavault"
                    else (
                        "DistriklolHybrid25D"
                        if bool(params.get("p_distriklol_hybrid25d_enabled", False))
                        else "Distriklol"
                    )
                )
                return _MockResp(
                    data={
                        "id": self.job_id,
                        "episode_id": self.episode_id,
                        "channel_slug": self.channel_slug,
                        "job_type": "render",
                        "payload_json": {},
                        "composition_id": pinned_comp,
                        "status": "running",
                        "locked_by": self.job_locked_by,
                        "locked_at": "2026-12-01T00:00:00Z",
                        "heartbeat_at": "2026-12-01T00:00:00Z",
                        "attempts": 1,
                        "max_attempts": 3,
                        "fencing_token": 1,
                        "lease_expires_at": lease_exp,
                    }
                )

            if fn_name == "worker_claim_light_job":
                return _MockResp(data=None)

            if fn_name in {"worker_heartbeat_job", "worker_heartbeat_heavy_job"}:
                if self.job_status != "running" or self.job_locked_by != params["p_worker_id"]:
                    return _MockResp(
                        error={"code": "P0409", "message": "CONFLICT_LEASE_LOST"}
                    )
                self.heartbeat_count += 1
                ttl = int(params.get("p_lease_ttl_seconds") or 90)
                lease_exp = (datetime.now(timezone.utc) + timedelta(seconds=ttl)).isoformat()
                return _MockResp(
                    data={
                        "job_id": self.job_id,
                        "status": "running",
                        "heartbeat_at": "2026-12-01T00:00:30Z",
                        "fencing_token": params.get("p_fencing_token", 1),
                        "lease_expires_at": lease_exp,
                    }
                )

            if fn_name == "worker_complete_render_job":
                if self.finalize_error is not None:
                    return _MockResp(error=self.finalize_error)
                if self.job_status != "running" or self.job_locked_by != params["p_worker_id"]:
                    return _MockResp(
                        error={"code": "P0409", "message": "CONFLICT_LEASE_LOST"}
                    )
                if params.get("p_video_url") != self.expected_video_uri:
                    return _MockResp(
                        error={"code": "22023", "message": "INVALID_VIDEO_URL"}
                    )
                if self.episodes[0]["status"] != "rendering":
                    return _MockResp(
                        error={"code": "P0409", "message": "CONFLICT_INVALID_RENDER_STATUS"}
                    )
                # Atomic Migration 005/006 state transition
                self.episodes[0]["video_url"] = params["p_video_url"]
                self.episodes[0]["status"] = "waiting_final_approval"
                self.job_status = "completed"
                self.job_locked_by = None
                self.job_result = dict(params.get("p_result_json") or {})
                self.agent_states["ekko"]["state"] = "done"
                return _MockResp(
                    data={
                        "job_id": self.job_id,
                        "episode_id": self.episode_id,
                        "status": "completed",
                        "episode_status": "waiting_final_approval",
                        "video_url": params["p_video_url"],
                        "agent_id": "ekko",
                        "agent_state": "done",
                    }
                )

            if fn_name in {"worker_fail_job", "worker_fail_heavy_job"}:
                self.fail_calls.append(dict(params))
                if self.job_status != "running" or self.job_locked_by != params["p_worker_id"]:
                    return _MockResp(
                        error={"code": "P0409", "message": "CONFLICT_LEASE_LOST"}
                    )
                next_status = "queued" if params.get("p_retryable") else "failed"
                self.job_status = next_status
                self.job_locked_by = None
                return _MockResp(
                    data={
                        "job_id": self.job_id,
                        "episode_id": self.episode_id,
                        "job_type": "render",
                        "status": next_status,
                        "attempts": 1,
                        "max_attempts": 3,
                        "last_error": params.get("p_error"),
                    }
                )

            if fn_name == "worker_report_quarantine":
                return _MockResp(
                    data={
                        "active_quarantine_id": params.get("p_quarantine_id"),
                        "active_quarantine_epoch": 1,
                    }
                )

            if fn_name == "worker_get_job_finalization_status":
                return _MockResp(data={"status": "not_found_or_mismatch"})

            raise AssertionError(f"Unexpected RPC in offline E2E: {fn_name}")

        return _MockRpcCall(_run)


def _make_offline_config(
    tmp_root: Path,
    *,
    render_timeout_sec: int = 240,
    job_timeout_sec: float = 300.0,
    heartbeat_interval_sec: float = 1.0,
) -> WorkerConfig:
    return WorkerConfig(
        supabase_url="https://offline-e2e.invalid",
        supabase_secret_key="offline-e2e-redacted-key",
        worker_id="worker-offline-e2e",
        poll_interval_sec=0.05,
        heartbeat_interval_sec=heartbeat_interval_sec,
        heartbeat_max_failures=3,
        lease_timeout_sec=300,
        job_timeout_sec=job_timeout_sec,
        stale_recovery_interval_sec=3600.0,
        job_types=("audio", "render", "yt_dlp"),
        temp_root=tmp_root,
        state_dir=tmp_root / "_state",
        storage_bucket=DEFAULT_STORAGE_BUCKET,
        video_dir=REAL_VIDEO_DIR,
        assets_dir=REAL_ASSETS_DIR,
        render_concurrency=1,
        render_timeout_sec=render_timeout_sec,
    )


def _make_mock_ffprobe_runner(
    *,
    audio_dur: float = 3.5,
    video_codec: str = "h264",
    pix_fmt: str = "yuv420p",
    color_space: str = "bt709",
    width: int = 1080,
    height: int = 1920,
    fps: str = "30/1",
    audio_codec: str = "aac",
    audio_sr: str = "44100",
    video_dur: float = 3.5,
):
    def _runner(cmd: list[str], **_kw: Any) -> subprocess.CompletedProcess[str]:
        target = Path(cmd[-1])
        if target.suffix == ".mp3":
            payload = {
                "format": {"duration": str(audio_dur), "size": "48000", "bit_rate": "128000"},
                "streams": [
                    {
                        "codec_type": "audio",
                        "codec_name": "mp3",
                        "sample_rate": "44100",
                        "channels": 2,
                    }
                ],
            }
        else:
            payload = {
                "format": {"duration": str(video_dur), "size": "120000", "bit_rate": "500000"},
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
                        "sample_rate": audio_sr,
                    },
                ],
            }
        return subprocess.CompletedProcess(cmd, 0, json.dumps(payload), "")

    return _runner


class _FakeRenderProc:
    def __init__(
        self,
        cmd: list[str],
        *,
        returncode: int = 0,
        hang: bool = False,
        write_output: bool = True,
        **_kw: Any,
    ) -> None:
        self.pid = 77101
        self._cmd = cmd
        self._returncode = returncode
        self._hang = hang
        self._killed = False
        self._poll_rc: int | None = None if hang else returncode
        if write_output and returncode == 0 and not hang:
            out_path = Path(cmd[5])
            out_path.write_bytes(b"\x00\x00\x00\x18ftypmp42mock-offline-e2e-mp4")

    def poll(self) -> int | None:
        if self._killed:
            return -9
        return self._poll_rc

    def wait(self, timeout: float | None = None) -> int:
        if self._killed:
            return -9
        if self._hang:
            raise subprocess.TimeoutExpired(self._cmd, timeout or 1.0)
        return self._returncode

    def terminate(self) -> None:
        self._killed = True

    def kill(self) -> None:
        self._killed = True


def _sample_resource_snapshot() -> dict[str, Any]:
    """Captures verifiable local process/system memory and optional GPU stats."""
    info: dict[str, Any] = {}
    if os.name == "nt":
        try:
            import ctypes

            class _PROCESS_MEMORY_COUNTERS(ctypes.Structure):
                _fields_ = [
                    ("cb", ctypes.c_uint32),
                    ("PageFaultCount", ctypes.c_uint32),
                    ("PeakWorkingSetSize", ctypes.c_size_t),
                    ("WorkingSetSize", ctypes.c_size_t),
                    ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                    ("PagefileUsage", ctypes.c_size_t),
                    ("PeakPagefileUsage", ctypes.c_size_t),
                ]

            pmc = _PROCESS_MEMORY_COUNTERS()
            pmc.cb = ctypes.sizeof(pmc)
            hproc = ctypes.windll.kernel32.GetCurrentProcess()  # type: ignore[attr-defined]
            if ctypes.windll.psapi.GetProcessMemoryInfo(  # type: ignore[attr-defined]
                hproc, ctypes.byref(pmc), pmc.cb
            ):
                info["python_peak_rss_mb"] = round(pmc.PeakWorkingSetSize / (1024 * 1024), 2)
        except Exception:
            pass
    try:
        smi = subprocess.run(
            [
                "nvidia-smi",
                "--query-gpu=name,utilization.gpu,memory.used,memory.total",
                "--format=csv,noheader,nounits",
            ],
            shell=False,
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        if smi.returncode == 0 and smi.stdout.strip():
            info["gpu_snapshot"] = smi.stdout.strip()
    except Exception:
        pass
    return info


class EkkoOfflineE2EFailureAndIsolationTests(unittest.TestCase):
    """Offline failure-path & remote-mutation-isolation verification (always runs)."""

    def setUp(self) -> None:
        self._patcher_worker_client = mock.patch.object(
            supabase_queue_mod,
            "create_supabase_worker_client",
            side_effect=_block_remote_supabase,
        )
        self._patcher_main_client = mock.patch.object(
            worker_main,
            "create_supabase_worker_client",
            side_effect=_block_remote_supabase,
        )
        self._patcher_worker_client.start()
        self._patcher_main_client.start()
        try:
            import supabase as _sb_pkg

            self._patcher_sdk_client: Any = mock.patch.object(
                _sb_pkg, "create_client", side_effect=_block_remote_supabase
            )
            self._patcher_sdk_client.start()
        except Exception:
            self._patcher_sdk_client = None

    def tearDown(self) -> None:
        self._patcher_worker_client.stop()
        self._patcher_main_client.stop()
        if self._patcher_sdk_client is not None:
            self._patcher_sdk_client.stop()

    def _run_poller_with_custom_ekko(
        self,
        *,
        channel_slug: str = "distriklol",
        popen_factory: Any = None,
        tree_killer: Any = None,
        subprocess_runner: Any = None,
        upload_error: Exception | None = None,
        finalize_error: dict[str, str] | None = None,
        pre_set_lease_lost: bool = False,
        trigger_shutdown_in_popen: bool = False,
    ) -> tuple[OfflineSupabaseAdapter, WorkerPoller, list[Path]]:
        fixture = _build_channel_fixture(
            channel_slug,
            audio_bytes=b"ID3-offline-failure-fixture",
            audio_duration_sec=3.5,
        )
        adapter = OfflineSupabaseAdapter(fixture)
        adapter.upload_error = upload_error
        adapter.finalize_error = finalize_error

        tmp_obj = tempfile.TemporaryDirectory(prefix=f"curiohouse-e2e-fail-{channel_slug}-")
        self.addCleanup(tmp_obj.cleanup)
        cfg = _make_offline_config(Path(tmp_obj.name))
        captured_work_dirs: list[Path] = []

        poller_ref: list[WorkerPoller] = []

        def _wrapped_popen(cmd: list[str], **kw: Any) -> Any:
            proc = (
                popen_factory(cmd, **kw)
                if popen_factory is not None
                else _FakeRenderProc(cmd, **kw)
            )
            if trigger_shutdown_in_popen and poller_ref:
                poller_ref[0].request_shutdown()
            return proc

        base_handler = create_ekko_render_handler(
            adapter,
            cfg,
            popen_factory=_wrapped_popen,
            tree_killer=tree_killer if tree_killer is not None else (lambda p: p.kill()),
            subprocess_runner=(
                subprocess_runner
                if subprocess_runner is not None
                else _make_mock_ffprobe_runner()
            ),
        )

        def _observing_handler(ctx: JobExecutionContext) -> dict[str, Any]:
            captured_work_dirs.append(ctx.work_dir)
            if pre_set_lease_lost:
                ctx.lease_lost_event.set()
            return base_handler(ctx)

        dispatcher = worker_main.build_worker_dispatcher(adapter, cfg)
        dispatcher.register("render", _observing_handler)
        poller = WorkerPoller(
            config=cfg,
            queue=WorkerQueueClient(adapter),
            dispatcher=dispatcher,
        )
        poller_ref.append(poller)
        self.assertTrue(poller.poll_once())
        return adapter, poller, captured_work_dirs

    def test_01_remote_mutation_guard_blocks_real_supabase_client(self) -> None:
        with self.assertRaises(AssertionError) as exc:
            supabase_queue_mod.create_supabase_worker_client(
                "https://real.supabase.co", "fake-secret"
            )
        self.assertIn("REMOTE_SUPABASE_MUTATION_BLOCKED", str(exc.exception))

    def test_02_failure_lease_lost_before_render(self) -> None:
        adapter, poller, work_dirs = self._run_poller_with_custom_ekko(
            pre_set_lease_lost=True
        )
        self.assertEqual(adapter.upload_calls, [])
        self.assertEqual(adapter.fail_calls, [])
        rpc_names = [name for name, _ in adapter.rpc_calls]
        self.assertNotIn("worker_complete_render_job", rpc_names)
        self.assertFalse(poller.is_quarantined)
        self.assertFalse(work_dirs[0].exists())

    def test_03_failure_shutdown_during_render_terminates_child(self) -> None:
        killed_pids: list[int] = []
        adapter, poller, work_dirs = self._run_poller_with_custom_ekko(
            popen_factory=lambda cmd, **kw: _FakeRenderProc(cmd, hang=True, **kw),
            tree_killer=lambda proc: (killed_pids.append(proc.pid), proc.kill()),
            trigger_shutdown_in_popen=True,
        )
        self.assertEqual(len(killed_pids), 1)
        self.assertEqual(adapter.upload_calls, [])
        rpc_names = [name for name, _ in adapter.rpc_calls]
        self.assertNotIn("worker_complete_render_job", rpc_names)
        self.assertEqual(len(adapter.fail_calls), 1)
        self.assertTrue(adapter.fail_calls[0]["p_retryable"])
        self.assertEqual(adapter.job_status, "queued")
        self.assertFalse(poller.is_quarantined)
        self.assertFalse(work_dirs[0].exists())

    def test_04_failure_render_process_nonzero_exit(self) -> None:
        adapter, _poller, work_dirs = self._run_poller_with_custom_ekko(
            popen_factory=lambda cmd, **kw: _FakeRenderProc(
                cmd, returncode=1, write_output=False, **kw
            )
        )
        self.assertEqual(adapter.upload_calls, [])
        rpc_names = [name for name, _ in adapter.rpc_calls]
        self.assertNotIn("worker_complete_render_job", rpc_names)
        self.assertEqual(len(adapter.fail_calls), 1)
        self.assertTrue(adapter.fail_calls[0]["p_retryable"])
        self.assertFalse(work_dirs[0].exists())

    def test_05_failure_ffprobe_validation_blocks_upload_and_finalization(self) -> None:
        adapter, _poller, work_dirs = self._run_poller_with_custom_ekko(
            subprocess_runner=_make_mock_ffprobe_runner(color_space="bt601")
        )
        self.assertEqual(adapter.upload_calls, [])
        rpc_names = [name for name, _ in adapter.rpc_calls]
        self.assertNotIn("worker_complete_render_job", rpc_names)
        self.assertEqual(len(adapter.fail_calls), 1)
        self.assertFalse(adapter.fail_calls[0]["p_retryable"])
        self.assertEqual(adapter.job_status, "failed")
        self.assertFalse(work_dirs[0].exists())

    def test_06_failure_mock_storage_upload_blocks_finalization(self) -> None:
        adapter, _poller, work_dirs = self._run_poller_with_custom_ekko(
            upload_error=RuntimeError("mock storage outage")
        )
        self.assertEqual(len(adapter.upload_calls), 1)
        rpc_names = [name for name, _ in adapter.rpc_calls]
        self.assertNotIn("worker_complete_render_job", rpc_names)
        self.assertEqual(len(adapter.fail_calls), 1)
        self.assertTrue(adapter.fail_calls[0]["p_retryable"])
        self.assertEqual(adapter.episodes[0]["status"], "rendering")
        self.assertFalse(work_dirs[0].exists())

    def test_07_failure_mock_finalization_rpc_error_mapping(self) -> None:
        # Permanent Migration 005 rejection
        adapter_perm, _poller_p, _wd_p = self._run_poller_with_custom_ekko(
            finalize_error={"code": "P0409", "message": "CONFLICT_INVALID_RENDER_STATUS"}
        )
        self.assertEqual(len(adapter_perm.upload_calls), 1)
        self.assertEqual(len(adapter_perm.fail_calls), 1)
        self.assertFalse(adapter_perm.fail_calls[0]["p_retryable"])
        self.assertEqual(adapter_perm.job_status, "failed")
        self.assertEqual(adapter_perm.episodes[0]["status"], "rendering")

        # Transient DB failure during finalization
        adapter_retry, _poller_r, _wd_r = self._run_poller_with_custom_ekko(
            finalize_error={"code": "08006", "message": "connection_failure"}
        )
        self.assertEqual(len(adapter_retry.fail_calls), 1)
        self.assertTrue(adapter_retry.fail_calls[0]["p_retryable"])
        self.assertEqual(adapter_retry.job_status, "queued")

    def test_08_failure_process_termination_triggers_quarantine_and_preserves_workspace(
        self,
    ) -> None:
        def _failing_tree_killer(_proc: Any) -> None:
            raise ProcessTerminationError("Simulated hung Chromium child still alive")

        adapter, poller, work_dirs = self._run_poller_with_custom_ekko(
            popen_factory=lambda cmd, **kw: _FakeRenderProc(cmd, hang=True, **kw),
            tree_killer=_failing_tree_killer,
            trigger_shutdown_in_popen=True,
        )
        # Fail-closed: zero upload, zero completion RPC, terminal fail_job(retryable=False)
        self.assertEqual(adapter.upload_calls, [])
        rpc_names = [name for name, _ in adapter.rpc_calls]
        self.assertNotIn("worker_complete_render_job", rpc_names)
        self.assertEqual(len(adapter.fail_calls), 1)
        self.assertFalse(adapter.fail_calls[0]["p_retryable"])
        self.assertIn("WORKER_QUARANTINED_TERMINATION_FAILED", adapter.fail_calls[0]["p_error"])
        self.assertEqual(adapter.job_status, "failed")
        # Worker quarantined & workspace preserved
        self.assertTrue(poller.is_quarantined)
        self.assertTrue(poller.shutdown_requested)
        self.assertTrue(work_dirs[0].exists())
        qinfo = poller.quarantine_info
        assert qinfo is not None
        self.assertTrue(qinfo["terminal_marked"])
        self.assertEqual(qinfo["workspace"], str(work_dirs[0]))
        # Quarantined worker refuses further polling
        adapter.job_claimed = False
        self.assertFalse(poller.poll_once())


@unittest.skipUnless(
    os.environ.get("CURIOHOUSE_RUN_OFFLINE_E2E") == "1",
    "Opt-in Controlled Offline E2E real Remotion + FFprobe test (set CURIOHOUSE_RUN_OFFLINE_E2E=1).",
)
class EkkoOfflineE2ERealRenderTests(unittest.TestCase):
    """Real Remotion CLI (concurrency=1) + real FFprobe E2E with 100% isolated mock Supabase."""

    def setUp(self) -> None:
        self._patcher_worker_client = mock.patch.object(
            supabase_queue_mod,
            "create_supabase_worker_client",
            side_effect=_block_remote_supabase,
        )
        self._patcher_main_client = mock.patch.object(
            worker_main,
            "create_supabase_worker_client",
            side_effect=_block_remote_supabase,
        )
        self._patcher_worker_client.start()
        self._patcher_main_client.start()
        try:
            import supabase as _sb_pkg

            self._patcher_sdk_client: Any = mock.patch.object(
                _sb_pkg, "create_client", side_effect=_block_remote_supabase
            )
            self._patcher_sdk_client.start()
        except Exception:
            self._patcher_sdk_client = None

    def tearDown(self) -> None:
        self._patcher_worker_client.stop()
        self._patcher_main_client.stop()
        if self._patcher_sdk_client is not None:
            self._patcher_sdk_client.stop()

    def _run_real_channel_e2e(
        self,
        *,
        channel_slug: str,
        expected_composition: str,
        duration_sec: float,
    ) -> None:
        with tempfile.TemporaryDirectory(
            prefix=f"curiohouse-offline-e2e-{channel_slug}-"
        ) as tmp:
            tmp_path = Path(tmp)
            fixture_dir = tmp_path / "fixture"
            fixture_dir.mkdir(parents=True, exist_ok=True)
            work_root = tmp_path / "worker_tmp"
            work_root.mkdir(parents=True, exist_ok=True)

            audio_bytes, verified_audio_dur = _generate_real_mp3_fixture(
                fixture_dir / f"{channel_slug}_audio.mp3",
                duration_sec=duration_sec,
                frequency_hz=440 if channel_slug == "distriklol" else 330,
            )
            fixture = _build_channel_fixture(
                channel_slug,
                audio_bytes=audio_bytes,
                audio_duration_sec=verified_audio_dur,
            )
            adapter = OfflineSupabaseAdapter(fixture)
            cfg = _make_offline_config(
                work_root,
                render_timeout_sec=240,
                job_timeout_sec=300.0,
                heartbeat_interval_sec=2.0,
            )
            self.assertEqual(cfg.render_concurrency, 1)

            # Use REAL production dispatcher wiring from worker/main.py!
            dispatcher = worker_main.build_worker_dispatcher(adapter, cfg)
            base_render_handler = dispatcher._handlers["render"]
            observed_work_dirs: list[Path] = []
            observed_schema_versions: list[int] = []

            def _observing_render_wrapper(ctx: JobExecutionContext) -> dict[str, Any]:
                observed_work_dirs.append(ctx.work_dir)
                result = base_render_handler(ctx)
                props_path = ctx.work_dir / "render_props.json"
                if props_path.is_file():
                    props_data = json.loads(props_path.read_text(encoding="utf-8"))
                    observed_schema_versions.append(int(props_data.get("schemaVersion", -1)))
                return result

            dispatcher.register("render", _observing_render_wrapper)
            poller = WorkerPoller(
                config=cfg,
                queue=WorkerQueueClient(adapter),
                dispatcher=dispatcher,
            )

            t0 = time.monotonic()
            processed = poller.poll_once()
            total_elapsed = round(time.monotonic() - t0, 2)

            self.assertTrue(processed)
            self.assertFalse(poller.is_quarantined)
            self.assertEqual(observed_schema_versions, [1])
            self.assertGreaterEqual(adapter.heartbeat_count, 1)

            # Verify mock Storage upload & mock Migration 005 atomic finalization
            self.assertEqual(len(adapter.upload_calls), 1)
            self.assertEqual(adapter.upload_calls[0]["path"], adapter.expected_video_key)
            self.assertIn(adapter.expected_video_key, adapter.storage_objects)
            uploaded_mp4_bytes = adapter.storage_objects[adapter.expected_video_key]
            self.assertGreater(len(uploaded_mp4_bytes), 0)

            rpc_names = [name for name, _ in adapter.rpc_calls]
            self.assertIn("worker_complete_render_job", rpc_names)
            self.assertEqual(adapter.fail_calls, [])
            self.assertEqual(adapter.job_status, "completed")
            self.assertEqual(adapter.episodes[0]["status"], "waiting_final_approval")
            self.assertEqual(adapter.episodes[0]["video_url"], adapter.expected_video_uri)
            self.assertEqual(adapter.agent_states["ekko"]["state"], "done")
            assert adapter.job_result is not None
            self.assertEqual(adapter.job_result["compositionId"], expected_composition)
            self.assertEqual(adapter.job_result["channelSlug"], channel_slug)

            # Verify isolated job workspace was cleaned up completely
            self.assertEqual(len(observed_work_dirs), 1)
            self.assertFalse(observed_work_dirs[0].exists())

            # Independent real FFprobe verification on the uploaded MP4 bytes
            verify_mp4 = fixture_dir / f"{channel_slug}_uploaded_verify.mp4"
            verify_mp4.write_bytes(uploaded_mp4_bytes)
            vmeta = probe_video(verify_mp4, strict_resolution=True, require_audio=True)
            validate_production_video_metadata(
                vmeta,
                expected_audio_duration_sec=verified_audio_dur,
            )

            # Verify zero leftover child processes of current Python worker on Windows
            leftover_children = (
                _list_windows_child_pids(os.getpid()) if os.name == "nt" else []
            )
            self.assertEqual(leftover_children, [])

            res_snap = _sample_resource_snapshot()
            print(
                f"OFFLINE_E2E_REAL_OK channel={channel_slug} "
                f"composition={expected_composition} "
                f"total_elapsed_sec={total_elapsed} "
                f"render_elapsed_sec={adapter.job_result['elapsedSec']} "
                f"size_bytes={vmeta.size_bytes} "
                f"res={vmeta.width}x{vmeta.height} fps={vmeta.frame_rate} "
                f"vcodec={vmeta.video_codec} pix_fmt={vmeta.pixel_format} "
                f"color_space={vmeta.color_space} acodec={vmeta.audio_codec} "
                f"audio_sr={vmeta.audio_sample_rate} "
                f"audio_dur={verified_audio_dur:.3f}s video_dur={vmeta.duration_sec:.3f}s "
                f"av_diff={abs(vmeta.duration_sec - verified_audio_dur):.3f}s "
                f"heartbeats={adapter.heartbeat_count} "
                f"resources={json.dumps(res_snap)}"
            )

    def test_e2e_01_distriklol_real_render(self) -> None:
        self._run_real_channel_e2e(
            channel_slug="distriklol",
            expected_composition="Distriklol",
            duration_sec=3.6,
        )

    def test_e2e_02_lunavault_real_render(self) -> None:
        self._run_real_channel_e2e(
            channel_slug="lunavault",
            expected_composition="LunaVaultComposition",
            duration_sec=3.6,
        )


if __name__ == "__main__":
    unittest.main()
