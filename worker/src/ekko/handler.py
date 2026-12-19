"""Ekko production `render` job handler integrating Remotion, Three.js, FFprobe, and private Storage.

Execution flow (all inside isolated `ctx.work_dir` managed by `job_temp_dir`):
1. Validate job payload & active lease.
2. Fetch and validate `EpisodeRenderInput` (`schemaVersion: 1`) & resolve composition ID:
   - `distriklol` -> `Distriklol`
   - `lunavault` -> `LunaVaultComposition`
3. Hydrate Marika artifacts (`final_audio.mp3` + `timestamps.json`) from private Storage.
4. Prepare isolated render workspace (`prepare_render_workspace`: timeline normalization,
   selective asset staging into `<work_dir>/assets/`, `render_props.json`).
5. Execute Remotion CLI (`render_remotion_video`, `shell=False`, lease-aware timeout < job timeout).
6. Enforce strict production FFprobe validation (`h264`, `yuv420p`, `bt709`, `1080x1920`,
   `30 FPS`, `aac`, A/V duration sync <= 0.5s, size <= 100 MB).
7. Upload validated MP4 to private Storage canonical key:
   `{channel_slug}/{episode_id}/video/final_video.mp4` (`upsert=true`, never public URL).
8. Return structured render result (`videoUrl`, `compositionId`, `videoMetadata`, ...) so
   `WorkerPoller` finalizes atomically via Migration 005 `worker_complete_render_job`.

Security & reliability:
- Never calls `worker_complete_job` or mutates `episodes` directly.
- Never auto-deletes Storage objects on failure (safe against lease-loss races).
- Never exposes service-role keys or secrets to logs.
"""

from __future__ import annotations

import subprocess
import time
from typing import Any

from worker.src.config import WorkerConfig
from worker.src.dispatcher import JobExecutionContext, JobHandler
from worker.src.ekko.asset_resolver import AssetResolver
from worker.src.ekko.contracts import (
    DISTRIKLOL_HYBRID25D_COMPOSITION_ID,
    resolve_composition_id_for_channel,
    validate_pinned_composition_for_channel,
)
from worker.src.ekko.remotion_runner import (
    PopenFactory,
    ProcessTreeKiller,
    _default_terminate_process_tree,
    render_remotion_video,
)
from worker.src.ekko.render_prep import prepare_render_workspace
from worker.src.ekko.storage_repo import (
    fetch_episode_render_input,
    hydrate_marika_artifacts,
    upload_private_video_file,
)
from worker.src.ekko.video_probe import (
    SubprocessRunner,
    validate_production_video_metadata,
)
from worker.src.errors import (
    JobTimeoutError,
    LeaseLostError,
    PermanentJobError,
    RetryableJobError,
)
from worker.src.temp_storage import build_media_storage_key, safe_resolve_child_path

_FORBIDDEN_PAYLOAD_KEYS = frozenset(
    {"command", "cmd", "args", "shell", "filePath", "path", "outputPath"}
)


def _assert_lease_active(ctx: JobExecutionContext, stage: str) -> None:
    if ctx.lease_lost_event.is_set():
        raise LeaseLostError(f"Lease lost during Ekko render pipeline ({stage}).")


def _assert_not_cancelled(ctx: JobExecutionContext, stage: str) -> None:
    if ctx.cancel_event.is_set():
        raise JobTimeoutError(
            f"Job timeout cancellation triggered during Ekko render pipeline ({stage})."
        )


def _assert_not_shutting_down(ctx: JobExecutionContext, stage: str) -> None:
    if ctx.shutdown_event.is_set():
        raise RetryableJobError(
            f"Worker shutdown requested during Ekko render pipeline ({stage})."
        )


def _validate_render_job_payload(payload_json: Any) -> None:
    if not isinstance(payload_json, dict):
        raise PermanentJobError("Invalid render job payload: expected JSON object.")
    for forbidden in _FORBIDDEN_PAYLOAD_KEYS:
        if forbidden in payload_json:
            raise PermanentJobError(
                f"Forbidden shell/path key '{forbidden}' in render job payload."
            )


def _compute_effective_render_timeout(config: WorkerConfig) -> float:
    """Guarantees Remotion subprocess timeout is strictly shorter than poller job_timeout_sec."""
    job_timeout = float(config.job_timeout_sec)
    render_timeout = float(config.render_timeout_sec)
    if job_timeout > 30.0:
        max_safe = job_timeout - 30.0
    else:
        max_safe = max(1.0, job_timeout * 0.85)
    return max(1.0, min(render_timeout, max_safe))


