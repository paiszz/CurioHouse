"""Increment 3.6M-E-B — Test-Only Offline Speaker Pipeline E2E Suite.

Proves the complete production data & validation chain in one continuous offline flow:
    Web Tifa (`buildValidatedDomainPayload`)
      -> Worker Marika (`fetch_episode_audio_input`, `build_speaker_directed_plan`,
         `AudioAssembler.assemble`, `TimestampReconstructor.reconstruct`, `AudioValidator.validate`)
      -> Worker Ekko (`hydrate_marika_artifacts`, `validate_timestamps_document`,
         `prepare_render_workspace`, `build_render_props`)
      -> Video Hybrid 2.5D (`buildHybrid25DFrameState` reading `render_props.json` from disk)

Strict test-only & resource safety guarantees:
- Zero production source edits, zero real TTS, zero Chromium/Remotion render,
  zero Worker daemon, zero OS named mutex, zero Supabase network calls.
- All temporary artifacts live strictly inside `tempfile.TemporaryDirectory()`.
"""

from __future__ import annotations

import json
import math
import struct
import subprocess
import tempfile
import threading
import unittest
import wave
from pathlib import Path
from typing import Any

from worker.src.config import WorkerConfig
from worker.src.dispatcher import JobExecutionContext
from worker.src.ekko.contracts import (
    DEFAULT_STORAGE_BUCKET,
    validate_episode_render_input,
    validate_timestamps_document,
)
from worker.src.ekko.render_prep import prepare_render_workspace
from worker.src.ekko.storage_repo import hydrate_marika_artifacts
from worker.src.errors import PermanentJobError
from worker.src.marika.audio_assembly import pause_ms_to_pcm_frames
from worker.src.marika.ffmpeg_audio import (
    CANONICAL_PCM_CHANNELS,
    CANONICAL_PCM_SAMPLE_RATE,
    CANONICAL_PCM_SAMPLE_WIDTH_BYTES,
)
from worker.src.marika.handler import create_marika_audio_handler
from worker.src.marika.providers import (
    EDGE_TTS_CAPABILITIES,
    EDGE_TTS_PROVIDER_NAME,
    ProviderSynthesisResult,
    ProviderVoiceIdentity,
    TtsProviderRegistry,
    TtsSynthesisRequest,
)
from worker.src.marika.tts import TICKS_PER_SECOND, WordTimestamp
from worker.src.supabase_queue import ClaimedJob
from worker.tests.test_audio_assembly import (
    FakeMarikaSupabase,
    _make_fake_ffmpeg_runner,
)
from worker.tests.test_ekko_contracts import (
    CHANNEL_ID,
    EPISODE_ID,
    _FakeSupabaseClient,
    _fake_audio_ffprobe_runner,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
WEB_ROOT = REPO_ROOT / "web"
VIDEO_ROOT = REPO_ROOT / "video"
REAL_ASSETS_DIR = REPO_ROOT / "assets"
VIDEO_VERIFIER_SCRIPT = VIDEO_ROOT / "tests" / "verifyHybrid25DPipelineProps.ts"

E2E_DISTRIKLOL_SCRIPT = (
    "[00:00 - 00:02] Narator: Di pos satpam pagi ini ada aturan baru soal galon air warga.\n"
    "[00:02 - 00:05] Pak Kumis: Kiko, galon kamu belum dicap stempel RT, langsung bayar denda sekarang!\n"
    "[00:05 - 00:08] Kiko: Lah Pak Kumis, ini galon baru saya beli dari warung depan barusan!\n"
    "[00:08 - 00:11] Bara: Waduh, aku pura-pura tidak lihat saja deh sebelum ikut ditagih juga.\n"
    "[00:11 - 00:13] Narator: Begitulah drama galon resmi di distrik ini yang bikin warga geleng kepala."
)

E2E_DISTRIKLOL_TURNS = [
    {
        "speaker": "narrator",
        "text": "Di pos satpam pagi ini ada aturan baru soal galon air warga.",
    },
    {
        "speaker": "pak_kumis",
        "text": "Kiko, galon kamu belum dicap stempel RT, langsung bayar denda sekarang!",
    },
    {
        "speaker": "kiko",
        "text": "Lah Pak Kumis, ini galon baru saya beli dari warung depan barusan!",
    },
    {
        "speaker": "bara",
        "text": "Waduh, aku pura-pura tidak lihat saja deh sebelum ikut ditagih juga.",
    },
    {
        "speaker": "narrator",
        "text": "Begitulah drama galon resmi di distrik ini yang bikin warga geleng kepala.",
    },
]

VALID_TIFA_HOOKS = [
    {
        "label": "A",
        "text": "Aturan stempel galon di pos satpam bikin warga melongo!",
        "score": 92,
        "rationale": "Hook konflik absurd yang langsung memancing tawa.",
        "isWinner": True,
    },
    {
        "label": "B",
        "text": "Kenapa galon baru dari warung harus pakai cap RT?",
        "score": 84,
        "rationale": "Pemicu rasa penasaran yang jelas.",
        "isWinner": False,
    },
    {
        "label": "C",
        "text": "Pak Kumis bikin aturan baru yang bikin Kiko panik.",
        "score": 80,
        "rationale": "Menonjolkan konflik karakter utama.",
        "isWinner": False,
    },
]


def _run_web_tifa_domain_payload(
    *,
    channel_slug: str,
    candidate_output: dict[str, Any],
) -> dict[str, Any]:
    """Executes the real Web `buildValidatedDomainPayload("tifa", ...)` via Node.js."""
    node_script = r"""
const fs = require("node:fs");
const path = require("node:path");
const webRoot = process.argv[1];
const inputJson = JSON.parse(process.argv[2]);
const srcRoot = path.join(webRoot, "src");
const ts = require(path.join(webRoot, "node_modules", "typescript"));

const cache = new Map();
function loadTs(filePath) {
  const abs = path.resolve(filePath);
  if (cache.has(abs)) return cache.get(abs).exports;
  const src = fs.readFileSync(abs, "utf8");
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
    fileName: abs,
  });
  const mod = { exports: {} };
  cache.set(abs, mod);
  const localRequire = (spec) => {
    if (spec === "server-only" || spec === "next/server") return {};
    if (spec.startsWith("@/")) {
      const base = path.join(srcRoot, spec.slice(2));
      const target = fs.existsSync(`${base}.ts`)
        ? `${base}.ts`
        : path.join(base, "index.ts");
      return loadTs(target);
    }
    return require(spec);
  };
  new Function("require", "module", "exports", outputText)(localRequire, mod, mod.exports);
  return mod.exports;
}

const { buildValidatedDomainPayload } = loadTs(path.join(srcRoot, "lib/ai/domain-payload.ts"));
const res = buildValidatedDomainPayload(
  "tifa",
  inputJson.candidateOutput,
  {
    agent_id: "tifa",
    domain_context: {
      channel_slug: inputJson.channelSlug,
    },
  }
);
process.stdout.write(JSON.stringify(res));
"""
    payload_arg = json.dumps(
        {"channelSlug": channel_slug, "candidateOutput": candidate_output},
        ensure_ascii=False,
    )
    proc = subprocess.run(
        ["node", "-e", node_script, str(WEB_ROOT), payload_arg],
        shell=False,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    if proc.returncode != 0:
        raise AssertionError(
            f"Web Tifa domain-payload runner failed (exit {proc.returncode}): {proc.stderr}"
        )
    return json.loads(proc.stdout)


def _run_video_hybrid25d_verifier(
    render_props_path: Path,
    probes: list[dict[str, Any]],
) -> dict[str, Any]:
    """Executes the real Video `buildHybrid25DFrameState()` against `render_props.json` on disk."""
    probes_path = render_props_path.parent / "video_probes.json"
    probes_path.write_text(json.dumps(probes, ensure_ascii=False), encoding="utf-8")

    # On Windows, invoke npx.cmd directly via argument list (shell=False)
    npx_bin = "npx.cmd" if Path("C:/Windows").exists() else "npx"
    proc = subprocess.run(
        [
            npx_bin,
            "--prefix",
            str(VIDEO_ROOT),
            "tsx",
            str(VIDEO_VERIFIER_SCRIPT),
            str(render_props_path),
            str(probes_path),
        ],
        shell=False,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    if proc.returncode != 0:
        raise AssertionError(
            f"Video Hybrid 2.5D verifier failed (exit {proc.returncode}): {proc.stderr}"
        )
    return json.loads(proc.stdout)


def _write_deterministic_pcm_wav(
    path: Path,
    *,
    tone_ms: int,
    sample_rate: int = CANONICAL_PCM_SAMPLE_RATE,
    channels: int = CANONICAL_PCM_CHANNELS,
) -> int:
    frames = pause_ms_to_pcm_frames(tone_ms, sample_rate)
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(CANONICAL_PCM_SAMPLE_WIDTH_BYTES)
        wf.setframerate(sample_rate)
        buf = bytearray()
        for i in range(frames):
            val = int(round(12000.0 * math.sin(2.0 * math.pi * 440.0 * i / sample_rate)))
            for _ in range(channels):
                buf.extend(struct.pack("<h", val))
        wf.writeframes(bytes(buf))
    return frames


class _DeterministicGapTtsAdapter:
    """Mock TTS provider boundary emitting 44100 Hz stereo PCM WAV + explicit inter-word gaps."""

    name = EDGE_TTS_PROVIDER_NAME
    capabilities = EDGE_TTS_CAPABILITIES

    def __init__(self, *, tone_ms: int = 1000) -> None:
        self.calls: list[TtsSynthesisRequest] = []
        self._tone_ms = tone_ms

    def validate_config(self, identity: ProviderVoiceIdentity) -> ProviderVoiceIdentity:
        return identity

    def synthesize(self, request: TtsSynthesisRequest) -> ProviderSynthesisResult:
        self.calls.append(request)
        _write_deterministic_pcm_wav(request.output_path, tone_ms=self._tone_ms)

        words = [w for w in request.script_text.strip().split() if w] or ["kata"]
        # Emit words with a clear deterministic inter-word gap between word 0 and word 1
        # so E2E probes can deterministically verify both active word viseme and inter-word REST.
        if len(words) >= 2:
            # Word 0: 0.05s..0.30s; Gap: 0.30s..0.55s (250ms); remaining words: 0.55s..0.90s
            timestamps: list[WordTimestamp] = [
                WordTimestamp(
                    word=words[0],
                    offset_ticks=500_000,
                    duration_ticks=2_500_000,
                    start_sec=0.05,
                    end_sec=0.30,
                    duration_sec=0.25,
                )
            ]
            rem_words = words[1:]
            rem_span = 3_500_000  # 0.35s total from 0.55s..0.90s
            step = max(100_000, rem_span // len(rem_words))
            dur = max(50_000, int(step * 0.7))
            for idx, w in enumerate(rem_words):
                off = 5_500_000 + idx * step
                timestamps.append(
                    WordTimestamp(
                        word=w,
                        offset_ticks=off,
                        duration_ticks=dur,
                        start_sec=round(off / TICKS_PER_SECOND, 4),
                        end_sec=round((off + dur) / TICKS_PER_SECOND, 4),
                        duration_sec=round(dur / TICKS_PER_SECOND, 4),
                    )
                )
        else:
            timestamps = [
                WordTimestamp(
                    word=words[0],
                    offset_ticks=500_000,
                    duration_ticks=2_500_000,
                    start_sec=0.05,
                    end_sec=0.30,
                    duration_sec=0.25,
                )
            ]

        return ProviderSynthesisResult(
            audio_path=request.output_path,
            timestamps=tuple(timestamps),
            voice_id=request.voice_identity.voice_id,
            provider_name=self.name,
            bytes_written=request.output_path.stat().st_size,
        )


def _make_job_ctx(work_dir: Path, channel_slug: str = "distriklol") -> JobExecutionContext:
    return JobExecutionContext(
        job=ClaimedJob(
            id="job-e2e-36m-eb",
            episode_id=EPISODE_ID,
            channel_slug=channel_slug,
            job_type="audio",
            status="running",
            attempts=1,
            max_attempts=1,
            payload_json={},
            locked_by="worker-e2e-test",
            locked_at="2026-12-19T05:00:00Z",
            heartbeat_at="2026-12-19T05:00:00Z",
            fencing_token=1,
        ),
        work_dir=work_dir,
        cancel_event=threading.Event(),
        lease_lost_event=threading.Event(),
        shutdown_event=threading.Event(),
        log=lambda _msg: None,
    )


def _build_distriklol_storyboard(visible_actors: list[str] | None) -> list[dict[str, Any]]:
    scene_base = {
        "timeRange": "00:00-00:03",
        "durationSec": 3.0,
        "location": "pos_satpam",
        "character": "Kiko",
        "expressionOrPose": "kaget",
        "camera": "medium_shot",
        "highlightText": "GALON STEMPEL RT",
    }
    scenes = []
    for i, (tr, ch, text) in enumerate(
        [
            ("00:00-00:03", "Pak Kumis", "ATURAN GALON"),
            ("00:03-00:06", "Kiko", "BARU BELI WARUNG"),
            ("00:06-00:09", "Bara", "PURA-PURA GAK LIHAT"),
        ]
    ):
        item = {**scene_base, "timeRange": tr, "character": ch, "highlightText": text}
        if visible_actors is not None:
            item["visibleActors"] = list(visible_actors)
        scenes.append(item)
    return scenes


class TestIncrement36MEBOfflineSpeakerPipelineE2E(unittest.TestCase):
    """Full chained offline E2E: Tifa -> Marika -> Ekko -> Video Hybrid 2.5D."""

    def test_01_main_distriklol_e2e_chain_tifa_marika_ekko_video(self) -> None:
        # ------------------------------------------------------------------
        # STAGE A: Web Tifa (`buildValidatedDomainPayload`)
        # ------------------------------------------------------------------
        tifa_res = _run_web_tifa_domain_payload(
            channel_slug="distriklol",
            candidate_output={
                "hooks": VALID_TIFA_HOOKS,
                "selectedHookLabel": "A",
                "hookScore": 92,
                "hypeScore": 89,
                "estimatedDurationSec": 50,
                "fullScript": E2E_DISTRIKLOL_SCRIPT,
                "dialogueTurns": E2E_DISTRIKLOL_TURNS,
            },
        )
        self.assertTrue(tifa_res["ok"], f"Tifa domain payload failed: {tifa_res}")
        domain_payload = tifa_res["domainPayload"]
        self.assertEqual(domain_payload["selected_script"], E2E_DISTRIKLOL_SCRIPT)
        self.assertEqual(domain_payload["dialogue_turns_json"], E2E_DISTRIKLOL_TURNS)

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)

            # ------------------------------------------------------------------
            # STAGE B: Worker Marika (speaker-aware synthesis with explicit test override)
            # ------------------------------------------------------------------
            marika_sb = FakeMarikaSupabase(
                channel_slug="distriklol",
                selected_script=domain_payload["selected_script"],
            )
            marika_sb.episode_row["dialogue_turns_json"] = domain_payload["dialogue_turns_json"]

            tts_adapter = _DeterministicGapTtsAdapter(tone_ms=1000)
            registry = TtsProviderRegistry(
                adapters={EDGE_TTS_PROVIDER_NAME: tts_adapter},
                channel_providers={"distriklol": EDGE_TTS_PROVIDER_NAME},
                default_provider=EDGE_TTS_PROVIDER_NAME,
            )
            cfg = WorkerConfig(
                supabase_url="https://example.supabase.co",
                supabase_secret_key="sb_secret_dummy_test_key_123456",
                worker_id="worker-e2e-36m-eb",
                poll_interval_sec=0.05,
                heartbeat_interval_sec=0.05,
                temp_root=tmp_path / "marika_tmp",
                speaker_aware_synthesis_enabled=False,  # Global default stays OFF!
            )
            marika_handler = create_marika_audio_handler(
                marika_sb,
                cfg,
                subprocess_runner=_make_fake_ffmpeg_runner(),
                provider_registry=registry,
                speaker_aware_synthesis_enabled=True,  # Explicit test override
            )
            marika_work_dir = tmp_path / "marika_work"
            marika_work_dir.mkdir(parents=True, exist_ok=True)
            marika_result = marika_handler(_make_job_ctx(marika_work_dir, "distriklol"))

            self.assertTrue(marika_result["speakerAwareSynthesisEnabled"])
            self.assertEqual(marika_result["speakerSegmentCount"], 3)
            # All 5 turns (including 2 narrator turns) were synthesized
            self.assertGreaterEqual(len(tts_adapter.calls), 5)

            marika_uploads = {key: content for key, content, _ in marika_sb.storage_uploads}
            audio_key = f"distriklol/{EPISODE_ID}/audio/final_audio.mp3"
            ts_key = f"distriklol/{EPISODE_ID}/audio/timestamps.json"
            self.assertIn(audio_key, marika_uploads)
            self.assertIn(ts_key, marika_uploads)

            marika_ts_doc = json.loads(marika_uploads[ts_key].decode("utf-8"))
            self.assertEqual(marika_ts_doc["version"], 1)
            marika_speaker_segs = marika_ts_doc["speakerSegments"]
            self.assertEqual(
                [s["speaker"] for s in marika_speaker_segs],
                ["pak_kumis", "kiko", "bara"],
            )
            self.assertTrue(all(s["verified"] is True for s in marika_speaker_segs))
            # Narrator turn 0 spoke first (>0.0), pauses separate every speaker, narrator turn 4 spoke last (<durationSec)
            self.assertGreater(marika_speaker_segs[0]["startSec"], 0.9)
            self.assertLess(marika_speaker_segs[0]["endSec"], marika_speaker_segs[1]["startSec"])
            self.assertLess(marika_speaker_segs[1]["endSec"], marika_speaker_segs[2]["startSec"])
            self.assertLess(marika_speaker_segs[2]["endSec"], marika_ts_doc["durationSec"] - 0.5)

            # ------------------------------------------------------------------
            # STAGE C: Worker Ekko (`hydrate_marika_artifacts` -> `prepare_render_workspace`)
            # ------------------------------------------------------------------
            ekko_work_dir = tmp_path / "ekko_work"
            ekko_work_dir.mkdir(parents=True, exist_ok=True)

            ep_input = validate_episode_render_input(
                episode_id=EPISODE_ID,
                channel_id=CHANNEL_ID,
                channel_slug="distriklol",
                episode_number=9099,
                status="rendering",
                audio_url=f"storage://{DEFAULT_STORAGE_BUCKET}/{audio_key}",
                storyboard_json=_build_distriklol_storyboard(["kiko", "pak_kumis", "bara"]),
                style_type="hybrid_25d",
            )
            ekko_sb = _FakeSupabaseClient(
                [],
                [],
                {
                    audio_key: marika_uploads[audio_key],
                    ts_key: marika_uploads[ts_key],
                },
            )
            hydrated = hydrate_marika_artifacts(
                ekko_sb,
                episode_input=ep_input,
                work_dir=ekko_work_dir,
                subprocess_runner=_fake_audio_ffprobe_runner(
                    duration=marika_ts_doc["durationSec"]
                ),
            )
            prepared = prepare_render_workspace(
                episode_input=ep_input,
                hydrated_artifacts=hydrated,
                work_dir=ekko_work_dir,
                assets_dir=REAL_ASSETS_DIR,
            )

            render_props_disk = json.loads(
                prepared.render_props_path.read_text(encoding="utf-8")
            )
            self.assertEqual(render_props_disk["schemaVersion"], 1)
            self.assertEqual(render_props_disk["speakerTimeline"], marika_speaker_segs)
            self.assertEqual(
                render_props_disk["timeline"][0]["visibleActors"],
                ["kiko", "pak_kumis", "bara"],
            )
            self.assertIn("visibleActorAssets", render_props_disk["timeline"][0]["assets"])

            # ------------------------------------------------------------------
            # STAGE D: Video Hybrid 2.5D (`buildHybrid25DFrameState` reading disk render_props.json)
            # ------------------------------------------------------------------
            pak_seg, kiko_seg, bara_seg = marika_speaker_segs
            probes = [
                {"label": "narrator_opening", "sec": 0.15},
                {"label": "pak_kumis_active", "sec": round(pak_seg["startSec"] + 0.15, 4)},
                {"label": "pak_kumis_interword_gap", "sec": round(pak_seg["startSec"] + 0.42, 4)},
                {"label": "kiko_active", "sec": round(kiko_seg["startSec"] + 0.15, 4)},
                {"label": "bara_active", "sec": round(bara_seg["startSec"] + 0.15, 4)},
                {"label": "narrator_closing", "sec": round(marika_ts_doc["durationSec"] - 0.85, 4)},
            ]
            video_out = _run_video_hybrid25d_verifier(prepared.render_props_path, probes)
            self.assertTrue(video_out["ok"])
            by_label = {item["label"]: item for item in video_out["results"]}

            # 1. Opening narrator -> REST for all characters
            n1 = by_label["narrator_opening"]
            self.assertEqual(n1["activeSpeaker"], "none")
            self.assertEqual(n1["speakingActors"], {"kiko": False, "pak_kumis": False, "bara": False})
            self.assertEqual(n1["visemes"], {"kiko": "REST", "pak_kumis": "REST", "bara": "REST"})

            # 2. Pak Kumis active word -> exclusive active speaker + non-REST viseme
            pk = by_label["pak_kumis_active"]
            self.assertEqual(pk["activeSpeaker"], "pak_kumis")
            self.assertTrue(pk["speakingActors"]["pak_kumis"])
            self.assertFalse(pk["speakingActors"]["kiko"])
            self.assertFalse(pk["speakingActors"]["bara"])
            self.assertNotEqual(pk["visemes"]["pak_kumis"], "REST")
            self.assertEqual(pk["visemes"]["kiko"], "REST")
            self.assertEqual(pk["visemes"]["bara"], "REST")

            # 3. Inter-word gap inside Pak Kumis turn -> REST for all characters
            gap = by_label["pak_kumis_interword_gap"]
            self.assertIsNone(gap["activeWord"])
            self.assertEqual(gap["visemes"], {"kiko": "REST", "pak_kumis": "REST", "bara": "REST"})
            self.assertFalse(gap["speakingActors"]["pak_kumis"])

            # 4. Kiko active word -> exclusive active speaker + non-REST viseme
            kk = by_label["kiko_active"]
            self.assertEqual(kk["activeSpeaker"], "kiko")
            self.assertTrue(kk["speakingActors"]["kiko"])
            self.assertFalse(kk["speakingActors"]["pak_kumis"])
            self.assertFalse(kk["speakingActors"]["bara"])
            self.assertNotEqual(kk["visemes"]["kiko"], "REST")

            # 5. Bara active word -> exclusive active speaker + non-REST viseme
            br = by_label["bara_active"]
            self.assertEqual(br["activeSpeaker"], "bara")
            self.assertTrue(br["speakingActors"]["bara"])
            self.assertFalse(br["speakingActors"]["kiko"])
            self.assertFalse(br["speakingActors"]["pak_kumis"])
            self.assertNotEqual(br["visemes"]["bara"], "REST")

            # 6. Closing narrator -> REST for all characters
            n2 = by_label["narrator_closing"]
            self.assertEqual(n2["activeSpeaker"], "none")
            self.assertEqual(n2["speakingActors"], {"kiko": False, "pak_kumis": False, "bara": False})
            self.assertEqual(n2["visemes"], {"kiko": "REST", "pak_kumis": "REST", "bara": "REST"})

    def test_02_negative_out_of_cast_empty_cast_unverified_and_legacy_video_gating(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            audio_key = f"distriklol/{EPISODE_ID}/audio/final_audio.mp3"
            ts_key = f"distriklol/{EPISODE_ID}/audio/timestamps.json"

            # Build real Marika speaker-aware output first
            marika_sb = FakeMarikaSupabase(
                channel_slug="distriklol",
                selected_script=E2E_DISTRIKLOL_SCRIPT,
            )
            marika_sb.episode_row["dialogue_turns_json"] = E2E_DISTRIKLOL_TURNS
            tts_adapter = _DeterministicGapTtsAdapter(tone_ms=1000)
            registry = TtsProviderRegistry(
                adapters={EDGE_TTS_PROVIDER_NAME: tts_adapter},
                channel_providers={"distriklol": EDGE_TTS_PROVIDER_NAME},
                default_provider=EDGE_TTS_PROVIDER_NAME,
            )
            cfg = WorkerConfig(
                supabase_url="https://example.supabase.co",
                supabase_secret_key="sb_secret_dummy_test_key_123456",
                worker_id="worker-e2e-neg",
                poll_interval_sec=0.05,
                heartbeat_interval_sec=0.05,
                temp_root=tmp_path / "m_tmp",
            )
            m_dir = tmp_path / "m_work"
            m_dir.mkdir(parents=True, exist_ok=True)
            create_marika_audio_handler(
                marika_sb,
                cfg,
                subprocess_runner=_make_fake_ffmpeg_runner(),
                provider_registry=registry,
                speaker_aware_synthesis_enabled=True,
            )(_make_job_ctx(m_dir, "distriklol"))
            uploads = {k: c for k, c, _ in marika_sb.storage_uploads}
            ts_doc = json.loads(uploads[ts_key].decode("utf-8"))
            pak_start = ts_doc["speakerSegments"][0]["startSec"]

            # Case 1: Out-of-cast (scene visibleActors=["kiko"] while pak_kumis speaks -> REST)
            out_dir = tmp_path / "ekko_out_of_cast"
            out_dir.mkdir(parents=True, exist_ok=True)
            ep_solo_kiko = validate_episode_render_input(
                episode_id=EPISODE_ID,
                channel_id=CHANNEL_ID,
                channel_slug="distriklol",
                episode_number=9100,
                status="rendering",
                audio_url=f"storage://{DEFAULT_STORAGE_BUCKET}/{audio_key}",
                storyboard_json=_build_distriklol_storyboard(["kiko"]),
                style_type="hybrid_25d",
            )
            hydrated_ooc = hydrate_marika_artifacts(
                _FakeSupabaseClient([], [], {audio_key: uploads[audio_key], ts_key: uploads[ts_key]}),
                episode_input=ep_solo_kiko,
                work_dir=out_dir,
                subprocess_runner=_fake_audio_ffprobe_runner(duration=ts_doc["durationSec"]),
            )
            prep_ooc = prepare_render_workspace(
                episode_input=ep_solo_kiko,
                hydrated_artifacts=hydrated_ooc,
                work_dir=out_dir,
                assets_dir=REAL_ASSETS_DIR,
            )
            v_ooc = _run_video_hybrid25d_verifier(
                prep_ooc.render_props_path,
                [{"label": "pak_out_of_cast", "sec": round(pak_start + 0.15, 4)}],
            )["results"][0]
            self.assertEqual(v_ooc["activeSpeaker"], "none")
            self.assertEqual(v_ooc["visemes"], {"kiko": "REST", "pak_kumis": "REST", "bara": "REST"})

            # Case 2: All-scenes empty cast (visibleActors: [] on EVERY scene -> 0 visible actors, no Kiko fallback)
            empty_dir = tmp_path / "ekko_empty_cast"
            empty_dir.mkdir(parents=True, exist_ok=True)
            ep_empty = validate_episode_render_input(
                episode_id=EPISODE_ID,
                channel_id=CHANNEL_ID,
                channel_slug="distriklol",
                episode_number=9101,
                status="rendering",
                audio_url=f"storage://{DEFAULT_STORAGE_BUCKET}/{audio_key}",
                storyboard_json=_build_distriklol_storyboard([]),
                style_type="hybrid_25d",
            )
            hydrated_empty = hydrate_marika_artifacts(
                _FakeSupabaseClient([], [], {audio_key: uploads[audio_key], ts_key: uploads[ts_key]}),
                episode_input=ep_empty,
                work_dir=empty_dir,
                subprocess_runner=_fake_audio_ffprobe_runner(duration=ts_doc["durationSec"]),
            )
            prep_empty = prepare_render_workspace(
                episode_input=ep_empty,
                hydrated_artifacts=hydrated_empty,
                work_dir=empty_dir,
                assets_dir=REAL_ASSETS_DIR,
            )
            v_empty = _run_video_hybrid25d_verifier(
                prep_empty.render_props_path,
                [{"label": "empty_cast", "sec": round(pak_start + 0.15, 4)}],
            )["results"][0]
            self.assertEqual(v_empty["visibleActors"], {"kiko": False, "pak_kumis": False, "bara": False})
            self.assertEqual(v_empty["activeSpeaker"], "none")

            # Case 3: Unverified speaker in RenderProps -> REST in Video adapter
            unver_props = json.loads(prep_ooc.render_props_path.read_text(encoding="utf-8"))
            unver_props["timeline"][0]["visibleActors"] = ["kiko", "pak_kumis", "bara"]
            for seg in unver_props["speakerTimeline"]:
                seg["verified"] = False
            unver_path = tmp_path / "unverified_props.json"
            unver_path.write_text(json.dumps(unver_props), encoding="utf-8")
            v_unver = _run_video_hybrid25d_verifier(
                unver_path,
                [{"label": "unverified", "sec": round(pak_start + 0.15, 4)}],
            )["results"][0]
            self.assertEqual(v_unver["activeSpeaker"], "none")
            self.assertEqual(v_unver["visemes"], {"kiko": "REST", "pak_kumis": "REST", "bara": "REST"})

            # Case 4: Legacy Distriklol (no dialogue_turns_json -> no speakerSegments -> no speakerTimeline -> REST)
            leg_sb = FakeMarikaSupabase(
                channel_slug="distriklol",
                selected_script=E2E_DISTRIKLOL_SCRIPT,
            )
            leg_sb.episode_row["dialogue_turns_json"] = None
            leg_m_dir = tmp_path / "leg_m_work"
            leg_m_dir.mkdir(parents=True, exist_ok=True)
            create_marika_audio_handler(
                leg_sb,
                cfg,
                subprocess_runner=_make_fake_ffmpeg_runner(),
                provider_registry=registry,
                speaker_aware_synthesis_enabled=True,
            )(_make_job_ctx(leg_m_dir, "distriklol"))
            leg_uploads = {k: c for k, c, _ in leg_sb.storage_uploads}
            leg_ts = json.loads(leg_uploads[ts_key].decode("utf-8"))
            self.assertNotIn("speakerSegments", leg_ts)

            leg_e_dir = tmp_path / "leg_e_work"
            leg_e_dir.mkdir(parents=True, exist_ok=True)
            ep_leg = validate_episode_render_input(
                episode_id=EPISODE_ID,
                channel_id=CHANNEL_ID,
                channel_slug="distriklol",
                episode_number=9102,
                status="rendering",
                audio_url=f"storage://{DEFAULT_STORAGE_BUCKET}/{audio_key}",
                storyboard_json=_build_distriklol_storyboard(["kiko", "pak_kumis", "bara"]),
                style_type="hybrid_25d",
            )
            hyd_leg = hydrate_marika_artifacts(
                _FakeSupabaseClient([], [], {audio_key: leg_uploads[audio_key], ts_key: leg_uploads[ts_key]}),
                episode_input=ep_leg,
                work_dir=leg_e_dir,
                subprocess_runner=_fake_audio_ffprobe_runner(duration=leg_ts["durationSec"]),
            )
            prep_leg = prepare_render_workspace(
                episode_input=ep_leg,
                hydrated_artifacts=hyd_leg,
                work_dir=leg_e_dir,
                assets_dir=REAL_ASSETS_DIR,
            )
            leg_props = json.loads(prep_leg.render_props_path.read_text(encoding="utf-8"))
            self.assertNotIn("speakerTimeline", leg_props)
            v_leg = _run_video_hybrid25d_verifier(
                prep_leg.render_props_path,
                [{"label": "legacy_word", "sec": 0.15}],
            )["results"][0]
            self.assertEqual(v_leg["activeSpeaker"], "none")
            self.assertEqual(v_leg["visemes"], {"kiko": "REST", "pak_kumis": "REST", "bara": "REST"})

    def test_03_negative_invalid_timestamps_lunavault_isolation_and_duration_overrun(self) -> None:
        # 1. LunaVault Tifa -> Marika -> Ekko stays strictly isolated (zero speakerSegments / speakerTimeline)
        luna_script = (
            "Di ruang arsip gelap tahun 1974, ditemukan pita rekaman radio yang tidak pernah disiarkan ke publik. "
            "Catatan koordinat pemancar di tengah hutan itu menghilang dari peta resmi dua minggu kemudian. "
            "Hingga hari ini tidak satu pun saksi berani membuka identitas pengirim sinyal misterius tersebut."
        )
        tifa_luna = _run_web_tifa_domain_payload(
            channel_slug="lunavault",
            candidate_output={
                "hooks": VALID_TIFA_HOOKS,
                "selectedHookLabel": "A",
                "hookScore": 88,
                "hypeScore": 85,
                "estimatedDurationSec": 52,
                "fullScript": luna_script,
            },
        )
        self.assertTrue(tifa_luna["ok"])
        self.assertNotIn("dialogue_turns_json", tifa_luna["domainPayload"])

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            luna_audio_key = f"lunavault/{EPISODE_ID}/audio/final_audio.mp3"
            luna_ts_key = f"lunavault/{EPISODE_ID}/audio/timestamps.json"

            luna_sb = FakeMarikaSupabase(
                channel_slug="lunavault",
                selected_script=tifa_luna["domainPayload"]["selected_script"],
            )
            tts_adapter = _DeterministicGapTtsAdapter(tone_ms=1000)
            registry = TtsProviderRegistry(
                adapters={EDGE_TTS_PROVIDER_NAME: tts_adapter},
                channel_providers={"lunavault": EDGE_TTS_PROVIDER_NAME},
                default_provider=EDGE_TTS_PROVIDER_NAME,
            )
            cfg = WorkerConfig(
                supabase_url="https://example.supabase.co",
                supabase_secret_key="sb_secret_dummy_test_key_123456",
                worker_id="worker-e2e-luna",
                poll_interval_sec=0.05,
                heartbeat_interval_sec=0.05,
                temp_root=tmp_path / "l_tmp",
            )
            lm_dir = tmp_path / "lm_work"
            lm_dir.mkdir(parents=True, exist_ok=True)
            create_marika_audio_handler(
                luna_sb,
                cfg,
                subprocess_runner=_make_fake_ffmpeg_runner(),
                provider_registry=registry,
                speaker_aware_synthesis_enabled=True,
            )(_make_job_ctx(lm_dir, "lunavault"))

            l_uploads = {k: c for k, c, _ in luna_sb.storage_uploads}
            l_ts = json.loads(l_uploads[luna_ts_key].decode("utf-8"))
            self.assertNotIn("speakerSegments", l_ts)

            # Non-null speakerSegments on LunaVault MUST fail-closed with PermanentJobError
            with self.assertRaises(PermanentJobError):
                validate_timestamps_document(
                    {
                        **l_ts,
                        "speakerSegments": [
                            {"speaker": "kiko", "startSec": 0.0, "endSec": 0.5, "verified": True}
                        ],
                    },
                    expected_episode_id=EPISODE_ID,
                    expected_channel_slug="lunavault",
                )

            # 2. Invalid timestamps (narrator in speakerSegments) -> PermanentJobError
            bad_distrik_ts = {
                **l_ts,
                "channelSlug": "distriklol",
                "speakerSegments": [
                    {"speaker": "narrator", "startSec": 0.0, "endSec": 0.5, "verified": True}
                ],
            }
            with self.assertRaises(PermanentJobError):
                validate_timestamps_document(
                    bad_distrik_ts,
                    expected_episode_id=EPISODE_ID,
                    expected_channel_slug="distriklol",
                )

            # 3. Audio duration overrun -> PermanentJobError before render_props.json is written
            overrun_dir = tmp_path / "ekko_overrun"
            overrun_dir.mkdir(parents=True, exist_ok=True)
            d_audio_key = f"distriklol/{EPISODE_ID}/audio/final_audio.mp3"
            d_ts_key = f"distriklol/{EPISODE_ID}/audio/timestamps.json"
            overrun_ts = {
                **l_ts,
                "channelSlug": "distriklol",
                "durationSec": 5.0,
                "voiceoverDurationSec": 5.0,
                "speakerSegments": [
                    {"speaker": "kiko", "startSec": 0.5, "endSec": 4.8, "verified": True}
                ],
            }
            ep_overrun = validate_episode_render_input(
                episode_id=EPISODE_ID,
                channel_id=CHANNEL_ID,
                channel_slug="distriklol",
                episode_number=9103,
                status="rendering",
                audio_url=f"storage://{DEFAULT_STORAGE_BUCKET}/{d_audio_key}",
                storyboard_json=_build_distriklol_storyboard(["kiko"]),
                style_type="hybrid_25d",
            )
            hyd_overrun = hydrate_marika_artifacts(
                _FakeSupabaseClient(
                    [],
                    [],
                    {
                        d_audio_key: l_uploads[luna_audio_key],
                        d_ts_key: json.dumps(overrun_ts).encode("utf-8"),
                    },
                ),
                episode_input=ep_overrun,
                work_dir=overrun_dir,
                subprocess_runner=_fake_audio_ffprobe_runner(duration=3.2),
            )
            with self.assertRaises(PermanentJobError):
                prepare_render_workspace(
                    episode_input=ep_overrun,
                    hydrated_artifacts=hyd_overrun,
                    work_dir=overrun_dir,
                    assets_dir=REAL_ASSETS_DIR,
                )
            self.assertFalse((overrun_dir / "render_props.json").exists())


if __name__ == "__main__":
    unittest.main()
