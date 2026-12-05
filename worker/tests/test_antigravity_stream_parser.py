"""Offline unit tests for Antigravity CLI Stream Parser (Milestone 3.4 Step 2B).

Zero `agy` CLI invocations, zero network calls, zero AI credit usage,
and zero modifications to global host or Antigravity configuration.
"""

from __future__ import annotations

import json
import unittest
from typing import Any

from worker.src.antigravity import (
    AntigravityStreamParser,
    BridgeErrorCode,
    StreamParserLimits,
    parse_stream_output,
)

MODEL_REQ = "gemini-4-hydrogen-low"
CONV_ID = "7b984932-ef0e-424b-aa5a-395ec60ebecc"


def _ev_init(
    *,
    permission_mode: Any = "strict",
    model: Any = "gemini-4-hydrogen-low",
    tools: Any = None,
    include_permission_mode: bool = True,
) -> str:
    init_body: dict[str, Any] = {
        "model": model,
        "cwd": r"C:\Temp\isolated_run",
        "tools": tools if tools is not None else [f"tool_{i}" for i in range(60)],
    }
    if include_permission_mode:
        init_body["permission_mode"] = permission_mode
    return json.dumps(
        {
            "event": "init",
            "conversation_id": CONV_ID,
            "init": init_body,
        }
    )


def _ev_step_update(
    *,
    step_index: Any = 0,
    step_type: Any = "user_input",
    state: Any = "DONE",
    extra: dict[str, Any] | None = None,
) -> str:
    payload: dict[str, Any] = {
        "conversation_id": CONV_ID,
        "step_index": step_index,
        "state": state,
        "step_type": step_type,
    }
    if extra:
        payload.update(extra)
    return json.dumps({"event": "step_update", "step_update": payload})


def _ev_result(
    *,
    status: Any = "SUCCESS",
    response: Any = "Halo dari Antigravity.",
    structured_output: Any = ...,
    duration_seconds: Any = 4.125,
    num_turns: Any = 1,
    usage: Any = None,
    error: Any = None,
) -> str:
    res: dict[str, Any] = {
        "conversation_id": CONV_ID,
        "status": status,
        "duration_seconds": duration_seconds,
        "num_turns": num_turns,
        "usage": (
            usage
            if usage is not None
            else {
                "input_tokens": 1200,
                "output_tokens": 150,
                "thinking_tokens": 50,
                "cache_read_tokens": 0,
                "total_tokens": 1350,
            }
        ),
    }
    if response is not ...:
        res["response"] = response
    if structured_output is not ...:
        res["structured_output"] = structured_output
    if error is not None:
        res["error"] = error
    return json.dumps({"event": "result", "result": res})


def _ndjson(*lines: str, trailing_newline: bool = True) -> str:
    joined = "\n".join(lines)
    return joined + ("\n" if trailing_newline else "")


