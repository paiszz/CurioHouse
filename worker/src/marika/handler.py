"""Marika `audio` job handler integrating Edge-TTS, FFmpeg/FFprobe, and private Storage."""

from __future__ import annotations

import json
import subprocess
import time
from pathlib import Path
from typing import Any, Callable

from worker.src.config import WorkerConfig
from worker.src.dispatcher import JobExecutionContext, JobHandler
from worker.src.errors import LeaseLostError, PermanentJobError
from worker.src.marika.audio_assembly import (
    AudioAssembler,
    AudioValidator,
    SegmentSynthesisOrchestrator,
    TimestampReconstructor,
)
from worker.src.marika.ffmpeg_audio import (
    SubprocessRunner,
    probe_audio,
    process_and_mix_audio,
)
from worker.src.marika.providers import (
    EDGE_TTS_PROVIDER_NAME,
    EdgeTtsAdapter,
    TtsProviderRegistry,
    TtsSynthesisRequest,
    validate_synthesis_result,
)
from worker.src.marika.storage_repo import (
    fetch_episode_audio_input,
    update_episode_audio_url,
    upload_private_media_file,
)
from worker.src.marika.tts import CommunicateFactory, preprocess_script_for_tts
from worker.src.marika.voice_direction import (
    build_speaker_directed_plan,
    build_voice_direction_plan,
)
from worker.src.marika.voice_profiles import (
    CHANNEL_DEFAULT_PROVIDERS,
    resolve_provider_voice_identity,
)
from worker.src.temp_storage import build_media_storage_key, safe_resolve_child_path


def _assert_lease_active(ctx: JobExecutionContext) -> None:
    if ctx.lease_lost_event.is_set():
        raise LeaseLostError("Lease lost during Marika audio pipeline.")


def _resolve_optional_sfx_path(
    payload_json: dict[str, Any],
    sfx_assets_dir: Path | None,
) -> Path | None:
    """Safely resolves an optional SFX asset inside `sfx_assets_dir` (blocks path traversal)."""
    raw_sfx = payload_json.get("sfxAsset")
    if not raw_sfx or sfx_assets_dir is None:
        return None
    if not isinstance(raw_sfx, str) or not raw_sfx.strip():
        raise PermanentJobError("Invalid sfxAsset name in job payload.")
    try:
        candidate = safe_resolve_child_path(sfx_assets_dir, raw_sfx.strip())
    except ValueError as exc:
        raise PermanentJobError("SFX asset path traversal blocked.") from exc
    if not candidate.exists() or not candidate.is_file():
        return None
    return candidate


