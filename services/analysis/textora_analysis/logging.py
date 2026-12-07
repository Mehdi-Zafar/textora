import json
import logging
from typing import TextIO


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        level = "warn" if record.levelno == logging.WARNING else record.levelname.lower()
        return json.dumps(
            {
                "service": "textora-analysis",
                "time": int(record.created * 1000),
                "level": level,
                "msg": record.getMessage(),
                **getattr(record, "fields", {}),
            }
        )


def create_logger(level: str = "info", stream: TextIO | None = None) -> logging.Logger:
    logger = logging.Logger("textora-analysis", level=level.upper())
    handler = logging.StreamHandler(stream)
    handler.setFormatter(JsonFormatter())
    logger.addHandler(handler)
    return logger
