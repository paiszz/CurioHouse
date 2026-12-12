"""Tests for Milestone 3.5B.3 — `ai_text` Handler & Schema Validation.

100% offline: uses dependency-injected fake `AntigravityCliBridge`. Zero live
CLI invocations, zero AI credits, zero Supabase calls.

Run from repository root:
    worker\\.venv\\Scripts\\python -m unittest worker/tests/test_ai_text_handler_and_schemas.py -v
"""

from __future__ import annotations

import copy
import json
from pathlib import Path
import tempfile
import threading
import unittest
from typing import Any

from worker.src.ai_text.handler import (
    AiTextHandler,
    DEFAULT_MODEL_SENTINEL,
    DEFAULT_PROVIDER_USED,
    parse_ai_text_snapshot,
)
from worker.src.ai_text.schemas import (
    ALLOWED_AI_TEXT_AGENTS,
    get_agent_json_schema,
    sanitize_rohan_camera_plan,
    validate_evelyn_output,
    validate_nolan_output,
    validate_rohan_output,
    validate_tifa_output,
)
from worker.src.antigravity.stream_parser import validate_json_schema_subset
from worker.src.antigravity.types import (
    AntigravityGenerateRequest,
    AntigravityGenerateResult,
    BridgeErrorCode,
)
from worker.src.dispatcher import JobExecutionContext
from worker.src.errors import (
    JobTimeoutError,
    LeaseLostError,
    PermanentJobError,
    ProcessTerminationError,
    RetryableJobError,
    ValidationFailedError,
)
from worker.src.supabase_queue import ClaimedJob


# ---------------------------------------------------------------------------
# Sample valid fixtures matching `web/src/lib/ai/contracts/validators.ts`
# ---------------------------------------------------------------------------


def _sample_nolan(count: int = 3) -> dict[str, Any]:
    return {
        "ideas": [
            {
                "title": f"Ide Konten Segar #{i}",
                "summary": f"Ringkasan ide #{i}",
                "sourceReference": None,
                "relevanceReason": f"Cocok dengan DNA channel #{i}",
                "duplicateCheck": {
                    "normalizedTitle": f"ide konten segar #{i}",
                    "isPotentialDuplicate": False,
                    "matchedExistingTitle": None,
                    "duplicateReason": None,
                    "unknownNestedKey": "strip-me",
                },
                "extraField": "strip-me",
            }
            for i in range(1, count + 1)
        ],
        "extraRoot": True,
    }


def _sample_tifa() -> dict[str, Any]:
    return {
        "hooks": [
            {"label": "C", "text": "Hook C", "score": 71.4, "rationale": "Cukup kuat", "isWinner": False},
            {"label": "A", "text": "Hook A", "score": 92.6, "rationale": "Paling tajam", "isWinner": True, "extra": 1},
            {"label": "B", "text": "Hook B", "score": 80.0, "rationale": "Lumayan", "isWinner": False},
        ],
        "selectedHookLabel": "A",
        "hookScore": 12,  # Must be ignored and recomputed from winner (93)
        "hypeScore": 88.5,
        "estimatedDurationSec": 52.4,
        "fullScript": "Ini adalah naskah lengkap 52 detik untuk Distriklol.",
        "extraRootField": "strip-me",
    }


def _sample_rohan(with_camera_plan: bool = True) -> dict[str, Any]:
    scenes = []
    for i in range(3):
        start = i * 2
        end = start + 2
        scene: dict[str, Any] = {
            "timeRange": f"00:0{start}-00:0{end}",
            "durationSec": 2,
            "location": "Warung Distrik",
            "character": "Kiko",
            "expressionOrPose": "Kaget melotot",
            "camera": "Medium Shot",
            "highlightText": "GAK NYANGKA",
            "extraSceneKey": "strip-me",
        }
        if with_camera_plan:
            scene["cameraPlan"] = {
                "preset": "snap_zoom_in",
                "shotType": "reaction",
                "target": "character_face",
                "easing": "snap_out",
                "movementDurationSec": 1.25,
                "holdRatio": 0.7,
                "characterFraming": "center",
                "transition": "punch_cut",
                "subBeats": [
                    {"atProgress": 0.5, "preset": "reaction_shake", "durationSec": 0.4},
                ],
            }
        scenes.append(scene)
    return {"scenes": scenes, "extraRoot": 123}


