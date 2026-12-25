import json
import os
import sys
from pathlib import Path

from .assessment import CpuClassifier, assess, assessment_input
from .worker_limits import configure_worker

MAX_ASSESSMENT_BODY = 8 * 1024 * 1024


def execute(data: bytes, directory: Path) -> dict:
    if len(data) > MAX_ASSESSMENT_BODY:
        return {"status": "limit"}
    try:
        body = json.loads(data)
        assessment_input(body)
    except (ValueError, RecursionError):
        return {"status": "invalid"}
    try:
        model = CpuClassifier(directory)
    except Exception:
        return {"status": "unavailable"}
    try:
        return assess(body, model)
    except ValueError:
        return {"status": "invalid"}
    except Exception:
        return {"status": "unavailable"}


if __name__ == "__main__":
    os.environ.update(OPENBLAS_NUM_THREADS="1", OMP_NUM_THREADS="1", TOKENIZERS_PARALLELISM="false")
    configure_worker(memory_mib=1536)
    print(
        json.dumps(
            execute(sys.stdin.buffer.read(MAX_ASSESSMENT_BODY + 1), Path(sys.argv[1])),
            allow_nan=False,
        )
    )
