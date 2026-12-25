import json
import sys
from collections.abc import Callable

from .exact import MAX_EXACT_BODY, exact_matches, words
from .near_exact import near_exact_matches
from .preprocess import LimitExceeded
from .worker_limits import configure_worker


def validated_text(value: object) -> str:
    if not isinstance(value, str) or "\0" in value:
        raise ValueError
    value.encode("utf-8")
    return value


def compare(data: bytes, match: Callable[[str, str], dict] | None) -> dict:
    try:
        body = json.loads(data)
        if not isinstance(body, dict):
            return {"status": "invalid"}
        if match is None and body.keys() == {"text"}:
            return {
                "wordRanges": [
                    [word.start, word.end] for word in words(validated_text(body["text"]))
                ]
            }
        if match is not None and body.keys() == {"submittedText", "sourceText"}:
            return match(validated_text(body["submittedText"]), validated_text(body["sourceText"]))
        return {"status": "invalid"}
    except (ValueError, RecursionError) as error:
        return {"status": "limit" if isinstance(error, LimitExceeded) else "invalid"}
    except MemoryError:
        return {"status": "limit"}


if __name__ == "__main__":
    match = {"exact": exact_matches, "near-exact": near_exact_matches, "word-ranges": None}[
        sys.argv[1]
    ]
    configure_worker()
    data = sys.stdin.buffer.read(MAX_EXACT_BODY + 1)
    print(json.dumps(compare(data, match) if len(data) <= MAX_EXACT_BODY else {"status": "limit"}))
