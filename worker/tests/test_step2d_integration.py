"""Offline Integration & Regression Tests untuk Phase 3.10 Step 2D.1.

Cakupan Test ID yang disetujui CEO:
- 2D-A03: Regresi jalur lama (flag=false) melalui WorkerPoller
- 2D-B01: Integrasi jalur baru (Distriklol & LunaVault + SFX) melalui WorkerPoller
- 2D-B02: Integritas teks 100% & batas maks 12 segmen melintasi handler.py
- 2D-B03: Validasi silang kontrak Ekko timestamps.json v1 (12 segmen)
- 2D-C02: Audio segmen korup gagal decode -> 0 upload
- 2D-C04: Kegagalan upload parsial di tengah rangkaian & perilaku re-run
- 2D-C05: Klasifikasi RetryableJobError vs PermanentJobError melalui WorkerPoller
- 2D-D01: Pengukuran deviasi timestamp sintetis 12 segmen (awal, tengah, akhir) via FFmpeg lokal
- 2D-E01: Pengukuran resource (Python heap, Python RSS, FFmpeg subprocess RSS, true peak disk, durasi)

100% offline: nol live Edge-TTS, nol Supabase sungguhan, nol upload, nol render video.
"""

from __future__ import annotations

import ctypes
import json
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
from worker.src.dispatcher import JobDispatcher
from worker.src.ekko.contracts import validate_timestamps_document
from worker.src.errors import PermanentJobError, RetryableJobError
from worker.src.marika.audio_assembly import (
    AudioAssembler,
    AudioValidator,
    SynthesizedSegment,
    TimestampReconstructor,
    pcm_frames_to_ticks,
)
from worker.src.marika.ffmpeg_audio import (
    CANONICAL_PCM_SAMPLE_RATE,
    decode_audio_to_pcm_wav,
    encode_wav_to_mp3,
)
from worker.src.marika.handler import create_marika_audio_handler
from worker.src.marika.providers import (
    EDGE_TTS_CAPABILITIES,
    EDGE_TTS_PROVIDER_NAME,
    ProviderSynthesisResult,
    TtsProviderRegistry,
)
from worker.src.marika.voice_direction import (
    DirectedSpeechSegment,
    build_voice_direction_plan,
)
from worker.src.marika.voice_profiles import resolve_provider_voice_identity
from worker.src.poller import WorkerPoller
from worker.src.supabase_queue import WorkerQueueClient
from worker.tests.test_audio_assembly import (
    HAS_LOCAL_FFMPEG,
    _dir_size_bytes,
    _get_process_rss_bytes,
    _make_fake_ffmpeg_runner,
    _make_word,
    _ScriptedFakeAdapter,
    _write_synthetic_wav,
)
from worker.tests.test_marika_audio import FullFakeSupabaseClient
from worker.tests.test_worker_queue_and_poller import EPISODE_ID


class _PROCESS_MEMORY_COUNTERS(ctypes.Structure):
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


def _query_handle_peak_rss_bytes(win_handle: int) -> int | None:
    """Membaca PeakWorkingSetSize dari Windows process handle sebelum ditutup."""
    try:
        psapi = ctypes.windll.psapi
        psapi.GetProcessMemoryInfo.argtypes = [
            ctypes.c_void_p,
            ctypes.POINTER(_PROCESS_MEMORY_COUNTERS),
            ctypes.c_ulong,
        ]
        psapi.GetProcessMemoryInfo.restype = ctypes.c_int
        counters = _PROCESS_MEMORY_COUNTERS()
        counters.cb = ctypes.sizeof(counters)
        if psapi.GetProcessMemoryInfo(
            ctypes.c_void_p(win_handle), ctypes.byref(counters), counters.cb
        ):
            return int(counters.PeakWorkingSetSize)
    except Exception:
        return None
    return None