class StreamParserCoreTests(unittest.TestCase):
    def test_valid_text_stream_succeeds_and_separates_facts(self) -> None:
        stream = _ndjson(
            _ev_init(),
            _ev_step_update(step_index=0, step_type="user_input", state="DONE"),
            _ev_step_update(
                step_index=1,
                step_type="agent_response",
                state="ACTIVE",
                extra={"text_delta": "Halo "},
            ),
            _ev_step_update(
                step_index=1,
                step_type="agent_response",
                state="DONE",
                extra={"text_delta": "dunia."},
            ),
            _ev_result(response="Halo dunia."),
        )
        res = parse_stream_output(
            stream,
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=5200,
        )
        self.assertTrue(res.success)
        self.assertEqual(res.content, "Halo dunia.")
        self.assertEqual(res.model_reported, "gemini-4-hydrogen-low")
        self.assertEqual(res.cli_duration_ms, 4125)
        self.assertEqual(res.duration_ms, 5200)
        self.assertEqual(res.exit_code, 0)
        self.assertIsNone(res.error_code)
        self.assertIsNone(res.error_message)
        self.assertEqual(res.tool_errors, ())
        self.assertEqual(res.tool_executed_done, ())
        self.assertEqual(res.usage, {
            "input_tokens": 1200,
            "output_tokens": 150,
            "thinking_tokens": 50,
            "cache_read_tokens": 0,
            "total_tokens": 1350,
        })
        self.assertEqual(res.trace_metadata["init_tools_count"], 60)
        self.assertNotIn("tools", res.trace_metadata)

    def test_blank_lines_ignored_on_valid_stream_and_empty_stream_is_missing_init(self) -> None:
        stream_with_blanks = (
            "\n\r\n   \n"
            + _ev_init()
            + "\n\n"
            + _ev_step_update(step_index=0, step_type="user_input", state="DONE")
            + "\r\n   \t  \r\n"
            + _ev_result(response="OK")
            + "\n\n"
        )
        ok_res = parse_stream_output(
            stream_with_blanks,
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=100,
        )
        self.assertTrue(ok_res.success)
        self.assertEqual(ok_res.content, "OK")

        # Empty or whitespace-only streams must consistently classify as MISSING_INIT_EVENT
        for empty in ("", "   ", "\n\n\r\n\t "):
            res = parse_stream_output(
                empty,
                exit_code=0,
                model_requested=MODEL_REQ,
                duration_ms=10,
            )
            self.assertFalse(res.success)
            self.assertEqual(res.error_code, BridgeErrorCode.MISSING_INIT_EVENT)

    def test_complete_json_final_line_without_trailing_newline_succeeds(self) -> None:
        stream = _ndjson(
            _ev_init(),
            _ev_step_update(step_index=0, step_type="user_input", state="DONE"),
            _ev_result(response="Tanpa newline akhir"),
            trailing_newline=False,
        )
        res = parse_stream_output(
            stream,
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=100,
        )
        self.assertTrue(res.success)
        self.assertEqual(res.content, "Tanpa newline akhir")
        self.assertFalse(res.trace_metadata["stream_truncated"])

    def test_missing_and_duplicate_init_and_result(self) -> None:
        # Missing init
        res_no_init = parse_stream_output(
            _ndjson(_ev_step_update(), _ev_result()),
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=50,
        )
        self.assertFalse(res_no_init.success)
        self.assertEqual(res_no_init.error_code, BridgeErrorCode.MISSING_INIT_EVENT)

        # Duplicate init
        res_dup_init = parse_stream_output(
            _ndjson(_ev_init(), _ev_init(), _ev_result()),
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=50,
        )
        self.assertFalse(res_dup_init.success)
        self.assertEqual(res_dup_init.error_code, BridgeErrorCode.DUPLICATE_INIT_EVENT)

        # Missing result
        res_no_result = parse_stream_output(
            _ndjson(_ev_init(), _ev_step_update()),
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=50,
        )
        self.assertFalse(res_no_result.success)
        self.assertEqual(res_no_result.error_code, BridgeErrorCode.MISSING_RESULT_EVENT)

        # Duplicate result
        res_dup_result = parse_stream_output(
            _ndjson(_ev_init(), _ev_result(response="A"), _ev_result(response="B")),
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=50,
        )
        self.assertFalse(res_dup_result.success)
        self.assertEqual(res_dup_result.error_code, BridgeErrorCode.DUPLICATE_RESULT_EVENT)

    def test_invalid_event_order_cases(self) -> None:
        # step_update before init (when init appears later)
        r1 = parse_stream_output(
            _ndjson(_ev_step_update(), _ev_init(), _ev_result()),
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=50,
        )
        self.assertFalse(r1.success)
        self.assertEqual(r1.error_code, BridgeErrorCode.INVALID_EVENT_ORDER)

        # result before init
        r2 = parse_stream_output(
            _ndjson(_ev_result(), _ev_init()),
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=50,
        )
        self.assertFalse(r2.success)
        self.assertEqual(r2.error_code, BridgeErrorCode.INVALID_EVENT_ORDER)

        # step_update after result
        r3 = parse_stream_output(
            _ndjson(_ev_init(), _ev_result(), _ev_step_update(step_index=1)),
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=50,
        )
        self.assertFalse(r3.success)
        self.assertEqual(r3.error_code, BridgeErrorCode.INVALID_EVENT_ORDER)

    def test_unknown_events_fail_closed(self) -> None:
        for unknown_ev in (
            {"event": "message", "message": {"text": "hi"}},
            {"event": "tool_call", "tool_call": {"name": "search_web"}},
            {"event": "tool_result", "tool_result": {"ok": True}},
            {"event": "mystery_event", "data": {}},
        ):
            res = parse_stream_output(
                _ndjson(_ev_init(), json.dumps(unknown_ev), _ev_result()),
                exit_code=0,
                model_requested=MODEL_REQ,
                duration_ms=50,
            )
            self.assertFalse(res.success)
            self.assertEqual(res.error_code, BridgeErrorCode.UNKNOWN_STREAM_EVENT)

        # Unknown step_type and unknown state inside step_update
        res_bad_st = parse_stream_output(
            _ndjson(_ev_init(), _ev_step_update(step_type="subagent", state="DONE"), _ev_result()),
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=50,
        )
        self.assertEqual(res_bad_st.error_code, BridgeErrorCode.UNKNOWN_STREAM_EVENT)

        res_bad_state = parse_stream_output(
            _ndjson(_ev_init(), _ev_step_update(step_type="agent_response", state="PENDING"), _ev_result()),
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=50,
        )
        self.assertEqual(res_bad_state.error_code, BridgeErrorCode.UNKNOWN_STREAM_EVENT)

    def test_exit_code_nonzero_and_cli_timeout(self) -> None:
        # Exit code != 0 fails even if stream looks completely valid
        res_err = parse_stream_output(
            _ndjson(_ev_init(), _ev_result(response="OK")),
            exit_code=1,
            model_requested=MODEL_REQ,
            duration_ms=50,
        )
        self.assertFalse(res_err.success)
        self.assertEqual(res_err.error_code, BridgeErrorCode.CLI_ERROR)

        # Forced timeout (Tahap 2C pattern: exit 3 + ERROR + DEADLINE_EXCEEDED)
        res_timeout = parse_stream_output(
            _ndjson(
                _ev_init(),
                _ev_result(
                    status="ERROR",
                    response="",
                    error="print timeout after 1s with the turn still in progress",
                ),
            ),
            exit_code=3,
            model_requested=MODEL_REQ,
            duration_ms=5280,
            stderr_text='AGY_ERROR: {"status":"DEADLINE_EXCEEDED","reason":"print_timeout","retryable":false}',
        )
        self.assertFalse(res_timeout.success)
        self.assertEqual(res_timeout.error_code, BridgeErrorCode.CLI_TIMEOUT)

        # Result status != SUCCESS with exit 0
        res_bad_status = parse_stream_output(
            _ndjson(_ev_init(), _ev_result(status="ERROR", error="something failed")),
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=50,
        )
        self.assertFalse(res_bad_status.success)
        self.assertEqual(res_bad_status.error_code, BridgeErrorCode.INVALID_RESULT_STATUS)


