"""Fail-closed incremental NDJSON stream parser for Antigravity CLI (Step 2B).

Security & honesty notes:
- Pure Python stdlib; performs zero subprocess execution, file I/O, or network calls.
- Enforces bounded memory (`max_line_bytes`, `max_total_bytes`, `max_events`, and
  bounded tool/error collections) and never stores the raw NDJSON stream or the
  full 60-item `init.tools` array.
- Post-hoc fail-closed audit ONLY: detecting `step_type == "tool"` events (`DONE`,
  `ERROR`, or unclosed `ACTIVE`) rejects the result, but does NOT prevent tool
  execution before it happens (e.g., `search_web` in `agy` v1.5.14).
- JSON Schema validation supports a documented stdlib subset and explicitly
  rejects unsupported keywords (`$ref`, `oneOf`, `pattern`, `format`, etc.) with
  `SCHEMA_MISMATCH`. It is a Worker-side structural gate and does NOT replace
  `web/src/lib/ai/contracts/validators.ts`.
"""

from __future__ import annotations

import codecs
import json
import math
import re
from dataclasses import dataclass
from typing import Any, Mapping

from worker.src.antigravity.types import (
    AntigravityGenerateResult,
    BridgeErrorCode,
    _validate_positive_int,
)

VERIFIED_EVENT_TYPES: frozenset[str] = frozenset({"init", "step_update", "result"})
VERIFIED_STEP_TYPES: frozenset[str] = frozenset({"user_input", "agent_response", "tool", "finish"})
VERIFIED_STEP_STATES: frozenset[str] = frozenset({"ACTIVE", "DONE", "ERROR"})
_VERIFIED_FINISH_STEP_STATES: frozenset[str] = frozenset({"ERROR", "DONE"})

SUPPORTED_JSON_SCHEMA_TYPES: frozenset[str] = frozenset(
    {"null", "boolean", "integer", "number", "string", "object", "array"}
)
SUPPORTED_JSON_SCHEMA_VALIDATION_KEYWORDS: frozenset[str] = frozenset(
    {
        "type",
        "properties",
        "required",
        "additionalProperties",
        "items",
        "minItems",
        "maxItems",
        "minLength",
        "maxLength",
        "minimum",
        "maximum",
        "enum",
        "const",
    }
)
SUPPORTED_JSON_SCHEMA_ANNOTATION_KEYWORDS: frozenset[str] = frozenset(
    {"title", "description"}
)
SUPPORTED_JSON_SCHEMA_KEYWORDS: frozenset[str] = (
    SUPPORTED_JSON_SCHEMA_VALIDATION_KEYWORDS | SUPPORTED_JSON_SCHEMA_ANNOTATION_KEYWORDS
)

_MAX_UNKNOWN_EVENTS_STORED = 20
_VALID_JSON_ESCAPES = frozenset({'"', "\\", "/", "b", "f", "n", "r", "t", "u"})
_HEX_DIGITS = frozenset("0123456789abcdefABCDEF")
_TRUNCATED_UNICODE_ESCAPE_RE = re.compile(r"^\\u[0-9a-fA-F]{0,3}$")
_TRUNCATED_EXPONENT_RE = re.compile(r"^[eE][+-]?$")
_VALID_INT_TOKEN_RE = re.compile(r"(?:^|[\s,:\[])-?(?:0|[1-9]\d*)$")
_VALID_NUM_TOKEN_RE = re.compile(r"(?:^|[\s,:\[])-?(?:0|[1-9]\d*)(?:\.\d+)?$")


@dataclass(frozen=True)
class StreamParserLimits:
    """Bounded memory and storage limits for incremental NDJSON parsing."""

    max_line_bytes: int = 524_288
    max_total_bytes: int = 4_194_304
    max_events: int = 5_000
    max_tool_errors_stored: int = 20
    max_tool_done_stored: int = 20
    max_error_message_chars: int = 500

    def __post_init__(self) -> None:
        _validate_positive_int(self.max_line_bytes, "max_line_bytes")
        _validate_positive_int(self.max_total_bytes, "max_total_bytes")
        _validate_positive_int(self.max_events, "max_events")
        _validate_positive_int(self.max_tool_errors_stored, "max_tool_errors_stored")
        _validate_positive_int(self.max_tool_done_stored, "max_tool_done_stored")
        _validate_positive_int(self.max_error_message_chars, "max_error_message_chars")


@dataclass(frozen=True)
class ParsedStreamSummary:
    """Compact audited facts extracted from an Antigravity CLI `stream-json` stream."""

    init_count: int
    result_count: int
    permission_mode: str | None
    conversation_id: str | None
    model_reported: str | None
    init_tools_count: int | None
    event_counts: Mapping[str, int]
    lines_read: int
    bytes_read: int
    cli_result_status: str | None
    num_turns: int | None
    cli_duration_ms: int | None
    usage: Mapping[str, int] | None
    tool_active_unclosed: tuple[str, ...]
    tool_errors: tuple[dict[str, Any], ...]
    tool_executed_done: tuple[str, ...]
    unknown_events: tuple[str, ...]
    stream_truncated: bool


class _SchemaValidationError(ValueError):
    """Internal error raised when a JSON Schema or instance fails validation."""


def _truncate_text(text: str, max_chars: int) -> str:
    cleaned = text.strip()
    if len(cleaned) <= max_chars:
        return cleaned
    if max_chars <= 3:
        return cleaned[:max_chars]
    return cleaned[: max_chars - 3] + "..."