def _make_measuring_subprocess_runner() -> tuple[Any, dict[str, Any]]:
    """Subprocess runner sekuensial yang mengukur PeakWorkingSetSize child FFmpeg/FFprobe."""
    stats: dict[str, Any] = {
        "invocations": 0,
        "ffmpeg_peak_rss_bytes": 0,
        "ffprobe_peak_rss_bytes": 0,
        "per_exe_peaks_bytes": [],
        "measurement_gaps": 0,
    }

    def _runner(
        cmd: list[str],
        *,
        shell: bool = False,
        capture_output: bool = True,
        text: bool = True,
        timeout: float | None = None,
        check: bool = False,
    ) -> subprocess.CompletedProcess[str]:
        assert shell is False
        exe = Path(cmd[0]).name.lower()
        stdout_pipe = subprocess.PIPE if capture_output else None
        stderr_pipe = subprocess.PIPE if capture_output else None
        proc = subprocess.Popen(
            cmd,
            shell=False,
            stdout=stdout_pipe,
            stderr=stderr_pipe,
            text=text,
        )
        try:
            stdout, stderr = proc.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.communicate()
            raise
        finally:
            # Pada Windows, handle child masih valid hingga Popen.__del__ / _handle.Close()
            raw_handle = getattr(proc, "_handle", None)
            peak_rss = (
                _query_handle_peak_rss_bytes(int(raw_handle))
                if raw_handle is not None
                else None
            )
            stats["invocations"] += 1
            if peak_rss is not None and peak_rss > 0:
                stats["per_exe_peaks_bytes"].append((exe, peak_rss))
                if "ffprobe" in exe:
                    stats["ffprobe_peak_rss_bytes"] = max(
                        stats["ffprobe_peak_rss_bytes"], peak_rss
                    )
                else:
                    stats["ffmpeg_peak_rss_bytes"] = max(
                        stats["ffmpeg_peak_rss_bytes"], peak_rss
                    )
            else:
                stats["measurement_gaps"] += 1

        res = subprocess.CompletedProcess(
            args=cmd,
            returncode=proc.returncode,
            stdout=stdout or "",
            stderr=stderr or "",
        )
        if check and res.returncode != 0:
            raise subprocess.CalledProcessError(
                res.returncode, cmd, output=res.stdout, stderr=res.stderr
            )
        return res

    return _runner, stats