class StreamParserGuardrailAndStepUpdateTests(unittest.TestCase):
    def test_permission_mode_not_strict_rejected(self) -> None:
        for bad_mode in ("auto", "default", "", None):
            res = parse_stream_output(
                _ndjson(_ev_init(permission_mode=bad_mode), _ev_result()),
                exit_code=0,
                model_requested=MODEL_REQ,
                duration_ms=50,
            )
            self.assertFalse(res.success)
            self.assertEqual(res.error_code, BridgeErrorCode.GUARDRAIL_VIOLATION)

        res_missing = parse_stream_output(
            _ndjson(_ev_init(include_permission_mode=False), _ev_result()),
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=50,
        )
        self.assertFalse(res_missing.success)
        self.assertEqual(res_missing.error_code, BridgeErrorCode.GUARDRAIL_VIOLATION)

    def test_tool_executed_done_and_tool_error_fail_closed(self) -> None:
        # Tool DONE (search_web empirical case) despite exit_code=0 and SUCCESS
        stream_done = _ndjson(
            _ev_init(),
            _ev_step_update(
                step_index=2,
                step_type="tool",
                state="ACTIVE",
                extra={"tool_name": "search_web", "tool_info": {"name": "search_web"}},
            ),
            _ev_step_update(
                step_index=2,
                step_type="tool",
                state="DONE",
                extra={"tool_name": "search_web", "tool_info": {"name": "search_web"}},
            ),
            _ev_result(response="Answer from web"),
        )
        res_done = parse_stream_output(
            stream_done,
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=50,
        )
        self.assertFalse(res_done.success)
        self.assertEqual(res_done.error_code, BridgeErrorCode.GUARDRAIL_VIOLATION)
        self.assertEqual(res_done.tool_executed_done, ("search_web",))

        # Tool ERROR (write_file blocked by deny rule) must NOT leak parameters
        secret_param = "SUPER_SECRET_PATH_TOKEN_123"
        stream_err = _ndjson(
            _ev_init(),
            _ev_step_update(
                step_index=2,
                step_type="tool",
                state="ACTIVE",
                extra={
                    "tool_name": "write_file",
                    "tool_info": {"name": "write_file", "parameters": {"Path": secret_param}},
                },
            ),
            _ev_step_update(
                step_index=2,
                step_type="tool",
                state="ERROR",
                extra={
                    "tool_name": "write_file",
                    "tool_info": {
                        "name": "write_file",
                        "parameters": {"Path": secret_param},
                        "error": {"type": "TOOL_ERROR", "message": "Permission denied."},
                    },
                },
            ),
            _ev_result(response="Blocked"),
        )
        res_err = parse_stream_output(
            stream_err,
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=50,
        )
        self.assertFalse(res_err.success)
        self.assertEqual(res_err.error_code, BridgeErrorCode.GUARDRAIL_VIOLATION)
        self.assertEqual(len(res_err.tool_errors), 1)
        self.assertEqual(res_err.tool_errors[0]["tool_name"], "write_file")
        self.assertEqual(res_err.tool_errors[0]["error_type"], "TOOL_ERROR")
        self.assertNotIn("parameters", res_err.tool_errors[0])
        self.assertNotIn(secret_param, str(res_err.tool_errors))

    def test_unclosed_active_tool_rejected(self) -> None:
        stream = _ndjson(
            _ev_init(),
            _ev_step_update(
                step_index=2,
                step_type="tool",
                state="ACTIVE",
                extra={"tool_name": "run_command", "tool_info": {"name": "run_command"}},
            ),
            _ev_result(response="Done"),
        )
        res = parse_stream_output(
            stream,
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=50,
        )
        self.assertFalse(res.success)
        self.assertEqual(res.error_code, BridgeErrorCode.GUARDRAIL_VIOLATION)
        self.assertEqual(res.trace_metadata["tool_active_unclosed"], ["run_command"])

    def test_guardrail_violation_takes_priority_over_nonzero_exit_code(self) -> None:
        stream = _ndjson(
            _ev_init(),
            _ev_step_update(
                step_index=2,
                step_type="tool",
                state="DONE",
                extra={"tool_name": "search_web"},
            ),
            _ev_result(status="ERROR", error="boom"),
        )
        res = parse_stream_output(
            stream,
            exit_code=1,
            model_requested=MODEL_REQ,
            duration_ms=50,
        )
        self.assertFalse(res.success)
        self.assertEqual(res.error_code, BridgeErrorCode.GUARDRAIL_VIOLATION)

    def test_step_update_strict_field_validation(self) -> None:
        # Invalid step_index (negative, bool, string, missing)
        for bad_idx in (-1, True, False, "0", None):
            res = parse_stream_output(
                _ndjson(_ev_init(), _ev_step_update(step_index=bad_idx), _ev_result()),
                exit_code=0,
                model_requested=MODEL_REQ,
                duration_ms=50,
            )
            self.assertFalse(res.success)
            self.assertEqual(res.error_code, BridgeErrorCode.MALFORMED_STREAM_JSON)

        # Non-string text_delta
        for bad_delta in (None, 123, ["a"], {"text": "a"}):
            res = parse_stream_output(
                _ndjson(
                    _ev_init(),
                    _ev_step_update(
                        step_index=1,
                        step_type="agent_response",
                        state="ACTIVE",
                        extra={"text_delta": bad_delta},
                    ),
                    _ev_result(),
                ),
                exit_code=0,
                model_requested=MODEL_REQ,
                duration_ms=50,
            )
            self.assertFalse(res.success)
            self.assertEqual(res.error_code, BridgeErrorCode.MALFORMED_STREAM_JSON)

        # Inconsistent tool_name vs tool_info.name
        res_mismatch = parse_stream_output(
            _ndjson(
                _ev_init(),
                _ev_step_update(
                    step_index=2,
                    step_type="tool",
                    state="ACTIVE",
                    extra={
                        "tool_name": "read_file",
                        "tool_info": {"name": "write_file"},
                    },
                ),
                _ev_result(),
            ),
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=50,
        )
        self.assertFalse(res_mismatch.success)
        self.assertEqual(res_mismatch.error_code, BridgeErrorCode.MALFORMED_STREAM_JSON)