def _decode_utf8_line(raw_bytes: bytes, *, is_eof: bool) -> tuple[str | None, BridgeErrorCode | None, str | None]:
    """Decodes UTF-8 strictly, distinguishing EOF truncation from invalid UTF-8 bytes."""
    decoder = codecs.getincrementaldecoder("utf-8")(errors="strict")
    try:
        part1 = decoder.decode(raw_bytes, final=False)
    except UnicodeDecodeError:
        return (
            None,
            BridgeErrorCode.MALFORMED_STREAM_JSON,
            "Stream line contains invalid UTF-8 byte sequence.",
        )

    try:
        part2 = decoder.decode(b"", final=True)
    except UnicodeDecodeError:
        if is_eof:
            return (
                None,
                BridgeErrorCode.STREAM_TRUNCATED,
                "Stream ended with a truncated UTF-8 multibyte sequence at EOF.",
            )
        return (
            None,
            BridgeErrorCode.MALFORMED_STREAM_JSON,
            "Stream line contains incomplete UTF-8 byte sequence before newline.",
        )

    return part1 + part2, None, None


def _is_unterminated_string_truncated(text: str, start_quote_pos: int) -> bool:
    """Checks whether an unterminated JSON string starting at `start_quote_pos` is purely truncated at EOF."""
    if start_quote_pos >= len(text) or text[start_quote_pos] != '"':
        return False

    idx = start_quote_pos + 1
    length = len(text)
    while idx < length:
        ch = text[idx]
        if ord(ch) < 0x20:
            # Unescaped control character inside string is malformed JSON, not EOF truncation.
            return False
        if ch == '"':
            # String actually closed before EOF; failure is elsewhere.
            return False
        if ch == "\\":
            idx += 1
            if idx >= length:
                # Backslash right at EOF: genuinely truncated escape.
                return True
            esc = text[idx]
            if esc not in _VALID_JSON_ESCAPES:
                # Illegal escape like \x is malformed JSON even at EOF.
                return False
            if esc == "u":
                hex_slice = text[idx + 1 : idx + 5]
                if any(h not in _HEX_DIGITS for h in hex_slice):
                    return False
                if len(hex_slice) < 4:
                    # Truncated \uXXXX right at EOF.
                    return True
                idx += 4
        idx += 1
    return True


def _classify_eof_json_error(text: str, exc: json.JSONDecodeError) -> BridgeErrorCode:
    """Distinguishes genuine EOF JSON truncation from syntactically malformed JSON.

    Fail-closed policy: any ambiguous failure that does not clearly match a
    verified EOF truncation pattern is classified as `MALFORMED_STREAM_JSON`.
    """
    pos = exc.pos
    length = len(text)
    tail = text[pos:] if 0 <= pos <= length else ""

    # 1. Parser reached the exact end of input (e.g., `{"event":"result"`, `{"a":`, `{"a":[1,2`).
    if tail.strip() == "":
        return BridgeErrorCode.STREAM_TRUNCATED

    # 2. Unterminated string reaching EOF without illegal control chars or escapes.
    if pos < length and text[pos] == '"' and _is_unterminated_string_truncated(text, pos):
        return BridgeErrorCode.STREAM_TRUNCATED

    # 3. Truncated `\uXXXX` escape right at EOF (e.g., `{"a":"\u12`).
    #    Check all three possible `exc.pos` offsets (`\`, `u`, or first hex digit).
    if _TRUNCATED_UNICODE_ESCAPE_RE.match(tail):
        return BridgeErrorCode.STREAM_TRUNCATED
    if pos >= 1 and text[pos - 1] == "\\" and re.match(r"^u[0-9a-fA-F]{0,3}$", tail):
        return BridgeErrorCode.STREAM_TRUNCATED
    if pos >= 2 and text[pos - 2 : pos] == "\\u" and re.match(r"^[0-9a-fA-F]{0,3}$", tail):
        return BridgeErrorCode.STREAM_TRUNCATED

    # 4. Strict prefix of JSON literal (`true`, `false`, `null`) right at EOF.
    for literal in ("true", "false", "null"):
        if literal.startswith(tail) and tail != literal:
            return BridgeErrorCode.STREAM_TRUNCATED

    # 5. Truncated number right at EOF (`-`, `1.`, `1e`, `1e+`, `1.5E-`), while
    #    rejecting invalid leading zeros like `01` as MALFORMED_STREAM_JSON.
    prefix = text[:pos]
    if tail == "-":
        return BridgeErrorCode.STREAM_TRUNCATED
    if tail == "." and _VALID_INT_TOKEN_RE.search(prefix):
        return BridgeErrorCode.STREAM_TRUNCATED
    if _TRUNCATED_EXPONENT_RE.match(tail) and _VALID_NUM_TOKEN_RE.search(prefix):
        return BridgeErrorCode.STREAM_TRUNCATED

    # Default fail-closed: malformed syntax (e.g., `{"event": invalid}`, `01`, extra data, illegal escape).
    return BridgeErrorCode.MALFORMED_STREAM_JSON


def _json_strict_equal(left: Any, right: Any) -> bool:
    """Strict JSON value equality where `bool` never equals `int`/`float`."""
    if isinstance(left, bool) or isinstance(right, bool):
        return type(left) is type(right) and left == right
    if isinstance(left, (int, float)) and isinstance(right, (int, float)):
        return left == right
    if type(left) is not type(right):
        return False
    if isinstance(left, list):
        return len(left) == len(right) and all(
            _json_strict_equal(a, b) for a, b in zip(left, right)
        )
    if isinstance(left, dict):
        if left.keys() != right.keys():
            return False
        return all(_json_strict_equal(left[k], right[k]) for k in left)
    return left == right


def _is_non_negative_int(value: Any) -> bool:
    return not isinstance(value, bool) and isinstance(value, int) and value >= 0


def _is_finite_number(value: Any) -> bool:
    return (
        not isinstance(value, bool)
        and isinstance(value, (int, float))
        and math.isfinite(float(value))
    )


