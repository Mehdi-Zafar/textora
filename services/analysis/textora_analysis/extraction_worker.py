import json
import logging
import os
import sys

from .extraction import MAX_BYTES, MAX_RESPONSE_BYTES, extract, outcome


def limit_operations(event: str, arguments: tuple) -> None:
    if event.startswith("socket.") or event in {
        "subprocess.Popen",
        "os.system",
        "os.exec",
        "os.spawn",
    }:
        raise PermissionError
    if event == "open" and arguments[2] & (os.O_WRONLY | os.O_RDWR | os.O_CREAT):
        raise PermissionError


def main() -> None:
    if sys.platform.startswith("linux"):
        import resource

        resource.setrlimit(resource.RLIMIT_AS, (512 * 1024**2, 512 * 1024**2))
        resource.setrlimit(resource.RLIMIT_CPU, (8, 9))
    logging.disable(logging.CRITICAL)
    sys.addaudithook(limit_operations)
    result = extract(sys.stdin.buffer.read(MAX_BYTES + 1), sys.argv[1])
    encoded = json.dumps(result, ensure_ascii=True, separators=(",", ":")).encode("ascii")
    if len(encoded) > MAX_RESPONSE_BYTES:
        encoded = json.dumps(outcome("limit")).encode("ascii")
    sys.stdout.buffer.write(encoded)


if __name__ == "__main__":
    main()
