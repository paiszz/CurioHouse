"""Secret-redacting logging utilities for the CurioHouse worker."""

from __future__ import annotations

import logging
import re
from typing import Iterable

_SECRET_PATTERNS = (
    re.compile(r"sb_secret_[A-Za-z0-9_\-]+"),
    re.compile(r"eyJ[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+"),
    re.compile(r"(?i)\bbearer\s+\S+"),
    re.compile(r"(?i)(apikey|authorization|secret|token)\s*[:=]\s*\S+"),
)


def redact_secrets(message: str, extra_secrets: Iterable[str] = ()) -> str:
    """Scrubs known secret patterns and explicit secret strings from log text."""
    sanitized = str(message)
    for secret in extra_secrets:
        if secret and len(secret) >= 6:
            sanitized = sanitized.replace(secret, "[REDACTED]")
    for pattern in _SECRET_PATTERNS:
        sanitized = pattern.sub("[REDACTED]", sanitized)
    return sanitized


class SecretRedactingFilter(logging.Filter):
    """Logging filter ensuring credentials never leak into worker logs."""

    def __init__(self, secrets: Iterable[str] = ()) -> None:
        super().__init__()
        self._secrets = tuple(s for s in secrets if s and len(s) >= 6)

    def filter(self, record: logging.LogRecord) -> bool:
        rendered = record.getMessage()
        record.msg = redact_secrets(rendered, self._secrets)
        record.args = ()
        return True


def configure_worker_logger(
    name: str = "curiohouse.worker",
    level: int = logging.INFO,
    secrets: Iterable[str] = (),
) -> logging.Logger:
    logger = logging.getLogger(name)
    logger.setLevel(level)
    if not logger.handlers:
        handler = logging.StreamHandler()
        formatter = logging.Formatter(
            "%(asctime)s [%(levelname)s] %(name)s: %(message)s"
        )
        handler.setFormatter(formatter)
        logger.addHandler(handler)
    logger.filters.clear()
    logger.addFilter(SecretRedactingFilter(secrets))
    return logger
