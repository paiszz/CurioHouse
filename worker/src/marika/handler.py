"""Marika `audio` job handler integrating Edge-TTS, FFmpeg/FFprobe, and private Storage."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any

from worker.src.config import WorkerConfig
from worker.src.dispatcher import JobExecutionContext, JobHandler
from worker.src.errors import LeaseLostError, PermanentJobError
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
from worker.src.marika.tts import CommunicateFactory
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
) -> JobHandler:
    """Builds the production `audio` job handler for Marika Audio Engine."""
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

        # 2. Sintesis TTS melalui adapter terstandarisasi (produksi tetap Edge-TTS)
        _assert_lease_active(ctx)
        ctx.log(
            f"Synthesizing {adapter.name} voiceover ({voice_identity.voice_id}, "
            f"rate={voice_identity.rate}, pitch={voice_identity.pitch})..."
        )
        tts_res = adapter.synthesize(
            TtsSynthesisRequest(
                script_text=ep_input.selected_script,
                output_path=voiceover_path,
                voice_identity=voice_identity,
                timeout_sec=min(120.0, config.job_timeout_sec * 0.5),
            )
        )

        # 3. Validate raw voiceover with FFprobe & verify timestamps against actual audio duration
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

        # 4. Optional SFX resolution + FFmpeg normalization / mixing
        sfx_path = _resolve_optional_sfx_path(
            ctx.job.payload_json,
            config.sfx_assets_dir,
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

        # 4. Validate final mixed MP3 with FFprobe
        _assert_lease_active(ctx)
        final_meta = probe_audio(
            final_audio_path,
            ffprobe_bin=config.ffprobe_bin,
            runner=subprocess_runner,
        )

        # 5. Write structured word-level timestamps JSON
        timestamps_doc = {
            "version": 1,
            "episodeId": ep_input.episode_id,
            "channelSlug": ep_input.channel_slug,
            "voiceId": tts_res.voice_id,
            "durationSec": final_meta.duration_sec,
            "voiceoverDurationSec": vo_meta.duration_sec,
            "wordCount": len(tts_res.timestamps),
            "words": [wt.to_dict() for wt in tts_res.timestamps],
        }
        timestamps_path.write_text(
            json.dumps(timestamps_doc, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

        # 6. Upload all 3 artifacts to private bucket `curiohouse-media`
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
            "voiceId": tts_res.voice_id,
            "providerName": tts_res.provider_name,
            "voiceProfile": voice_identity.to_dict(),
            "durationSec": final_meta.duration_sec,
            "voiceoverDurationSec": vo_meta.duration_sec,
            "wordCount": len(tts_res.timestamps),
            "hasSfx": sfx_path is not None,
            "audioMetadata": final_meta.to_dict(),
        }

    return handle_audio_job