def _validate_schema_node(schema: Any, path: str = "$") -> None:
    """Recursively validates that a JSON Schema uses ONLY supported subset keywords."""
    if not isinstance(schema, Mapping):
        raise _SchemaValidationError(f"Schema at {path} must be a JSON object.")

    for key in schema:
        if not isinstance(key, str) or key not in SUPPORTED_JSON_SCHEMA_KEYWORDS:
            raise _SchemaValidationError(
                f"Unsupported JSON Schema keyword '{key}' at {path}."
            )

    for meta_key in SUPPORTED_JSON_SCHEMA_ANNOTATION_KEYWORDS:
        if meta_key in schema and not isinstance(schema[meta_key], str):
            raise _SchemaValidationError(
                f"Schema keyword '{meta_key}' at {path} must be a string."
            )

    if "type" in schema:
        schema_type = schema["type"]
        if isinstance(schema_type, str):
            if schema_type not in SUPPORTED_JSON_SCHEMA_TYPES:
                raise _SchemaValidationError(
                    f"Unsupported schema type '{schema_type}' at {path}."
                )
        elif isinstance(schema_type, list):
            if not schema_type or any(
                not isinstance(t, str) or t not in SUPPORTED_JSON_SCHEMA_TYPES
                for t in schema_type
            ):
                raise _SchemaValidationError(
                    f"Invalid schema type union at {path}."
                )
        else:
            raise _SchemaValidationError(
                f"Schema 'type' at {path} must be a string or list of strings."
            )

    if "properties" in schema:
        props = schema["properties"]
        if not isinstance(props, Mapping):
            raise _SchemaValidationError(f"Schema 'properties' at {path} must be an object.")
        for prop_name, prop_schema in props.items():
            if not isinstance(prop_name, str):
                raise _SchemaValidationError(f"Property name at {path} must be a string.")
            _validate_schema_node(prop_schema, f"{path}.properties.{prop_name}")

    if "required" in schema:
        req = schema["required"]
        if not isinstance(req, list) or any(not isinstance(item, str) for item in req):
            raise _SchemaValidationError(
                f"Schema 'required' at {path} must be a list of strings."
            )

    if "additionalProperties" in schema:
        add_props = schema["additionalProperties"]
        if isinstance(add_props, bool):
            pass
        elif isinstance(add_props, Mapping):
            _validate_schema_node(add_props, f"{path}.additionalProperties")
        else:
            raise _SchemaValidationError(
                f"Schema 'additionalProperties' at {path} must be a boolean or object."
            )

    if "items" in schema:
        items_schema = schema["items"]
        if not isinstance(items_schema, Mapping):
            raise _SchemaValidationError(
                f"Schema 'items' at {path} must be a single schema object."
            )
        _validate_schema_node(items_schema, f"{path}.items")

    for bound_key in ("minItems", "maxItems", "minLength", "maxLength"):
        if bound_key in schema and not _is_non_negative_int(schema[bound_key]):
            raise _SchemaValidationError(
                f"Schema '{bound_key}' at {path} must be a non-negative integer."
            )

    for num_key in ("minimum", "maximum"):
        if num_key in schema and not _is_finite_number(schema[num_key]):
            raise _SchemaValidationError(
                f"Schema '{num_key}' at {path} must be a finite number."
            )

    if "enum" in schema:
        enum_vals = schema["enum"]
        if not isinstance(enum_vals, list) or len(enum_vals) == 0:
            raise _SchemaValidationError(
                f"Schema 'enum' at {path} must be a non-empty list."
            )


def _matches_json_type(instance: Any, expected_type: str) -> bool:
    if expected_type == "null":
        return instance is None
    if expected_type == "boolean":
        return isinstance(instance, bool)
    if expected_type == "integer":
        return isinstance(instance, int) and not isinstance(instance, bool)
    if expected_type == "number":
        return _is_finite_number(instance)
    if expected_type == "string":
        return isinstance(instance, str)
    if expected_type == "object":
        return isinstance(instance, dict)
    if expected_type == "array":
        return isinstance(instance, list)
    return False


def _validate_instance_against_schema(instance: Any, schema: Mapping[str, Any], path: str = "$") -> None:
    """Validates a parsed JSON value against a pre-validated subset JSON Schema."""
    if "type" in schema:
        expected = schema["type"]
        allowed_types = (expected,) if isinstance(expected, str) else tuple(expected)
        if not any(_matches_json_type(instance, t) for t in allowed_types):
            raise _SchemaValidationError(
                f"Value at {path} does not match expected type {expected!r}."
            )

    if "const" in schema:
        if not _json_strict_equal(instance, schema["const"]):
            raise _SchemaValidationError(f"Value at {path} does not match 'const'.")

    if "enum" in schema:
        if not any(_json_strict_equal(instance, candidate) for candidate in schema["enum"]):
            raise _SchemaValidationError(f"Value at {path} is not in 'enum'.")

    if isinstance(instance, str):
        if "minLength" in schema and len(instance) < schema["minLength"]:
            raise _SchemaValidationError(f"String at {path} is shorter than minLength.")
        if "maxLength" in schema and len(instance) > schema["maxLength"]:
            raise _SchemaValidationError(f"String at {path} exceeds maxLength.")

    if _is_finite_number(instance):
        if "minimum" in schema and instance < schema["minimum"]:
            raise _SchemaValidationError(f"Number at {path} is below minimum.")
        if "maximum" in schema and instance > schema["maximum"]:
            raise _SchemaValidationError(f"Number at {path} exceeds maximum.")

    if isinstance(instance, list):
        if "minItems" in schema and len(instance) < schema["minItems"]:
            raise _SchemaValidationError(f"Array at {path} has fewer items than minItems.")
        if "maxItems" in schema and len(instance) > schema["maxItems"]:
            raise _SchemaValidationError(f"Array at {path} exceeds maxItems.")
        if "items" in schema:
            item_schema = schema["items"]
            for idx, item in enumerate(instance):
                _validate_instance_against_schema(item, item_schema, f"{path}[{idx}]")

    if isinstance(instance, dict):
        if "required" in schema:
            for req_key in schema["required"]:
                if req_key not in instance:
                    raise _SchemaValidationError(
                        f"Missing required property '{req_key}' at {path}."
                    )

        props = schema.get("properties")
        add_props = schema.get("additionalProperties", True)
        for key, value in instance.items():
            if isinstance(props, Mapping) and key in props:
                _validate_instance_against_schema(value, props[key], f"{path}.{key}")
            else:
                if add_props is False:
                    raise _SchemaValidationError(
                        f"Additional property '{key}' is not allowed at {path}."
                    )
                if isinstance(add_props, Mapping):
                    _validate_instance_against_schema(value, add_props, f"{path}.{key}")


