"""Offline unit tests for Milestone 2.2 — Marika Audio Engine.

Covers:
- Edge-TTS integration (valid script, empty script, TTS failure/timeout, WordBoundary -> seconds)
- FFmpeg & FFprobe processing (without SFX, with SFX, invalid file, timeout, FFprobe failure)
- End-to-end WorkerPoller + Marika handler integration (success, retry, lease loss,
  Storage upload failure, temp dir cleanup, and agent_states transitions)

100% offline: uses mock Edge-TTS stream, mock subprocess runner, and in-memory
fake Supabase DB/Storage/RPC client. Zero live API calls, zero remote DB mutations.

Run from repository root:
    worker\\.venv\\Scripts\\python -m unittest discover -s worker/tests -v
"""

from __future__ import annotations

import asyncio
import json
import math
import subprocess
import tempfile
import unittest
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from worker.src.config import WorkerConfig
from worker.src.dispatcher import JobDispatcher
from worker.src.errors import JobTimeoutError, PermanentJobError, RetryableJobError
from worker.src.marika.ab_voice_test import (
    DEFAULT_AB_SAMPLES,
    cleanup_ab_experiment_dir,
    run_offline_ab_voice_experiment,
)
from worker.src.marika.ffmpeg_audio import probe_audio, process_and_mix_audio
from worker.src.marika.handler import create_marika_audio_handler
from worker.src.marika.providers import (
    EDGE_TTS_CAPABILITIES,
    EDGE_TTS_PROVIDER_NAME,
    EdgeTtsAdapter,
    ProviderCapabilities,
    ProviderSynthesisResult,
    ProviderVoiceIdentity,
    TtsProviderAdapter,
    TtsProviderRegistry,
    TtsSynthesisRequest,
    validate_provider_voice_identity,
    validate_synthesis_result,
)
from worker.src.marika.tts import (
    DEFAULT_VOICE_ID,
    WordTimestamp,
    convert_word_boundary_event,
    preprocess_script_for_tts,
    synthesize_voiceover_edge_tts,
)
from worker.src.marika.voice_profiles import (
    BASELINE_VOICE_PROFILE,
    CHANNEL_VOICE_PROFILES,
    VoiceProfile,
    resolve_provider_voice_identity,
    resolve_voice_profile,
    validate_marika_channel_slug,
    validate_rate_pitch,
    validate_voice_profile,
)
from worker.src.poller import WorkerPoller
from worker.src.supabase_queue import WorkerQueueClient
from worker.tests.test_worker_queue_and_poller import (
    EPISODE_ID,
    FakeSupabaseRpcClient,
)


class _FakeEdgeCommunicate:
    def __init__(self, chunks: list[dict[str, Any]], error: Exception | None = None, delay: float = 0.0):
        self._chunks = chunks
        self._error = error
        self._delay = delay

    async def stream(self):
        if self._delay > 0:
            await asyncio.sleep(self._delay)
        if self._error is not None:
            raise self._error
        for item in self._chunks:
            yield item


def _valid_tts_chunks() -> list[dict[str, Any]]:
    return [
        {"type": "audio", "data": b"ID3-FAKE-MP3-HEADER-BYTES-1234567890"},
        {"type": "WordBoundary", "text": "Di", "offset": 0, "duration": 2_000_000},
        {"type": "WordBoundary", "text": "distrik", "offset": 2_500_000, "duration": 4_000_000},
        {"type": "WordBoundary", "text": "ini", "offset": 7_000_000, "duration": 3_000_000},
    ]


def _make_fake_ffprobe_stdout(duration: float = 48.5) -> str:
    return json.dumps(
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
                "size": "123456",
                "bit_rate": "192000",
            },
        }
    )


