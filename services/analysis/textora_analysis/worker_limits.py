import logging
import os
import sys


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


def configure_worker(memory_mib: int = 512) -> None:
    if sys.platform.startswith("linux"):
        import resource

        limit = memory_mib * 1024**2
        resource.setrlimit(resource.RLIMIT_AS, (limit, limit))
        resource.setrlimit(resource.RLIMIT_CPU, (8, 9))
    logging.disable(logging.CRITICAL)
    sys.addaudithook(limit_operations)