def _sample_evelyn() -> dict[str, Any]:
    return {
        "youtubeShorts": {
            "seoTitle": "Kiko Salah Beli Es Teh di Warung!",
            "caption": "Cerita absurd Kiko hari ini.",
            "hashtags": ["shorts", "#komedi"],
            "extraYt": 1,
        },
        "tiktok": {
            "caption": "Kiko bikin ulah lagi.",
            "hashtags": ["#fyp", "lucu"],
        },
        "instagramReels": {
            "caption": "Nonton sampai habis!",
            "hashtags": ["#reels"],
        },
        "facebookReels": {
            "caption": "Kocak banget warung ini.",
            "hashtags": ["#fbreels"],
        },
        "extraRoot": "strip-me",
    }


class _RecordingFakeBridge:
    def __init__(self, result: AntigravityGenerateResult) -> None:
        self.result = result
        self.calls: list[tuple[AntigravityGenerateRequest, Any, Any]] = []

    def generate(
        self,
        request: AntigravityGenerateRequest,
        *,
        shutdown_event: Any = None,
        is_lease_valid: Any = None,
    ) -> AntigravityGenerateResult:
        self.calls.append((request, shutdown_event, is_lease_valid))
        return self.result


def _make_ctx(
    *,
    agent_id: str = "nolan",
    channel_slug: str = "distriklol",
    config_snapshot: Any = None,
    fencing_token: int | None = 5,
    job_type: str = "ai_text",
) -> tuple[JobExecutionContext, list[str]]:
    logs: list[str] = []
    job = ClaimedJob(
        id="11111111-1111-4111-8111-111111111111",
        episode_id="22222222-2222-4222-8222-222222222222",
        channel_slug=channel_slug,
        job_type=job_type,
        payload_json={"agent_id": agent_id},
        status="running",
        locked_by="worker-1",
        locked_at="2026-12-12T00:00:00Z",
        heartbeat_at="2026-12-12T00:00:00Z",
        attempts=1,
        max_attempts=3,
        fencing_token=fencing_token,
        config_snapshot_json=config_snapshot,
        lease_expires_at="2026-12-12T00:01:30Z",
        fallback_count=0,
    )
    ctx = JobExecutionContext(
        job=job,
        work_dir=Path(tempfile.gettempdir()),
        lease_lost_event=threading.Event(),
        shutdown_event=threading.Event(),
        log=logs.append,
        cancel_event=threading.Event(),
    )
    return ctx, logs


# ---------------------------------------------------------------------------
# 1. Schema Validation Tests (Nolan, Tifa, Rohan, Evelyn + Subset Compatibility)
# ---------------------------------------------------------------------------