class StreamParserEofJsonAndUtf8Tests(unittest.TestCase):
    def test_eof_truncated_json_cases_classify_as_stream_truncated(self) -> None:
        truncated_tails = (
            '{"event":"result"',
            '{"event":',
            '{"event":"result",',
            '{"event":"res',
            '{"event":"res\\',
            '{"event":"res\\u12',
            '{"a":[1, 2',
            '{"a": tru',
            '{"a": fal',
            '{"a": nul',
            '{"a": -',
            '{"a": 1.',
            '{"a": 1e',
            '{"a": 1e+',
            '{"a": 1.5E-',
        )
        for tail in truncated_tails:
            with self.subTest(tail=tail):
                stream = _ev_init() + "\n" + tail
                res = parse_stream_output(
                    stream,
                    exit_code=0,
                    model_requested=MODEL_REQ,
                    duration_ms=50,
                )
                self.assertFalse(res.success)
                self.assertEqual(res.error_code, BridgeErrorCode.STREAM_TRUNCATED)

    def test_eof_malformed_json_cases_classify_as_malformed_stream_json(self) -> None:
        malformed_tails = (
            '{"event": invalid}',
            '{event: "result"}',
            '{"event": }',
            '{"a": 01}',
            '{"a": 01',
            '{"a": "bad\\x"}',
            '{"a": "bad\\x',
            '{"a": "\\u123"}',
            '{"a": "\\u12zz',
            '{"a": "bad\x01ctrl',
            '{"event":"result"} trailing',
            '{"event":"result"}{"event":"other"}',
            '[1, 2, 3]',
            '"just a string"',
        )
        for tail in malformed_tails:
            with self.subTest(tail=tail):
                stream = _ev_init() + "\n" + tail
                res = parse_stream_output(
                    stream,
                    exit_code=0,
                    model_requested=MODEL_REQ,
                    duration_ms=50,
                )
                self.assertFalse(res.success)
                self.assertEqual(res.error_code, BridgeErrorCode.MALFORMED_STREAM_JSON)

    def test_midstream_broken_json_is_malformed(self) -> None:
        stream = _ev_init() + "\n" + '{"event":"broken"' + "\n" + _ev_result() + "\n"
        res = parse_stream_output(
            stream,
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=50,
        )
        self.assertFalse(res.success)
        self.assertEqual(res.error_code, BridgeErrorCode.MALFORMED_STREAM_JSON)

    def test_eof_utf8_truncated_vs_invalid_bytes(self) -> None:
        init_bytes = (_ev_init() + "\n").encode("utf-8")

        # Truncated 3-byte UTF-8 sequence (Euro sign E2 82 AC cut after E2 82) at EOF -> STREAM_TRUNCATED
        res_trunc = parse_stream_output(
            init_bytes + b'{"event":"\xe2\x82',
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=50,
        )
        self.assertFalse(res_trunc.success)
        self.assertEqual(res_trunc.error_code, BridgeErrorCode.STREAM_TRUNCATED)

        # Complete invalid UTF-8 bytes at EOF -> MALFORMED_STREAM_JSON
        for bad_bytes in (
            b'{"event":"\xff"}',
            b'{"event":"\xc0\xaf"}',
            b'{"event":"\x80"}',
            b'{"event":"\xe2\x82"}',
        ):
            with self.subTest(bad_bytes=bad_bytes):
                res_bad = parse_stream_output(
                    init_bytes + bad_bytes,
                    exit_code=0,
                    model_requested=MODEL_REQ,
                    duration_ms=50,
                )
                self.assertFalse(res_bad.success)
                self.assertEqual(res_bad.error_code, BridgeErrorCode.MALFORMED_STREAM_JSON)


