"""CurioHouse Worker `ai_text` package (Milestone 3.5B.3).

Exports the Antigravity CLI `ai_text` job handler and strict output schema
validators aligned 1:1 with `web/src/lib/ai/contracts/validators.ts`.
"""

from worker.src.ai_text.handler import (
    AiTextHandler,
    AntigravityBridgeProtocol,
    DEFAULT_MODEL_SENTINEL,
    DEFAULT_PROVIDER_USED,
    ParsedAiTextSnapshot,
    parse_ai_text_snapshot,
)
from worker.src.ai_text.schemas import (
    ALLOWED_AI_TEXT_AGENTS,
    get_agent_json_schema,
    sanitize_rohan_camera_plan,
    validate_agent_output,
    validate_evelyn_output,
    validate_nolan_output,
    validate_rohan_output,
    validate_tifa_output,
)

__all__ = [
    "ALLOWED_AI_TEXT_AGENTS",
    "AiTextHandler",
    "AntigravityBridgeProtocol",
    "DEFAULT_MODEL_SENTINEL",
    "DEFAULT_PROVIDER_USED",
    "ParsedAiTextSnapshot",
    "get_agent_json_schema",
    "parse_ai_text_snapshot",
    "sanitize_rohan_camera_plan",
    "validate_agent_output",
    "validate_evelyn_output",
    "validate_nolan_output",
    "validate_rohan_output",
    "validate_tifa_output",
]
