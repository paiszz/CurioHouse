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
import subprocess
import tempfile
import unittest
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from worker.src.config import WorkerConfig
from worker.src.dispatcher import JobDispatcher
from worker.src.errors import JobTimeoutError, PermanentJobError, RetryableJobError
from worker.src.marika.ffmpeg_audio import probe_audio, process_and_mix_audio
from worker.src.marika.handler import create_marika_audio_handler
from worker.src.marika.tts import (
    DEFAULT_VOICE_ID,
    convert_word_boundary_event,
    synthesize_voiceover_edge_tts,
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


if __name__ == "__main__":
    unittest.main()