class StreamParserJsonSchemaTests(unittest.TestCase):
    def _schema_rich(self) -> dict[str, Any]:
        return {
            "title": "RichContract",
            "description": "Tests supported JSON Schema subset.",
            "type": "object",
            "required": ["count", "score", "active", "note", "meta", "tags"],
            "additionalProperties": False,
            "properties": {
                "count": {"type": "integer", "minimum": 0, "maximum": 100},
                "score": {"type": "number", "minimum": 0.0},
                "active": {"type": "boolean"},
                "note": {"type": ["string", "null"], "minLength": 1},
                "status": {"type": "string", "enum": ["ok", "draft"]},
                "version": {"const": 1},
                "meta": {
                    "type": "object",
                    "required": ["author"],
                    "additionalProperties": False,
                    "properties": {
                        "author": {"type": "string", "minLength": 2},
                        "nullable_ref": {"type": "null"},
                    },
                },
                "tags": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 3,
                    "items": {"type": "string", "minLength": 1},
                },
            },
        }

    def test_valid_structured_output_with_rich_types(self) -> None:
        payload = {
            "count": 10,
            "score": 9.5,
            "active": True,
            "note": None,
            "status": "ok",
            "version": 1,
            "meta": {"author": "Nolan", "nullable_ref": None},
            "tags": ["comedy", "short"],
        }
        stream = _ndjson(_ev_init(), _ev_result(structured_output=payload))
        res = parse_stream_output(
            stream,
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=50,
            json_schema=self._schema_rich(),
        )
        self.assertTrue(res.success)
        self.assertEqual(res.content, payload)

    def test_schema_rejects_bool_as_int_or_number_and_type_mismatches(self) -> None:
        base = {
            "count": 10,
            "score": 9.5,
            "active": True,
            "note": "hello",
            "meta": {"author": "Tifa"},
            "tags": ["a"],
        }
        bad_variants = [
            {**base, "count": True},          # bool must NOT match integer
            {**base, "count": False},         # bool must NOT match integer
            {**base, "count": 10.5},          # float must NOT match integer
            {**base, "score": True},          # bool must NOT match number
            {**base, "active": 1},            # int must NOT match boolean
            {**base, "note": 123},            # int must NOT match [string, null]
            {**base, "version": True},        # bool True must NOT match const 1
            {**base, "extra_field": "nope"},  # additionalProperties: false
            {**base, "meta": {"author": "Tifa", "extra": 1}},  # nested additionalProperties
            {**base, "meta": {}},             # nested missing required
            {**base, "tags": []},             # minItems violation
            {**base, "tags": [123]},          # array item type violation
        ]
        schema = self._schema_rich()
        for variant in bad_variants:
            with self.subTest(variant=variant):
                res = parse_stream_output(
                    _ndjson(_ev_init(), _ev_result(structured_output=variant)),
                    exit_code=0,
                    model_requested=MODEL_REQ,
                    duration_ms=50,
                    json_schema=schema,
                )
                self.assertFalse(res.success)
                self.assertEqual(res.error_code, BridgeErrorCode.SCHEMA_MISMATCH)

    def test_missing_empty_or_non_object_structured_output_rejected(self) -> None:
        schema = {"type": "object", "properties": {"a": {"type": "string"}}}
        # Missing structured_output even though text response exists
        r_missing = parse_stream_output(
            _ndjson(_ev_init(), _ev_result(response='{"a":"ok"}')),
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=50,
            json_schema=schema,
        )
        self.assertFalse(r_missing.success)
        self.assertEqual(r_missing.error_code, BridgeErrorCode.SCHEMA_MISMATCH)

        # Root array or empty dict rejected
        for bad_out in ([], ["a"], {}, "string"):
            res = parse_stream_output(
                _ndjson(_ev_init(), _ev_result(structured_output=bad_out)),
                exit_code=0,
                model_requested=MODEL_REQ,
                duration_ms=50,
                json_schema=schema,
            )
            self.assertFalse(res.success)
            self.assertEqual(res.error_code, BridgeErrorCode.SCHEMA_MISMATCH)

    def test_unsupported_schema_keywords_rejected_before_instance_validation(self) -> None:
        valid_instance = {"name": "Nolan"}
        unsupported_schemas = [
            # $ref at root and nested
            {"$ref": "#/definitions/Foo"},
            {"type": "object", "properties": {"opt": {"$ref": "#/defs/Bar"}}},
            # oneOf at root and nested inside items
            {"oneOf": [{"type": "object"}, {"type": "null"}]},
            {
                "type": "object",
                "properties": {
                    "list": {"type": "array", "items": {"oneOf": [{"type": "string"}]}}
                },
            },
            # pattern on an OPTIONAL property absent in instance
            {
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "optional_code": {"type": "string", "pattern": "^[A-Z]+$"},
                },
            },
            # format on an OPTIONAL property absent in instance
            {
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "created_at": {"type": "string", "format": "date-time"},
                },
            },
        ]
        stream = _ndjson(_ev_init(), _ev_result(structured_output=valid_instance))
        for bad_schema in unsupported_schemas:
            with self.subTest(bad_schema=bad_schema):
                res = parse_stream_output(
                    stream,
                    exit_code=0,
                    model_requested=MODEL_REQ,
                    duration_ms=50,
                    json_schema=bad_schema,
                )
                self.assertFalse(res.success)
                self.assertEqual(res.error_code, BridgeErrorCode.SCHEMA_MISMATCH)