def create_ekko_render_handler(
    supabase: Any,
    config: WorkerConfig,
    *,
    popen_factory: PopenFactory = subprocess.Popen,
    tree_killer: ProcessTreeKiller = _default_terminate_process_tree,
    subprocess_runner: SubprocessRunner = subprocess.run,
    asset_resolver: AssetResolver | None = None,
) -> JobHandler:
    """Builds the production `render` job handler for Ekko Video Production Engine."""

    def handle_render_job(ctx: JobExecutionContext) -> dict[str, Any]:
        job_started_at = time.monotonic()
        stage_timings: dict[str, float] = {}

        def _fmt_stage(name: str) -> str:
            val = stage_timings.get(name)
            return f"{val:.3f}s" if val is not None else "n/a"

        try:
            _assert_lease_active(ctx, "start")
            _assert_not_cancelled(ctx, "start")
            _assert_not_shutting_down(ctx, "start")
            _validate_render_job_payload(ctx.job.payload_json)
            if ctx.job.composition_id is None:
                raise PermanentJobError(
                    "MISSING_DURABLE_COMPOSITION_PIN: Render job missing durably pinned composition_id from claim RPC."
                )

            # 1. Load & validate EpisodeRenderInput + channel-to-composition mapping
            ctx.log("Loading episode render input and channel composition profile...")
            ep_input = fetch_episode_render_input(
                supabase,
                ctx.job.episode_id,
                storage_bucket=config.storage_bucket,
            )

            job_channel = (ctx.job.channel_slug or "").strip().lower()
            if job_channel and job_channel != ep_input.channel_slug:
                raise PermanentJobError(
                    f"Job channel_slug '{job_channel}' does not match episode channel '{ep_input.channel_slug}'."
                )

            # Enforce durably pinned composition identity (fail-closed; no in-memory fallback).
            composition_id = validate_pinned_composition_for_channel(
                ep_input.channel_slug,
                ctx.job.composition_id,
            )
            config_hybrid25d_enabled = bool(config.distriklol_hybrid25d_enabled)
            pinned_speaker_aware_enabled = bool(
                config.speaker_aware_synthesis_enabled
            )
            config_would_select = resolve_composition_id_for_channel(
                ep_input.channel_slug,
                distriklol_hybrid25d_enabled=config_hybrid25d_enabled,
            )
            composition_source = "job_durable_pin"
            pinned_override_active = composition_id != config_would_select

            effective_hybrid25d_enabled = (
                composition_id == DISTRIKLOL_HYBRID25D_COMPOSITION_ID
            )
            ctx.log(
                "Ekko render routing pinned: "
                f"episode_id={ep_input.episode_id}, "
                f"channel_slug={ep_input.channel_slug}, "
                f"composition_id={composition_id}, "
                f"composition_source={composition_source}, "
                f"pinned_override_active={str(pinned_override_active).lower()}, "
                f"worker_config_composition={config_would_select}, "
                f"hybrid25d_enabled={str(effective_hybrid25d_enabled).lower()}, "
                f"speaker_aware_synthesis_enabled={str(pinned_speaker_aware_enabled).lower()}"
            )

            # 2. Hydrate Marika artifacts (`final_audio.mp3` + `timestamps.json`)
            _assert_lease_active(ctx, "before_hydrate")
            _assert_not_cancelled(ctx, "before_hydrate")
            _assert_not_shutting_down(ctx, "before_hydrate")
            ctx.log("Hydrating Marika audio and word timestamps from private Storage...")
            hydrate_started_at = time.monotonic()
            try:
                hydrated = hydrate_marika_artifacts(
                    supabase,
                    episode_input=ep_input,
                    work_dir=ctx.work_dir,
                    storage_bucket=config.storage_bucket,
                    ffprobe_bin=config.ffprobe_bin,
                    subprocess_runner=subprocess_runner,
                )
            finally:
                stage_timings["hydrate"] = round(time.monotonic() - hydrate_started_at, 3)

            # 3. Prepare isolated render workspace (timeline normalization + selective staging + render_props.json)
            _assert_lease_active(ctx, "before_prepare")
            _assert_not_cancelled(ctx, "before_prepare")
            _assert_not_shutting_down(ctx, "before_prepare")
            ctx.log(
                f"Preparing isolated render workspace for {composition_id} "
                f"(audio={hydrated.audio_metadata.duration_sec}s)..."
            )
            prep_started_at = time.monotonic()
            try:
                prepared = prepare_render_workspace(
                    episode_input=ep_input,
                    hydrated_artifacts=hydrated,
                    work_dir=ctx.work_dir,
                    assets_dir=None if asset_resolver is not None else config.assets_dir,
                    asset_resolver=asset_resolver,
                )
            finally:
                stage_timings["prepare_workspace"] = round(
                    time.monotonic() - prep_started_at, 3
                )

            # 4. Execute Remotion CLI render with lease-aware timeout (< poller job_timeout_sec)
            _assert_lease_active(ctx, "before_render")
            _assert_not_cancelled(ctx, "before_render")
            _assert_not_shutting_down(ctx, "before_render")
            output_video_path = safe_resolve_child_path(ctx.work_dir, "final_video.mp4")
            effective_timeout = _compute_effective_render_timeout(config)
            ctx.log(
                f"Rendering {composition_id} via Remotion "
                f"(concurrency={config.render_concurrency}, timeout={effective_timeout:.1f}s)..."
            )
            render_started_at = time.monotonic()
            try:
                render_res = render_remotion_video(
                    video_dir=config.video_dir,
                    work_dir=ctx.work_dir,
                    render_props_path=prepared.render_props_path,
                    output_video_path=output_video_path,
                    composition_id=composition_id,
                    node_bin=config.node_bin,
                    concurrency=config.render_concurrency,
                    timeout_sec=effective_timeout,
                    lease_lost_event=ctx.lease_lost_event,
                    shutdown_event=ctx.shutdown_event,
                    cancel_event=ctx.cancel_event,
                    validate_with_ffprobe=True,
                    ffprobe_bin=config.ffprobe_bin,
                    strict_resolution=True,
                    require_audio=True,
                    popen_factory=popen_factory,
                    tree_killer=tree_killer,
                    ffprobe_runner=subprocess_runner,
                )
            except Exception:
                stage_timings["remotion"] = round(time.monotonic() - render_started_at, 3)
                raise
            stage_timings["remotion"] = round(float(render_res.elapsed_sec), 3)

            # 5. Strict production FFprobe QA validation
            _assert_lease_active(ctx, "after_render")
            _assert_not_cancelled(ctx, "after_render")
            qa_started_at = time.monotonic()
            try:
                if render_res.video_metadata is None:
                    raise PermanentJobError(
                        "Remotion render completed without FFprobe video metadata."
                    )
                validate_production_video_metadata(
                    render_res.video_metadata,
                    expected_audio_duration_sec=hydrated.audio_metadata.duration_sec,
                )
            finally:
                qa_elapsed = time.monotonic() - qa_started_at
                probe_base = (
                    float(render_res.probe_elapsed_sec)
                    if render_res.probe_elapsed_sec is not None
                    else 0.0
                )
                stage_timings["probe"] = round(probe_base + qa_elapsed, 3)
            ctx.log(
                f"FFprobe strict QA passed ({render_res.video_metadata.width}x{render_res.video_metadata.height}, "
                f"{render_res.video_metadata.duration_sec}s, {render_res.size_bytes} bytes)."
            )

            # 6. Upload validated MP4 to canonical private Storage key (never public URL)
            _assert_lease_active(ctx, "before_upload")
            _assert_not_cancelled(ctx, "before_upload")
            _assert_not_shutting_down(ctx, "before_upload")
            video_key = build_media_storage_key(
                ep_input.channel_slug,
                ep_input.episode_id,
                "final_video",
            )
            ctx.log("Uploading rendered MP4 to private Storage...")
            upload_started_at = time.monotonic()
            try:
                video_uri = upload_private_video_file(
                    supabase,
                    bucket=config.storage_bucket,
                    storage_key=video_key,
                    local_path=render_res.output_path,
                    content_type="video/mp4",
                )
            finally:
                stage_timings["upload"] = round(time.monotonic() - upload_started_at, 3)

            # 7. Final lease check before handing off to WorkerPoller for Migration 005 atomic finalization
            _assert_lease_active(ctx, "before_finalize")
            ctx.log(f"MP4 uploaded cleanly ({render_res.elapsed_sec}s); ready for atomic finalization.")

            return {
                "videoUrl": video_uri,
                "compositionId": composition_id,
                "compositionSource": composition_source,
                "hybrid25dEnabled": effective_hybrid25d_enabled,
                "channelSlug": ep_input.channel_slug,
                "episodeId": ep_input.episode_id,
                "elapsedSec": render_res.elapsed_sec,
                "sizeBytes": render_res.size_bytes,
                "stagedAssetCount": len(prepared.staged_assets.staged_files),
                "videoMetadata": render_res.video_metadata.to_dict(),
            }
        finally:
            stage_timings["total"] = round(time.monotonic() - job_started_at, 3)
            ctx.log(
                "Ekko stage timings: "
                f"hydrate={_fmt_stage('hydrate')}, "
                f"prepare_workspace={_fmt_stage('prepare_workspace')}, "
                f"remotion={_fmt_stage('remotion')}, "
                f"probe={_fmt_stage('probe')}, "
                f"upload={_fmt_stage('upload')}, "
                f"total={_fmt_stage('total')}"
            )

    return handle_render_job