def _make_fake_subprocess_runner(
    *,
    ffprobe_duration: float = 48.5,
    recorded_cmds: list[list[str]] | None = None,
):
    def runner(cmd: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        assert kwargs.get("shell") is False, "shell=False is mandatory"
        if recorded_cmds is not None:
            recorded_cmds.append(list(cmd))
        exe = Path(cmd[0]).name.lower()
        if "ffprobe" in exe:
            return subprocess.CompletedProcess(
                args=cmd,
                returncode=0,
                stdout=_make_fake_ffprobe_stdout(ffprobe_duration),
                stderr="",
            )
        if "ffmpeg" in exe:
            out_path = Path(cmd[-1])
            out_path.write_bytes(b"ID3-FAKE-FINAL-MIXED-MP3-BYTES")
            return subprocess.CompletedProcess(
                args=cmd, returncode=0, stdout="", stderr=""
            )
        raise AssertionError(f"Unexpected executable: {cmd[0]}")

    return runner


@dataclass
class _TableResponse:
    data: Any = None
    error: dict[str, str] | None = None


class _FakeTableQuery:
    def __init__(self, rows: list[dict[str, Any]], table_name: str):
        self._rows = rows
        self._table_name = table_name
        self._op = "select"
        self._patch: dict[str, Any] = {}
        self._filters: list[tuple[str, str, Any]] = []

    def select(self, *_args: Any) -> "_FakeTableQuery":
        self._op = "select"
        return self

    def update(self, patch: dict[str, Any]) -> "_FakeTableQuery":
        self._op = "update"
        self._patch = dict(patch)
        return self

    def eq(self, col: str, val: Any) -> "_FakeTableQuery":
        self._filters.append(("eq", col, val))
        return self

    def in_(self, col: str, vals: list[Any]) -> "_FakeTableQuery":
        self._filters.append(("in", col, list(vals)))
        return self

    def execute(self) -> _TableResponse:
        matched = []
        for row in self._rows:
            ok = True
            for op_type, col, val in self._filters:
                if op_type == "eq" and row.get(col) != val:
                    ok = False
                elif op_type == "in" and row.get(col) not in val:
                    ok = False
            if ok:
                if self._op == "update":
                    row.update(self._patch)
                matched.append(dict(row))
        return _TableResponse(data=matched, error=None)


class _FakeStorageBucket:
    def __init__(self, store: dict[str, dict[str, Any]], fail_on_key: set[str]):
        self._store = store
        self._fail_on_key = fail_on_key

    def upload(self, *, path: str, file: bytes, file_options: dict[str, Any]) -> dict[str, Any]:
        if path in self._fail_on_key or "*" in self._fail_on_key:
            raise ConnectionError("Simulated Storage upload failure")
        self._store[path] = {
            "bytes": file,
            "options": dict(file_options),
        }
        return {"path": path}


class _FakeStorageClient:
    def __init__(self) -> None:
        self.uploads: dict[str, dict[str, Any]] = {}
        self.fail_on_key: set[str] = set()

    def from_(self, bucket: str) -> _FakeStorageBucket:
        assert bucket == "curiohouse-media"
        return _FakeStorageBucket(self.uploads, self.fail_on_key)


class FullFakeSupabaseClient(FakeSupabaseRpcClient):
    """Extends FakeSupabaseRpcClient with table() and private storage support."""

    def __init__(self) -> None:
        super().__init__()
        self.channel_id = "11111111-1111-4111-8111-111111111111"
        self.episodes[EPISODE_ID]["channel_id"] = self.channel_id
        self.episodes[EPISODE_ID]["episode_number"] = 1
        self.channels: list[dict[str, Any]] = [
            {
                "id": self.channel_id,
                "slug": "distriklol",
                "name": "Distriklol",
                "voice_id": DEFAULT_VOICE_ID,
            }
        ]
        self.storage = _FakeStorageClient()

    def table(self, name: str) -> _FakeTableQuery:
        if name == "episodes":
            return _FakeTableQuery(list(self.episodes.values()), name)
        if name == "channels":
            return _FakeTableQuery(self.channels, name)
        raise AssertionError(f"Unexpected table: {name}")


class MarikaAudioEngineTests(unittest.TestCase):
    # === Edge-TTS Tests ===

    def test_01_edge_tts_valid_script_and_word_boundary_conversion(self) -> None:
        wt = convert_word_boundary_event(
            {"text": "Kiko", "offset": 1_250_000, "duration": 3_500_000}
        )
        self.assertIsNotNone(wt)
        assert wt is not None
        self.assertEqual(wt.word, "Kiko")
        self.assertEqual(wt.start_sec, 0.125)
        self.assertEqual(wt.duration_sec, 0.35)
        self.assertEqual(wt.end_sec, 0.475)

        captured_voice: list[str] = []

        def factory(**kwargs: Any) -> _FakeEdgeCommunicate:
            captured_voice.append(kwargs["voice"])
            self.assertEqual(kwargs["boundary"], "WordBoundary")
            return _FakeEdgeCommunicate(_valid_tts_chunks())

        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "voiceover.mp3"
            res = synthesize_voiceover_edge_tts(
                script_text="Di distrik ini Kiko beli es teh.",
                output_path=out,
                voice_id=DEFAULT_VOICE_ID,
                communicate_factory=factory,
            )
            self.assertEqual(captured_voice, [DEFAULT_VOICE_ID])
            self.assertTrue(out.exists())
            self.assertGreater(res.bytes_written, 0)
            self.assertEqual(len(res.timestamps), 3)
            self.assertEqual(res.timestamps[1].word, "distrik")
            self.assertEqual(res.timestamps[1].start_sec, 0.25)
            self.assertEqual(res.timestamps[1].end_sec, 0.65)

    def test_02_edge_tts_rejects_empty_script_and_handles_failures(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "vo.mp3"
            with self.assertRaises(PermanentJobError):
                synthesize_voiceover_edge_tts(script_text="   ", output_path=out)

            # Network/service failure -> RetryableJobError
            with self.assertRaises(RetryableJobError):
                synthesize_voiceover_edge_tts(
                    script_text="Halo dunia",
                    output_path=out,
                    communicate_factory=lambda **_kw: _FakeEdgeCommunicate(
                        [], error=ConnectionError("edge tts 503")
                    ),
                )

            # Timeout -> JobTimeoutError
            with self.assertRaises(JobTimeoutError):
                synthesize_voiceover_edge_tts(
                    script_text="Halo dunia",
                    output_path=out,
                    timeout_sec=0.05,
                    communicate_factory=lambda **_kw: _FakeEdgeCommunicate(
                        _valid_tts_chunks(), delay=0.3
                    ),
                )

    # === FFmpeg & FFprobe Tests ===

    def test_03_ffmpeg_without_sfx_and_with_sfx(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            vo = Path(tmp) / "voiceover.mp3"
            vo.write_bytes(b"FAKE-VO-MP3")
            out_no_sfx = Path(tmp) / "final_no_sfx.mp3"
            cmds: list[list[str]] = []

            process_and_mix_audio(
                voiceover_path=vo,
                output_path=out_no_sfx,
                voiceover_duration_sec=45.0,
                sfx_path=None,
                runner=_make_fake_subprocess_runner(recorded_cmds=cmds),
            )
            self.assertTrue(out_no_sfx.exists())
            self.assertIn("-af", cmds[0])
            self.assertNotIn("-filter_complex", cmds[0])

            # With SFX: verifies -stream_loop -1, no aloop, aformat on both inputs, and alimiter=0.95
            sfx = Path(tmp) / "whoosh.mp3"
            sfx.write_bytes(b"FAKE-SFX-MP3")
            out_with_sfx = Path(tmp) / "final_with_sfx.mp3"
            cmds_sfx: list[list[str]] = []
            process_and_mix_audio(
                voiceover_path=vo,
                output_path=out_with_sfx,
                voiceover_duration_sec=45.0,
                sfx_path=sfx,
                sfx_volume=0.18,
                runner=_make_fake_subprocess_runner(recorded_cmds=cmds_sfx),
            )
            self.assertTrue(out_with_sfx.exists())
            cmd_sfx = cmds_sfx[0]
            loop_idx = cmd_sfx.index("-stream_loop")
            self.assertEqual(cmd_sfx[loop_idx + 1], "-1")
            self.assertEqual(cmd_sfx[loop_idx + 2], "-i")
            self.assertEqual(cmd_sfx[loop_idx + 3], str(sfx))
            self.assertIn("-filter_complex", cmd_sfx)
            fc = cmd_sfx[cmd_sfx.index("-filter_complex") + 1]
            self.assertNotIn("aloop", fc)
            self.assertEqual(
                fc.count("aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo"),
                2,
            )
            self.assertIn("atrim=0:45.000", fc)
            self.assertIn("amix=inputs=2:duration=first:dropout_transition=2:normalize=0", fc)
            self.assertIn("alimiter=limit=0.95[out]", fc)

    def test_04_ffmpeg_timeout_invalid_audio_and_ffprobe_failure(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            missing = Path(tmp) / "missing.mp3"
            with self.assertRaises(PermanentJobError):
                probe_audio(missing)

            empty = Path(tmp) / "empty.mp3"
            empty.write_bytes(b"")
            with self.assertRaises(PermanentJobError):
                probe_audio(empty)

            valid_bytes = Path(tmp) / "corrupt.mp3"
            valid_bytes.write_bytes(b"NOT-AUDIO")
            # FFprobe returns non-zero exit code -> PermanentJobError
            with self.assertRaises(PermanentJobError):
                probe_audio(
                    valid_bytes,
                    runner=lambda cmd, **_kw: subprocess.CompletedProcess(
                        cmd, 1, "", "Invalid data"
                    ),
                )

            # FFmpeg timeout -> JobTimeoutError
            def timeout_runner(cmd, **_kw):
                raise subprocess.TimeoutExpired(cmd=cmd, timeout=1.0)

            with self.assertRaises(JobTimeoutError):
                process_and_mix_audio(
                    voiceover_path=valid_bytes,
                    output_path=Path(tmp) / "out.mp3",
                    voiceover_duration_sec=10.0,
                    runner=timeout_runner,
                )

    # === Worker Queue Integration Tests ===

    def test_05_marika_audio_job_end_to_end_success_and_temp_cleanup(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            fake = FullFakeSupabaseClient()
            fake.rpc(
                "worker_enqueue_job",
                {"p_episode_id": EPISODE_ID, "p_job_type": "audio"},
            ).execute()

            cfg = WorkerConfig(
                supabase_url="https://example.supabase.co",
                supabase_secret_key="sb_secret_dummy_test_key_123456",
                worker_id="worker-marika-1",
                poll_interval_sec=0.05,
                heartbeat_interval_sec=0.05,
                temp_root=Path(tmp) / "work",
            )
            dispatcher = JobDispatcher(register_default_stubs=True)
            dispatcher.register(
                "audio",
                create_marika_audio_handler(
                    fake,
                    cfg,
                    communicate_factory=lambda **_kw: _FakeEdgeCommunicate(
                        _valid_tts_chunks()
                    ),
                    subprocess_runner=_make_fake_subprocess_runner(ffprobe_duration=49.2),
                ),
            )
            poller = WorkerPoller(cfg, WorkerQueueClient(fake), dispatcher)
            self.assertTrue(poller.poll_once())

            # Job completed, Marika done, 3 private artifacts uploaded, episodes.audio_url updated
            self.assertEqual(fake.jobs[0]["status"], "completed")
            self.assertEqual(fake.agent_states["marika"]["state"], "done")
            expected_final_key = f"distriklol/{EPISODE_ID}/audio/final_audio.mp3"
            expected_vo_key = f"distriklol/{EPISODE_ID}/audio/voiceover.mp3"
            expected_ts_key = f"distriklol/{EPISODE_ID}/audio/timestamps.json"
            self.assertIn(expected_vo_key, fake.storage.uploads)
            self.assertIn(expected_ts_key, fake.storage.uploads)
            self.assertIn(expected_final_key, fake.storage.uploads)

            # Private URI stored (never public URL)
            self.assertEqual(
                fake.episodes[EPISODE_ID]["audio_url"],
                f"storage://curiohouse-media/{expected_final_key}",
            )
            # Timestamps JSON content verified
            ts_payload = json.loads(
                fake.storage.uploads[expected_ts_key]["bytes"].decode("utf-8")
            )
            self.assertEqual(ts_payload["voiceId"], DEFAULT_VOICE_ID)
            self.assertEqual(ts_payload["wordCount"], 3)
            self.assertEqual(ts_payload["words"][0]["word"], "Di")

            # Temp job directory cleaned up (zero leftover job-* folders)
            leftovers = list((Path(tmp) / "work").glob("job-*"))
            self.assertEqual(leftovers, [])

    def test_06_marika_retry_upload_failure_and_lease_loss_protection(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            # 6A: Storage upload failure -> episode audio_url NOT updated, job requeued for retry
            fake = FullFakeSupabaseClient()
            fake.storage.fail_on_key.add("*")
            fake.rpc(
                "worker_enqueue_job",
                {"p_episode_id": EPISODE_ID, "p_job_type": "audio", "p_max_attempts": 2},
            ).execute()

            cfg = WorkerConfig(
                supabase_url="https://example.supabase.co",
                supabase_secret_key="sb_secret_dummy_test_key_123456",
                worker_id="worker-marika-retry",
                poll_interval_sec=0.05,
                heartbeat_interval_sec=0.05,
                temp_root=Path(tmp) / "work_retry",
            )
            dispatcher = JobDispatcher(register_default_stubs=True)
            dispatcher.register(
                "audio",
                create_marika_audio_handler(
                    fake,
                    cfg,
                    communicate_factory=lambda **_kw: _FakeEdgeCommunicate(
                        _valid_tts_chunks()
                    ),
                    subprocess_runner=_make_fake_subprocess_runner(),
                ),
            )
            poller = WorkerPoller(cfg, WorkerQueueClient(fake), dispatcher)
            poller.poll_once()
            self.assertEqual(fake.jobs[0]["status"], "queued")  # retryable!
            self.assertIsNone(fake.episodes[EPISODE_ID]["audio_url"])
            self.assertEqual(fake.agent_states["marika"]["state"], "idle")

            # Clear upload failure -> attempt 2 succeeds!
            fake.storage.fail_on_key.clear()
            poller.poll_once()
            self.assertEqual(fake.jobs[0]["status"], "completed")
            self.assertEqual(fake.jobs[0]["attempts"], 2)
            self.assertIsNotNone(fake.episodes[EPISODE_ID]["audio_url"])
            self.assertEqual(fake.agent_states["marika"]["state"], "done")

            # 6B: Lease lost mid-pipeline -> job NOT completed and audio_url NOT updated
            fake_lease = FullFakeSupabaseClient()
            enq = fake_lease.rpc(
                "worker_enqueue_job",
                {"p_episode_id": EPISODE_ID, "p_job_type": "audio"},
            ).execute()
            fake_lease.fail_heartbeat_for_job.add(enq.data["job_id"])

            cfg_lease = WorkerConfig(
                supabase_url="https://example.supabase.co",
                supabase_secret_key="sb_secret_dummy_test_key_123456",
                worker_id="worker-marika-lease",
                poll_interval_sec=0.05,
                heartbeat_interval_sec=0.02,
                temp_root=Path(tmp) / "work_lease",
            )
            disp_lease = JobDispatcher(register_default_stubs=True)
            disp_lease.register(
                "audio",
                create_marika_audio_handler(
                    fake_lease,
                    cfg_lease,
                    communicate_factory=lambda **_kw: _FakeEdgeCommunicate(
                        _valid_tts_chunks(), delay=0.12
                    ),
                    subprocess_runner=_make_fake_subprocess_runner(),
                ),
            )
            poller_lease = WorkerPoller(
                cfg_lease, WorkerQueueClient(fake_lease), disp_lease
            )
            poller_lease.poll_once()
            self.assertEqual(fake_lease.jobs[0]["status"], "running")  # NOT completed!
            self.assertIsNone(fake_lease.episodes[EPISODE_ID]["audio_url"])
            self.assertEqual(fake_lease.storage.uploads, {})

    def test_07_empty_word_boundary_raises_retryable_and_prevents_completion(self) -> None:
        audio_only_chunks = [
            {"type": "audio", "data": b"ID3-FAKE-MP3-WITHOUT-WORD-BOUNDARIES"}
        ]
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "vo_no_wb.mp3"
            with self.assertRaises(RetryableJobError):
                synthesize_voiceover_edge_tts(
                    script_text="Di distrik ini Kiko beli es teh.",
                    output_path=out,
                    communicate_factory=lambda **_kw: _FakeEdgeCommunicate(
                        audio_only_chunks
                    ),
                )
            # Partial voiceover file must be cleaned up when WordBoundary is missing
            self.assertFalse(out.exists())

            # Through WorkerPoller: job must NOT be marked completed (requeued for retry)
            fake = FullFakeSupabaseClient()
            fake.rpc(
                "worker_enqueue_job",
                {"p_episode_id": EPISODE_ID, "p_job_type": "audio", "p_max_attempts": 2},
            ).execute()
            cfg = WorkerConfig(
                supabase_url="https://example.supabase.co",
                supabase_secret_key="sb_secret_dummy_test_key_123456",
                worker_id="worker-marika-wb",
                poll_interval_sec=0.05,
                heartbeat_interval_sec=0.05,
                temp_root=Path(tmp) / "work_wb",
            )
            dispatcher = JobDispatcher(register_default_stubs=True)
            dispatcher.register(
                "audio",
                create_marika_audio_handler(
                    fake,
                    cfg,
                    communicate_factory=lambda **_kw: _FakeEdgeCommunicate(
                        audio_only_chunks
                    ),
                    subprocess_runner=_make_fake_subprocess_runner(),
                ),
            )
            poller = WorkerPoller(cfg, WorkerQueueClient(fake), dispatcher)
            poller.poll_once()
            self.assertEqual(fake.jobs[0]["status"], "queued")  # NOT completed!
            self.assertIsNone(fake.episodes[EPISODE_ID]["audio_url"])
            self.assertEqual(fake.storage.uploads, {})
            self.assertEqual(list((Path(tmp) / "work_wb").glob("job-*")), [])

    # =========================================================================
    # Phase 3.10 Step 1 — Voice Profile, Handler Integration & A/B Harness Tests
    # =========================================================================

    def test_08_voice_profiles_resolution_validation_and_fallback(self) -> None:
        # 1. Distriklol & LunaVault resolve their distinct experimental candidates
        distrik = resolve_voice_profile("distriklol")
        self.assertEqual(distrik.voice, "id-ID-ArdiNeural")
        self.assertEqual(distrik.rate, "+8%")
        self.assertEqual(distrik.pitch, "+2Hz")

        luna = resolve_voice_profile("LunaVault")
        self.assertEqual(luna.voice, "id-ID-ArdiNeural")
        self.assertEqual(luna.rate, "-6%")
        self.assertEqual(luna.pitch, "-5Hz")

        # 2. Baseline profile preserved unchanged for A/B comparison & fallback
        self.assertEqual(BASELINE_VOICE_PROFILE.rate, "+0%")
        self.assertEqual(BASELINE_VOICE_PROFILE.pitch, "+0Hz")
        self.assertIn("distriklol", CHANNEL_VOICE_PROFILES)
        self.assertIn("lunavault", CHANNEL_VOICE_PROFILES)

        # 3. Unknown channel with strict_channel=False falls back safely to baseline
        fallback = resolve_voice_profile("unknown_channel", strict_channel=False)
        self.assertEqual(fallback, BASELINE_VOICE_PROFILE)
        self.assertEqual(
            resolve_voice_profile(None, strict_channel=False), BASELINE_VOICE_PROFILE
        )

        # 4. Invalid channel slug with strict_channel=True (production) raises PermanentJobError
        for bad_slug in ("", "   ", "evil_channel", None, 123):
            with self.assertRaises(PermanentJobError):
                validate_marika_channel_slug(bad_slug)
            with self.assertRaises(PermanentJobError):
                resolve_voice_profile(bad_slug, strict_channel=True)

        # 5. Malformed rate/pitch/voice rejected loudly (no silent corruption)
        for bad_rate in ("8%", "+99%", "fast", "", 10):
            with self.assertRaises(PermanentJobError):
                validate_rate_pitch(bad_rate, "+0Hz")
        for bad_pitch in ("2Hz", "+99Hz", "-2st", "", 5):
            with self.assertRaises(PermanentJobError):
                validate_rate_pitch("+0%", bad_pitch)
        with self.assertRaises(PermanentJobError):
            validate_voice_profile(VoiceProfile(voice="  ", rate="+0%", pitch="+0Hz"))

    def test_09_marika_handler_forwards_distinct_channel_profiles_and_blocks_payload_override(self) -> None:
        luna_ep_id = "33333333-3333-4333-8333-333333333333"
        luna_ch_id = "44444444-4444-4444-8444-444444444444"

        with tempfile.TemporaryDirectory() as tmp:
            fake = FullFakeSupabaseClient()
            fake.channels.append(
                {
                    "id": luna_ch_id,
                    "slug": "lunavault",
                    "voice_id": "id-ID-ArdiNeural",
                }
            )
            fake.episodes[luna_ep_id] = {
                "id": luna_ep_id,
                "channel_id": luna_ch_id,
                "channel_slug": "lunavault",
                "episode_number": 2,
                "status": "script_approved",
                "selected_script": "Berkas nomor dua dibuka malam ini.",
                "audio_url": None,
            }

            # Enqueue both channels; attempt untrusted payload override on Distriklol
            fake.rpc(
                "worker_enqueue_job",
                {
                    "p_episode_id": EPISODE_ID,
                    "p_job_type": "audio",
                    "p_payload_json": {
                        "rate": "+40%",
                        "pitch": "+30Hz",
                        "voice": "evil-voice",
                    },
                },
            ).execute()
            fake.rpc(
                "worker_enqueue_job",
                {"p_episode_id": luna_ep_id, "p_job_type": "audio"},
            ).execute()

            tts_calls: list[dict[str, Any]] = []

            def recording_factory(**kwargs: Any) -> _FakeEdgeCommunicate:
                tts_calls.append(dict(kwargs))
                return _FakeEdgeCommunicate(_valid_tts_chunks())

            cfg = WorkerConfig(
                supabase_url="https://example.supabase.co",
                supabase_secret_key="sb_secret_dummy_test_key_123456",
                worker_id="worker-marika-profiles",
                poll_interval_sec=0.05,
                heartbeat_interval_sec=0.05,
                temp_root=Path(tmp) / "work_profiles",
            )
            dispatcher = JobDispatcher(register_default_stubs=True)
            dispatcher.register(
                "audio",
                create_marika_audio_handler(
                    fake,
                    cfg,
                    communicate_factory=recording_factory,
                    subprocess_runner=_make_fake_subprocess_runner(ffprobe_duration=12.5),
                ),
            )
            poller = WorkerPoller(cfg, WorkerQueueClient(fake), dispatcher)
            poller.poll_once()
            poller.poll_once()

            self.assertEqual(len(tts_calls), 2)
            # Distriklol received +8% / +2Hz and IGNORED untrusted payload override
            self.assertEqual(tts_calls[0]["voice"], "id-ID-ArdiNeural")
            self.assertEqual(tts_calls[0]["rate"], "+8%")
            self.assertEqual(tts_calls[0]["pitch"], "+2Hz")
            self.assertEqual(tts_calls[0]["boundary"], "WordBoundary")

            # LunaVault received distinct -6% / -5Hz profile
            self.assertEqual(tts_calls[1]["voice"], "id-ID-ArdiNeural")
            self.assertEqual(tts_calls[1]["rate"], "-6%")
            self.assertEqual(tts_calls[1]["pitch"], "-5Hz")
            self.assertEqual(tts_calls[1]["boundary"], "WordBoundary")

            # Backward-compatible timestamps schema & t=0 alignment preserved on both
            for slug, ep_id in (("distriklol", EPISODE_ID), ("lunavault", luna_ep_id)):
                ts_key = f"{slug}/{ep_id}/audio/timestamps.json"
                ts_doc = json.loads(fake.storage.uploads[ts_key]["bytes"].decode("utf-8"))
                self.assertEqual(ts_doc["version"], 1)
                self.assertEqual(ts_doc["channelSlug"], slug)
                self.assertEqual(ts_doc["wordCount"], 3)
                self.assertEqual(ts_doc["words"][0]["startSec"], 0.0)

    def test_10_tts_rate_pitch_forwarding_and_backward_compatibility(self) -> None:
        recorded: list[dict[str, Any]] = []

        def fake_factory(**kwargs: Any) -> _FakeEdgeCommunicate:
            recorded.append(dict(kwargs))
            return _FakeEdgeCommunicate(_valid_tts_chunks())

        with tempfile.TemporaryDirectory() as tmp:
            # 1. Legacy call without rate/pitch defaults to +0% / +0Hz
            res_default = synthesize_voiceover_edge_tts(
                script_text="Di distrik ini.",
                output_path=Path(tmp) / "legacy.mp3",
                communicate_factory=fake_factory,
            )
            self.assertEqual(recorded[0]["rate"], "+0%")
            self.assertEqual(recorded[0]["pitch"], "+0Hz")
            self.assertEqual(recorded[0]["boundary"], "WordBoundary")
            self.assertEqual(len(res_default.timestamps), 3)
            self.assertEqual(res_default.timestamps[0].start_sec, 0.0)

            # 2. Explicit rate/pitch forwarded to Communicate
            synthesize_voiceover_edge_tts(
                script_text="Di distrik ini.",
                output_path=Path(tmp) / "custom.mp3",
                voice_id="id-ID-ArdiNeural",
                rate="+8%",
                pitch="+2Hz",
                communicate_factory=fake_factory,
            )
            self.assertEqual(recorded[1]["rate"], "+8%")
            self.assertEqual(recorded[1]["pitch"], "+2Hz")

            # 3. Invalid rate/pitch fails loudly before calling Edge-TTS
            with self.assertRaises(PermanentJobError):
                synthesize_voiceover_edge_tts(
                    script_text="Di distrik ini.",
                    output_path=Path(tmp) / "bad.mp3",
                    rate="bad",
                    pitch="+0Hz",
                    communicate_factory=fake_factory,
                )

    def test_11_offline_ab_voice_experiment_harness_mocked_and_cleanup(self) -> None:
        calls: list[dict[str, Any]] = []

        def fake_factory(**kwargs: Any) -> _FakeEdgeCommunicate:
            calls.append(dict(kwargs))
            return _FakeEdgeCommunicate(_valid_tts_chunks())

        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp) / "ab_out"
            script = "Di distrik ini, Kiko cuma mau beli es teh tapi disuruh bayar parkir dulu."
            results = run_offline_ab_voice_experiment(
                channel_slug="distriklol",
                script_text=script,
                output_dir=out_dir,
                samples=DEFAULT_AB_SAMPLES,
                communicate_factory=fake_factory,
                subprocess_runner=_make_fake_subprocess_runner(ffprobe_duration=4.2),
            )
            self.assertEqual(len(results), 3)
            self.assertEqual([r.sample_name for r in results], ["baseline", "candidate_a", "candidate_b"])
            self.assertEqual([c["rate"] for c in calls], ["+0%", "+8%", "-6%"])
            self.assertEqual([c["pitch"] for c in calls], ["+0Hz", "+2Hz", "-5Hz"])
            # Identical text used across all 3 samples
            self.assertTrue(all(c["text"] == script for c in calls))
            # Never writes production final_audio.mp3
            self.assertFalse((out_dir / "distriklol" / "final_audio.mp3").exists())
            meta_file = out_dir / "distriklol" / "ab_metadata.json"
            self.assertTrue(meta_file.is_file())
            meta = json.loads(meta_file.read_text(encoding="utf-8"))
            self.assertEqual(meta["channel"], "distriklol")
            self.assertEqual(len(meta["samples"]), 3)

            # Cleanup removes temp directory cleanly
            cleanup_ab_experiment_dir(out_dir)
            self.assertFalse(out_dir.exists())

    # =========================================================================
    # Phase 3.10 Step 2A — TTS Provider Abstraction & EdgeTtsAdapter Tests
    # =========================================================================

    def test_12_provider_abstraction_registry_and_multi_channel_routing(self) -> None:
        edge_adapter = EdgeTtsAdapter(
            communicate_factory=lambda **_kw: _FakeEdgeCommunicate(_valid_tts_chunks())
        )
        self.assertIsInstance(edge_adapter, TtsProviderAdapter)
        self.assertEqual(edge_adapter.name, EDGE_TTS_PROVIDER_NAME)
        self.assertTrue(edge_adapter.capabilities.supports_rate)
        self.assertTrue(edge_adapter.capabilities.supports_pitch)
        self.assertTrue(edge_adapter.capabilities.supports_word_timestamps)
        self.assertFalse(edge_adapter.capabilities.supports_emotion)

        # Dummy in-memory adapter (bukan integrasi provider eksternal) untuk uji routing multi-channel
        class _DummyAltAdapter:
            @property
            def name(self) -> str:
                return "mock_alt_tts"

            @property
            def capabilities(self) -> ProviderCapabilities:
                return ProviderCapabilities(
                    provider_name="mock_alt_tts",
                    supports_rate=True,
                    supports_emotion=True,
                    supported_voices=frozenset({"alt-narrator-v1"}),
                )

            def validate_config(self, identity: ProviderVoiceIdentity) -> ProviderVoiceIdentity:
                return validate_provider_voice_identity(identity, self.capabilities)

            def synthesize(self, request: TtsSynthesisRequest) -> ProviderSynthesisResult:
                raise NotImplementedError

        alt_adapter = _DummyAltAdapter()
        self.assertIsInstance(alt_adapter, TtsProviderAdapter)

        registry = TtsProviderRegistry(
            adapters={
                edge_adapter.name: edge_adapter,
                alt_adapter.name: alt_adapter,
            },
            channel_providers={
                "distriklol": "edge_tts",
                "lunavault": "mock_alt_tts",
            },
        )
        self.assertEqual(registry.list_providers(), ("edge_tts", "mock_alt_tts"))
        self.assertIs(registry.resolve_adapter_for_channel("distriklol"), edge_adapter)
        self.assertIs(registry.resolve_adapter_for_channel("lunavault"), alt_adapter)

        # Unregistered provider & non-adapter registration rejected
        with self.assertRaises(PermanentJobError):
            registry.get_adapter("nonexistent_provider")
        with self.assertRaises(PermanentJobError):
            registry.register("not-an-adapter")  # type: ignore[arg-type]

        # channels.voice_id legacy override HANYA berlaku untuk edge_tts, tidak untuk provider lain
        edge_identity = resolve_provider_voice_identity(
            "distriklol",
            provider_name="edge_tts",
            legacy_db_voice_id="id-ID-GadisNeural",
        )
        self.assertEqual(edge_identity.voice_id, "id-ID-GadisNeural")
        self.assertEqual(edge_identity.rate, "+8%")
        self.assertEqual(edge_identity.pitch, "+2Hz")

        alt_identity = resolve_provider_voice_identity(
            "lunavault",
            provider_name="mock_alt_tts",
            legacy_db_voice_id="id-ID-GadisNeural",
        )
        self.assertEqual(alt_identity.provider_name, "mock_alt_tts")
        self.assertNotEqual(alt_identity.voice_id, "id-ID-GadisNeural")

    def test_13_provider_config_validation_and_cross_provider_guard(self) -> None:
        # 1. Valid Edge-TTS identity passes
        valid_id = ProviderVoiceIdentity(
            channel_slug="distriklol",
            provider_name="edge_tts",
            voice_id="id-ID-ArdiNeural",
            rate="+8%",
            pitch="+2Hz",
            profile_id="distriklol_candidate_a",
        )
        checked = validate_provider_voice_identity(valid_id, EDGE_TTS_CAPABILITIES)
        self.assertEqual(checked.voice_id, "id-ID-ArdiNeural")
        self.assertEqual(checked.provider_name, "edge_tts")

        # 2. Provider mismatch rejected
        with self.assertRaises(PermanentJobError):
            validate_provider_voice_identity(
                ProviderVoiceIdentity(
                    channel_slug="distriklol",
                    provider_name="other_provider",
                    voice_id="id-ID-ArdiNeural",
                ),
                EDGE_TTS_CAPABILITIES,
            )

        # 3. Cross-provider voice_id rejected by Edge-TTS allowlist
        for foreign_voice in ("eleven_voice_abc123", "Puck", "en-US-AriaNeural", ""):
            with self.assertRaises(PermanentJobError):
                validate_provider_voice_identity(
                    ProviderVoiceIdentity(
                        channel_slug="lunavault",
                        provider_name="edge_tts",
                        voice_id=foreign_voice,
                    ),
                    EDGE_TTS_CAPABILITIES,
                )

        # 4. Invalid rate/pitch or invalid channel rejected
        with self.assertRaises(PermanentJobError):
            validate_provider_voice_identity(
                ProviderVoiceIdentity(
                    channel_slug="invalid_channel",
                    provider_name="edge_tts",
                    voice_id="id-ID-ArdiNeural",
                ),
                EDGE_TTS_CAPABILITIES,
            )
        with self.assertRaises(PermanentJobError):
            validate_provider_voice_identity(
                ProviderVoiceIdentity(
                    channel_slug="distriklol",
                    provider_name="edge_tts",
                    voice_id="id-ID-ArdiNeural",
                    rate="+99%",
                ),
                EDGE_TTS_CAPABILITIES,
            )

    def test_14_provider_synthesis_result_validation(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            valid_mp3 = Path(tmp) / "ok.mp3"
            valid_mp3.write_bytes(b"ID3-FAKE-AUDIO-DATA")
            empty_mp3 = Path(tmp) / "empty.mp3"
            empty_mp3.write_bytes(b"")

            w1 = WordTimestamp("Halo", 0, 2_000_000, 0.0, 0.2, 0.2)
            w2 = WordTimestamp("dunia", 3_000_000, 3_000_000, 0.3, 0.6, 0.3)

            # 1. Valid result passes (including within explicit duration tolerance)
            ok_res = ProviderSynthesisResult(
                audio_path=valid_mp3,
                provider_name="edge_tts",
                voice_id="id-ID-ArdiNeural",
                timestamps=(w1, w2),
                bytes_written=valid_mp3.stat().st_size,
            )
            self.assertEqual(
                validate_synthesis_result(ok_res, max_audio_duration_sec=0.6), ok_res
            )
            # Small rounding difference within 0.05s tolerance passes
            self.assertEqual(
                validate_synthesis_result(ok_res, max_audio_duration_sec=0.57), ok_res
            )

            # 2. Missing file & empty file rejected
            with self.assertRaises(PermanentJobError):
                validate_synthesis_result(
                    ProviderSynthesisResult(
                        audio_path=Path(tmp) / "missing.mp3",
                        provider_name="edge_tts",
                        voice_id="id-ID-ArdiNeural",
                        timestamps=(w1,),
                        bytes_written=10,
                    )
                )
            with self.assertRaises(PermanentJobError):
                validate_synthesis_result(
                    ProviderSynthesisResult(
                        audio_path=empty_mp3,
                        provider_name="edge_tts",
                        voice_id="id-ID-ArdiNeural",
                        timestamps=(w1,),
                        bytes_written=0,
                    )
                )

            # 3. Empty timestamps: rejected when require_word_timestamps=True, accepted when False
            empty_ts_res = ProviderSynthesisResult(
                audio_path=valid_mp3,
                provider_name="alt_no_ts",
                voice_id="alt-v1",
                timestamps=(),
                bytes_written=valid_mp3.stat().st_size,
            )
            with self.assertRaises(PermanentJobError):
                validate_synthesis_result(empty_ts_res, require_word_timestamps=True)
            self.assertEqual(
                validate_synthesis_result(empty_ts_res, require_word_timestamps=False),
                empty_ts_res,
            )

            # 4. NaN, +Infinity, -Infinity, negative timestamp, zero/negative duration rejected
            invalid_timestamps = [
                WordTimestamp("nan_start", 0, 1, math.nan, 0.2, 0.2),
                WordTimestamp("nan_end", 0, 1, 0.0, math.nan, 0.2),
                WordTimestamp("nan_dur", 0, 1, 0.0, 0.2, math.nan),
                WordTimestamp("inf_start", 0, 1, math.inf, 0.2, 0.2),
                WordTimestamp("inf_end", 0, 1, 0.0, math.inf, 0.2),
                WordTimestamp("ninf_dur", 0, 1, 0.0, 0.2, -math.inf),
                WordTimestamp("neg_start", 0, 1, -0.1, 0.2, 0.3),
                WordTimestamp("zero_dur", 0, 0, 0.2, 0.2, 0.0),
                WordTimestamp("zero_dur_field", 0, 0, 0.2, 0.4, 0.0),
                WordTimestamp("neg_dur", 0, 0, 0.5, 0.2, -0.3),
            ]
            for bad_wt in invalid_timestamps:
                with self.assertRaises(PermanentJobError):
                    validate_synthesis_result(
                        ProviderSynthesisResult(
                            audio_path=valid_mp3,
                            provider_name="edge_tts",
                            voice_id="id-ID-ArdiNeural",
                            timestamps=(bad_wt,),
                            bytes_written=valid_mp3.stat().st_size,
                        )
                    )

            # 5. Out-of-order timestamps rejected
            with self.assertRaises(PermanentJobError):
                validate_synthesis_result(
                    ProviderSynthesisResult(
                        audio_path=valid_mp3,
                        provider_name="edge_tts",
                        voice_id="id-ID-ArdiNeural",
                        timestamps=(w2, w1),  # 0.3 -> 0.0 out of order!
                        bytes_written=valid_mp3.stat().st_size,
                    )
                )

            # 6. Timestamp exceeding actual audio duration (+ tolerance) rejected
            with self.assertRaises(PermanentJobError):
                validate_synthesis_result(ok_res, max_audio_duration_sec=0.50)

            # 7. Handler-level validation rejects timestamps exceeding actual FFprobe duration
            fake = FullFakeSupabaseClient()
            fake.rpc(
                "worker_enqueue_job",
                {"p_episode_id": EPISODE_ID, "p_job_type": "audio", "p_max_attempts": 1},
            ).execute()
            cfg = WorkerConfig(
                supabase_url="https://example.supabase.co",
                supabase_secret_key="sb_secret_dummy_test_key_123456",
                worker_id="worker-marika-ts-bounds",
                poll_interval_sec=0.05,
                heartbeat_interval_sec=0.05,
                temp_root=Path(tmp) / "work_ts_bounds",
            )
            disp = JobDispatcher(register_default_stubs=True)
            disp.register(
                "audio",
                create_marika_audio_handler(
                    fake,
                    cfg,
                    # _valid_tts_chunks() ends at 1.0s, while FFprobe reports 0.4s -> must fail!
                    communicate_factory=lambda **_kw: _FakeEdgeCommunicate(
                        _valid_tts_chunks()
                    ),
                    subprocess_runner=_make_fake_subprocess_runner(ffprobe_duration=0.4),
                ),
            )
            poller = WorkerPoller(cfg, WorkerQueueClient(fake), disp)
            poller.poll_once()
            self.assertEqual(fake.jobs[0]["status"], "failed")
            self.assertIsNone(fake.episodes[EPISODE_ID]["audio_url"])
            self.assertEqual(fake.storage.uploads, {})

    def test_15_edge_tts_adapter_compatibility_and_error_handling(self) -> None:
        recorded: list[dict[str, Any]] = []

        def ok_factory(**kwargs: Any) -> _FakeEdgeCommunicate:
            recorded.append(dict(kwargs))
            return _FakeEdgeCommunicate(_valid_tts_chunks())

        adapter = EdgeTtsAdapter(communicate_factory=ok_factory)

        with tempfile.TemporaryDirectory() as tmp:
            identity = resolve_provider_voice_identity("distriklol", provider_name="edge_tts")
            out_path = Path(tmp) / "vo_adapter.mp3"
            res = adapter.synthesize(
                TtsSynthesisRequest(
                    script_text="Di distrik ini Kiko beli es teh.",
                    output_path=out_path,
                    voice_identity=identity,
                    timeout_sec=30.0,
                )
            )
            self.assertEqual(res.provider_name, "edge_tts")
            self.assertEqual(res.voice_id, "id-ID-ArdiNeural")
            self.assertEqual(res.audio_path, out_path)
            self.assertEqual(len(res.timestamps), 3)
            self.assertEqual(recorded[0]["rate"], "+8%")
            self.assertEqual(recorded[0]["pitch"], "+2Hz")
            self.assertEqual(recorded[0]["boundary"], "WordBoundary")

            # Error handling: empty script -> PermanentJobError
            with self.assertRaises(PermanentJobError):
                adapter.synthesize(
                    TtsSynthesisRequest(
                        script_text="   ",
                        output_path=Path(tmp) / "empty_script.mp3",
                        voice_identity=identity,
                    )
                )

            # Error handling: provider network error -> RetryableJobError
            err_adapter = EdgeTtsAdapter(
                communicate_factory=lambda **_kw: _FakeEdgeCommunicate(
                    [], error=ConnectionError("upstream reset")
                )
            )
            with self.assertRaises(RetryableJobError):
                err_adapter.synthesize(
                    TtsSynthesisRequest(
                        script_text="Tes error jaringan.",
                        output_path=Path(tmp) / "net_err.mp3",
                        voice_identity=identity,
                    )
                )

            # Error handling: timeout -> JobTimeoutError
            slow_adapter = EdgeTtsAdapter(
                communicate_factory=lambda **_kw: _FakeEdgeCommunicate(
                    _valid_tts_chunks(), delay=0.25
                )
            )
            with self.assertRaises(JobTimeoutError):
                slow_adapter.synthesize(
                    TtsSynthesisRequest(
                        script_text="Tes timeout.",
                        output_path=Path(tmp) / "timeout.mp3",
                        voice_identity=identity,
                        timeout_sec=0.05,
                    )
                )

    def test_16_step2b_voice_direction_plan_compatible_with_step2a_edge_adapter(self) -> None:
        from worker.src.marika.voice_direction import build_voice_direction_plan

        recorded: list[dict[str, Any]] = []

        def fake_factory(**kwargs: Any) -> _FakeEdgeCommunicate:
            recorded.append(dict(kwargs))
            return _FakeEdgeCommunicate(_valid_tts_chunks())

        adapter = EdgeTtsAdapter(communicate_factory=fake_factory)
        registry = TtsProviderRegistry(
            adapters={EDGE_TTS_PROVIDER_NAME: adapter},
            channel_providers={"distriklol": "edge_tts", "lunavault": "edge_tts"},
        )

        script = (
            "Di distrik ini Kiko beli es teh. "
            "Eh, disuruh bayar parkir dulu?! "
            "Bara cuma senyum datar..."
        )
        chosen_adapter = registry.resolve_adapter_for_channel("distriklol")
        base_id = resolve_provider_voice_identity("distriklol", provider_name=chosen_adapter.name)
        plan = build_voice_direction_plan(
            script_text=script,
            channel_slug="distriklol",
            base_identity=base_id,
            capabilities=chosen_adapter.capabilities,
        )
        self.assertEqual("".join(seg.text for seg in plan), script)

        with tempfile.TemporaryDirectory() as tmp:
            for seg in plan:
                res = chosen_adapter.synthesize(
                    TtsSynthesisRequest(
                        script_text=seg.text,
                        output_path=Path(tmp) / f"seg_{seg.index}.mp3",
                        voice_identity=seg.voice_identity,
                    )
                )
                self.assertEqual(res.provider_name, "edge_tts")
                self.assertEqual(res.voice_id, "id-ID-ArdiNeural")
                self.assertGreater(len(res.timestamps), 0)

        self.assertEqual(len(recorded), len(plan))

    def test_17_stage3f_preprocess_script_for_tts_strips_markers_and_preserves_dialogue(self) -> None:
        raw_script = (
            "\n\n\n"
            "[00:00 - 00:03]\n"
            "[00:03 - 00:06]\n"
            "Di distrik ini, mau beli galon harus lulus sidang!\n\n"
            "[00:12-00:22]\n"
            "Kiko bilang: \"Jangan cut antrean dong, Pak!\"\n"
            "Hard work itu penting buat masa depan.\n\n"
            "[00:22 - 00:36] Hard-cut! Dia tunjukin grafik 'Masa Depan Gue 2026'!\n"
            "[0:45]\n"
            "Jump-cut! Kiko langsung panik!\n"
            "Smash-cut! Pak Kumis coret papan nilai!\n"
            "Punch-cut! Bara melenggang santai.\n\n"
            "[00:01:05 - 00:01:12]\n"
            "Bara cuma jawab: \"Gue jalan kaki.\""
        )
        original_copy = str(raw_script)
        cleaned = preprocess_script_for_tts(raw_script)

        # Original string untouched
        self.assertEqual(raw_script, original_copy)
        # Timestamps removed (including blank lines before & consecutive timestamps)
        self.assertNotIn("[00:00 - 00:03]", cleaned)
        self.assertNotIn("[00:03 - 00:06]", cleaned)
        self.assertNotIn("[00:12-00:22]", cleaned)
        self.assertNotIn("[00:22 - 00:36]", cleaned)
        self.assertNotIn("[0:45]", cleaned)
        self.assertNotIn("[00:01:05 - 00:01:12]", cleaned)
        # Editorial cut cues removed (same-line after timestamp & standalone line)
        self.assertNotIn("Hard-cut!", cleaned)
        self.assertNotIn("Jump-cut!", cleaned)
        self.assertNotIn("Smash-cut!", cleaned)
        self.assertNotIn("Punch-cut!", cleaned)
        # Dialogue starting with ordinary words, containing 'cut', and year '2026' preserved intact
        self.assertIn("Di distrik ini, mau beli galon harus lulus sidang!", cleaned)
        self.assertIn("Jangan cut antrean dong, Pak!", cleaned)
        self.assertIn("Hard work itu penting buat masa depan.", cleaned)
        self.assertIn("Dia tunjukin grafik 'Masa Depan Gue 2026'!", cleaned)
        self.assertIn("Gue jalan kaki.", cleaned)
        # Multiple dialogue paragraphs preserved without excess blank lines
        self.assertGreaterEqual(cleaned.count("\n\n"), 3)
        self.assertNotIn("\n\n\n", cleaned)

        # Fail-closed on empty, timestamp-only, or editorial-cue-only inputs
        for invalid in (
            "",
            "   \n\t ",
            "[00:00 - 00:03]\n[00:03 - 00:06]",
            "Hard-cut!\nPunch-cut!",
            "[00:00 - 00:03]\nHard-cut!\n[0:45]",
        ):
            with self.assertRaises(PermanentJobError):
                preprocess_script_for_tts(invalid)

    def test_18_stage3f_handler_passes_preprocessed_script_for_both_voice_direction_modes(self) -> None:
        raw_script = (
            "[00:00 - 00:03]\n"
            "Di distrik ini, mau beli galon harus lulus sidang!\n\n"
            "[00:22 - 00:36]\n"
            "Hard-cut! Dia tunjukin grafik 'Masa Depan Gue 2026'!"
        )

        # Path 1: WORKER_VOICE_DIRECTION_ENABLED=false (default single-shot)
        with tempfile.TemporaryDirectory() as tmp:
            fake = FullFakeSupabaseClient()
            fake.episodes[EPISODE_ID]["selected_script"] = raw_script
            fake.rpc(
                "worker_enqueue_job",
                {"p_episode_id": EPISODE_ID, "p_job_type": "audio"},
            ).execute()
            cfg = WorkerConfig(
                supabase_url="https://example.supabase.co",
                supabase_secret_key="sb_secret_dummy_test_key_123456",
                worker_id="worker-marika-stage3f-1",
                poll_interval_sec=0.05,
                heartbeat_interval_sec=0.05,
                temp_root=Path(tmp) / "work",
            )
            captured_texts: list[str] = []

            def fake_factory(**kwargs: Any) -> _FakeEdgeCommunicate:
                captured_texts.append(kwargs["text"])
                return _FakeEdgeCommunicate(_valid_tts_chunks())

            dispatcher = JobDispatcher(register_default_stubs=True)
            dispatcher.register(
                "audio",
                create_marika_audio_handler(
                    fake,
                    cfg,
                    communicate_factory=fake_factory,
                    subprocess_runner=_make_fake_subprocess_runner(),
                    voice_direction_enabled=False,
                ),
            )
            poller = WorkerPoller(cfg, WorkerQueueClient(fake), dispatcher)
            self.assertTrue(poller.poll_once())
            self.assertEqual(fake.jobs[0]["status"], "completed")
            self.assertEqual(len(captured_texts), 1)
            self.assertNotIn("[00:00 - 00:03]", captured_texts[0])
            self.assertNotIn("[00:22 - 00:36]", captured_texts[0])
            self.assertNotIn("Hard-cut!", captured_texts[0])
            self.assertIn("Masa Depan Gue 2026", captured_texts[0])
            # Stored DB selected_script remains untouched
            self.assertEqual(fake.episodes[EPISODE_ID]["selected_script"], raw_script)

        # Path 2: WORKER_VOICE_DIRECTION_ENABLED=true (multi-segment)
        from worker.tests.test_audio_assembly import _make_fake_ffmpeg_runner

        with tempfile.TemporaryDirectory() as tmp:
            fake = FullFakeSupabaseClient()
            fake.episodes[EPISODE_ID]["selected_script"] = raw_script
            fake.rpc(
                "worker_enqueue_job",
                {"p_episode_id": EPISODE_ID, "p_job_type": "audio"},
            ).execute()
            cfg = WorkerConfig(
                supabase_url="https://example.supabase.co",
                supabase_secret_key="sb_secret_dummy_test_key_123456",
                worker_id="worker-marika-stage3f-2",
                poll_interval_sec=0.05,
                heartbeat_interval_sec=0.05,
                temp_root=Path(tmp) / "work",
            )
            captured_segments: list[str] = []

            def fake_factory_vd(**kwargs: Any) -> _FakeEdgeCommunicate:
                captured_segments.append(kwargs["text"])
                return _FakeEdgeCommunicate(_valid_tts_chunks())

            dispatcher = JobDispatcher(register_default_stubs=True)
            dispatcher.register(
                "audio",
                create_marika_audio_handler(
                    fake,
                    cfg,
                    communicate_factory=fake_factory_vd,
                    subprocess_runner=_make_fake_ffmpeg_runner(),
                    voice_direction_enabled=True,
                ),
            )
            poller = WorkerPoller(cfg, WorkerQueueClient(fake), dispatcher)
            self.assertTrue(poller.poll_once())
            self.assertEqual(fake.jobs[0]["status"], "completed")
            self.assertGreaterEqual(len(captured_segments), 1)
            joined = "".join(captured_segments)
            self.assertNotIn("[00:00 - 00:03]", joined)
            self.assertNotIn("[00:22 - 00:36]", joined)
            self.assertNotIn("Hard-cut!", joined)
            self.assertIn("Masa Depan Gue 2026", joined)
            # Stored DB selected_script remains untouched
            self.assertEqual(fake.episodes[EPISODE_ID]["selected_script"], raw_script)


class TestIncrement36MC2DialogueTurnsReader(unittest.TestCase):
    """Increment 3.6M-C2: Worker Marika reader tests for `episodes.dialogue_turns_json`."""

    SAMPLE_SCRIPT = (
        "[00:00 - 00:04] Narator: Di distrik ini ada aturan baru soal galon kosong.\n"
        "[00:04 - 00:09] Pak Kumis: Kiko, galon kamu belum dicap stempel RT!\n"
        "[00:09 - 00:14] Kiko: Lah Pak Kumis, ini galon baru saya beli di warung!\n"
        "[00:14 - 00:18] Bara: Waduh, aku pura-pura tidak lihat saja deh."
    )

    VALID_TURNS = [
        {"speaker": "narrator", "text": "Di distrik ini ada aturan baru soal galon kosong."},
        {"speaker": "pak_kumis", "text": "Kiko, galon kamu belum dicap stempel RT!"},
        {"speaker": "kiko", "text": "Lah Pak Kumis, ini galon baru saya beli di warung!"},
        {"speaker": "bara", "text": "Waduh, aku pura-pura tidak lihat saja deh."},
    ]

    def _build_fake_supabase(
        self,
        *,
        channel_slug: str = "distriklol",
        selected_script: str | None = None,
        dialogue_turns_json: Any = None,
    ) -> Any:
        from worker.src.marika.storage_repo import fetch_episode_audio_input

        script_value = self.SAMPLE_SCRIPT if selected_script is None else selected_script
        channel_id = "ch-distriklol-1" if channel_slug == "distriklol" else "ch-lunavault-1"

        class _ReaderFakeSupabase:
            def __init__(self) -> None:
                self.episodes = [
                    {
                        "id": EPISODE_ID,
                        "channel_id": channel_id,
                        "episode_number": 9003,
                        "status": "script_approved",
                        "selected_script": script_value,
                        "dialogue_turns_json": dialogue_turns_json,
                    }
                ]
                self.channels = [
                    {
                        "id": channel_id,
                        "slug": channel_slug,
                        "voice_id": DEFAULT_VOICE_ID,
                    }
                ]

            def table(self, name: str) -> _FakeTableQuery:
                if name == "episodes":
                    return _FakeTableQuery(self.episodes, name)
                if name == "channels":
                    return _FakeTableQuery(self.channels, name)
                raise AssertionError(f"Unexpected table: {name}")

        return _ReaderFakeSupabase(), fetch_episode_audio_input

    def test_distriklol_valid_dialogue_turns_loaded(self) -> None:
        fake, fetch_fn = self._build_fake_supabase(
            channel_slug="distriklol",
            dialogue_turns_json=self.VALID_TURNS,
        )
        ep_input = fetch_fn(fake, EPISODE_ID)
        self.assertIsNotNone(ep_input.dialogue_turns)
        assert ep_input.dialogue_turns is not None
        self.assertEqual(len(ep_input.dialogue_turns), 4)
        self.assertEqual(ep_input.dialogue_turns[0].speaker, "narrator")
        self.assertEqual(ep_input.dialogue_turns[1].speaker, "pak_kumis")
        self.assertEqual(ep_input.dialogue_turns[2].speaker, "kiko")
        self.assertEqual(ep_input.dialogue_turns[3].speaker, "bara")
        # selected_script is never mutated
        self.assertEqual(ep_input.selected_script, self.SAMPLE_SCRIPT)

    def test_legacy_episode_with_null_dialogue_turns_remains_valid(self) -> None:
        fake, fetch_fn = self._build_fake_supabase(
            channel_slug="distriklol",
            dialogue_turns_json=None,
        )
        ep_input = fetch_fn(fake, EPISODE_ID)
        self.assertIsNone(ep_input.dialogue_turns)
        self.assertEqual(ep_input.selected_script, self.SAMPLE_SCRIPT)

    def test_unknown_speaker_rejected_fail_closed(self) -> None:
        bad_turns = [dict(t) for t in self.VALID_TURNS]
        bad_turns[2]["speaker"] = "pak_rt_asing"
        fake, fetch_fn = self._build_fake_supabase(
            channel_slug="distriklol",
            dialogue_turns_json=bad_turns,
        )
        with self.assertRaises(PermanentJobError) as ctx:
            fetch_fn(fake, EPISODE_ID)
        self.assertIn("unsupported speaker", str(ctx.exception))

    def test_empty_text_rejected(self) -> None:
        bad_turns = [dict(t) for t in self.VALID_TURNS]
        bad_turns[1]["text"] = "   "
        fake, fetch_fn = self._build_fake_supabase(
            channel_slug="distriklol",
            dialogue_turns_json=bad_turns,
        )
        with self.assertRaises(PermanentJobError) as ctx:
            fetch_fn(fake, EPISODE_ID)
        self.assertIn("non-empty string", str(ctx.exception))

    def test_malformed_metadata_structure_rejected(self) -> None:
        for bad_payload in ({}, [], ["not-an-object"], "invalid-string"):
            fake, fetch_fn = self._build_fake_supabase(
                channel_slug="distriklol",
                dialogue_turns_json=bad_payload,
            )
            with self.assertRaises(PermanentJobError):
                fetch_fn(fake, EPISODE_ID)

    def test_inconsistent_metadata_with_selected_script_rejected(self) -> None:
        # Case A: Missing trailing dialogue turn
        fake_missing, fetch_fn = self._build_fake_supabase(
            channel_slug="distriklol",
            dialogue_turns_json=self.VALID_TURNS[:3],
        )
        with self.assertRaises(PermanentJobError) as ctx_a:
            fetch_fn(fake_missing, EPISODE_ID)
        self.assertIn("inconsistent with selected_script", str(ctx_a.exception))

        # Case B: Swapped speaker against explicit prefix in selected_script
        swapped = [dict(t) for t in self.VALID_TURNS]
        swapped[1]["speaker"] = "kiko"
        swapped[2]["speaker"] = "pak_kumis"
        fake_swapped, fetch_fn = self._build_fake_supabase(
            channel_slug="distriklol",
            dialogue_turns_json=swapped,
        )
        with self.assertRaises(PermanentJobError) as ctx_b:
            fetch_fn(fake_swapped, EPISODE_ID)
        self.assertIn("inconsistent with selected_script", str(ctx_b.exception))

        # selected_script in DB remains untouched
        self.assertEqual(fake_swapped.episodes[0]["selected_script"], self.SAMPLE_SCRIPT)

    def test_lunavault_episode_ignores_dialogue_turns_and_stays_isolated(self) -> None:
        luna_script = (
            "Di arsip gelap tahun 1974, ditemukan pita rekaman misterius tanpa label pengirim."
        )
        fake_null, fetch_fn = self._build_fake_supabase(
            channel_slug="lunavault",
            selected_script=luna_script,
            dialogue_turns_json=None,
        )
        ep_null = fetch_fn(fake_null, EPISODE_ID)
        self.assertEqual(ep_null.channel_slug, "lunavault")
        self.assertIsNone(ep_null.dialogue_turns)
        self.assertEqual(ep_null.selected_script, luna_script)

        # Even if unexpected non-null value existed, LunaVault is never forced to process it
        fake_non_null, fetch_fn = self._build_fake_supabase(
            channel_slug="lunavault",
            selected_script=luna_script,
            dialogue_turns_json=[{"speaker": "unknown", "text": ""}],
        )
        ep_ignored = fetch_fn(fake_non_null, EPISODE_ID)
        self.assertIsNone(ep_ignored.dialogue_turns)


if __name__ == "__main__":
    unittest.main()
