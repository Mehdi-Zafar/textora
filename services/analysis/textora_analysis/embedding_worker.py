import json
import os
import sys
from pathlib import Path

from .embeddings import SELECTED_MODEL, CpuEmbedder
from .worker_limits import configure_worker

MAX_EMBED_BODY = 64 * 1024


def embed(data: bytes, directory: Path) -> dict:
    if len(data) > MAX_EMBED_BODY:
        return {"status": "limit"}
    try:
        body = json.loads(data)
        if not isinstance(body, dict) or set(body) != {"passages"}:
            return {"status": "invalid"}
        passages = body["passages"]
        if not isinstance(passages, list) or not all(isinstance(text, str) for text in passages):
            return {"status": "invalid"}
        for text in passages:
            text.encode("utf-8")
    except (ValueError, RecursionError):
        return {"status": "invalid"}
    try:
        model = CpuEmbedder(SELECTED_MODEL, directory)
    except (ImportError, OSError, RuntimeError, ValueError):
        return {"status": "unavailable"}
    try:
        return {
            "profile": f"{SELECTED_MODEL}@{model.pin['revision']}/windows-v1",
            "passages": model.embed_prefixes(passages),
        }
    except ValueError:
        return {"status": "invalid"}


if __name__ == "__main__":
    os.environ.update(OPENBLAS_NUM_THREADS="1", OMP_NUM_THREADS="1", TOKENIZERS_PARALLELISM="false")
    configure_worker(memory_mib=1536)
    print(json.dumps(embed(sys.stdin.buffer.read(MAX_EMBED_BODY + 1), Path(sys.argv[1]))))
