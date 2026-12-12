"""Single manual entry point for the CurioHouse local Python worker.

Usage (from repository root):
    worker\\.venv\\Scripts\\python -m worker.main
"""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

# Ensure repository root is on sys.path when invoked as `python worker/main.py`
_REPO_ROOT = Path(__file__).resolve().parent.parent
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from worker.src.ai_text.handler import (  # noqa: E402
    AiTextHandler,
    AntigravityBridgeProtocol,
)
from worker.src.config import WorkerConfig  # noqa: E402
from worker.src.dispatcher import JobDispatcher  # noqa: E402
from worker.src.ekko.handler import create_ekko_render_handler  # noqa: E402
from worker.src.logging_utils import configure_worker_logger  # noqa: E402
from worker.src.marika.handler import create_marika_audio_handler  # noqa: E402
from worker.src.poller import WorkerPoller  # noqa: E402
from worker.src.supabase_queue import (  # noqa: E402
    WorkerQueueClient,
    create_supabase_worker_client,
)


def build_worker_dispatcher(
    supabase_client: Any,
    config: WorkerConfig,
    *,
    ai_text_bridge: AntigravityBridgeProtocol | None = None,
) -> JobDispatcher:
    """Builds the production JobDispatcher with Marika (`audio`), Ekko (`render`), AiText (`ai_text`), and `yt_dlp` stub."""
    dispatcher = JobDispatcher(register_default_stubs=True)
    dispatcher.register("audio", create_marika_audio_handler(supabase_client, config))
    dispatcher.register("render", create_ekko_render_handler(supabase_client, config))
    ai_text_handler = AiTextHandler(
        bridge=ai_text_bridge,
        temp_base_dir=config.temp_root,
    )
    dispatcher.register("ai_text", ai_text_handler.handle)
    return dispatcher


def main() -> int:
    worker_dir = Path(__file__).resolve().parent
    env_file = worker_dir / ".env"
    if env_file.exists():
        try:
            from dotenv import load_dotenv

            load_dotenv(dotenv_path=env_file, override=False)
        except ImportError:
            pass

    config = WorkerConfig.from_env(worker_root=worker_dir)
    log_secrets = tuple(
        s for s in (config.supabase_secret_key, config.worker_api_token) if s
    )
    logger = configure_worker_logger(secrets=log_secrets)

    supabase_client = create_supabase_worker_client(
        supabase_url=config.supabase_url,
        supabase_secret_key=config.supabase_secret_key,
    )
    queue = WorkerQueueClient(supabase_client)
    dispatcher = build_worker_dispatcher(supabase_client, config)

    poller = WorkerPoller(
        config=config,
        queue=queue,
        dispatcher=dispatcher,
        logger=logger,
    )
    poller.install_signal_handlers()
    poller.run_forever()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