class StreamParserBoundsAndStreamingTests(unittest.TestCase):
    def test_output_too_large_line_total_and_event_limits(self) -> None:
        # 1. Single line exceeding max_line_bytes (even without trailing newline)
        limits_line = StreamParserLimits(max_line_bytes=64)
        res_line = parse_stream_output(
            b"{" + b"a" * 100,
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=50,
            limits=limits_line,
        )
        self.assertFalse(res_line.success)
        self.assertEqual(res_line.error_code, BridgeErrorCode.OUTPUT_TOO_LARGE)

        # 2. Total bytes exceeding max_total_bytes
        limits_total = StreamParserLimits(max_total_bytes=120)
        res_total = parse_stream_output(
            _ndjson(_ev_init(), _ev_result(response="x" * 200)),
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=50,
            limits=limits_total,
        )
        self.assertFalse(res_total.success)
        self.assertEqual(res_total.error_code, BridgeErrorCode.OUTPUT_TOO_LARGE)

        # 3. Event count exceeding max_events
        limits_events = StreamParserLimits(max_events=3)
        res_events = parse_stream_output(
            _ndjson(
                _ev_init(),
                _ev_step_update(step_index=0),
                _ev_step_update(step_index=1),
                _ev_result(),
            ),
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=50,
            limits=limits_events,
        )
        self.assertFalse(res_events.success)
        self.assertEqual(res_events.error_code, BridgeErrorCode.OUTPUT_TOO_LARGE)

    def test_chunked_streaming_and_feed_line_equivalence(self) -> None:
        schema = {
            "type": "object",
            "required": ["ok"],
            "additionalProperties": False,
            "properties": {"ok": {"type": "boolean"}},
        }
        lines = [
            _ev_init(),
            _ev_step_update(step_index=0, step_type="user_input", state="DONE"),
            _ev_step_update(
                step_index=1,
                step_type="agent_response",
                state="DONE",
                extra={"text_delta": "Selesai"},
            ),
            _ev_result(structured_output={"ok": True}),
        ]
        full_text = _ndjson(*lines, trailing_newline=False)
        full_bytes = full_text.encode("utf-8")

        batch_res = parse_stream_output(
            full_bytes,
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=777,
            json_schema=schema,
        )

        # Feed 7 bytes at a time via feed_chunk()
        chunk_parser = AntigravityStreamParser()
        for i in range(0, len(full_bytes), 7):
            chunk_parser.feed_chunk(full_bytes[i : i + 7])
        chunk_res = chunk_parser.finalize(
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=777,
            json_schema=schema,
        )

        # Feed line by line via feed_line()
        line_parser = AntigravityStreamParser()
        for idx, ln in enumerate(lines):
            suffix = "\n" if idx < len(lines) - 1 else ""
            line_parser.feed_line(ln + suffix)
        line_res = line_parser.finalize(
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=777,
            json_schema=schema,
        )

        self.assertEqual(batch_res, chunk_res)
        self.assertEqual(batch_res, line_res)
        self.assertTrue(chunk_res.success)
        self.assertEqual(chunk_res.content, {"ok": True})

    def test_limits_reject_invalid_values(self) -> None:
        for bad in (0, -1, True):
            with self.assertRaises(ValueError):
                StreamParserLimits(max_line_bytes=bad)  # type: ignore[arg-type]


