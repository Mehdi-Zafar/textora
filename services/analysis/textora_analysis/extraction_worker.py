import json
import sys

from .extraction import JATS, MAX_BYTES, MAX_JATS_BYTES, MAX_RESPONSE_BYTES, extract, outcome
from .worker_limits import configure_worker


def main() -> None:
    configure_worker()
    media_type = sys.argv[1]
    limit = MAX_JATS_BYTES if media_type == JATS else MAX_BYTES
    result = extract(sys.stdin.buffer.read(limit + 1), media_type)
    encoded = json.dumps(result, ensure_ascii=True, separators=(",", ":")).encode("ascii")
    if len(encoded) > MAX_RESPONSE_BYTES:
        encoded = json.dumps(outcome("limit")).encode("ascii")
    sys.stdout.buffer.write(encoded)


if __name__ == "__main__":
    main()
