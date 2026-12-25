import logging
import os
import sys

# Python raises these before it changes the file system or starts a process. The hook limits
# mistakes and pure Python exploits. Native code can bypass it, so deployments still need
# process isolation.
BLOCKED_EVENTS = {
    "_winapi.CreateProcess",
    "os.chmod",
    "os.chown",
    "os.exec",
    "os.fork",
    "os.forkpty",
    "os.kill",
    "os.link",
    "os.mkdir",
    "os.posix_spawn",
    "os.remove",
    "os.rename",
    "os.rmdir",
    "os.spawn",
    "os.startfile",
    "os.symlink",
    "os.system",
    "os.truncate",
    "os.utime",
    "pty.spawn",
    "subprocess.Popen",
}


def limit_operations(event: str, arguments: tuple) -> None:
    if event.startswith(("shutil.", "socket.")) or event in BLOCKED_EVENTS:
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