def _find_impulse_peak_ms(wav_path: Path, expected_sec: float, window_sec: float = 0.15) -> float:
    with wave.open(str(wav_path), "rb") as wf:
        sr = wf.getframerate()
        total = wf.getnframes()
        start_f = max(0, int((expected_sec - window_sec) * sr))
        end_f = min(total, int((expected_sec + window_sec) * sr))
        wf.setpos(start_f)
        raw = wf.readframes(end_f - start_f)
    best_val = -1
    best_f = start_f
    for offset_f in range(0, len(raw) // 4):
        sample = abs(struct.unpack_from("<h", raw, offset_f * 4)[0])
        if sample > best_val:
            best_val = sample
            best_f = start_f + offset_f
    return round((best_f / float(sr)) * 1000.0, 2)


def _build_16_sentence_script(channel: str) -> str:
    parts: list[str] = []
    if channel == "distriklol":
        for i in range(1, 17):
            if i == 15:
                parts.append("Emangnya ini warung bapak sendiri?! ")
            elif i % 4 == 0:
                parts.append(f"Bara cuma menatap datar... 'Cek nomor {i}.' ")
            else:
                parts.append(f"Di distrik ini kejadian lucu nomor {i} terjadi. ")
    else:
        for i in range(1, 17):
            if i == 15:
                parts.append("Lalu seluruh arsip hilang tanpa jejak... ")
            elif i == 16:
                parts.append("Apakah ini sekadar kebetulan belaka?")
            else:
                parts.append(f"Berkas nomor 19{i:02d} mencatat anomali penting. ")
    return "".join(parts)


class Step2DIntegrationRegressionTests(unittest.TestCase):
    def _make_config(
        self,
        temp_root: Path,
        *,
        voice_direction_enabled: bool = False,
        sfx_assets_dir: Path | None = None,
    ) -> WorkerConfig:
        return WorkerConfig(
            supabase_url="https://example.supabase.co",
            supabase_secret_key="sb_secret_dummy_test_key_2d",
            worker_id="worker-step2d-1",
            poll_interval_sec=0.05,
            heartbeat_interval_sec=0.05,
            temp_root=temp_root,
            sfx_assets_dir=sfx_assets_dir,
            voice_direction_enabled=voice_direction_enabled,
        )

    # ------------------------------------------------------------------
    # 2D-A03: Regression jalur lama melalui WorkerPoller (flag=false)
    # ------------------------------------------------------------------
    def test_2d_a03_regression_legacy_single_shot_via_poller(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            fake = FullFakeSupabaseClient()
            fake.episodes[EPISODE_ID]["selected_script"] = (
                "Di distrik ini Kiko beli es teh. Eh malah disuruh bayar parkir?!"
            )
            fake.rpc(
                "worker_enqueue_job",
                {"p_episode_id": EPISODE_ID, "p_job_type": "audio"},
            ).execute()

            work_root = Path(tmp) / "work"
            cfg = self._make_config(work_root, voice_direction_enabled=False)
            self.assertFalse(cfg.voice_direction_enabled)

            adapter = _ScriptedFakeAdapter()
            reg = TtsProviderRegistry(adapters={EDGE_TTS_PROVIDER_NAME: adapter})
            runner = _make_fake_ffmpeg_runner()
            dispatcher = JobDispatcher(register_default_stubs=True)
            dispatcher.register(
                "audio",
                create_marika_audio_handler(
                    fake, cfg, subprocess_runner=runner, provider_registry=reg
                ),
            )
            poller = WorkerPoller(cfg, WorkerQueueClient(fake), dispatcher)
            self.assertTrue(poller.poll_once())

            self.assertEqual(len(adapter.calls), 1)
            self.assertEqual(fake.jobs[0]["status"], "completed")
            self.assertEqual(fake.agent_states["marika"]["state"], "done")
            job_result = fake.jobs[0]["payload_json"]["result"]
            self.assertNotIn("voiceDirectionEnabled", job_result)
            self.assertEqual(
                fake.episodes[EPISODE_ID]["audio_url"],
                f"storage://curiohouse-media/distriklol/{EPISODE_ID}/audio/final_audio.mp3",
            )
            self.assertEqual(list(work_root.glob("job-*")), [])

    # ------------------------------------------------------------------
    # 2D-B01: Integrasi jalur baru (Distriklol & LunaVault + SFX) via Poller
    # ------------------------------------------------------------------
    def test_2d_b01_new_path_distriklol_and_lunavault_via_poller_with_sfx(self) -> None:
        for channel_slug, script, use_sfx in (
            (
                "distriklol",
                "Di distrik ini Kiko beli es teh. Bara menatap datar... Emangnya gratis?!",
                False,
            ),
            (
                "lunavault",
                "Berkas 1974 dibuka malam ini. Pulau itu menghilang... Apakah ini kebetulan?",
                True,
            ),
        ):
            with self.subTest(channel=channel_slug):
                with tempfile.TemporaryDirectory() as tmp:
                    sfx_dir = Path(tmp) / "sfx"
                    sfx_dir.mkdir()
                    if use_sfx:
                        (sfx_dir / "ambience.mp3").write_bytes(b"FAKE-SFX-AUDIO-BYTES")

                    fake = FullFakeSupabaseClient()
                    fake.channels[0]["slug"] = channel_slug
                    fake.episodes[EPISODE_ID]["selected_script"] = script
                    payload = {"sfxAsset": "ambience.mp3"} if use_sfx else {}
                    fake.rpc(
                        "worker_enqueue_job",
                        {
                            "p_episode_id": EPISODE_ID,
                            "p_job_type": "audio",
                            "p_payload_json": payload,
                        },
                    ).execute()

                    work_root = Path(tmp) / "work"
                    cfg = self._make_config(
                        work_root,
                        voice_direction_enabled=True,
                        sfx_assets_dir=sfx_dir if use_sfx else None,
                    )
                    adapter = _ScriptedFakeAdapter()
                    reg = TtsProviderRegistry(
                        adapters={EDGE_TTS_PROVIDER_NAME: adapter}
                    )
                    runner = _make_fake_ffmpeg_runner(default_segment_frames=44100)
                    dispatcher = JobDispatcher(register_default_stubs=True)
                    dispatcher.register(
                        "audio",
                        create_marika_audio_handler(
                            fake,
                            cfg,
                            subprocess_runner=runner,
                            provider_registry=reg,
                            retry_sleep_fn=lambda _s: None,
                        ),
                    )
                    poller = WorkerPoller(cfg, WorkerQueueClient(fake), dispatcher)
                    self.assertTrue(poller.poll_once())

                    self.assertEqual(fake.jobs[0]["status"], "completed")
                    res = fake.jobs[0]["payload_json"]["result"]
                    self.assertTrue(res["voiceDirectionEnabled"])
                    self.assertEqual(res["hasSfx"], use_sfx)
                    self.assertEqual(len(adapter.calls), res["segmentCount"])
                    self.assertGreaterEqual(len(adapter.calls), 3)

                    # Semua segmen konsisten 1 provider & 1 voice_id dan urut 0..N-1
                    providers = {c.voice_identity.provider_name for c in adapter.calls}
                    voices = {c.voice_identity.voice_id for c in adapter.calls}
                    seg_indices = [
                        c.voice_identity.metadata["segmentIndex"] for c in adapter.calls
                    ]
                    self.assertEqual(providers, {EDGE_TTS_PROVIDER_NAME})
                    self.assertEqual(len(voices), 1)
                    self.assertEqual(seg_indices, list(range(len(adapter.calls))))

                    # Jeda antarsegmen sesuai profil channel, segmen terakhir 0 ms
                    pauses = [
                        c.voice_identity.metadata["pauseAfterMs"] for c in adapter.calls
                    ]
                    self.assertEqual(pauses[-1], 0)
                    low, high = (140, 320) if channel_slug == "distriklol" else (340, 520)
                    for p in pauses[:-1]:
                        self.assertGreaterEqual(p, low)
                        self.assertLessEqual(p, high)

                    # Cleanup temp dir bersih
                    self.assertEqual(list(work_root.glob("job-*")), [])

    # ------------------------------------------------------------------
    # 2D-B02 & 2D-B03: Keutuhan teks, cap 12 segmen, & Ekko v1 contract
    # ------------------------------------------------------------------
    def test_2d_b02_b03_text_integrity_12_segments_and_ekko_v1_contract(self) -> None:
        for channel_slug in ("distriklol", "lunavault"):
            with self.subTest(channel=channel_slug):
                script = _build_16_sentence_script(channel_slug)
                with tempfile.TemporaryDirectory() as tmp:
                    fake = FullFakeSupabaseClient()
                    fake.channels[0]["slug"] = channel_slug
                    fake.episodes[EPISODE_ID]["selected_script"] = script
                    fake.rpc(
                        "worker_enqueue_job",
                        {"p_episode_id": EPISODE_ID, "p_job_type": "audio"},
                    ).execute()

                    work_root = Path(tmp) / "work"
                    cfg = self._make_config(work_root, voice_direction_enabled=True)
                    adapter = _ScriptedFakeAdapter()
                    reg = TtsProviderRegistry(
                        adapters={EDGE_TTS_PROVIDER_NAME: adapter}
                    )
                    runner = _make_fake_ffmpeg_runner(default_segment_frames=44100)
                    dispatcher = JobDispatcher(register_default_stubs=True)
                    dispatcher.register(
                        "audio",
                        create_marika_audio_handler(
                            fake,
                            cfg,
                            subprocess_runner=runner,
                            provider_registry=reg,
                            retry_sleep_fn=lambda _s: None,
                        ),
                    )
                    poller = WorkerPoller(cfg, WorkerQueueClient(fake), dispatcher)
                    self.assertTrue(poller.poll_once())

                    self.assertEqual(fake.jobs[0]["status"], "completed")
                    # Cap 12 segmen dan integritas karakter 100% terhadap ep_input.selected_script
                    self.assertLessEqual(len(adapter.calls), 12)
                    rebuilt = "".join(c.script_text for c in adapter.calls)
                    self.assertEqual(rebuilt, script.strip())

                    # Validasi silang dengan Ekko v1 validator resmi
                    ts_key = f"{channel_slug}/{EPISODE_ID}/audio/timestamps.json"
                    ts_doc = json.loads(
                        fake.storage.uploads[ts_key]["bytes"].decode("utf-8")
                    )
                    ekko_doc = validate_timestamps_document(
                        ts_doc,
                        expected_episode_id=EPISODE_ID,
                        expected_channel_slug=channel_slug,
                    )
                    self.assertEqual(ekko_doc.version, 1)
                    self.assertEqual(ekko_doc.word_count, len(ts_doc["words"]))
                    self.assertGreater(ekko_doc.word_count, 0)

    # ------------------------------------------------------------------
    # 2D-C02: Audio segmen korup gagal decode -> 0 upload
    # ------------------------------------------------------------------
    def test_2d_c02_corrupt_segment_audio_blocks_upload(self) -> None:
        script = "Kalimat satu aman. Kalimat dua korup... Kalimat tiga!"
        with tempfile.TemporaryDirectory() as tmp:
            fake = FullFakeSupabaseClient()
            fake.episodes[EPISODE_ID]["selected_script"] = script
            fake.rpc(
                "worker_enqueue_job",
                {"p_episode_id": EPISODE_ID, "p_job_type": "audio"},
            ).execute()

            work_root = Path(tmp) / "work"
            cfg = self._make_config(work_root, voice_direction_enabled=True)
            adapter = _ScriptedFakeAdapter()
            reg = TtsProviderRegistry(adapters={EDGE_TTS_PROVIDER_NAME: adapter})

            # Jika FFmpeg lokal tersedia, pakai FFmpeg nyata agar benar-benar menolak byte korup;
            # jika tidak, gunakan fake runner yang mengembalikan exit code 1 pada seg_01.
            if HAS_LOCAL_FFMPEG:
                runner = subprocess.run
            else:
                def _corrupt_runner(cmd: list[str], **_kw: Any) -> subprocess.CompletedProcess[str]:
                    if any("seg_01" in arg for arg in cmd):
                        return subprocess.CompletedProcess(
                            args=cmd, returncode=1, stdout="", stderr="Invalid data"
                        )
                    return _make_fake_ffmpeg_runner()(cmd, **_kw)
                runner = _corrupt_runner

            dispatcher = JobDispatcher(register_default_stubs=True)
            dispatcher.register(
                "audio",
                create_marika_audio_handler(
                    fake,
                    cfg,
                    subprocess_runner=runner,
                    provider_registry=reg,
                    retry_sleep_fn=lambda _s: None,
                ),
            )
            poller = WorkerPoller(cfg, WorkerQueueClient(fake), dispatcher)
            self.assertTrue(poller.poll_once())

            self.assertEqual(fake.jobs[0]["status"], "queued")  # RetryableJobError dari FFmpeg
            self.assertEqual(len(fake.storage.uploads), 0)
            self.assertIsNone(fake.episodes[EPISODE_ID]["audio_url"])
            self.assertEqual(list(work_root.glob("job-*")), [])

    # ------------------------------------------------------------------
    # 2D-C04: Kegagalan upload parsial & perilaku re-run (jujur non-transaksional)
    # ------------------------------------------------------------------
    def test_2d_c04_mid_upload_partial_failure_and_rerun_behavior(self) -> None:
        script = "Berkas satu dibuka. Anomali muncul... Apakah ini kebetulan?"
        vo_key = f"lunavault/{EPISODE_ID}/audio/voiceover.mp3"
        ts_key = f"lunavault/{EPISODE_ID}/audio/timestamps.json"
        final_key = f"lunavault/{EPISODE_ID}/audio/final_audio.mp3"
        old_uri = f"storage://curiohouse-media/{final_key}"

        with tempfile.TemporaryDirectory() as tmp:
            fake = FullFakeSupabaseClient()
            fake.channels[0]["slug"] = "lunavault"
            fake.episodes[EPISODE_ID]["selected_script"] = script
            # Simulasi re-run: artefak lama sudah ada di Storage & DB
            fake.episodes[EPISODE_ID]["audio_url"] = old_uri
            fake.storage.uploads[vo_key] = {"bytes": b"OLD-VOICEOVER-BYTES", "options": {}}
            fake.storage.uploads[ts_key] = {"bytes": b"OLD-TIMESTAMPS-BYTES", "options": {}}
            fake.storage.uploads[final_key] = {"bytes": b"OLD-FINAL-BYTES", "options": {}}
            # Gagalkan upload #2 (timestamps.json) setelah upload #1 (voiceover.mp3) sukses
            fake.storage.fail_on_key.add(ts_key)

            fake.rpc(
                "worker_enqueue_job",
                {"p_episode_id": EPISODE_ID, "p_job_type": "audio"},
            ).execute()

            work_root = Path(tmp) / "work"
            cfg = self._make_config(work_root, voice_direction_enabled=True)
            adapter = _ScriptedFakeAdapter()
            reg = TtsProviderRegistry(adapters={EDGE_TTS_PROVIDER_NAME: adapter})
            runner = _make_fake_ffmpeg_runner(default_segment_frames=44100)
            dispatcher = JobDispatcher(register_default_stubs=True)
            dispatcher.register(
                "audio",
                create_marika_audio_handler(
                    fake,
                    cfg,
                    subprocess_runner=runner,
                    provider_registry=reg,
                    retry_sleep_fn=lambda _s: None,
                ),
            )
            poller = WorkerPoller(cfg, WorkerQueueClient(fake), dispatcher)
            self.assertTrue(poller.poll_once())

            # Job requeued (retryable), DB audio_url tidak berubah
            self.assertEqual(fake.jobs[0]["status"], "queued")
            self.assertEqual(fake.episodes[EPISODE_ID]["audio_url"], old_uri)
            # Buktikan secara jujur risiko non-transaksional: voiceover.mp3 sempat tertimpa,
            # sementara timestamps.json & final_audio.mp3 masih artefak lama hingga retry sukses.
            self.assertNotEqual(fake.storage.uploads[vo_key]["bytes"], b"OLD-VOICEOVER-BYTES")
            self.assertEqual(fake.storage.uploads[ts_key]["bytes"], b"OLD-TIMESTAMPS-BYTES")
            self.assertEqual(fake.storage.uploads[final_key]["bytes"], b"OLD-FINAL-BYTES")

            # Retry setelah gangguan Storage pulih -> seluruh 3 artefak konsisten baru
            fake.storage.fail_on_key.clear()
            self.assertTrue(poller.poll_once())
            self.assertEqual(fake.jobs[0]["status"], "completed")
            self.assertNotEqual(fake.storage.uploads[ts_key]["bytes"], b"OLD-TIMESTAMPS-BYTES")
            self.assertNotEqual(fake.storage.uploads[final_key]["bytes"], b"OLD-FINAL-BYTES")
            self.assertEqual(list(work_root.glob("job-*")), [])

    # ------------------------------------------------------------------
    # 2D-C05: Klasifikasi Retryable vs Permanent melalui WorkerPoller
    # ------------------------------------------------------------------
    def test_2d_c05_poller_error_classification_retryable_vs_permanent(self) -> None:
        script = "Kalimat satu. Kalimat dua... Kalimat tiga?!"

        # A. Retryable (habis 3 percobaan) -> status queued
        with tempfile.TemporaryDirectory() as tmp:
            fake = FullFakeSupabaseClient()
            fake.episodes[EPISODE_ID]["selected_script"] = script
            fake.rpc(
                "worker_enqueue_job",
                {"p_episode_id": EPISODE_ID, "p_job_type": "audio"},
            ).execute()
            work_root = Path(tmp) / "work"
            cfg = self._make_config(work_root, voice_direction_enabled=True)
            adapter = _ScriptedFakeAdapter(
                behavior_by_call=[
                    "ok",
                    RetryableJobError("r1"),
                    RetryableJobError("r2"),
                    RetryableJobError("r3"),
                ]
            )
            reg = TtsProviderRegistry(adapters={EDGE_TTS_PROVIDER_NAME: adapter})
            dispatcher = JobDispatcher(register_default_stubs=True)
            dispatcher.register(
                "audio",
                create_marika_audio_handler(
                    fake,
                    cfg,
                    subprocess_runner=_make_fake_ffmpeg_runner(),
                    provider_registry=reg,
                    retry_sleep_fn=lambda _s: None,
                ),
            )
            poller = WorkerPoller(cfg, WorkerQueueClient(fake), dispatcher)
            self.assertTrue(poller.poll_once())
            self.assertEqual(fake.jobs[0]["status"], "queued")
            self.assertEqual(len(fake.storage.uploads), 0)
            self.assertEqual(list(work_root.glob("job-*")), [])

        # B. Permanent (validasi pra-upload gagal) -> status failed, 0 upload
        with tempfile.TemporaryDirectory() as tmp:
            fake = FullFakeSupabaseClient()
            fake.episodes[EPISODE_ID]["selected_script"] = script
            fake.rpc(
                "worker_enqueue_job",
                {"p_episode_id": EPISODE_ID, "p_job_type": "audio"},
            ).execute()
            work_root = Path(tmp) / "work"
            cfg = self._make_config(work_root, voice_direction_enabled=True)
            adapter = _ScriptedFakeAdapter()
            reg = TtsProviderRegistry(adapters={EDGE_TTS_PROVIDER_NAME: adapter})
            bad_runner = _make_fake_ffmpeg_runner(
                default_segment_frames=44100, final_duration_override=99.0
            )
            dispatcher = JobDispatcher(register_default_stubs=True)
            dispatcher.register(
                "audio",
                create_marika_audio_handler(
                    fake,
                    cfg,
                    subprocess_runner=bad_runner,
                    provider_registry=reg,
                    retry_sleep_fn=lambda _s: None,
                ),
            )
            poller = WorkerPoller(cfg, WorkerQueueClient(fake), dispatcher)
            self.assertTrue(poller.poll_once())
            self.assertEqual(fake.jobs[0]["status"], "failed")
            self.assertEqual(len(fake.storage.uploads), 0)
            self.assertIsNone(fake.episodes[EPISODE_ID]["audio_url"])
            self.assertEqual(list(work_root.glob("job-*")), [])

    # ------------------------------------------------------------------
    # 2D-D01: Pengukuran deviasi timestamp sintetis 12 segmen (FFmpeg lokal)
    # ------------------------------------------------------------------
    @unittest.skipUnless(HAS_LOCAL_FFMPEG, "Local ffmpeg/ffprobe not installed")
    def test_2d_d01_synthetic_12_segment_transient_deviation(self) -> None:
        """Menguji 12 segmen sintetis non-bulat (libmp3lame) — BUKAN live Edge-TTS."""
        # 12 segmen berdurasi non-bulat (~0.7s..1.35s) + impuls di tiap segmen + jeda 140..320ms
        seg_specs = [
            (44103, 11025, 160),  # seg 0 (awal)
            (37891, 13230, 240),  # seg 1
            (51337, 17640, 320),  # seg 2
            (33409, 8820, 140),   # seg 3
            (46211, 22050, 180),  # seg 4
            (55123, 26460, 260),  # seg 5 (tengah)
            (41233, 15435, 300),  # seg 6 (tengah)
            (39007, 19845, 140),  # seg 7
            (48719, 11025, 220),  # seg 8
            (35283, 17640, 320),  # seg 9
            (52919, 22050, 260),  # seg 10
            (44987, 15435, 0),    # seg 11 (akhir)
        ]

        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp)
            base_id = resolve_provider_voice_identity("distriklol", provider_name="edge_tts")
            synths: list[SynthesizedSegment] = []

            for idx, (nframes, imp_frame, pause_ms) in enumerate(seg_specs):
                src_wav = work_dir / f"src_{idx:02d}.wav"
                src_mp3 = work_dir / f"src_{idx:02d}.mp3"
                _write_synthetic_wav(src_wav, nframes, impulse_frames=(imp_frame,))
                encode_wav_to_mp3(input_wav_path=src_wav, output_mp3_path=src_mp3)
                src_wav.unlink(missing_ok=True)

                seg = DirectedSpeechSegment(
                    index=idx,
                    text=f"Impuls {idx}.",
                    delivery_style="casual_setup",
                    rate="+8%",
                    pitch="+2Hz",
                    pause_after_ms=pause_ms,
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
                    timestamps=(_make_word(f"imp{idx}", pcm_frames_to_ticks(imp_frame), 1_000_000),),
                    bytes_written=src_mp3.stat().st_size,
                )
                synths.append(SynthesizedSegment(segment=seg, synthesis=synth_res, attempts_used=1))

            assembled = AudioAssembler(cleanup_raw_after_decode=True).assemble(
                synths,
                work_dir=work_dir,
                voiceover_path=work_dir / "voiceover.mp3",
                final_audio_path=work_dir / "final_audio.mp3",
            )
            reconstructed = TimestampReconstructor().reconstruct(assembled.segment_timings)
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

            vo_dec = work_dir / "vo_dec.wav"
            fin_dec = work_dir / "fin_dec.wav"
            decode_audio_to_pcm_wav(input_path=assembled.voiceover_path, output_wav_path=vo_dec)
            decode_audio_to_pcm_wav(input_path=assembled.final_audio_path, output_wav_path=fin_dec)

            for wt in reconstructed.words:
                expected_ms = wt.start_sec * 1000.0
                vo_peak_ms = _find_impulse_peak_ms(vo_dec, wt.start_sec)
                fin_peak_ms = _find_impulse_peak_ms(fin_dec, wt.start_sec)
                self.assertLess(abs(vo_peak_ms - expected_ms), 80.0)
                self.assertLess(abs(fin_peak_ms - expected_ms), 80.0)

    # ------------------------------------------------------------------
    # 2D-E01: Pengukuran Resource (Python + FFmpeg Subprocess RSS + True Peak Disk)
    # ------------------------------------------------------------------
    @unittest.skipUnless(HAS_LOCAL_FFMPEG, "Local ffmpeg/ffprobe not installed")
    def test_2d_e01_resource_measurement_python_subprocess_rss_and_true_peak_disk(self) -> None:
        """Mengukur Python heap/RSS, FFmpeg subprocess RSS, dan true peak disk selama proses."""
        with tempfile.TemporaryDirectory() as tmp:
            work_dir = Path(tmp)
            base_id = resolve_provider_voice_identity("lunavault", provider_name="edge_tts")
            synths: list[SynthesizedSegment] = []

            for i in range(12):
                src_wav = work_dir / f"in_{i:02d}.wav"
                src_mp3 = work_dir / f"in_{i:02d}.mp3"
                _write_synthetic_wav(src_wav, CANONICAL_PCM_SAMPLE_RATE * 5, impulse_frames=(22050,))
                encode_wav_to_mp3(input_wav_path=src_wav, output_mp3_path=src_mp3)
                src_wav.unlink(missing_ok=True)
                seg = DirectedSpeechSegment(
                    index=i,
                    text=f"Segmen arsip {i + 1}.",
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
                synths.append(SynthesizedSegment(segment=seg, synthesis=synth_res, attempts_used=1))

            runner, sub_stats = _make_measuring_subprocess_runner()

            # Background sampler tiap 25ms untuk menangkap true peak temporary disk selama proses
            peak_disk_holder = {"bytes": _dir_size_bytes(work_dir), "samples": 1}
            stop_sampler = threading.Event()

            def _sample_disk() -> None:
                while not stop_sampler.is_set():
                    sz = _dir_size_bytes(work_dir)
                    if sz > peak_disk_holder["bytes"]:
                        peak_disk_holder["bytes"] = sz
                    peak_disk_holder["samples"] += 1
                    stop_sampler.wait(0.025)

            sampler_thread = threading.Thread(target=_sample_disk, daemon=True)
            tracemalloc.start()
            sampler_thread.start()
            try:
                assembled = AudioAssembler(
                    runner=runner, cleanup_raw_after_decode=True
                ).assemble(
                    synths,
                    work_dir=work_dir,
                    voiceover_path=work_dir / "voiceover.mp3",
                    final_audio_path=work_dir / "final_audio.mp3",
                )
                reconstructed = TimestampReconstructor().reconstruct(assembled.segment_timings)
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
                AudioValidator().validate(assembled=assembled, timestamps_doc=ts_doc)
            finally:
                stop_sampler.set()
                sampler_thread.join(timeout=2.0)
                _cur, peak_py_bytes = tracemalloc.get_traced_memory()
                tracemalloc.stop()

            end_disk_bytes = _dir_size_bytes(work_dir)
            py_rss_bytes = _get_process_rss_bytes()

            self.assertGreater(peak_py_bytes, 0)
            self.assertGreaterEqual(peak_disk_holder["bytes"], end_disk_bytes)
            self.assertGreater(sub_stats["invocations"], 20)
            self.assertGreater(sub_stats["ffmpeg_peak_rss_bytes"], 0)
            if py_rss_bytes is not None:
                self.assertGreater(py_rss_bytes, 0)


if __name__ == "__main__":
    unittest.main()