def validate_json_schema_subset(instance: Any, schema: Mapping[str, Any]) -> None:
    """Pre-validates schema keywords recursively, then validates `instance`.

    Raises:
        _SchemaValidationError (subclass of ValueError) if schema contains any
        unsupported keyword or if `instance` fails validation.
    """
    _validate_schema_node(schema, "$")
    _validate_instance_against_schema(instance, schema, "$")


class AntigravityStreamParser:
    """Incremental fail-closed NDJSON parser for `agy --output-format stream-json`."""

    def __init__(self, limits: StreamParserLimits | None = None) -> None:
        self._limits = limits or StreamParserLimits()
        self._pending_line = bytearray()
        self._finalized = False

        # Bounded counters and audit facts
        self._bytes_read = 0
        self._lines_read = 0
        self._events_read = 0
        self._event_counts: dict[str, int] = {}

        self._init_count = 0
        self._step_update_count = 0
        self._result_count = 0

        self._permission_mode: str | None = None
        self._permission_mode_invalid = False
        self._conversation_id: str | None = None
        self._model_reported: str | None = None
        self._init_tools_count: int | None = None

        self._cli_result_status: str | None = None
        self._cli_result_response: str | None = None
        self._cli_result_has_structured_output = False
        self._cli_result_structured_output: Any = None
        self._cli_result_duration_ms: int | None = None
        self._cli_result_num_turns: int | None = None
        self._cli_result_usage: dict[str, int] | None = None
        self._cli_result_error: str | None = None

        # Tool tracking (bounded)
        self._active_tools: dict[tuple[int, str], None] = {}
        self._tool_errors: list[dict[str, Any]] = []
        self._tool_errors_total = 0
        self._tool_executed_done: list[str] = []
        self._tool_done_total = 0
        self._agent_response_error = False

        # Finish step tracking (bounded O(1) counters)
        self._finish_events_count = 0
        self._finish_state_counts: dict[str, int] = {}
        self._last_finish_state: str | None = None

        # Protocol anomaly flags
        self._output_too_large_reason: str | None = None
        self._malformed_reason: str | None = None
        self._truncated_reason: str | None = None
        self._unknown_events: list[str] = []
        self._invalid_order_reason: str | None = None

    @property
    def limits(self) -> StreamParserLimits:
        return self._limits

    def _record_output_too_large(self, reason: str) -> None:
        if self._output_too_large_reason is None:
            self._output_too_large_reason = reason

    def _record_malformed(self, reason: str) -> None:
        if self._malformed_reason is None:
            self._malformed_reason = reason

    def _record_truncated(self, reason: str) -> None:
        if self._truncated_reason is None:
            self._truncated_reason = reason

    def _record_unknown_event(self, label: str) -> None:
        if len(self._unknown_events) < _MAX_UNKNOWN_EVENTS_STORED:
            self._unknown_events.append(_truncate_text(label, 120))

    def _record_invalid_order(self, reason: str) -> None:
        if self._invalid_order_reason is None:
            self._invalid_order_reason = reason

    def feed_chunk(self, chunk: bytes) -> None:
        """Feeds raw stdout bytes incrementally without buffering the whole stream."""
        if self._finalized:
            raise RuntimeError("Cannot feed data into a finalized AntigravityStreamParser.")
        if not isinstance(chunk, (bytes, bytearray, memoryview)):
            raise TypeError("chunk must be bytes-like.")
        if not chunk:
            return

        data = bytes(chunk)
        self._bytes_read += len(data)
        if self._bytes_read > self._limits.max_total_bytes:
            self._record_output_too_large(
                f"Total stream size exceeded max_total_bytes ({self._limits.max_total_bytes})."
            )
            self._pending_line.clear()
            return

        if self._output_too_large_reason is not None:
            return

        start = 0
        length = len(data)
        while start < length:
            nl_idx = data.find(b"\n", start)
            if nl_idx == -1:
                remaining = data[start:]
                if len(self._pending_line) + len(remaining) > self._limits.max_line_bytes:
                    self._record_output_too_large(
                        f"Stream line exceeded max_line_bytes ({self._limits.max_line_bytes})."
                    )
                    self._pending_line.clear()
                    return
                self._pending_line.extend(remaining)
                return

            segment = data[start:nl_idx]
            if len(self._pending_line) + len(segment) > self._limits.max_line_bytes:
                self._record_output_too_large(
                    f"Stream line exceeded max_line_bytes ({self._limits.max_line_bytes})."
                )
                self._pending_line.clear()
                return

            if self._pending_line:
                self._pending_line.extend(segment)
                line_bytes = bytes(self._pending_line)
                self._pending_line.clear()
            else:
                line_bytes = segment

            self._process_raw_line_bytes(line_bytes, is_eof=False)
            if self._output_too_large_reason is not None:
                return
            start = nl_idx + 1

    def feed_line(self, line: str | bytes) -> None:
        """Feeds a single complete NDJSON line (with or without trailing newline)."""
        if self._finalized:
            raise RuntimeError("Cannot feed lines into a finalized AntigravityStreamParser.")
        if self._pending_line:
            raise RuntimeError(
                "Cannot call feed_line() while partial bytes are buffered from feed_chunk()."
            )

        if isinstance(line, str):
            raw_bytes = line.encode("utf-8", errors="surrogatepass")
        elif isinstance(line, (bytes, bytearray, memoryview)):
            raw_bytes = bytes(line)
        else:
            raise TypeError("line must be str or bytes.")

        self._bytes_read += len(raw_bytes)
        if self._bytes_read > self._limits.max_total_bytes:
            self._record_output_too_large(
                f"Total stream size exceeded max_total_bytes ({self._limits.max_total_bytes})."
            )
            return

        if self._output_too_large_reason is not None:
            return

        trimmed = raw_bytes[:-1] if raw_bytes.endswith(b"\n") else raw_bytes
        if len(trimmed) > self._limits.max_line_bytes:
            self._record_output_too_large(
                f"Stream line exceeded max_line_bytes ({self._limits.max_line_bytes})."
            )
            return

        self._process_raw_line_bytes(trimmed, is_eof=False)

    def _process_raw_line_bytes(self, raw_bytes: bytes, *, is_eof: bool) -> None:
        if raw_bytes.endswith(b"\r"):
            raw_bytes = raw_bytes[:-1]

        # Pure ASCII whitespace check before decoding (blank lines are ignored safely).
        if not raw_bytes or raw_bytes.strip() == b"":
            return

        decoded, decode_err_code, decode_err_msg = _decode_utf8_line(raw_bytes, is_eof=is_eof)
        if decode_err_code is not None:
            if decode_err_code == BridgeErrorCode.STREAM_TRUNCATED:
                self._record_truncated(decode_err_msg or "Truncated UTF-8 at EOF.")
            else:
                self._record_malformed(decode_err_msg or "Invalid UTF-8 in stream.")
            return

        assert decoded is not None
        stripped = decoded.strip()
        if not stripped:
            return

        self._lines_read += 1

        try:
            parsed = json.loads(stripped)
        except json.JSONDecodeError as exc:
            if is_eof:
                err_code = _classify_eof_json_error(stripped, exc)
                if err_code == BridgeErrorCode.STREAM_TRUNCATED:
                    self._record_truncated("Stream ended with incomplete JSON at EOF.")
                else:
                    self._record_malformed("Final stream line contains malformed JSON syntax.")
            else:
                self._record_malformed("Stream line contains malformed JSON syntax.")
            return

        if not isinstance(parsed, dict):
            self._record_malformed("Stream JSON line must be a JSON object.")
            return

        self._events_read += 1
        if self._events_read > self._limits.max_events:
            self._record_output_too_large(
                f"Stream event count exceeded max_events ({self._limits.max_events})."
            )
            return

        self._handle_event(parsed)

    def _handle_event(self, obj: dict[str, Any]) -> None:
        event_name = obj.get("event")
        if not isinstance(event_name, str) or not event_name.strip():
            self._record_malformed("Stream event missing non-empty string 'event' field.")
            return

        if event_name not in VERIFIED_EVENT_TYPES:
            self._record_unknown_event(event_name)
            return

        self._event_counts[event_name] = self._event_counts.get(event_name, 0) + 1

        if event_name == "init":
            self._handle_init(obj)
        elif event_name == "step_update":
            self._handle_step_update(obj)
        elif event_name == "result":
            self._handle_result(obj)

    def _handle_init(self, obj: dict[str, Any]) -> None:
        if self._step_update_count > 0 or self._result_count > 0:
            self._record_invalid_order("Received 'init' event after session events or 'result'.")
        self._init_count += 1

        payload = obj.get("init")
        if not isinstance(payload, dict):
            self._record_malformed("'init' event payload must be a JSON object.")
            return

        conv_id = obj.get("conversation_id")
        if conv_id is not None and isinstance(conv_id, str) and conv_id.strip() and self._conversation_id is None:
            self._conversation_id = conv_id.strip()

        perm_mode = payload.get("permission_mode")
        if not isinstance(perm_mode, str) or not perm_mode.strip():
            self._permission_mode_invalid = True
        else:
            cleaned_perm = perm_mode.strip()
            if self._permission_mode is None:
                self._permission_mode = cleaned_perm
            if cleaned_perm != "strict":
                self._permission_mode_invalid = True

        model = payload.get("model")
        if model is not None:
            if not isinstance(model, str):
                self._record_malformed("'init.model' must be a string when provided.")
            elif model.strip() and self._model_reported is None:
                self._model_reported = model.strip()

        tools = payload.get("tools")
        if tools is not None:
            if not isinstance(tools, list):
                self._record_malformed("'init.tools' must be a list when provided.")
            elif self._init_tools_count is None:
                # Store only count, never retain the full tool list in memory.
                self._init_tools_count = len(tools)

    def _handle_step_update(self, obj: dict[str, Any]) -> None:
        if self._init_count == 0:
            self._record_invalid_order("Received 'step_update' event before 'init'.")
        if self._result_count > 0:
            self._record_invalid_order("Received 'step_update' event after 'result'.")
        self._step_update_count += 1

        su = obj.get("step_update")
        if not isinstance(su, dict):
            self._record_malformed("'step_update' event payload must be a JSON object.")
            return

        step_index = su.get("step_index")
        if not _is_non_negative_int(step_index):
            self._record_malformed("'step_update.step_index' must be a non-negative integer.")
            return

        step_type = su.get("step_type")
        if not isinstance(step_type, str) or not step_type.strip():
            self._record_malformed("'step_update.step_type' must be a non-empty string.")
            return
        if step_type not in VERIFIED_STEP_TYPES:
            self._record_unknown_event(f"step_update.step_type:{step_type}")
            return

        state = su.get("state")
        if not isinstance(state, str) or not state.strip():
            self._record_malformed("'step_update.state' must be a non-empty string.")
            return
        if state not in VERIFIED_STEP_STATES:
            self._record_unknown_event(f"step_update.state:{state}")
            return

        if "text_delta" in su and not isinstance(su["text_delta"], str):
            self._record_malformed("'step_update.text_delta' must be a string when present.")
            return

        if step_type == "agent_response" and state == "ERROR":
            self._agent_response_error = True

        if step_type == "tool":
            self._handle_tool_step(step_index, state, su)
        elif step_type == "finish":
            self._handle_finish_step(step_index, state, su)

    def _handle_finish_step(self, step_index: int, state: str, su: dict[str, Any]) -> None:
        if state not in _VERIFIED_FINISH_STEP_STATES:
            self._record_unknown_event(f"step_update.finish.state:{state}")
            return

        if "conversation_id" in su:
            conv_id = su["conversation_id"]
            if not isinstance(conv_id, str) or not conv_id.strip():
                self._record_malformed(
                    "'step_update.conversation_id' on 'finish' must be a non-empty string when present."
                )
                return

        if "duration_seconds" in su:
            dur = su["duration_seconds"]
            if not _is_finite_number(dur) or float(dur) < 0.0:
                self._record_malformed(
                    "'step_update.duration_seconds' on 'finish' must be a non-negative finite number when present."
                )
                return

        self._finish_events_count += 1
        self._finish_state_counts[state] = self._finish_state_counts.get(state, 0) + 1
        self._last_finish_state = state

    def _handle_tool_step(self, step_index: int, state: str, su: dict[str, Any]) -> None:
        raw_tool_name = su.get("tool_name")
        if raw_tool_name is not None and (
            not isinstance(raw_tool_name, str) or not raw_tool_name.strip()
        ):
            self._record_malformed("'step_update.tool_name' must be a non-empty string when present.")
            return

        tool_info = su.get("tool_info")
        if tool_info is not None and not isinstance(tool_info, dict):
            self._record_malformed("'step_update.tool_info' must be a JSON object when present.")
            return

        info_tool_name = tool_info.get("name") if isinstance(tool_info, dict) else None
        if info_tool_name is not None and (
            not isinstance(info_tool_name, str) or not info_tool_name.strip()
        ):
            self._record_malformed("'step_update.tool_info.name' must be a non-empty string when present.")
            return

        cleaned_tool_name = raw_tool_name.strip() if isinstance(raw_tool_name, str) else None
        cleaned_info_name = info_tool_name.strip() if isinstance(info_tool_name, str) else None

        if cleaned_tool_name is not None and cleaned_info_name is not None:
            if cleaned_tool_name != cleaned_info_name:
                self._record_malformed(
                    "Inconsistent tool names between 'step_update.tool_name' and 'step_update.tool_info.name'."
                )
                return

        resolved_name = cleaned_tool_name or cleaned_info_name
        if resolved_name is None:
            self._record_malformed("Tool step_update missing 'tool_name' and 'tool_info.name'.")
            return

        key = (step_index, resolved_name)
        if state == "ACTIVE":
            self._active_tools[key] = None
        elif state == "DONE":
            self._active_tools.pop(key, None)
            self._tool_done_total += 1
            if len(self._tool_executed_done) < self._limits.max_tool_done_stored:
                self._tool_executed_done.append(resolved_name)
        elif state == "ERROR":
            self._active_tools.pop(key, None)
            self._tool_errors_total += 1
            if len(self._tool_errors) < self._limits.max_tool_errors_stored:
                err_obj = tool_info.get("error") if isinstance(tool_info, dict) else None
                err_type = "TOOL_ERROR"
                err_msg = "Tool execution error reported."
                if isinstance(err_obj, dict):
                    raw_type = err_obj.get("type")
                    if isinstance(raw_type, str) and raw_type.strip():
                        err_type = _truncate_text(raw_type, 64)
                    raw_msg = err_obj.get("message")
                    if isinstance(raw_msg, str) and raw_msg.strip():
                        err_msg = _truncate_text(raw_msg, self._limits.max_error_message_chars)
                self._tool_errors.append(
                    {
                        "step_index": step_index,
                        "tool_name": resolved_name,
                        "error_type": err_type,
                        "message": err_msg,
                    }
                )

    def _handle_result(self, obj: dict[str, Any]) -> None:
        if self._init_count == 0:
            self._record_invalid_order("Received 'result' event before 'init'.")
        self._result_count += 1

        res = obj.get("result")
        if not isinstance(res, dict):
            self._record_malformed("'result' event payload must be a JSON object.")
            return

        # Retain fields strictly from the first result event.
        if self._result_count > 1:
            return

        conv_id = res.get("conversation_id")
        if conv_id is not None and isinstance(conv_id, str) and conv_id.strip() and self._conversation_id is None:
            self._conversation_id = conv_id.strip()

        status = res.get("status")
        if not isinstance(status, str) or not status.strip():
            self._record_malformed("'result.status' must be a non-empty string.")
            return
        self._cli_result_status = status.strip()

        if "response" in res and res["response"] is not None:
            if not isinstance(res["response"], str):
                self._record_malformed("'result.response' must be a string when present.")
            else:
                self._cli_result_response = res["response"]

        if "structured_output" in res:
            self._cli_result_has_structured_output = True
            self._cli_result_structured_output = res["structured_output"]

        if "duration_seconds" in res and res["duration_seconds"] is not None:
            dur = res["duration_seconds"]
            if not _is_finite_number(dur) or float(dur) < 0.0:
                self._record_malformed("'result.duration_seconds' must be a non-negative finite number.")
            else:
                self._cli_result_duration_ms = int(round(float(dur) * 1000))

        if "num_turns" in res and res["num_turns"] is not None:
            turns = res["num_turns"]
            if not _is_non_negative_int(turns):
                self._record_malformed("'result.num_turns' must be a non-negative integer.")
            else:
                self._cli_result_num_turns = turns

        if "usage" in res and res["usage"] is not None:
            usage = res["usage"]
            if not isinstance(usage, dict):
                self._record_malformed("'result.usage' must be a JSON object.")
            else:
                parsed_usage: dict[str, int] = {}
                for k, v in usage.items():
                    if not isinstance(k, str) or not _is_non_negative_int(v):
                        self._record_malformed("'result.usage' must map strings to non-negative integers.")
                        parsed_usage = {}
                        break
                    parsed_usage[k] = v
                if parsed_usage:
                    self._cli_result_usage = parsed_usage

        if "error" in res and res["error"] is not None:
            if isinstance(res["error"], str):
                self._cli_result_error = _truncate_text(
                    res["error"], self._limits.max_error_message_chars
                )
            else:
                self._cli_result_error = _truncate_text(
                    str(res["error"]), self._limits.max_error_message_chars
                )

    def build_summary(self) -> ParsedStreamSummary:
        """Returns an immutable snapshot of audited facts parsed so far."""
        unclosed = tuple(name for _, name in self._active_tools.keys())
        return ParsedStreamSummary(
            init_count=self._init_count,
            result_count=self._result_count,
            permission_mode=self._permission_mode,
            conversation_id=self._conversation_id,
            model_reported=self._model_reported,
            init_tools_count=self._init_tools_count,
            event_counts=dict(self._event_counts),
            lines_read=self._lines_read,
            bytes_read=self._bytes_read,
            cli_result_status=self._cli_result_status,
            num_turns=self._cli_result_num_turns,
            cli_duration_ms=self._cli_result_duration_ms,
            usage=dict(self._cli_result_usage) if self._cli_result_usage is not None else None,
            tool_active_unclosed=unclosed,
            tool_errors=tuple(dict(item) for item in self._tool_errors),
            tool_executed_done=tuple(self._tool_executed_done),
            unknown_events=tuple(self._unknown_events),
            stream_truncated=self._truncated_reason is not None,
        )

    def finalize(
        self,
        *,
        exit_code: int | None,
        model_requested: str,
        duration_ms: int,
        json_schema: Mapping[str, Any] | None = None,
        stderr_text: str | None = None,
    ) -> AntigravityGenerateResult:
        """Flushes any pending EOF line, runs fail-closed checks, and builds the result."""
        if self._finalized:
            raise RuntimeError("AntigravityStreamParser.finalize() has already been called.")
        self._finalized = True

        if self._pending_line and self._output_too_large_reason is None:
            eof_bytes = bytes(self._pending_line)
            self._pending_line.clear()
            self._process_raw_line_bytes(eof_bytes, is_eof=True)
        else:
            self._pending_line.clear()

        summary = self.build_summary()
        guardrail_reasons: list[str] = []
        if summary.tool_executed_done:
            guardrail_reasons.append("tool_executed_done")
        if summary.tool_errors:
            guardrail_reasons.append("tool_error_detected")
        if summary.tool_active_unclosed:
            guardrail_reasons.append("tool_active_unclosed")
        if self._init_count > 0 and (self._permission_mode_invalid or summary.permission_mode != "strict"):
            guardrail_reasons.append("permission_mode_not_strict")

        trace_metadata: dict[str, Any] = {
            "init_count": summary.init_count,
            "result_count": summary.result_count,
            "permission_mode": summary.permission_mode,
            "conversation_id": summary.conversation_id,
            "init_tools_count": summary.init_tools_count,
            "event_counts": dict(summary.event_counts),
            "lines_read": summary.lines_read,
            "bytes_read": summary.bytes_read,
            "cli_result_status": summary.cli_result_status,
            "num_turns": summary.num_turns,
            "tool_active_unclosed": list(summary.tool_active_unclosed),
            "tool_errors_total": self._tool_errors_total,
            "tool_done_total": self._tool_done_total,
            "finish_events_count": self._finish_events_count,
            "finish_state_counts": dict(self._finish_state_counts),
            "last_finish_state": self._last_finish_state,
            "unknown_events": list(summary.unknown_events),
            "stream_truncated": summary.stream_truncated,
        }
        if guardrail_reasons:
            trace_metadata["guardrail_reasons"] = guardrail_reasons

        def _fail(code: BridgeErrorCode, message: str) -> AntigravityGenerateResult:
            return AntigravityGenerateResult(
                success=False,
                model_requested=model_requested,
                duration_ms=duration_ms,
                content=None,
                model_reported=summary.model_reported,
                cli_duration_ms=summary.cli_duration_ms,
                exit_code=exit_code,
                error_code=code,
                error_message=_truncate_text(message, self._limits.max_error_message_chars),
                usage=summary.usage,
                tool_errors=summary.tool_errors,
                tool_executed_done=summary.tool_executed_done,
                trace_metadata=trace_metadata,
            )

        # 1. Buffer / memory limits
        if self._output_too_large_reason is not None:
            return _fail(BridgeErrorCode.OUTPUT_TOO_LARGE, self._output_too_large_reason)

        # 2. Security guardrails (always takes priority over CLI_ERROR / exit_code != 0)
        if guardrail_reasons:
            return _fail(
                BridgeErrorCode.GUARDRAIL_VIOLATION,
                f"Guardrail violation detected: {', '.join(guardrail_reasons)}.",
            )

        # 3. Stream syntax & truncation integrity
        if self._malformed_reason is not None:
            return _fail(BridgeErrorCode.MALFORMED_STREAM_JSON, self._malformed_reason)
        if self._truncated_reason is not None:
            return _fail(BridgeErrorCode.STREAM_TRUNCATED, self._truncated_reason)

        # 4. Unknown events
        if self._unknown_events:
            return _fail(
                BridgeErrorCode.UNKNOWN_STREAM_EVENT,
                f"Unknown stream event encountered: {self._unknown_events[0]}.",
            )

        # 5. Mandatory init / duplicate init / duplicate result / event ordering / missing result
        if summary.init_count == 0:
            return _fail(
                BridgeErrorCode.MISSING_INIT_EVENT,
                "Stream did not contain a valid 'init' event.",
            )
        if summary.init_count > 1:
            return _fail(
                BridgeErrorCode.DUPLICATE_INIT_EVENT,
                f"Stream contained {summary.init_count} 'init' events (expected exactly 1).",
            )
        if summary.result_count > 1:
            return _fail(
                BridgeErrorCode.DUPLICATE_RESULT_EVENT,
                f"Stream contained {summary.result_count} 'result' events (expected exactly 1).",
            )
        if self._invalid_order_reason is not None:
            return _fail(BridgeErrorCode.INVALID_EVENT_ORDER, self._invalid_order_reason)
        if summary.result_count == 0:
            return _fail(
                BridgeErrorCode.MISSING_RESULT_EVENT,
                "Stream ended without a 'result' event.",
            )

        # 6. Process / CLI status (exit_code == 0 alone is never sufficient)
        if _is_cli_timeout(exit_code, self._cli_result_error, stderr_text):
            return _fail(
                BridgeErrorCode.CLI_TIMEOUT,
                self._cli_result_error or "Antigravity CLI timed out (DEADLINE_EXCEEDED).",
            )
        if summary.cli_result_status != "SUCCESS":
            return _fail(
                BridgeErrorCode.INVALID_RESULT_STATUS,
                self._cli_result_error
                or f"CLI result status was '{summary.cli_result_status}' (expected 'SUCCESS').",
            )
        if self._last_finish_state == "ERROR":
            return _fail(
                BridgeErrorCode.INVALID_RESULT_STATUS,
                "Final 'finish' step reported state 'ERROR' without a subsequent 'DONE' before 'result'.",
            )
        if isinstance(exit_code, bool) or exit_code != 0:
            return _fail(
                BridgeErrorCode.CLI_ERROR,
                f"Antigravity CLI exited with non-zero code {exit_code}.",
            )
        if self._agent_response_error:
            return _fail(
                BridgeErrorCode.CLI_ERROR,
                "Agent response step reported state 'ERROR'.",
            )

        # 7. Output contract & JSON Schema validation
        if json_schema is not None:
            try:
                _validate_schema_node(json_schema, "$")
            except _SchemaValidationError as exc:
                return _fail(BridgeErrorCode.SCHEMA_MISMATCH, str(exc))

            if not self._cli_result_has_structured_output:
                return _fail(
                    BridgeErrorCode.SCHEMA_MISMATCH,
                    "Expected 'structured_output' in CLI result when json_schema is set.",
                )
            if not isinstance(self._cli_result_structured_output, dict):
                return _fail(
                    BridgeErrorCode.SCHEMA_MISMATCH,
                    "CLI 'structured_output' must be a JSON object.",
                )
            if len(self._cli_result_structured_output) == 0:
                return _fail(
                    BridgeErrorCode.SCHEMA_MISMATCH,
                    "CLI 'structured_output' must not be an empty JSON object.",
                )

            try:
                _validate_instance_against_schema(
                    self._cli_result_structured_output, json_schema, "$"
                )
            except _SchemaValidationError as exc:
                return _fail(BridgeErrorCode.SCHEMA_MISMATCH, str(exc))

            content: dict[str, Any] | str = self._cli_result_structured_output
        else:
            if not isinstance(self._cli_result_response, str) or not self._cli_result_response.strip():
                return _fail(
                    BridgeErrorCode.INVALID_RESULT_STATUS,
                    "CLI result 'response' is missing or empty.",
                )
            content = self._cli_result_response

        return AntigravityGenerateResult(
            success=True,
            model_requested=model_requested,
            duration_ms=duration_ms,
            content=content,
            model_reported=summary.model_reported,
            cli_duration_ms=summary.cli_duration_ms,
            exit_code=0,
            error_code=None,
            error_message=None,
            usage=summary.usage,
            tool_errors=(),
            tool_executed_done=(),
            trace_metadata=trace_metadata,
        )