class TestAiTextSchemas(unittest.TestCase):
    def test_all_agent_json_schemas_are_valid_stream_parser_subsets(self) -> None:
        samples = {
            "nolan": _sample_nolan(3),
            "tifa": _sample_tifa(),
            "rohan": _sample_rohan(True),
            "evelyn": _sample_evelyn(),
        }
        for agent_id in ALLOWED_AI_TEXT_AGENTS:
            with self.subTest(agent_id=agent_id):
                schema = get_agent_json_schema(agent_id)
                validate_json_schema_subset(samples[agent_id], schema)

    # --- Nolan ---

    def test_nolan_valid_3_4_5_ideas_strips_unknown_and_does_not_mutate(self) -> None:
        for count in (3, 4, 5):
            raw = _sample_nolan(count)
            snapshot_before = copy.deepcopy(raw)
            res = validate_nolan_output(raw, has_provided_source=False)
            self.assertEqual(raw, snapshot_before)
            self.assertEqual(len(res["ideas"]), count)
            self.assertNotIn("extraRoot", res)
            self.assertNotIn("extraField", res["ideas"][0])
            self.assertNotIn("unknownNestedKey", res["ideas"][0]["duplicateCheck"])

    def test_nolan_rejects_out_of_range_duplicates_unprovided_source_and_lengths(self) -> None:
        with self.assertRaises(ValidationFailedError):
            validate_nolan_output(_sample_nolan(2))
        with self.assertRaises(ValidationFailedError):
            validate_nolan_output(_sample_nolan(6))

        dup = _sample_nolan(3)
        dup["ideas"][1]["title"] = "  ide   konten segar #1 "
        with self.assertRaises(ValidationFailedError):
            validate_nolan_output(dup)

        src = _sample_nolan(3)
        src["ideas"][0]["sourceReference"] = "https://fabricated.example"
        with self.assertRaises(ValidationFailedError):
            validate_nolan_output(src, has_provided_source=False)

        long_title = _sample_nolan(3)
        long_title["ideas"][0]["title"] = "x" * 201
        with self.assertRaises(ValidationFailedError):
            validate_nolan_output(long_title)

        # Cross-check existingIdeaTitles corrects duplicateCheck
        cross = _sample_nolan(3)
        res = validate_nolan_output(cross, existing_idea_titles=["  IDE KONTEN SEGAR #2 "])
        self.assertTrue(res["ideas"][1]["duplicateCheck"]["isPotentialDuplicate"])
        self.assertEqual(res["ideas"][1]["duplicateCheck"]["matchedExistingTitle"], "IDE KONTEN SEGAR #2")
        self.assertIn("ideas_ledger", res["ideas"][1]["duplicateCheck"]["duplicateReason"])

    # --- Tifa ---

    def test_tifa_valid_orders_abc_computes_hook_score_and_rounds(self) -> None:
        raw = _sample_tifa()
        res = validate_tifa_output(raw)
        self.assertEqual([h["label"] for h in res["hooks"]], ["A", "B", "C"])
        self.assertEqual(res["hooks"][0]["score"], 93)
        self.assertEqual(res["hookScore"], 93)
        self.assertEqual(res["hypeScore"], 89)
        self.assertEqual(res["estimatedDurationSec"], 52)
        self.assertNotIn("extraRootField", res)

        # Custom target duration within absolute 15..180
        custom = _sample_tifa()
        custom["estimatedDurationSec"] = 25
        res_custom = validate_tifa_output(custom, target_duration_sec={"min": 20, "max": 30})
        self.assertEqual(res_custom["estimatedDurationSec"], 25)

    def test_tifa_rejects_invalid_hooks_booleans_nan_duration_and_script_length(self) -> None:
        # Duplicate label
        bad_dup = _sample_tifa()
        bad_dup["hooks"][0]["label"] = "A"
        with self.assertRaises(ValidationFailedError):
            validate_tifa_output(bad_dup)

        # No winner / two winners / mismatch
        no_win = _sample_tifa()
        for h in no_win["hooks"]:
            h["isWinner"] = False
        with self.assertRaises(ValidationFailedError):
            validate_tifa_output(no_win)

        two_win = _sample_tifa()
        two_win["hooks"][0]["isWinner"] = True
        with self.assertRaises(ValidationFailedError):
            validate_tifa_output(two_win)

        mismatch = _sample_tifa()
        mismatch["selectedHookLabel"] = "B"
        with self.assertRaises(ValidationFailedError):
            validate_tifa_output(mismatch)

        # Bool as number & NaN
        bool_score = _sample_tifa()
        bool_score["hypeScore"] = True
        with self.assertRaises(ValidationFailedError):
            validate_tifa_output(bool_score)

        nan_score = _sample_tifa()
        nan_score["hypeScore"] = float("nan")
        with self.assertRaises(ValidationFailedError):
            validate_tifa_output(nan_score)

        # Duration out of default 45..60 and script > 12000
        short_dur = _sample_tifa()
        short_dur["estimatedDurationSec"] = 30
        with self.assertRaises(ValidationFailedError):
            validate_tifa_output(short_dur)

        long_script = _sample_tifa()
        long_script["fullScript"] = "a" * 12001
        with self.assertRaises(ValidationFailedError):
            validate_tifa_output(long_script)

    # --- Rohan ---

    def test_rohan_valid_distriklol_camera_plan_sanitization_and_lunavault_strip(self) -> None:
        raw = _sample_rohan(with_camera_plan=True)
        # Inject invalid cameraPlan fields + 3rd subBeat to verify soft-sanitization
        raw["scenes"][0]["cameraPlan"]["preset"] = "not_a_real_preset"
        raw["scenes"][0]["cameraPlan"]["holdRatio"] = 1.8
        raw["scenes"][0]["cameraPlan"]["subBeats"].append(
            {"atProgress": 0.8, "preset": "close_up", "durationSec": 0.5}
        )
        raw["scenes"][0]["cameraPlan"]["subBeats"].append(
            {"atProgress": 0.9, "preset": "static", "durationSec": 0.5}
        )

        res_dist = validate_rohan_output(raw, allowed_characters=["kiko", "Bara"], channel_slug="distriklol")
        self.assertEqual(len(res_dist["scenes"]), 3)
        cp = res_dist["scenes"][0]["cameraPlan"]
        self.assertNotIn("preset", cp)
        self.assertEqual(cp["holdRatio"], 1.0)
        self.assertEqual(len(cp["subBeats"]), 2)
        self.assertNotIn("extraSceneKey", res_dist["scenes"][0])

        # LunaVault MUST strip cameraPlan completely
        res_luna = validate_rohan_output(raw, channel_slug="lunavault")
        self.assertNotIn("cameraPlan", res_luna["scenes"][0])

        # Empty/malformed cameraPlan -> None
        self.assertIsNone(sanitize_rohan_camera_plan({"preset": "bad_only"}))

    def test_rohan_rejects_scene_count_timerange_tolerance_duration_and_characters(self) -> None:
        # < 3 scenes
        too_few = {"scenes": _sample_rohan()["scenes"][:2]}
        with self.assertRaises(ValidationFailedError):
            validate_rohan_output(too_few)

        # Invalid timeRange & end <= start
        bad_tr = _sample_rohan()
        bad_tr["scenes"][0]["timeRange"] = "00:05-00:02"
        with self.assertRaises(ValidationFailedError):
            validate_rohan_output(bad_tr)

        # Tolerance > 0.5s
        bad_tol = _sample_rohan()
        bad_tol["scenes"][0]["timeRange"] = "00:00-00:03"
        bad_tol["scenes"][0]["durationSec"] = 2.0
        with self.assertRaises(ValidationFailedError):
            validate_rohan_output(bad_tol)

        # Duration > 3s
        bad_dur = _sample_rohan()
        bad_dur["scenes"][0]["timeRange"] = "00:00-00:04"
        bad_dur["scenes"][0]["durationSec"] = 4.0
        with self.assertRaises(ValidationFailedError):
            validate_rohan_output(bad_dur)

        # Disallowed character
        with self.assertRaises(ValidationFailedError):
            validate_rohan_output(_sample_rohan(), allowed_characters=["Bara", "Pak Kumis"])

    # --- Evelyn ---

    def test_evelyn_valid_normalizes_hashtags_and_rejects_invalid_cases(self) -> None:
        res = validate_evelyn_output(_sample_evelyn())
        self.assertEqual(res["youtubeShorts"]["hashtags"], ["#shorts", "#komedi"])
        self.assertEqual(res["tiktok"]["hashtags"], ["#fyp", "#lucu"])
        self.assertNotIn("extraRoot", res)
        self.assertNotIn("extraYt", res["youtubeShorts"])

        # Missing platform
        missing_fb = _sample_evelyn()
        del missing_fb["facebookReels"]
        with self.assertRaises(ValidationFailedError):
            validate_evelyn_output(missing_fb)

        # SEO title > 100
        long_seo = _sample_evelyn()
        long_seo["youtubeShorts"]["seoTitle"] = "x" * 101
        with self.assertRaises(ValidationFailedError):
            validate_evelyn_output(long_seo)

        # Hashtag with space & > 15 hashtags
        space_tag = _sample_evelyn()
        space_tag["tiktok"]["hashtags"] = ["#tag spasi"]
        with self.assertRaises(ValidationFailedError):
            validate_evelyn_output(space_tag)

        too_many_tags = _sample_evelyn()
        too_many_tags["instagramReels"]["hashtags"] = [f"#t{i}" for i in range(16)]
        with self.assertRaises(ValidationFailedError):
            validate_evelyn_output(too_many_tags)

    def test_malformed_json_string_raises_validation_failed_error(self) -> None:
        with self.assertRaises(ValidationFailedError):
            validate_nolan_output("{broken json")