def create_marika_audio_handler(
    supabase: Any,
    config: WorkerConfig,
    *,
    communicate_factory: CommunicateFactory | None = None,
    subprocess_runner: SubprocessRunner = subprocess.run,
    provider_registry: TtsProviderRegistry | None = None,
    voice_direction_enabled: bool | None = None,
    speaker_aware_synthesis_enabled: bool | None = None,
    retry_sleep_fn: Callable[[float], None] = time.sleep,
) -> JobHandler:
    """Builds the production `audio` job handler for Marika Audio Engine.

    Feature flags (both default `False` via `WorkerConfig`):
    - `voice_direction_enabled`: jalur multi-segment Voice Direction (Step 2B+2C).
    - `speaker_aware_synthesis_enabled`: jalur multi-turn speaker-aware khusus Distriklol
      dengan `dialogue_turns_json` tervalidasi (Increment 3.6M-C3B).
    """
    use_voice_direction = (
        bool(voice_direction_enabled)
        if voice_direction_enabled is not None
        else bool(config.voice_direction_enabled)
    )
    use_speaker_aware = (
        bool(speaker_aware_synthesis_enabled)
        if speaker_aware_synthesis_enabled is not None
        else bool(config.speaker_aware_synthesis_enabled)
    )
    registry = provider_registry or TtsProviderRegistry(
        adapters={
            EDGE_TTS_PROVIDER_NAME: EdgeTtsAdapter(
                communicate_factory=communicate_factory
            )
        },
        channel_providers=CHANNEL_DEFAULT_PROVIDERS,
        default_provider=EDGE_TTS_PROVIDER_NAME,
    )

    def handle_audio_job(ctx: JobExecutionContext) -> dict[str, Any]:
        _assert_lease_active(ctx)
        ctx.log("Loading episode script and channel voice DNA...")
        ep_input = fetch_episode_audio_input(supabase, ctx.job.episode_id)

        voiceover_path = safe_resolve_child_path(ctx.work_dir, "voiceover.mp3")
        final_audio_path = safe_resolve_child_path(ctx.work_dir, "final_audio.mp3")
        timestamps_path = safe_resolve_child_path(ctx.work_dir, "timestamps.json")

        # 1. Pilih adapter TTS & identitas suara tervalidasi per channel (kebal payload client)
        adapter = registry.resolve_adapter_for_channel(ep_input.channel_slug)
        voice_identity = adapter.validate_config(
            resolve_provider_voice_identity(
                ep_input.channel_slug,
                provider_name=adapter.name,
                legacy_db_voice_id=ep_input.voice_id,
                strict_channel=True,
            )
        )

        # 2. Optional SFX resolution (dipakai oleh kedua jalur sebelum upload)
        sfx_path = _resolve_optional_sfx_path(
            ctx.job.payload_json,
            config.sfx_assets_dir,
        )

        extra_result_fields: dict[str, Any] = {}
        tts_script = preprocess_script_for_tts(ep_input.selected_script)

        run_speaker_aware = (
            use_speaker_aware
            and ep_input.channel_slug == "distriklol"
            and ep_input.dialogue_turns is not None
            and len(ep_input.dialogue_turns) > 0
        )

        if run_speaker_aware or use_voice_direction:
            # --- JALUR MULTI-SEGMENT (Speaker-Aware C3B atau Voice Direction Step 2B+2C) ---
            _assert_lease_active(ctx)
            if run_speaker_aware:
                assert ep_input.dialogue_turns is not None
                ctx.log(
                    f"Planning speaker-aware segments for {ep_input.channel_slug} "
                    f"({len(ep_input.dialogue_turns)} turns) via {adapter.name} ({voice_identity.voice_id})..."
                )
                directed_segments = build_speaker_directed_plan(
                    dialogue_turns=ep_input.dialogue_turns,
                    channel_slug=ep_input.channel_slug,
                    base_identity=voice_identity,
                    capabilities=adapter.capabilities,
                )
            else:
                ctx.log(
                    f"Planning Voice Direction segments for {ep_input.channel_slug} "
                    f"via {adapter.name} ({voice_identity.voice_id})..."
                )
                directed_segments = build_voice_direction_plan(
                    script_text=tts_script,
                    channel_slug=ep_input.channel_slug,
                    base_identity=voice_identity,
                    capabilities=adapter.capabilities,
                )
            ctx.log(
                f"Synthesizing {len(directed_segments)} directed segments sequentially..."
            )
            orchestrator = SegmentSynthesisOrchestrator(
                registry=registry,
                sleep_fn=retry_sleep_fn,
            )
            synthesized = orchestrator.synthesize_segments(
                directed_segments,
                work_dir=ctx.work_dir,
                total_timeout_sec=min(180.0, config.job_timeout_sec * 0.5),
                check_lease=lambda: _assert_lease_active(ctx),
                cancel_event=ctx.cancel_event,
                log=ctx.log,
            )

            _assert_lease_active(ctx)
            ctx.log("Assembling segments via PCM WAV intermediate and normalizing...")
            assembler = AudioAssembler(
                ffmpeg_bin=config.ffmpeg_bin,
                ffprobe_bin=config.ffprobe_bin,
                runner=subprocess_runner,
            )
            assembled = assembler.assemble(
                synthesized,
                work_dir=ctx.work_dir,
                voiceover_path=voiceover_path,
                final_audio_path=final_audio_path,
                sfx_path=sfx_path,
                require_word_timestamps=adapter.capabilities.supports_word_timestamps,
                timeout_sec=min(180.0, config.job_timeout_sec * 0.5),
                check_lease=lambda: _assert_lease_active(ctx),
                cancel_event=ctx.cancel_event,
            )

            reconstructor = TimestampReconstructor()
            reconstructed = reconstructor.reconstruct(
                assembled.segment_timings,
                sample_rate=assembled.sample_rate,
                supports_word_timestamps=adapter.capabilities.supports_word_timestamps,
                max_audio_duration_sec=assembled.final_meta.duration_sec,
            )

            vo_meta = assembled.voiceover_meta
            final_meta = assembled.final_meta
            resolved_voice_id = voice_identity.voice_id
            resolved_provider_name = adapter.name
            final_words = reconstructed.words

            timestamps_doc: dict[str, Any] = {
                "version": 1,
                "episodeId": ep_input.episode_id,
                "channelSlug": ep_input.channel_slug,
                "voiceId": resolved_voice_id,
                "durationSec": final_meta.duration_sec,
                "voiceoverDurationSec": vo_meta.duration_sec,
                "wordCount": len(final_words),
                "words": [wt.to_dict() for wt in final_words],
            }
            if run_speaker_aware and len(reconstructed.speaker_segments) > 0:
                timestamps_doc["speakerSegments"] = [
                    seg.to_dict() for seg in reconstructed.speaker_segments
                ]

            # Gate validasi lokal pra-upload (fail-closed untuk Ekko v1; 0 upload bila gagal)
            AudioValidator().validate(
                assembled=assembled,
                timestamps_doc=timestamps_doc,
                require_word_timestamps=True,
            )
            extra_result_fields = {
                "voiceDirectionEnabled": use_voice_direction,
                "speakerAwareSynthesisEnabled": run_speaker_aware,
                "segmentCount": len(directed_segments),
                "assembledWavDurationSec": assembled.assembled_wav_duration_sec,
            }
            if run_speaker_aware:
                extra_result_fields["speakerSegmentCount"] = len(
                    reconstructed.speaker_segments
                )
        else:
            # --- JALUR PRODUKSI LAMA (Single-Shot Step 2A, DEFAULT) ---
            _assert_lease_active(ctx)
            ctx.log(
                f"Synthesizing {adapter.name} voiceover ({voice_identity.voice_id}, "
                f"rate={voice_identity.rate}, pitch={voice_identity.pitch})..."
            )
            tts_res = adapter.synthesize(
                TtsSynthesisRequest(
                    script_text=tts_script,
                    output_path=voiceover_path,
                    voice_identity=voice_identity,
                    timeout_sec=min(120.0, config.job_timeout_sec * 0.5),
                )
            )

            # Validate raw voiceover with FFprobe & verify timestamps against actual audio duration
            _assert_lease_active(ctx)
            vo_meta = probe_audio(
                tts_res.audio_path,
                ffprobe_bin=config.ffprobe_bin,
                runner=subprocess_runner,
            )
            validate_synthesis_result(
                tts_res,
                require_word_timestamps=adapter.capabilities.supports_word_timestamps,
                max_audio_duration_sec=vo_meta.duration_sec,
            )
            ctx.log(
                f"Voiceover validated: {vo_meta.duration_sec}s, {len(tts_res.timestamps)} word boundaries."
            )

            _assert_lease_active(ctx)
            ctx.log(
                "Mixing voiceover with SFX via FFmpeg..."
                if sfx_path
                else "Normalizing voiceover via FFmpeg (no SFX)..."
            )
            process_and_mix_audio(
                voiceover_path=voiceover_path,
                output_path=final_audio_path,
                voiceover_duration_sec=vo_meta.duration_sec,
                sfx_path=sfx_path,
                ffmpeg_bin=config.ffmpeg_bin,
                timeout_sec=min(180.0, config.job_timeout_sec * 0.5),
                runner=subprocess_runner,
            )

            _assert_lease_active(ctx)
            final_meta = probe_audio(
                final_audio_path,
                ffprobe_bin=config.ffprobe_bin,
                runner=subprocess_runner,
            )
            resolved_voice_id = tts_res.voice_id
            resolved_provider_name = tts_res.provider_name
            final_words = tts_res.timestamps

            timestamps_doc = {
                "version": 1,
                "episodeId": ep_input.episode_id,
                "channelSlug": ep_input.channel_slug,
                "voiceId": resolved_voice_id,
                "durationSec": final_meta.duration_sec,
                "voiceoverDurationSec": vo_meta.duration_sec,
                "wordCount": len(final_words),
                "words": [wt.to_dict() for wt in final_words],
            }

        # 5. Write structured word-level timestamps JSON (hanya setelah validasi lokal lulus)
        timestamps_path.write_text(
            json.dumps(timestamps_doc, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

        # 6. Upload all 3 artifacts to private bucket `curiohouse-media`.
        #    Catatan risiko artefak parsial (tanpa mengubah storage schema/lifecycle):
        #    Supabase Storage tidak menyediakan multi-object atomic transaction; karena itu
        #    seluruh validasi lokal dijalankan SEBELUM upload pertama, lease diperiksa
        #    sebelum tiap upload, `final_audio.mp3` diunggah terakhir, dan `episodes.audio_url`
        #    hanya diperbarui sesudah ketiga upload sukses. Pada re-run, jika upload #2/#3
        #    gagal di tengah jalan, `voiceover.mp3` bisa sempat tertimpa sementara hingga retry sukses.
        _assert_lease_active(ctx)
        vo_key = build_media_storage_key(
            ep_input.channel_slug, ep_input.episode_id, "voiceover"
        )
        ts_key = build_media_storage_key(
            ep_input.channel_slug, ep_input.episode_id, "timestamps"
        )
        final_key = build_media_storage_key(
            ep_input.channel_slug, ep_input.episode_id, "final_audio"
        )

        ctx.log("Uploading voiceover, timestamps, and final audio to private Storage...")
        voiceover_uri = upload_private_media_file(
            supabase,
            bucket=config.storage_bucket,
            storage_key=vo_key,
            local_path=voiceover_path,
            content_type="audio/mpeg",
        )
        _assert_lease_active(ctx)
        timestamps_uri = upload_private_media_file(
            supabase,
            bucket=config.storage_bucket,
            storage_key=ts_key,
            local_path=timestamps_path,
            content_type="application/json",
        )
        _assert_lease_active(ctx)
        final_audio_uri = upload_private_media_file(
            supabase,
            bucket=config.storage_bucket,
            storage_key=final_key,
            local_path=final_audio_path,
            content_type="audio/mpeg",
        )

        # 7. Update `episodes.audio_url` ONLY after all uploads succeeded & lease is active
        _assert_lease_active(ctx)
        update_episode_audio_url(
            supabase,
            episode_id=ep_input.episode_id,
            audio_uri=final_audio_uri,
        )
        ctx.log(f"Updated episodes.audio_url ({final_meta.duration_sec}s).")

        return {
            "audioUrl": final_audio_uri,
            "voiceoverUrl": voiceover_uri,
            "timestampsUrl": timestamps_uri,
            "voiceId": resolved_voice_id,
            "providerName": resolved_provider_name,
            "voiceProfile": voice_identity.to_dict(),
            "durationSec": final_meta.duration_sec,
            "voiceoverDurationSec": vo_meta.duration_sec,
            "wordCount": len(final_words),
            "hasSfx": sfx_path is not None,
            "audioMetadata": final_meta.to_dict(),
            **extra_result_fields,
        }

    return handle_audio_job
