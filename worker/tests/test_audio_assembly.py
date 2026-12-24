"""Offline deterministic unit, integration, transient & resource tests untuk Phase 3.10 Step 2C.

100% offline: nol live TTS, nol akses Supabase, nol render video.
"""

from __future__ import annotations

import ctypes
import json
import math
import shutil
import struct
import subprocess
import tempfile
import threading
import time
import tracemalloc
import unittest
import wave
from pathlib import Path
from typing import Any

from worker.src.config import WorkerConfig
from worker.src.dispatcher import JobExecutionContext
from worker.src.ekko.contracts import validate_timestamps_document
from worker.src.errors import (
    JobTimeoutError,
    LeaseLostError,
    PermanentJobError,
    RetryableJobError,
)
from worker.src.marika.audio_assembly import (
    AssembledSegmentTiming,
    AudioAssembler,
    AudioValidator,
    SegmentSynthesisOrchestrator,
    TimestampReconstructor,
    pause_ms_to_pcm_frames,
    pcm_frames_to_ticks,
    read_canonical_wav_frame_count,
)
from worker.src.marika.ffmpeg_audio import (
    CANONICAL_PCM_CHANNELS,
    CANONICAL_PCM_SAMPLE_RATE,
    CANONICAL_PCM_SAMPLE_WIDTH_BYTES,
    decode_audio_to_pcm_wav,
    encode_wav_to_mp3,
)
from worker.src.marika.handler import create_marika_audio_handler
from worker.src.marika.providers import (
    EDGE_TTS_CAPABILITIES,
    EDGE_TTS_PROVIDER_NAME,
    ProviderCapabilities,
    ProviderSynthesisResult,
    ProviderVoiceIdentity,
    TtsProviderRegistry,
    TtsSynthesisRequest,
    validate_provider_voice_identity,
)
from worker.src.marika.tts import TICKS_PER_SECOND, WordTimestamp
from worker.src.marika.voice_direction import build_voice_direction_plan
from worker.src.marika.voice_profiles import resolve_provider_voice_identity
from worker.src.supabase_queue import ClaimedJob
from worker.tests.test_worker_queue_and_poller import EPISODE_ID


class _FakeResponse:
    def __init__(self, data: Any = None, error: Any = None) -> None:
        self.data = data
        self.error = error


class _FakeTableQuery:
    def __init__(self, sb: "FakeMarikaSupabase", table_name: str) -> None:
        self._sb = sb
        self._table = table_name
        self._update_payload: dict[str, Any] | None = None

    def select(self, _cols: str) -> "_FakeTableQuery":
        return self

    def update(self, payload: dict[str, Any]) -> "_FakeTableQuery":
        self._update_payload = dict(payload)
        return self

    def eq(self, _col: str, _val: Any) -> "_FakeTableQuery":
        return self

    def in_(self, _col: str, _vals: Any) -> "_FakeTableQuery":
        return self

    def execute(self) -> _FakeResponse:
        if self._update_payload is not None and self._table == "episodes":
            self._sb.episode_row.update(self._update_payload)
            return _FakeResponse(data=[dict(self._sb.episode_row)])
        if self._table == "episodes":
            return _FakeResponse(data=[dict(self._sb.episode_row)])
        if self._table == "channels":
            return _FakeResponse(data=[dict(self._sb.channel_row)])
        return _FakeResponse(data=[])


class _FakeStorageBucket:
    def __init__(self, sb: "FakeMarikaSupabase") -> None:
        self._sb = sb

    def upload(self, *, path: str, file: bytes, file_options: dict[str, Any]) -> dict[str, Any]:
        if self._sb.on_upload is not None:
            self._sb.on_upload(path, len(self._sb.storage_uploads))
        self._sb.storage_uploads.append((path, file, dict(file_options)))
        return {"path": path}


class _FakeStorage:
    def __init__(self, sb: "FakeMarikaSupabase") -> None:
        self._sb = sb

    def from_(self, _bucket: str) -> _FakeStorageBucket:
        return _FakeStorageBucket(self._sb)


class FakeMarikaSupabase:
    """In-memory fake Supabase DB & Storage client untuk test offline Step 2C."""

    def __init__(
        self,
        *,
        channel_slug: str = "distriklol",
        selected_script: str = "Halo dunia.",
        voice_id: str = "id-ID-ArdiNeural",
        on_upload: Any = None,
    ) -> None:
        self.episode_row: dict[str, Any] = {
            "id": EPISODE_ID,
            "channel_id": "33333333-3333-4333-8333-333333333333",
            "episode_number": 1,
            "status": "producing_audio",
            "selected_script": selected_script,
            "audio_url": None,
        }
        self.channel_row: dict[str, Any] = {
            "id": "33333333-3333-4333-8333-333333333333",
            "slug": channel_slug,
            "voice_id": voice_id,
        }
        self.storage_uploads: list[tuple[str, bytes, dict[str, Any]]] = []
        self.on_upload = on_upload
        self.storage = _FakeStorage(self)

    def table(self, name: str) -> _FakeTableQuery:
        return _FakeTableQuery(self, name)

HAS_LOCAL_FFMPEG = (
    shutil.which("ffmpeg") is not None and shutil.which("ffprobe") is not None
)


def _write_synthetic_wav(
    path: Path,
    num_frames: int,
    *,
    sample_rate: int = CANONICAL_PCM_SAMPLE_RATE,
    channels: int = CANONICAL_PCM_CHANNELS,
    impulse_frames: tuple[int, ...] = (),
    impulse_width: int = 44,
    impulse_amp: int = 26000,
) -> Path:
    """Membuat file WAV PCM 16-bit stereo deterministik dengan impuls tajam opsional."""
    path.parent.mkdir(parents=True, exist_ok=True)
    # Gunakan bytearray chunk agar cepat dan hemat memori
    samples = bytearray(num_frames * channels * CANONICAL_PCM_SAMPLE_WIDTH_BYTES)
    frame_stride = channels * CANONICAL_PCM_SAMPLE_WIDTH_BYTES
    packed_impulse = struct.pack("<hh", impulse_amp, impulse_amp)
    for start_f in impulse_frames:
        for f in range(max(0, start_f), min(num_frames, start_f + impulse_width)):
            off = f * frame_stride
            samples[off : off + frame_stride] = packed_impulse

    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(CANONICAL_PCM_SAMPLE_WIDTH_BYTES)
        wf.setframerate(sample_rate)
        wf.writeframes(bytes(samples))
    return path


def _make_word(word: str, offset_ticks: int, duration_ticks: int) -> WordTimestamp:
    return WordTimestamp(
        word=word,
        offset_ticks=offset_ticks,
        duration_ticks=duration_ticks,
        start_sec=round(offset_ticks / TICKS_PER_SECOND, 4),
        end_sec=round((offset_ticks + duration_ticks) / TICKS_PER_SECOND, 4),
        duration_sec=round(duration_ticks / TICKS_PER_SECOND, 4),
    )