# ---------------------------------------------------------------------------
# 2. AiTextHandler Tests (Snapshot, Bridge DI, Error Mapping, Zero Retry)
# ---------------------------------------------------------------------------


class TestAiTextHandler(unittest.TestCase):
    def test_handler_succeeds_for_all_four_agents_using_only_snapshot_prompt_and_default_model(
        self,
    ) -> None:
        payloads = {
            "nolan": _sample_nolan(3),
            "tifa": _sample_tifa(),
            "rohan": _sample_rohan(True),
            "evelyn": _sample_evelyn(),
        }
        for agent_id, output_data in payloads.items():
            with self.subTest(agent_id=agent_id):
                fake_bridge = _RecordingFakeBridge(
                    AntigravityGenerateResult(
                        success=True,
                        model_requested=DEFAULT_MODEL_SENTINEL,
                        model_reported="gemini-pro-cli",
                        duration_ms=120,
                        cli_duration_ms=100,
                        exit_code=0,
                        content=output_data,
                    )
                )
                snapshot = {
                    "agent_id": agent_id,
                    "system_prompt": f"SYSTEM PROMPT SSOT {agent_id}",
                    "user_prompt": f"USER PROMPT SSOT {agent_id}",
                }
                ctx, _logs = _make_ctx(agent_id=agent_id, config_snapshot=snapshot)
                handler = AiTextHandler(bridge=fake_bridge)
                result = handler.handle(ctx)

                self.assertEqual(len(fake_bridge.calls), 1)
                req, shutdown_ev, _lease_cb = fake_bridge.calls[0]
                self.assertEqual(req.model, "DEFAULT")
                self.assertEqual(
                    req.prompt,
                    f"SYSTEM PROMPT SSOT {agent_id}\n\nUSER PROMPT SSOT {agent_id}",
                )
                self.assertIs(req.cancel_event, ctx.cancel_event)
                self.assertIs(req.lease_lost_event, ctx.lease_lost_event)
                self.assertIs(shutdown_ev, ctx.shutdown_event)

                self.assertEqual(result["agent_id"], agent_id)
                self.assertEqual(result["provider_used"], DEFAULT_PROVIDER_USED)
                self.assertEqual(result["model_requested"], "DEFAULT")
                self.assertEqual(result["model_reported"], "gemini-pro-cli")
                self.assertTrue(result["process_confirmed_stopped"])
                self.assertTrue(result["requires_owner_approval"])

    def test_snapshot_validation_rejects_invalid_object_missing_prompt_and_agent_mismatch(self) -> None:
        with self.assertRaises(PermanentJobError):
            parse_ai_text_snapshot(None)
        with self.assertRaises(PermanentJobError):
            parse_ai_text_snapshot(["not-an-object"])
        with self.assertRaises(PermanentJobError):
            parse_ai_text_snapshot({"agent_id": "nolan"})
        with self.assertRaises(PermanentJobError):
            parse_ai_text_snapshot({"agent_id": "nolan", "prompt": "   "})
        with self.assertRaises(PermanentJobError):
            parse_ai_text_snapshot(
                {"agent_id": "tifa", "prompt": "hi"},
                expected_agent_id="nolan",
            )

    def test_explicit_model_is_forwarded_to_bridge(self) -> None:
        fake_bridge = _RecordingFakeBridge(
            AntigravityGenerateResult(
                success=True,
                model_requested="gemini-2.5-pro",
                duration_ms=50,
                exit_code=0,
                content=_sample_evelyn(),
            )
        )
        ctx, _ = _make_ctx(
            agent_id="evelyn",
            config_snapshot={
                "agent_id": "evelyn",
                "prompt": "PREASSEMBLED PROMPT",
                "model": "gemini-2.5-pro",
            },
        )
        res = AiTextHandler(bridge=fake_bridge).handle(ctx)
        self.assertEqual(fake_bridge.calls[0][0].model, "gemini-2.5-pro")
        self.assertEqual(res["model_requested"], "gemini-2.5-pro")
        self.assertIsNone(res["model_reported"])

    def test_validation_failed_calls_bridge_once_with_zero_retry_and_zero_fallback(self) -> None:
        fake_bridge = _RecordingFakeBridge(
            AntigravityGenerateResult(
                success=True,
                model_requested="DEFAULT",
                duration_ms=40,
                exit_code=0,
                content={"ideas": []},  # Invalid (< 3 ideas)
            )
        )
        ctx, _ = _make_ctx(
            agent_id="nolan",
            config_snapshot={"agent_id": "nolan", "prompt": "PROMPT"},
        )
        with self.assertRaises(ValidationFailedError) as exc_ctx:
            AiTextHandler(bridge=fake_bridge).handle(ctx)
        self.assertIsInstance(exc_ctx.exception, PermanentJobError)
        # Strictly 1 bridge call: zero CLI retries, zero 3-tier fallback
        self.assertEqual(len(fake_bridge.calls), 1)

    def test_bridge_error_code_mapping_complete(self) -> None:
        cases = [
            (BridgeErrorCode.INVALID_JSON, ValidationFailedError),
            (BridgeErrorCode.SCHEMA_MISMATCH, ValidationFailedError),
            (BridgeErrorCode.TERMINATION_FAILED, ProcessTerminationError),
            (BridgeErrorCode.JOB_ASSIGN_FAILED, ProcessTerminationError),
            (BridgeErrorCode.LEASE_LOST, LeaseLostError),
            (BridgeErrorCode.CANCELLED, RetryableJobError),
            (BridgeErrorCode.GUARDRAIL_VIOLATION, PermanentJobError),
            (BridgeErrorCode.CLI_NOT_FOUND, PermanentJobError),
            (BridgeErrorCode.AUTH_REQUIRED, PermanentJobError),
            (BridgeErrorCode.INVALID_MODEL, PermanentJobError),
            (BridgeErrorCode.INVALID_REQUEST, PermanentJobError),
            (BridgeErrorCode.STARTUP_TIMEOUT, JobTimeoutError),
            (BridgeErrorCode.CLI_TIMEOUT, JobTimeoutError),
            (BridgeErrorCode.OUTER_TIMEOUT, JobTimeoutError),
            (BridgeErrorCode.QUOTA_EXCEEDED, RetryableJobError),
            (BridgeErrorCode.STREAM_TRUNCATED, RetryableJobError),
            (BridgeErrorCode.MALFORMED_STREAM_JSON, RetryableJobError),
            (BridgeErrorCode.MISSING_INIT_EVENT, RetryableJobError),
            (BridgeErrorCode.DUPLICATE_RESULT_EVENT, RetryableJobError),
            (BridgeErrorCode.CLI_ERROR, RetryableJobError),
        ]
        for bridge_code, expected_exc in cases:
            with self.subTest(bridge_code=bridge_code.value):
                fake_bridge = _RecordingFakeBridge(
                    AntigravityGenerateResult(
                        success=False,
                        model_requested="DEFAULT",
                        duration_ms=25,
                        exit_code=1,
                        error_code=bridge_code,
                        error_message=f"simulated {bridge_code.value}",
                    )
                )
                ctx, _ = _make_ctx(
                    agent_id="nolan",
                    config_snapshot={"agent_id": "nolan", "prompt": "PROMPT"},
                )
                with self.assertRaises(expected_exc):
                    AiTextHandler(bridge=fake_bridge).handle(ctx)
                self.assertEqual(len(fake_bridge.calls), 1)

    def test_prestart_lease_loss_and_cancellation_abort_before_calling_bridge(self) -> None:
        fake_bridge = _RecordingFakeBridge(
            AntigravityGenerateResult(
                success=True, model_requested="DEFAULT", duration_ms=1, exit_code=0, content=_sample_nolan()
            )
        )
        ctx_lease, _ = _make_ctx(
            agent_id="nolan",
            config_snapshot={"agent_id": "nolan", "prompt": "PROMPT"},
        )
        ctx_lease.lease_lost_event.set()
        with self.assertRaises(LeaseLostError):
            AiTextHandler(bridge=fake_bridge).handle(ctx_lease)
        self.assertEqual(len(fake_bridge.calls), 0)

        ctx_cancel, _ = _make_ctx(
            agent_id="nolan",
            config_snapshot={"agent_id": "nolan", "prompt": "PROMPT"},
        )
        assert ctx_cancel.cancel_event is not None
        ctx_cancel.cancel_event.set()
        with self.assertRaises(RetryableJobError):
            AiTextHandler(bridge=fake_bridge).handle(ctx_cancel)
        self.assertEqual(len(fake_bridge.calls), 0)


if __name__ == "__main__":
    unittest.main()
