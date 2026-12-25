import os
from pathlib import Path

import uvicorn

from .app import create_app
from .config import ConfigurationError, load_settings
from .logging import create_logger


def main() -> int:
    try:
        settings = load_settings(os.environ)
    except ConfigurationError as error:
        create_logger().error(
            "service_start_failed",
            extra={"fields": {"code": "INVALID_CONFIGURATION", "fields": error.fields}},
        )
        return 1

    logger = create_logger(settings.log_level)
    logger.info(
        "service_configured", extra={"fields": {"host": settings.host, "port": settings.port}}
    )
    uvicorn.run(
        create_app(
            logger,
            os.environ.get("TEXTORA_ANALYSIS_TOKEN", ""),
            Path(directory).resolve()
            if (directory := os.environ.get("TEXTORA_EMBEDDING_MODEL_DIR"))
            else None,
            Path(assessment).resolve()
            if (assessment := os.environ.get("TEXTORA_AI_ASSESSMENT_MODEL_DIR"))
            else None,
        ),
        host=settings.host,
        port=settings.port,
        access_log=False,
        log_config=None,
        proxy_headers=False,
        server_header=False,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