def _make_fake_ffmpeg_runner(
    *,
    segment_frames_by_name: dict[str, int] | None = None,
    default_segment_frames: int = 44100,
    final_duration_override: float | None = None,
    final_codec_override: str = "mp3",
    final_sample_rate_override: int = 44100,
    final_channels_override: int = 2,
):
    """Fake subprocess runner deterministik untuk FFmpeg/FFprobe tanpa binary eksternal."""
    recorded_durations: dict[str, float] = {}

    def _runner(cmd: list[str], **_kwargs: Any) -> subprocess.CompletedProcess[str]:
        exe = Path(cmd[0]).name.lower()
        if "ffprobe" in exe:
            target = Path(cmd[-1])
            if target.suffix.lower() == ".wav":
                frames = read_canonical_wav_frame_count(target)
                dur = round(frames / float(CANONICAL_PCM_SAMPLE_RATE), 3)
                payload = {
                    "streams": [
                        {
                            "codec_type": "audio",
                            "codec_name": "pcm_s16le",
                            "sample_rate": str(CANONICAL_PCM_SAMPLE_RATE),
                            "channels": CANONICAL_PCM_CHANNELS,
                        }
                    ],
                    "format": {
                        "duration": str(dur),
                        "size": str(target.stat().st_size),
                        "bit_rate": "1411200",
                    },
                }
            else:
                is_final = target.name == "final_audio.mp3"
                dur = (
                    final_duration_override
                    if (is_final and final_duration_override is not None)
                    else recorded_durations.get(str(target), 3.0)
                )
                payload = {
                    "streams": [
                        {
                            "codec_type": "audio",
                            "codec_name": final_codec_override if is_final else "mp3",
                            "sample_rate": str(
                                final_sample_rate_override if is_final else 44100
                            ),
                            "channels": final_channels_override if is_final else 2,
                        }
                    ],
                    "format": {
                        "duration": str(round(dur, 3)),
                        "size": str(target.stat().st_size),
                        "bit_rate": "192000",
                    },
                }
            return subprocess.CompletedProcess(
                args=cmd, returncode=0, stdout=json.dumps(payload), stderr=""
            )

        # FFmpeg command
        out_path = Path(cmd[-1])
        out_path.parent.mkdir(parents=True, exist_ok=True)
        in_idx = cmd.index("-i") + 1
        in_path = Path(cmd[in_idx])

        if out_path.suffix.lower() == ".wav":
            frames = default_segment_frames
            if segment_frames_by_name and in_path.name in segment_frames_by_name:
                frames = segment_frames_by_name[in_path.name]
            _write_synthetic_wav(out_path, frames)
        else:
            # Encode WAV -> voiceover.mp3 atau voiceover.mp3 -> final_audio.mp3
            if in_path.suffix.lower() == ".wav":
                frames = read_canonical_wav_frame_count(in_path)
                recorded_durations[str(out_path)] = round(
                    frames / float(CANONICAL_PCM_SAMPLE_RATE), 3
                )
            else:
                recorded_durations[str(out_path)] = recorded_durations.get(
                    str(in_path), 3.0
                )
            out_path.write_bytes(b"ID3-FAKE-MP3-OUTPUT-" + out_path.name.encode("utf-8"))

        return subprocess.CompletedProcess(args=cmd, returncode=0, stdout="", stderr="")

    return _runner


class _ScriptedFakeAdapter:
    """Adapter TTS palsu yang mendukung simulasi retry, timeout, permanent error, dan tanpa timestamps."""

    def __init__(
        self,
        *,
        provider_name: str = EDGE_TTS_PROVIDER_NAME,
        capabilities: ProviderCapabilities = EDGE_TTS_CAPABILITIES,
        behavior_by_call: list[Exception | str] | None = None,
        emit_timestamps: bool = True,
    ) -> None:
        self._name = provider_name
        self._capabilities = capabilities
        self._behavior = list(behavior_by_call or [])
        self._emit_timestamps = emit_timestamps
        self.calls: list[TtsSynthesisRequest] = []

    @property
    def name(self) -> str:
        return self._name

    @property
    def capabilities(self) -> ProviderCapabilities:
        return self._capabilities

    def validate_config(
        self, identity: ProviderVoiceIdentity
    ) -> ProviderVoiceIdentity:
        return validate_provider_voice_identity(identity, self._capabilities)

    def synthesize(self, request: TtsSynthesisRequest) -> ProviderSynthesisResult:
        self.calls.append(request)
        if self._behavior:
            action = self._behavior.pop(0)
            if isinstance(action, Exception):
                # Tulis file parsial dulu untuk membuktikan orchestrator menghapusnya
                request.output_path.parent.mkdir(parents=True, exist_ok=True)
                request.output_path.write_bytes(b"PARTIAL-CORRUPT-DATA")
                raise action

        request.output_path.parent.mkdir(parents=True, exist_ok=True)
        payload = f"FAKE-AUDIO-{len(self.calls)}-{request.script_text[:12]}".encode("utf-8")
        request.output_path.write_bytes(payload)

        words = [w for w in request.script_text.strip().split() if w]
        timestamps: tuple[WordTimestamp, ...] = ()
        if self._emit_timestamps and self._capabilities.supports_word_timestamps:
            step = 1_500_000  # 0.15s per kata (muat dalam 1.0s untuk <= 6 kata; skala otomatis)
            if words and len(words) * step > 9_000_000:
                step = max(200_000, 8_500_000 // len(words))
            dur = max(100_000, step - 50_000)
            timestamps = tuple(
                _make_word(w, idx * step, dur) for idx, w in enumerate(words)
            )

        return ProviderSynthesisResult(
            audio_path=request.output_path,
            provider_name=self._name,
            voice_id=request.voice_identity.voice_id,
            timestamps=timestamps,
            bytes_written=len(payload),
            metadata={"callIndex": len(self.calls)},
        )


def _get_process_rss_bytes() -> int | None:
    """Membaca WorkingSetSize (RSS) proses saat ini di Windows via ctypes tanpa dependency luar."""
    try:
        class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
            _fields_ = [
                ("cb", ctypes.c_ulong),
                ("PageFaultCount", ctypes.c_ulong),
                ("PeakWorkingSetSize", ctypes.c_size_t),
                ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t),
                ("PeakPagefileUsage", ctypes.c_size_t),
            ]

        counters = PROCESS_MEMORY_COUNTERS()
        counters.cb = ctypes.sizeof(counters)
        kernel32 = ctypes.windll.kernel32
        psapi = ctypes.windll.psapi
        kernel32.GetCurrentProcess.restype = ctypes.c_void_p
        psapi.GetProcessMemoryInfo.argtypes = [
            ctypes.c_void_p,
            ctypes.POINTER(PROCESS_MEMORY_COUNTERS),
            ctypes.c_ulong,
        ]
        psapi.GetProcessMemoryInfo.restype = ctypes.c_int
        handle = kernel32.GetCurrentProcess()
        if psapi.GetProcessMemoryInfo(handle, ctypes.byref(counters), counters.cb):
            return int(counters.PeakWorkingSetSize)
    except Exception:
        return None
    return None


def _dir_size_bytes(root: Path) -> int:
    total = 0
    for p in root.rglob("*"):
        if p.is_file():
            total += p.stat().st_size
    return total