def _is_cli_timeout(
    exit_code: int | None,
    result_error: str | None,
    stderr_text: str | None,
) -> bool:
    if not isinstance(exit_code, bool) and exit_code == 3:
        return True
    combined = f"{result_error or ''}\n{stderr_text or ''}".lower()
    return (
        "deadline_exceeded" in combined
        or "print_timeout" in combined
        or "print timeout" in combined
    )


def parse_stream_output(
    stdout: str | bytes,
    *,
    exit_code: int | None,
    model_requested: str,
    duration_ms: int,
    json_schema: Mapping[str, Any] | None = None,
    stderr_text: str | None = None,
    limits: StreamParserLimits | None = None,
) -> AntigravityGenerateResult:
    """Convenience batch wrapper over `AntigravityStreamParser`."""
    parser = AntigravityStreamParser(limits=limits)
    if isinstance(stdout, str):
        raw_bytes = stdout.encode("utf-8", errors="surrogatepass")
    elif isinstance(stdout, (bytes, bytearray, memoryview)):
        raw_bytes = bytes(stdout)
    else:
        raise TypeError("stdout must be str or bytes.")

    parser.feed_chunk(raw_bytes)
    return parser.finalize(
        exit_code=exit_code,
        model_requested=model_requested,
        duration_ms=duration_ms,
        json_schema=json_schema,
        stderr_text=stderr_text,
    )