class StreamParserFinishEventTests(unittest.TestCase):
    """Test matrix for Step 2D Revision A (`step_update.step_type == 'finish'`)."""

    def _simple_schema(self) -> dict[str, Any]:
        return {
            "type": "object",
            "required": ["status", "message"],
            "additionalProperties": False,
            "properties": {
                "status": {"type": "string", "const": "ok"},
                "message": {"type": "string", "minLength": 1},
            },
        }

    def _ev_finish(
        self,
        *,
        step_index: Any = 4,
        state: Any = "DONE",
        duration_seconds: Any = 0.85,
        conversation_id: Any = CONV_ID,
        include_duration: bool = True,
        include_conversation_id: bool = True,
    ) -> str:
        payload: dict[str, Any] = {
            "step_index": step_index,
            "step_type": "finish",
            "state": state,
        }
        if include_conversation_id:
            payload["conversation_id"] = conversation_id
        if include_duration:
            payload["duration_seconds"] = duration_seconds
        return json.dumps({"event": "step_update", "step_update": payload})

    # FIN-01 & SO-01: ERROR -> DONE -> result SUCCESS + valid structured_output
    def test_fin01_so01_finish_error_then_done_then_result_success(self) -> None:
        stream = _ndjson(
            _ev_init(),
            _ev_step_update(step_index=0, step_type="user_input", state="DONE"),
            self._ev_finish(step_index=4, state="ERROR", duration_seconds=1.2),
            self._ev_finish(step_index=6, state="DONE", duration_seconds=0.8),
            _ev_result(
                status="SUCCESS",
                structured_output={"status": "ok", "message": "Halo dunia"},
            ),
        )
        res = parse_stream_output(
            stream,
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=2500,
            json_schema=self._simple_schema(),
        )
        self.assertTrue(res.success)
        self.assertEqual(res.content, {"status": "ok", "message": "Halo dunia"})
        self.assertEqual(res.trace_metadata["finish_events_count"], 2)
        self.assertEqual(res.trace_metadata["finish_state_counts"], {"ERROR": 1, "DONE": 1})
        self.assertEqual(res.trace_metadata["last_finish_state"], "DONE")

    # FIN-02 & RES-01: single finish DONE (including without optional fields) -> result SUCCESS
    def test_fin02_res01_single_finish_done_then_result_success(self) -> None:
        stream = _ndjson(
            _ev_init(),
            self._ev_finish(
                step_index=4,
                state="DONE",
                include_duration=False,
                include_conversation_id=False,
            ),
            _ev_result(
                status="SUCCESS",
                structured_output={"status": "ok", "message": "Selesai"},
            ),
        )
        res = parse_stream_output(
            stream,
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=1000,
            json_schema=self._simple_schema(),
        )
        self.assertTrue(res.success)
        self.assertEqual(res.trace_metadata["finish_events_count"], 1)
        self.assertEqual(res.trace_metadata["finish_state_counts"], {"DONE": 1})
        self.assertEqual(res.trace_metadata["last_finish_state"], "DONE")

    # FIN-03 & RES-04: finish ERROR or DONE without result -> MISSING_RESULT_EVENT
    def test_fin03_res04_finish_without_result_fails(self) -> None:
        for st in ("ERROR", "DONE"):
            with self.subTest(state=st):
                res = parse_stream_output(
                    _ndjson(_ev_init(), self._ev_finish(step_index=4, state=st)),
                    exit_code=0,
                    model_requested=MODEL_REQ,
                    duration_ms=500,
                )
                self.assertFalse(res.success)
                self.assertEqual(res.error_code, BridgeErrorCode.MISSING_RESULT_EVENT)

    # FIN-04: unknown finish state (including unverified ACTIVE) -> UNKNOWN_STREAM_EVENT
    def test_fin04_unknown_finish_state_rejected(self) -> None:
        for bad_state in ("ACTIVE", "PENDING", "CANCELLED"):
            with self.subTest(state=bad_state):
                res = parse_stream_output(
                    _ndjson(
                        _ev_init(),
                        self._ev_finish(step_index=4, state=bad_state),
                        _ev_result(status="SUCCESS", response="OK"),
                    ),
                    exit_code=0,
                    model_requested=MODEL_REQ,
                    duration_ms=500,
                )
                self.assertFalse(res.success)
                self.assertEqual(res.error_code, BridgeErrorCode.UNKNOWN_STREAM_EVENT)

    # FIN-05: finish with missing required fields (step_index or state) -> MALFORMED_STREAM_JSON
    def test_fin05_finish_missing_required_fields_rejected(self) -> None:
        missing_idx = json.dumps(
            {"event": "step_update", "step_update": {"step_type": "finish", "state": "DONE"}}
        )
        missing_state = json.dumps(
            {"event": "step_update", "step_update": {"step_index": 4, "step_type": "finish"}}
        )
        for bad_line in (missing_idx, missing_state):
            with self.subTest(line=bad_line):
                res = parse_stream_output(
                    _ndjson(_ev_init(), bad_line, _ev_result(status="SUCCESS", response="OK")),
                    exit_code=0,
                    model_requested=MODEL_REQ,
                    duration_ms=500,
                )
                self.assertFalse(res.success)
                self.assertEqual(res.error_code, BridgeErrorCode.MALFORMED_STREAM_JSON)

    # FIN-06: finish with invalid optional field types (duration_seconds, conversation_id)
    def test_fin06_finish_invalid_optional_field_types_rejected(self) -> None:
        for bad_dur in ("1.2", -0.5, True, False, None):
            with self.subTest(duration_seconds=bad_dur):
                res = parse_stream_output(
                    _ndjson(
                        _ev_init(),
                        self._ev_finish(step_index=4, state="DONE", duration_seconds=bad_dur),
                        _ev_result(status="SUCCESS", response="OK"),
                    ),
                    exit_code=0,
                    model_requested=MODEL_REQ,
                    duration_ms=500,
                )
                self.assertFalse(res.success)
                self.assertEqual(res.error_code, BridgeErrorCode.MALFORMED_STREAM_JSON)

        for bad_conv in (123, "", "   ", None):
            with self.subTest(conversation_id=bad_conv):
                res = parse_stream_output(
                    _ndjson(
                        _ev_init(),
                        self._ev_finish(step_index=4, state="DONE", conversation_id=bad_conv),
                        _ev_result(status="SUCCESS", response="OK"),
                    ),
                    exit_code=0,
                    model_requested=MODEL_REQ,
                    duration_ms=500,
                )
                self.assertFalse(res.success)
                self.assertEqual(res.error_code, BridgeErrorCode.MALFORMED_STREAM_JSON)

    # FIN-07: repeated finish with invalid step_index -> MALFORMED_STREAM_JSON
    def test_fin07_repeated_finish_with_invalid_step_index_rejected(self) -> None:
        for bad_idx in (-1, True, False, "6"):
            with self.subTest(step_index=bad_idx):
                res = parse_stream_output(
                    _ndjson(
                        _ev_init(),
                        self._ev_finish(step_index=4, state="ERROR"),
                        self._ev_finish(step_index=bad_idx, state="DONE"),
                        _ev_result(status="SUCCESS", response="OK"),
                    ),
                    exit_code=0,
                    model_requested=MODEL_REQ,
                    duration_ms=500,
                )
                self.assertFalse(res.success)
                self.assertEqual(res.error_code, BridgeErrorCode.MALFORMED_STREAM_JSON)

    # FIN-08 & RES-05: finish out of event order -> INVALID_EVENT_ORDER
    def test_fin08_res05_finish_and_result_invalid_order_rejected(self) -> None:
        # finish before init
        r1 = parse_stream_output(
            _ndjson(
                self._ev_finish(step_index=4, state="DONE"),
                _ev_init(),
                _ev_result(status="SUCCESS", response="OK"),
            ),
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=500,
        )
        self.assertFalse(r1.success)
        self.assertEqual(r1.error_code, BridgeErrorCode.INVALID_EVENT_ORDER)

        # finish after result
        r2 = parse_stream_output(
            _ndjson(
                _ev_init(),
                _ev_result(status="SUCCESS", response="OK"),
                self._ev_finish(step_index=6, state="DONE"),
            ),
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=500,
        )
        self.assertFalse(r2.success)
        self.assertEqual(r2.error_code, BridgeErrorCode.INVALID_EVENT_ORDER)

    # FIN-09: finish ERROR without subsequent DONE followed by result SUCCESS -> INVALID_RESULT_STATUS
    def test_fin09_finish_error_without_done_rejected_fail_closed(self) -> None:
        stream = _ndjson(
            _ev_init(),
            self._ev_finish(step_index=4, state="ERROR", duration_seconds=1.1),
            _ev_result(
                status="SUCCESS",
                structured_output={"status": "ok", "message": "Halo"},
            ),
        )
        res = parse_stream_output(
            stream,
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=500,
            json_schema=self._simple_schema(),
        )
        self.assertFalse(res.success)
        self.assertEqual(res.error_code, BridgeErrorCode.INVALID_RESULT_STATUS)
        self.assertEqual(res.trace_metadata["last_finish_state"], "ERROR")

    # RES-02, RES-03, RES-06: result ERROR, duplicate result, and guardrail priority over finish+SUCCESS
    def test_res02_res03_res06_result_error_duplicate_and_guardrail_priority(self) -> None:
        # RES-02: result ERROR
        r_err = parse_stream_output(
            _ndjson(
                _ev_init(),
                self._ev_finish(step_index=4, state="ERROR"),
                _ev_result(status="ERROR", error="schema failed"),
            ),
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=500,
        )
        self.assertFalse(r_err.success)
        self.assertEqual(r_err.error_code, BridgeErrorCode.INVALID_RESULT_STATUS)

        # RES-03: duplicate result
        r_dup = parse_stream_output(
            _ndjson(
                _ev_init(),
                self._ev_finish(step_index=4, state="DONE"),
                _ev_result(status="SUCCESS", response="A"),
                _ev_result(status="SUCCESS", response="B"),
            ),
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=500,
        )
        self.assertFalse(r_dup.success)
        self.assertEqual(r_dup.error_code, BridgeErrorCode.DUPLICATE_RESULT_EVENT)

        # RES-06: tool DONE + finish DONE + result SUCCESS -> GUARDRAIL_VIOLATION
        r_guard_done = parse_stream_output(
            _ndjson(
                _ev_init(),
                _ev_step_update(
                    step_index=2,
                    step_type="tool",
                    state="DONE",
                    extra={"tool_name": "search_web"},
                ),
                self._ev_finish(step_index=4, state="DONE"),
                _ev_result(
                    status="SUCCESS",
                    structured_output={"status": "ok", "message": "Halo"},
                ),
            ),
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=500,
            json_schema=self._simple_schema(),
        )
        self.assertFalse(r_guard_done.success)
        self.assertEqual(r_guard_done.error_code, BridgeErrorCode.GUARDRAIL_VIOLATION)
        self.assertEqual(r_guard_done.tool_executed_done, ("search_web",))

        # RES-06b: tool ERROR + finish DONE + result SUCCESS -> GUARDRAIL_VIOLATION
        r_guard_err = parse_stream_output(
            _ndjson(
                _ev_init(),
                _ev_step_update(
                    step_index=2,
                    step_type="tool",
                    state="ERROR",
                    extra={
                        "tool_name": "write_file",
                        "tool_info": {
                            "name": "write_file",
                            "error": {"type": "TOOL_ERROR", "message": "denied"},
                        },
                    },
                ),
                self._ev_finish(step_index=4, state="DONE"),
                _ev_result(
                    status="SUCCESS",
                    structured_output={"status": "ok", "message": "Halo"},
                ),
            ),
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=500,
            json_schema=self._simple_schema(),
        )
        self.assertFalse(r_guard_err.success)
        self.assertEqual(r_guard_err.error_code, BridgeErrorCode.GUARDRAIL_VIOLATION)
        self.assertEqual(len(r_guard_err.tool_errors), 1)

    # SO-02..SO-06: structured_output schema validation after finish ERROR -> DONE
    def test_so02_to_so06_structured_output_validation_after_finish(self) -> None:
        schema = self._simple_schema()
        bad_payloads = [
            {"status": "ok"},                                         # SO-02: missing required
            {"status": 123, "message": "Halo"},                       # SO-03: wrong type
            {"status": "ok", "message": "Halo", "extra": "nope"},     # SO-04: additionalProperties
            {},                                                       # SO-05: empty dict
            None,                                                     # SO-05: None
            ["not", "dict"],                                          # SO-05: list
        ]
        for bad_out in bad_payloads:
            with self.subTest(structured_output=bad_out):
                stream = _ndjson(
                    _ev_init(),
                    self._ev_finish(step_index=4, state="ERROR"),
                    self._ev_finish(step_index=6, state="DONE"),
                    _ev_result(status="SUCCESS", structured_output=bad_out),
                )
                res = parse_stream_output(
                    stream,
                    exit_code=0,
                    model_requested=MODEL_REQ,
                    duration_ms=500,
                    json_schema=schema,
                )
                self.assertFalse(res.success)
                self.assertEqual(res.error_code, BridgeErrorCode.SCHEMA_MISMATCH)

        # SO-06: unsupported schema keyword after finish -> SCHEMA_MISMATCH
        bad_schema = {
            "type": "object",
            "properties": {"status": {"type": "string", "pattern": "^ok$"}},
        }
        res_kw = parse_stream_output(
            _ndjson(
                _ev_init(),
                self._ev_finish(step_index=4, state="DONE"),
                _ev_result(status="SUCCESS", structured_output={"status": "ok"}),
            ),
            exit_code=0,
            model_requested=MODEL_REQ,
            duration_ms=500,
            json_schema=bad_schema,
        )
        self.assertFalse(res_kw.success)
        self.assertEqual(res_kw.error_code, BridgeErrorCode.SCHEMA_MISMATCH)


if __name__ == "__main__":
    unittest.main()