class AudioAssemblyStep2CTests(unittest.TestCase):
    def _make_config(
        self, temp_root: Path, *, voice_direction_enabled: bool = False
    ) -> WorkerConfig:
        return WorkerConfig(
            supabase_url="https://example.supabase.co",
            supabase_secret_key="sb_secret_test_key",
            worker_id="worker-step2c-test",
            temp_root=temp_root,
            voice_direction_enabled=voice_direction_enabled,
        )

    def _make_ctx(
        self,
        work_dir: Path,
        *,
        channel_slug: str = "distriklol",
        lease_lost: bool = False,
        cancelled: bool = False,
    ) -> JobExecutionContext:
        lease_ev = threading.Event()
        if lease_lost:
            lease_ev.set()
        cancel_ev = threading.Event()
        if cancelled:
            cancel_ev.set()
        job = ClaimedJob(
            id="11111111-2222-4333-8444-555555555555",
            episode_id=EPISODE_ID,
            channel_slug=channel_slug,
            job_type="audio",
            payload_json={},
            status="running",
            locked_by="worker-step2c-test",
            locked_at="2026-12-02T00:00:00Z",
            heartbeat_at="2026-12-02T00:00:00Z",
            attempts=1,
            max_attempts=3,
        )
        return JobExecutionContext(
            job=job,
            work_dir=work_dir,
            lease_lost_event=lease_ev,
            shutdown_event=threading.Event(),
            log=lambda _msg: None,
            cancel_event=cancel_ev,
        )

    # ------------------------------------------------------------------
    # 1. Config feature flag default FALSE
    # ------------------------------------------------------------------
    def test_01_config_voice_direction_flag_defaults_false(self) -> None:
        base_env = {
            "SUPABASE_URL": "https://example.supabase.co",
            "SUPABASE_SECRET_KEY": "secret",
        }
        cfg_default = WorkerConfig.from_env(base_env)
        self.assertFalse(cfg_default.voice_direction_enabled)

        cfg_true = WorkerConfig.from_env(
            {**base_env, "WORKER_VOICE_DIRECTION_ENABLED": "true"}
        )
        self.assertTrue(cfg_true.voice_direction_enabled)

        cfg_false = WorkerConfig.from_env(
            {**base_env, "WORKER_VOICE_DIRECTION_ENABLED": "false"}
        )
        self.assertFalse(cfg_false.voice_direction_enabled)

        with self.assertRaises(ValueError):
            WorkerConfig.from_env(
                {**base_env, "WORKER_VOICE_DIRECTION_ENABLED": "maybe"}
            )

    # ------------------------------------------------------------------
    # 2. Orchestrator: retry, timeout, permanent error, lease loss, cancel, no mixing
    # ------------------------------------------------------------------
    def test_02_orchestrator_retry_anti_duplicate_and_failure_modes(self) -> None:
        base_id = resolve_provider_voice_identity("distriklol", provider_name="edge_tts")
        segments = build_voice_direction_plan(
            script_text="Kiko beli es teh. Bara menatap datar... Emangnya gratis?!",
            channel_slug="distriklol",
            base_identity=base_id,
            capabilities=EDGE_TTS_CAPABILITIES,
        )
        self.assertGreaterEqual(len(segments), 3)

        # A. Segmen ke-2 gagal 2x (RetryableJobError + JobTimeoutError) lalu sukses attempt ke-3
        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp)
            adapter = _ScriptedFakeAdapter(
                behavior_by_call=[
                    "ok",  # seg 0 attempt 1
                    RetryableJobError("net hiccup"),  # seg 1 attempt 1
                    JobTimeoutError("slow stream"),  # seg 1 attempt 2
                    "ok",  # seg 1 attempt 3
                    "ok",  # seg 2 attempt 1
                ]
            )
            reg = TtsProviderRegistry(adapters={EDGE_TTS_PROVIDER_NAME: adapter})
            orch = SegmentSynthesisOrchestrator(
                registry=reg, max_retries=2, sleep_fn=lambda _s: None
            )
            results = orch.synthesize_segments(segments, work_dir=work_dir)
            self.assertEqual(len(results), len(segments))
            self.assertEqual(results[1].attempts_used, 3)
            # Pastikan file attempt gagal sudah terhapus (anti-duplikasi)
            seg_dir = work_dir / "segments"
            self.assertFalse((seg_dir / "seg_01_attempt_1.raw").exists())
            self.assertFalse((seg_dir / "seg_01_attempt_2.raw").exists())
            self.assertTrue((seg_dir / "seg_01_attempt_3.raw").exists())

        # B. Gagal 3x berturut-turut -> abort tanpa hasil parsial (tidak ada attempt ke-4)
        with tempfile.TemporaryDirectory() as tmp:
            adapter = _ScriptedFakeAdapter(
                behavior_by_call=[
                    "ok",
                    RetryableJobError("err1"),
                    RetryableJobError("err2"),
                    RetryableJobError("err3"),
                ]
            )
            reg = TtsProviderRegistry(adapters={EDGE_TTS_PROVIDER_NAME: adapter})
            orch = SegmentSynthesisOrchestrator(
                registry=reg, max_retries=2, sleep_fn=lambda _s: None
            )
            with self.assertRaises(RetryableJobError):
                orch.synthesize_segments(segments, work_dir=Path(tmp))
            self.assertEqual(len(adapter.calls), 4)  # 1 (seg 0) + 3 (seg 1)

        # C. PermanentJobError -> 0 retry
        with tempfile.TemporaryDirectory() as tmp:
            adapter = _ScriptedFakeAdapter(
                behavior_by_call=["ok", PermanentJobError("invalid voice")]
            )
            reg = TtsProviderRegistry(adapters={EDGE_TTS_PROVIDER_NAME: adapter})
            orch = SegmentSynthesisOrchestrator(
                registry=reg, max_retries=2, sleep_fn=lambda _s: None
            )
            with self.assertRaises(PermanentJobError):
                orch.synthesize_segments(segments, work_dir=Path(tmp))
            self.assertEqual(len(adapter.calls), 2)

        # D. Lease lost & cancel signal
        with tempfile.TemporaryDirectory() as tmp:
            adapter = _ScriptedFakeAdapter()
            reg = TtsProviderRegistry(adapters={EDGE_TTS_PROVIDER_NAME: adapter})
            orch = SegmentSynthesisOrchestrator(
                registry=reg, max_retries=2, sleep_fn=lambda _s: None
            )
            with self.assertRaises(LeaseLostError):
                orch.synthesize_segments(
                    segments,
                    work_dir=Path(tmp),
                    check_lease=lambda: (_ for _ in ()).throw(LeaseLostError("lost")),
                )
            self.assertEqual(len(adapter.calls), 0)

            cancel_ev = threading.Event()
            cancel_ev.set()
            with self.assertRaises(JobTimeoutError):
                orch.synthesize_segments(
                    segments, work_dir=Path(tmp), cancel_event=cancel_ev
                )
            self.assertEqual(len(adapter.calls), 0)

        # E. Tolak pencampuran voice_id dalam satu episode
        with tempfile.TemporaryDirectory() as tmp:
            bad_seg = type(segments[1])(
                **{
                    **segments[1].__dict__,
                    "voice_identity": ProviderVoiceIdentity(
                        channel_slug="distriklol",
                        provider_name=EDGE_TTS_PROVIDER_NAME,
                        voice_id="id-ID-GadisNeural",
                        rate="+0%",
                        pitch="+0Hz",
                    ),
                }
            )
            adapter = _ScriptedFakeAdapter()
            reg = TtsProviderRegistry(adapters={EDGE_TTS_PROVIDER_NAME: adapter})
            orch = SegmentSynthesisOrchestrator(registry=reg, sleep_fn=lambda _s: None)
            with self.assertRaises(PermanentJobError):
                orch.synthesize_segments([segments[0], bad_seg], work_dir=Path(tmp))

    # ------------------------------------------------------------------
    # 3. TimestampReconstructor: 12 segmen berbasis integer PCM frames & ticks
    # ------------------------------------------------------------------
    def test_03_timestamp_reconstructor_12_segments_integer_precision(self) -> None:
        # 12 segmen dengan frame non-bulat agar drift float pasti terlihat jika salah rumus
        frame_counts = [
            44103, 37891, 61205, 51337, 29983, 48719,
            55123, 33409, 46211, 58901, 41233, 39007,
        ]
        pauses_ms = [160, 240, 320, 140, 180, 260, 300, 140, 220, 320, 260, 0]

        timings: list[AssembledSegmentTiming] = []
        for idx, (nframes, p_ms) in enumerate(zip(frame_counts, pauses_ms)):
            # Sengaja isi float start_sec/end_sec yang salah untuk membuktikan
            # TimestampReconstructor HANYA memakai offset_ticks & duration_ticks integer!
            w1 = WordTimestamp(
                word=f"kata{idx}a",
                offset_ticks=123_456,
                duration_ticks=2_111_111,
                start_sec=999.9999,
                end_sec=999.9999,
                duration_sec=999.9999,
            )
            w2 = WordTimestamp(
                word=f"kata{idx}b",
                offset_ticks=2_500_000,
                duration_ticks=1_750_000,
                start_sec=888.8888,
                end_sec=888.8888,
                duration_sec=888.8888,
            )
            timings.append(
                AssembledSegmentTiming(
                    segment_index=idx,
                    delivery_style="casual_setup",
                    pcm_frames=nframes,
                    silence_frames=pause_ms_to_pcm_frames(p_ms),
                    pause_after_ms=p_ms,
                    wav_duration_sec=nframes / float(CANONICAL_PCM_SAMPLE_RATE),
                    local_timestamps=(w1, w2),
                )
            )

        reconstructor = TimestampReconstructor()
        res = reconstructor.reconstruct(timings, supports_word_timestamps=True)
        self.assertTrue(res.has_word_timestamps)
        self.assertEqual(len(res.words), 24)

        # Verifikasi exact integer ticks tanpa drift kumulatif
        cum_frames = 0
        for idx, seg in enumerate(timings):
            expected_seg_ticks = pcm_frames_to_ticks(cum_frames)
            g_w1 = res.words[idx * 2]
            g_w2 = res.words[idx * 2 + 1]
            self.assertEqual(g_w1.offset_ticks, expected_seg_ticks + 123_456)
            self.assertEqual(g_w1.duration_ticks, 2_111_111)
            self.assertEqual(
                g_w1.start_sec, round(g_w1.offset_ticks / TICKS_PER_SECOND, 4)
            )
            self.assertEqual(
                g_w1.end_sec,
                round((g_w1.offset_ticks + g_w1.duration_ticks) / TICKS_PER_SECOND, 4),
            )
            self.assertEqual(g_w2.offset_ticks, expected_seg_ticks + 2_500_000)
            cum_frames += seg.pcm_frames + seg.silence_frames

        self.assertEqual(res.total_pcm_frames, cum_frames)

        # Provider tanpa word timestamps: tidak boleh mengarang data
        no_ts = reconstructor.reconstruct(timings, supports_word_timestamps=False)
        self.assertFalse(no_ts.has_word_timestamps)
        self.assertEqual(no_ts.words, ())
        self.assertEqual(no_ts.total_pcm_frames, cum_frames)

    # ------------------------------------------------------------------
    # 4. Feature flag FALSE (legacy) vs TRUE (Step 2C) + Ekko v1 cross-check
    # ------------------------------------------------------------------
    def test_04_handler_feature_flag_false_and_true_and_ekko_v1_contract(self) -> None:
        script = (
            "Di distrik ini, Kiko mau beli es teh. "
            "Bara menatap datar... 'Gratis tapi bayar gelasnya.' "
            "Emangnya warung bapak sendiri?!"
        )

        # A. Default feature flag FALSE -> single-shot legacy (1 panggilan adapter)
        with tempfile.TemporaryDirectory() as tmp:
            sb = FakeMarikaSupabase(channel_slug="distriklol", selected_script=script)
            cfg = self._make_config(Path(tmp), voice_direction_enabled=False)
            adapter = _ScriptedFakeAdapter()
            reg = TtsProviderRegistry(adapters={EDGE_TTS_PROVIDER_NAME: adapter})
            runner = _make_fake_ffmpeg_runner()
            handler = create_marika_audio_handler(
                sb, cfg, subprocess_runner=runner, provider_registry=reg
            )
            work_dir = Path(tmp) / "job_legacy"
            work_dir.mkdir()
            result = handler(self._make_ctx(work_dir))

            self.assertEqual(len(adapter.calls), 1)
            self.assertNotIn("voiceDirectionEnabled", result)
            self.assertEqual(len(sb.storage_uploads), 3)
            self.assertEqual(sb.episode_row["audio_url"], result["audioUrl"])

        # B. Feature flag TRUE -> multi-segment Step 2B + 2C + lolos Ekko v1 validator
        with tempfile.TemporaryDirectory() as tmp:
            sb = FakeMarikaSupabase(channel_slug="distriklol", selected_script=script)
            cfg = self._make_config(Path(tmp), voice_direction_enabled=True)
            adapter = _ScriptedFakeAdapter()
            reg = TtsProviderRegistry(adapters={EDGE_TTS_PROVIDER_NAME: adapter})
            runner = _make_fake_ffmpeg_runner(default_segment_frames=44100)
            handler = create_marika_audio_handler(
                sb,
                cfg,
                subprocess_runner=runner,
                provider_registry=reg,
                retry_sleep_fn=lambda _s: None,
            )
            work_dir = Path(tmp) / "job_vd"
            work_dir.mkdir()
            result = handler(self._make_ctx(work_dir))

            self.assertTrue(result["voiceDirectionEnabled"])
            self.assertGreaterEqual(result["segmentCount"], 3)
            self.assertEqual(len(adapter.calls), result["segmentCount"])
            self.assertEqual(len(sb.storage_uploads), 3)
            # Urutan upload: voiceover -> timestamps -> final_audio
            self.assertTrue(sb.storage_uploads[0][0].endswith("/audio/voiceover.mp3"))
            self.assertTrue(sb.storage_uploads[1][0].endswith("/audio/timestamps.json"))
            self.assertTrue(sb.storage_uploads[2][0].endswith("/audio/final_audio.mp3"))
            self.assertEqual(sb.episode_row["audio_url"], result["audioUrl"])

            # Cross-validate `timestamps.json` dengan validator resmi Ekko!
            ts_doc = json.loads(sb.storage_uploads[1][1].decode("utf-8"))
            ekko_doc = validate_timestamps_document(
                ts_doc,
                expected_episode_id=EPISODE_ID,
                expected_channel_slug="distriklol",
            )
            self.assertEqual(ekko_doc.version, 1)
            self.assertEqual(ekko_doc.word_count, result["wordCount"])

    # ------------------------------------------------------------------
    # 5. Pre-Upload Gate: 0 upload jika validasi lokal gagal / provider tanpa timestamps
    # ------------------------------------------------------------------
    def test_05_zero_upload_on_local_validation_failure_and_fail_closed_no_timestamps(
        self,
    ) -> None:
        script = "Berkas arsip dibuka malam ini. Sebuah pulau menghilang..."

        # A. Durasi final_audio.mp3 menyimpang > 0.30s dari assembled WAV -> 0 upload
        with tempfile.TemporaryDirectory() as tmp:
            sb = FakeMarikaSupabase(channel_slug="lunavault", selected_script=script)
            cfg = self._make_config(Path(tmp), voice_direction_enabled=True)
            adapter = _ScriptedFakeAdapter()
            reg = TtsProviderRegistry(adapters={EDGE_TTS_PROVIDER_NAME: adapter})
            runner = _make_fake_ffmpeg_runner(
                default_segment_frames=44100,
                final_duration_override=9.999,  # Jauh di luar toleransi ±0.30s
            )
            handler = create_marika_audio_handler(
                sb,
                cfg,
                subprocess_runner=runner,
                provider_registry=reg,
                retry_sleep_fn=lambda _s: None,
            )
            work_dir = Path(tmp) / "job_diverge"
            work_dir.mkdir()
            with self.assertRaises(PermanentJobError):
                handler(self._make_ctx(work_dir, channel_slug="lunavault"))
            self.assertEqual(len(sb.storage_uploads), 0)
            self.assertIsNone(sb.episode_row["audio_url"])

        # B. Provider tanpa word timestamps -> fail-closed Ekko v1, 0 upload
        with tempfile.TemporaryDirectory() as tmp:
            sb = FakeMarikaSupabase(channel_slug="lunavault", selected_script=script)
            cfg = self._make_config(Path(tmp), voice_direction_enabled=True)
            no_ts_caps = ProviderCapabilities(
                provider_name="no_ts_provider",
                supports_rate=True,
                supports_pitch=True,
                supports_word_timestamps=False,
                supported_voices=frozenset({"id-ID-ArdiNeural"}),
            )
            adapter = _ScriptedFakeAdapter(
                provider_name="no_ts_provider",
                capabilities=no_ts_caps,
                emit_timestamps=False,
            )
            reg = TtsProviderRegistry(
                adapters={"no_ts_provider": adapter},
                channel_providers={"lunavault": "no_ts_provider"},
                default_provider="no_ts_provider",
            )
            runner = _make_fake_ffmpeg_runner(default_segment_frames=44100)
            handler = create_marika_audio_handler(
                sb,
                cfg,
                subprocess_runner=runner,
                provider_registry=reg,
                retry_sleep_fn=lambda _s: None,
            )
            work_dir = Path(tmp) / "job_nots"
            work_dir.mkdir()
            with self.assertRaises(PermanentJobError):
                handler(self._make_ctx(work_dir, channel_slug="lunavault"))
            self.assertEqual(len(sb.storage_uploads), 0)
            self.assertIsNone(sb.episode_row["audio_url"])

        # C. Lease lost di tengah fase upload -> hentikan upload berikutnya & jangan update DB
        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp) / "job_lease_upload"
            work_dir.mkdir()
            ctx = self._make_ctx(work_dir, channel_slug="lunavault")

            def _drop_lease_after_first_upload(_path: str, idx: int) -> None:
                if idx == 0:
                    ctx.lease_lost_event.set()

            sb = FakeMarikaSupabase(
                channel_slug="lunavault",
                selected_script=script,
                on_upload=_drop_lease_after_first_upload,
            )
            cfg = self._make_config(Path(tmp), voice_direction_enabled=True)
            adapter = _ScriptedFakeAdapter()
            reg = TtsProviderRegistry(adapters={EDGE_TTS_PROVIDER_NAME: adapter})
            runner = _make_fake_ffmpeg_runner(default_segment_frames=44100)
            handler = create_marika_audio_handler(
                sb,
                cfg,
                subprocess_runner=runner,
                provider_registry=reg,
                retry_sleep_fn=lambda _s: None,
            )
            with self.assertRaises(LeaseLostError):
                handler(ctx)
            self.assertEqual(len(sb.storage_uploads), 1)
            self.assertIsNone(sb.episode_row["audio_url"])

    # ------------------------------------------------------------------
    # 6. AudioValidator menolak codec/channel/sample_rate & timestamp korup
    # ------------------------------------------------------------------
    def test_06_audio_validator_rejects_bad_format_and_corrupt_timestamps(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp)
            adapter = _ScriptedFakeAdapter()
            reg = TtsProviderRegistry(adapters={EDGE_TTS_PROVIDER_NAME: adapter})
            base_id = resolve_provider_voice_identity("distriklol", provider_name="edge_tts")
            segs = build_voice_direction_plan(
                script_text="Halo dunia! Ini tes singkat.",
                channel_slug="distriklol",
                base_identity=base_id,
                capabilities=EDGE_TTS_CAPABILITIES,
            )
            orch = SegmentSynthesisOrchestrator(registry=reg, sleep_fn=lambda _s: None)
            synths = orch.synthesize_segments(segs, work_dir=work_dir)
            runner = _make_fake_ffmpeg_runner(default_segment_frames=44100)
            assembled = AudioAssembler(runner=runner).assemble(
                synths,
                work_dir=work_dir,
                voiceover_path=work_dir / "voiceover.mp3",
                final_audio_path=work_dir / "final_audio.mp3",
            )
            rec = TimestampReconstructor().reconstruct(assembled.segment_timings)
            valid_doc = {
                "version": 1,
                "episodeId": EPISODE_ID,
                "channelSlug": "distriklol",
                "voiceId": base_id.voice_id,
                "durationSec": assembled.final_meta.duration_sec,
                "voiceoverDurationSec": assembled.voiceover_meta.duration_sec,
                "wordCount": len(rec.words),
                "words": [w.to_dict() for w in rec.words],
            }
            validator = AudioValidator()
            validator.validate(assembled=assembled, timestamps_doc=valid_doc)

            # Ticks vs seconds tidak konsisten
            bad_doc = json.loads(json.dumps(valid_doc))
            bad_doc["words"][0]["startSec"] = 0.5000  # offsetTicks masih 0
            with self.assertRaises(PermanentJobError):
                validator.validate(assembled=assembled, timestamps_doc=bad_doc)

            # NaN ditolak
            nan_doc = json.loads(json.dumps(valid_doc))
            nan_doc["words"][0]["endSec"] = float("nan")
            with self.assertRaises(PermanentJobError):
                validator.validate(assembled=assembled, timestamps_doc=nan_doc)

            # Word endSec melampaui final_duration + 0.05s
            over_doc = json.loads(json.dumps(valid_doc))
            over_ticks = int((assembled.final_meta.duration_sec + 0.5) * TICKS_PER_SECOND)
            over_doc["words"][-1]["offsetTicks"] = over_ticks - 1_000_000
            over_doc["words"][-1]["durationTicks"] = 1_000_000
            over_doc["words"][-1]["startSec"] = round((over_ticks - 1_000_000) / TICKS_PER_SECOND, 4)
            over_doc["words"][-1]["endSec"] = round(over_ticks / TICKS_PER_SECOND, 4)
            over_doc["words"][-1]["durationSec"] = 0.1
            with self.assertRaises(PermanentJobError):
                validator.validate(assembled=assembled, timestamps_doc=over_doc)

    # ------------------------------------------------------------------
    # 7. Real Local FFmpeg: Pengukuran Encoder Delay & Pergeseran Transien
    # ------------------------------------------------------------------
    @unittest.skipUnless(HAS_LOCAL_FFMPEG, "Local ffmpeg/ffprobe not installed")
    def test_07_real_ffmpeg_encoder_delay_and_transient_deviation(self) -> None:
        """Mengukur deviasi durasi & posisi transien aktual pada pipeline FFmpeg lokal."""
        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp)
            # 3 segmen sintetis (1.000s, 0.800s, 1.200s) dengan impuls tajam di posisi diketahui
            seg_specs = [
                (44100, 11025, 240),  # 1.000s, impuls @ 0.250s, jeda 240ms
                (35280, 17640, 320),  # 0.800s, impuls @ 0.400s, jeda 320ms
                (52920, 22050, 0),    # 1.200s, impuls @ 0.500s, jeda 0ms
            ]

            base_id = resolve_provider_voice_identity("distriklol", provider_name="edge_tts")
            segs = build_voice_direction_plan(
                script_text="Segmen pertama. Segmen kedua... Segmen ketiga?!",
                channel_slug="distriklol",
                base_identity=base_id,
                capabilities=EDGE_TTS_CAPABILITIES,
            )[:3]

            # Buat source WAV -> encode MP3 (meniru output MP3 provider)
            synths = []
            for idx, (nframes, imp_frame, pause_ms) in enumerate(seg_specs):
                src_wav = work_dir / f"src_{idx}.wav"
                src_mp3 = work_dir / f"src_{idx}.mp3"
                _write_synthetic_wav(src_wav, nframes, impulse_frames=(imp_frame,))
                encode_wav_to_mp3(input_wav_path=src_wav, output_mp3_path=src_mp3)

                imp_ticks = pcm_frames_to_ticks(imp_frame)
                seg_obj = type(segs[idx])(
                    **{**segs[idx].__dict__, "index": idx, "pause_after_ms": pause_ms}
                )
                synth_res = ProviderSynthesisResult(
                    audio_path=src_mp3,
                    provider_name=EDGE_TTS_PROVIDER_NAME,
                    voice_id=base_id.voice_id,
                    timestamps=(_make_word(f"imp{idx}", imp_ticks, 1_000_000),),
                    bytes_written=src_mp3.stat().st_size,
                )
                from worker.src.marika.audio_assembly import SynthesizedSegment

                synths.append(
                    SynthesizedSegment(segment=seg_obj, synthesis=synth_res, attempts_used=1)
                )

            assembled = AudioAssembler(cleanup_raw_after_decode=False).assemble(
                synths,
                work_dir=work_dir,
                voiceover_path=work_dir / "voiceover.mp3",
                final_audio_path=work_dir / "final_audio.mp3",
            )
            reconstructed = TimestampReconstructor().reconstruct(assembled.segment_timings)

            # Decode final_audio.mp3 & voiceover.mp3 kembali ke PCM untuk deteksi posisi impuls aktual
            vo_dec = work_dir / "vo_decoded.wav"
            final_dec = work_dir / "final_decoded.wav"
            decode_audio_to_pcm_wav(input_path=assembled.voiceover_path, output_wav_path=vo_dec)
            decode_audio_to_pcm_wav(input_path=assembled.final_audio_path, output_wav_path=final_dec)

            def _find_peak_ms_near(wav_p: Path, expected_sec: float, window_sec: float = 0.15) -> float:
                with wave.open(str(wav_p), "rb") as wf:
                    sr = wf.getframerate()
                    total = wf.getnframes()
                    start_f = max(0, int((expected_sec - window_sec) * sr))
                    end_f = min(total, int((expected_sec + window_sec) * sr))
                    wf.setpos(start_f)
                    raw = wf.readframes(end_f - start_f)
                best_val = -1
                best_f = start_f
                # Sample mono left channel (tiap 4 byte = 1 stereo frame)
                for offset_f in range(0, len(raw) // 4):
                    sample = abs(struct.unpack_from("<h", raw, offset_f * 4)[0])
                    if sample > best_val:
                        best_val = sample
                        best_f = start_f + offset_f
                return round((best_f / float(sr)) * 1000.0, 2)

            # Validasi AudioValidator lulus penuh pada output FFmpeg nyata
            ts_doc = {
                "version": 1,
                "episodeId": EPISODE_ID,
                "channelSlug": "distriklol",
                "voiceId": base_id.voice_id,
                "durationSec": assembled.final_meta.duration_sec,
                "voiceoverDurationSec": assembled.voiceover_meta.duration_sec,
                "wordCount": len(reconstructed.words),
                "words": [w.to_dict() for w in reconstructed.words],
            }
            AudioValidator().validate(assembled=assembled, timestamps_doc=ts_doc)
            validate_timestamps_document(
                ts_doc, expected_episode_id=EPISODE_ID, expected_channel_slug="distriklol"
            )

            # Pastikan posisi transien ditemukan dekat timestamp hasil rekonstruksi (<= 80ms)
            for wt in reconstructed.words:
                peak_vo_ms = _find_peak_ms_near(vo_dec, wt.start_sec)
                peak_final_ms = _find_peak_ms_near(final_dec, wt.start_sec)
                expected_ms = wt.start_sec * 1000.0
                self.assertLess(abs(peak_vo_ms - expected_ms), 80.0)
                self.assertLess(abs(peak_final_ms - expected_ms), 80.0)

    # ------------------------------------------------------------------
    # 8. Real Local FFmpeg: Pengukuran Resource Aktual (12 Segmen ~60 detik)
    # ------------------------------------------------------------------
    @unittest.skipUnless(HAS_LOCAL_FFMPEG, "Local ffmpeg/ffprobe not installed")
    def test_08_real_ffmpeg_12_segment_resource_measurement(self) -> None:
        """Mengukur peak Python RAM, Process RSS, temp disk, dan durasi tiap tahap untuk 12 segmen."""
        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp)
            base_id = resolve_provider_voice_identity("lunavault", provider_name="edge_tts")
            # 12 segmen x 5.0 detik = ~60 detik audio sintetis
            from worker.src.marika.audio_assembly import SynthesizedSegment
            from worker.src.marika.voice_direction import DirectedSpeechSegment

            synths: list[SynthesizedSegment] = []
            for i in range(12):
                src_wav = work_dir / f"in_{i:02d}.wav"
                src_mp3 = work_dir / f"in_{i:02d}.mp3"
                _write_synthetic_wav(src_wav, 44100 * 5, impulse_frames=(22050,))
                encode_wav_to_mp3(input_wav_path=src_wav, output_mp3_path=src_mp3)
                src_wav.unlink(missing_ok=True)

                seg = DirectedSpeechSegment(
                    index=i,
                    text=f"Segmen arsip nomor {i + 1}.",
                    delivery_style="calm_investigative",
                    rate="-6%",
                    pitch="-5Hz",
                    pause_after_ms=0 if i == 11 else 340,
                    emotion_hint=None,
                    emphasis_level=None,
                    applied_controls=("rate", "pitch"),
                    degraded_controls=("emotion", "pause"),
                    voice_identity=base_id,
                )
                synth_res = ProviderSynthesisResult(
                    audio_path=src_mp3,
                    provider_name=EDGE_TTS_PROVIDER_NAME,
                    voice_id=base_id.voice_id,
                    timestamps=(_make_word(f"seg{i}", 5_000_000, 3_000_000),),
                    bytes_written=src_mp3.stat().st_size,
                )
                synths.append(
                    SynthesizedSegment(segment=seg, synthesis=synth_res, attempts_used=1)
                )

            tracemalloc.start()
            t0 = time.perf_counter()
            assembled = AudioAssembler(cleanup_raw_after_decode=True).assemble(
                synths,
                work_dir=work_dir,
                voiceover_path=work_dir / "voiceover.mp3",
                final_audio_path=work_dir / "final_audio.mp3",
            )
            t_rec0 = time.perf_counter()
            reconstructed = TimestampReconstructor().reconstruct(assembled.segment_timings)
            rec_sec = time.perf_counter() - t_rec0

            ts_doc = {
                "version": 1,
                "episodeId": EPISODE_ID,
                "channelSlug": "lunavault",
                "voiceId": base_id.voice_id,
                "durationSec": assembled.final_meta.duration_sec,
                "voiceoverDurationSec": assembled.voiceover_meta.duration_sec,
                "wordCount": len(reconstructed.words),
                "words": [w.to_dict() for w in reconstructed.words],
            }
            t_val0 = time.perf_counter()
            AudioValidator().validate(assembled=assembled, timestamps_doc=ts_doc)
            val_sec = time.perf_counter() - t_val0
            total_sec = time.perf_counter() - t0
            _cur_mem, peak_py_bytes = tracemalloc.get_traced_memory()
            tracemalloc.stop()

            peak_disk_bytes = _dir_size_bytes(work_dir)
            rss_bytes = _get_process_rss_bytes()

            self.assertGreater(peak_py_bytes, 0)
            self.assertGreater(peak_disk_bytes, 0)
            self.assertGreater(total_sec, 0.0)
            self.assertGreaterEqual(rec_sec, 0.0)
            self.assertGreaterEqual(val_sec, 0.0)
            if rss_bytes is not None:
                self.assertGreater(rss_bytes, 0)

    # ------------------------------------------------------------------
    # 9. Increment 3.6M-G-H2A: Safe Leading-Silence Trimming & Offset Correction
    # ------------------------------------------------------------------
    def test_09_leading_silence_trim_policy_and_dual_ceiling_cases(self) -> None:
        from worker.src.marika.audio_assembly import (
            AssembledSegmentTiming,
            analyze_leading_silence_trim,
            analyze_trailing_silence_trim,
            apply_linear_fade_in_pcm_s16le,
            pcm_frames_to_ticks,
            resolve_leading_silence_policy,
            resolve_trailing_silence_policy,
        )

        # Policy isolation: Distriklol enabled (1350ms trailing cap), LunaVault & legacy disabled for leading
        d_lead = resolve_leading_silence_policy("distriklol")
        self.assertFalse(d_lead.skip_trim)
        self.assertEqual(d_lead.head_keep_ms, 30)
        self.assertEqual(d_lead.head_word_guard_ms, 25)
        self.assertEqual(d_lead.fade_in_ms, 5)
        self.assertTrue(resolve_leading_silence_policy("lunavault").skip_trim)
        self.assertTrue(resolve_leading_silence_policy("other").skip_trim)

        d_trail = resolve_trailing_silence_policy("distriklol", "casual_setup")
        self.assertEqual(d_trail.max_trim_ms, 1350)
        self.assertEqual(d_trail.max_scan_ms, 1600)
        lv_trail = resolve_trailing_silence_policy("lunavault", "calm_investigative")
        self.assertEqual(lv_trail.max_trim_ms, 850)

        sr = 44100

        def _write_shaped_wav(path: Path, segments_ms_amp: list[tuple[int, int]], rate: int = sr) -> int:
            total_frames = 0
            with wave.open(str(path), "wb") as wf:
                wf.setnchannels(2)
                wf.setsampwidth(2)
                wf.setframerate(rate)
                for dur_ms, amp in segments_ms_amp:
                    n_frames = int(round(rate * dur_ms / 1000.0))
                    if amp == 0:
                        wf.writeframes(b"\x00\x00\x00\x00" * n_frames)
                    else:
                        buf = bytearray()
                        for k in range(n_frames):
                            val = amp if (k % 2 == 0) else -amp
                            buf.extend(struct.pack("<hh", val, val))
                        wf.writeframes(bytes(buf))
                    total_frames += n_frames
            return total_frames

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)

            # 1. Normal leading silence (220ms silence, word starts at 210ms) -> trims safely keeping >=25ms word guard & >=30ms head keep
            wav_normal = tmp_path / "normal.wav"
            n_normal = _write_shaped_wav(wav_normal, [(220, 0), (600, 4000), (100, 0)])
            res_normal = analyze_leading_silence_trim(
                wav_normal,
                original_pcm_frames=n_normal,
                local_timestamps=(_make_word("Halo", 2_100_000, 4_000_000),),
                policy=d_lead,
                sample_rate=sr,
            )
            self.assertTrue(res_normal.trim_applied)
            self.assertEqual(res_normal.reason, "trimmed")
            # word_ceiling = 210ms - 25ms = 185ms; rms_ceiling = 220ms - 30ms = 190ms -> min = 185ms
            self.assertGreaterEqual(res_normal.lead_trimmed_ms, 180.0)
            self.assertLessEqual(res_normal.lead_trimmed_ms, 186.0)
            self.assertLessEqual(pcm_frames_to_ticks(res_normal.lead_trimmed_frames, sr), 2_100_000)

            # 2. No leading silence (active at frame 0) -> 0 trim
            wav_no_lead = tmp_path / "no_lead.wav"
            n_no_lead = _write_shaped_wav(wav_no_lead, [(500, 4000)])
            res_no_lead = analyze_leading_silence_trim(
                wav_no_lead,
                original_pcm_frames=n_no_lead,
                local_timestamps=(_make_word("Langsung", 0, 4_500_000),),
                policy=d_lead,
                sample_rate=sr,
            )
            self.assertFalse(res_no_lead.trim_applied)
            self.assertEqual(res_no_lead.lead_trimmed_frames, 0)

            # 3. No trailing silence (active to end) -> 0 trailing trim
            res_no_trail = analyze_trailing_silence_trim(
                wav_no_lead,
                original_pcm_frames=n_no_lead,
                local_timestamps=(_make_word("Langsung", 0, 4_500_000),),
                policy=d_trail,
                sample_rate=sr,
            )
            self.assertFalse(res_no_trail.trim_applied)
            self.assertEqual(res_no_trail.trimmed_pcm_frames, n_no_lead)

            # 4. Very quiet speech / noise floor below threshold -> fail-closed (0 trim, never cuts soft speech)
            wav_quiet = tmp_path / "quiet.wav"
            n_quiet = _write_shaped_wav(wav_quiet, [(700, 90)])
            res_quiet = analyze_leading_silence_trim(
                wav_quiet,
                original_pcm_frames=n_quiet,
                local_timestamps=(_make_word("bisik", 2_500_000, 3_000_000),),
                policy=d_lead,
                sample_rate=sr,
            )
            self.assertFalse(res_quiet.trim_applied)
            self.assertEqual(res_quiet.lead_trimmed_frames, 0)
            self.assertEqual(res_quiet.reason, "no_active_signal_in_head_scan")

            # 5. Soft initial consonant (/s/, /h/ at 140ms, amp=350 > 180) before main vowel at 220ms -> stops 30ms before consonant!
            wav_cons = tmp_path / "soft_cons.wav"
            n_cons = _write_shaped_wav(wav_cons, [(140, 0), (80, 350), (500, 5000)])
            res_cons = analyze_leading_silence_trim(
                wav_cons,
                original_pcm_frames=n_cons,
                local_timestamps=(_make_word("Siap", 2_000_000, 4_000_000),),
                policy=d_lead,
                sample_rate=sr,
            )
            self.assertTrue(res_cons.trim_applied)
            # Must keep >=30ms before the 140ms soft consonant => trimmed <= 110ms
            self.assertLessEqual(res_cons.lead_trimmed_ms, 111.0)

            # 6. Single-word "Hah?!" with 250ms leading + 300ms active + 1300ms trailing -> trims both head & tail safely
            wav_hah = tmp_path / "hah.wav"
            n_hah = _write_shaped_wav(wav_hah, [(250, 0), (300, 6000), (1300, 0)])
            hah_ts = (_make_word("Hah", 2_400_000, 3_000_000),)
            hah_lead = analyze_leading_silence_trim(
                wav_hah, original_pcm_frames=n_hah, local_timestamps=hah_ts, policy=d_lead, sample_rate=sr
            )
            hah_trail = analyze_trailing_silence_trim(
                wav_hah, original_pcm_frames=n_hah, local_timestamps=hah_ts, policy=d_trail, sample_rate=sr
            )
            self.assertTrue(hah_lead.trim_applied)
            self.assertTrue(hah_trail.trim_applied)
            self.assertGreater(hah_trail.trimmed_ms, 1000.0)
            eff_hah_frames = hah_trail.trimmed_pcm_frames - hah_lead.lead_trimmed_frames
            self.assertGreater(eff_hah_frames, int(sr * 0.4))

            # 7. First word very close to start (offset = 20ms < head_word_guard_ms=25ms) -> 0 leading trim
            wav_early = tmp_path / "early_word.wav"
            n_early = _write_shaped_wav(wav_early, [(200, 0), (500, 4000)])
            res_early = analyze_leading_silence_trim(
                wav_early,
                original_pcm_frames=n_early,
                local_timestamps=(_make_word("Eh", 200_000, 3_000_000),),
                policy=d_lead,
                sample_rate=sr,
            )
            self.assertFalse(res_early.trim_applied)
            self.assertEqual(res_early.lead_trimmed_frames, 0)

            # 8. Last word near end of segment -> trailing guard preserves end of word
            wav_late = tmp_path / "late_word.wav"
            n_late = _write_shaped_wav(wav_late, [(500, 4000), (80, 0)])
            res_late = analyze_trailing_silence_trim(
                wav_late,
                original_pcm_frames=n_late,
                local_timestamps=(_make_word("Habis", 1_000_000, 4_200_000),),
                policy=d_trail,
                sample_rate=sr,
            )
            self.assertFalse(res_late.trim_applied)
            self.assertEqual(res_late.trimmed_pcm_frames, n_late)

            # 9. Different sample rate (24000 Hz)
            wav_24k = tmp_path / "sr24k.wav"
            n_24k = _write_shaped_wav(wav_24k, [(200, 0), (500, 4000)], rate=24000)
            res_24k = analyze_leading_silence_trim(
                wav_24k,
                original_pcm_frames=n_24k,
                local_timestamps=(_make_word("Halo", 2_000_000, 4_000_000),),
                policy=d_lead,
                sample_rate=24000,
            )
            self.assertTrue(res_24k.trim_applied)
            self.assertLessEqual(pcm_frames_to_ticks(res_24k.lead_trimmed_frames, 24000), 2_000_000)

        # 10. Linear fade-in ramps smoothly from 0 without clipping
        flat = struct.pack("<hh", 10000, 10000) * 10
        faded = apply_linear_fade_in_pcm_s16le(flat, channels=2)
        first_l, _ = struct.unpack_from("<hh", faded, 0)
        last_l, _ = struct.unpack_from("<hh", faded, 9 * 4)
        self.assertEqual(first_l, 0)
        self.assertEqual(last_l, 9000)

        # 11. TimestampReconstructor integer offset correction + fail-closed on negative adjusted offset
        rec = TimestampReconstructor().reconstruct(
            [
                AssembledSegmentTiming(
                    segment_index=0,
                    delivery_style="casual_setup",
                    pcm_frames=44100,  # 1.0s effective
                    silence_frames=8820,  # 200ms pause
                    pause_after_ms=200,
                    wav_duration_sec=1.0,
                    local_timestamps=(_make_word("Satu", 2_000_000, 3_000_000),),
                    lead_trimmed_frames=4410,  # 100ms trimmed
                    speaker="kiko",
                    turn_index=0,
                ),
                AssembledSegmentTiming(
                    segment_index=1,
                    delivery_style="casual_setup",
                    pcm_frames=44100,
                    silence_frames=0,
                    pause_after_ms=0,
                    wav_duration_sec=1.0,
                    local_timestamps=(_make_word("Dua", 1_500_000, 4_000_000),),
                    lead_trimmed_frames=0,
                    speaker="bara",
                    turn_index=1,
                ),
            ],
            sample_rate=44100,
        )
        # Word 0: 0 + (200ms - 100ms) = 100ms (1_000_000 ticks)
        self.assertEqual(rec.words[0].offset_ticks, 1_000_000)
        self.assertEqual(rec.words[0].start_sec, 0.1)
        # Word 1: (1.0s + 0.2s) + 0.15s = 1.35s
        self.assertEqual(rec.words[1].start_sec, 1.35)
        # Speaker segments follow effective PCM frames (non-overlapping, monotonic)
        self.assertEqual(rec.speaker_segments[0].start_sec, 0.0)
        self.assertEqual(rec.speaker_segments[0].end_sec, 1.0)
        self.assertEqual(rec.speaker_segments[1].start_sec, 1.2)
        self.assertEqual(rec.speaker_segments[1].end_sec, 2.2)

        # Negative adjusted offset -> fail-closed PermanentJobError
        with self.assertRaises(PermanentJobError):
            TimestampReconstructor().reconstruct(
                [
                    AssembledSegmentTiming(
                        segment_index=0,
                        delivery_style="casual_setup",
                        pcm_frames=44100,
                        silence_frames=0,
                        pause_after_ms=0,
                        wav_duration_sec=1.0,
                        local_timestamps=(_make_word("Bad", 500_000, 2_000_000),),
                        lead_trimmed_frames=4410,  # 100ms > 50ms -> negative!
                    )
                ],
                sample_rate=44100,
            )


if __name__ == "__main__":
    unittest.main()
