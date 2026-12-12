"""Extensible job dispatcher for CurioHouse worker (Milestone 2.1 foundation)."""

from __future__ import annotations

import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

from worker.src.errors import PermanentJobError, UnknownJobTypeError
from worker.src.supabase_queue import ClaimedJob


@dataclass(frozen=True)
class JobExecutionContext:
    job: ClaimedJob
    work_dir: Path
    lease_lost_event: threading.Event
    shutdown_event: threading.Event
    log: Callable[[str], None]
    cancel_event: threading.Event = field(default_factory=threading.Event)


JobHandler = Callable[[JobExecutionContext], dict[str, Any]]


def _unimplemented_handler(job_type: str) -> JobHandler:
    def _handler(ctx: JobExecutionContext) -> dict[str, Any]:
        raise PermanentJobError(
            f"Handler for job_type '{job_type}' is not implemented in Milestone 2.1."
        )

    return _handler


class JobDispatcher:
    """Dispatches claimed jobs to registered handlers without spawning shells."""

    def __init__(self, register_default_stubs: bool = True) -> None:
        self._handlers: dict[str, JobHandler] = {}
        if register_default_stubs:
            for jt in ("audio", "render", "yt_dlp", "ai_text"):
                self._handlers[jt] = _unimplemented_handler(jt)

    def register(self, job_type: str, handler: JobHandler) -> None:
        clean = job_type.strip().lower()
        if not clean:
            raise ValueError("job_type must be non-empty.")
        self._handlers[clean] = handler

    def dispatch(self, ctx: JobExecutionContext) -> dict[str, Any]:
        handler = self._handlers.get(ctx.job.job_type)
        if handler is None:
            raise UnknownJobTypeError(f"Unsupported job_type: {ctx.job.job_type}")
        result = handler(ctx)
        if not isinstance(result, dict):
            raise PermanentJobError("Job handler must return a dict result.")
        return result
