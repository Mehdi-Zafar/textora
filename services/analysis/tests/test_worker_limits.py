import os
import subprocess
import sys
from pathlib import Path

import pytest

SERVICE = Path(__file__).resolve().parents[1]
ATTEMPTS = {
    "create": "open(root + '/new', 'w')",
    "append": "open(root + '/kept', 'a')",
    "directory": "os.mkdir(root + '/new')",
    "rename": "os.rename(root + '/kept', root + '/moved')",
    "replace": "os.replace(root + '/kept', root + '/moved')",
    "remove": "os.remove(root + '/kept')",
    "remove tree": "shutil.rmtree(root)",
    "times": "os.utime(root + '/kept', (0, 0))",
    "mode": "os.chmod(root + '/kept', 0o400)",
    "shell": "os.system('echo started')",
    "process": "subprocess.run([sys.executable, '-c', ''])",
    "connection": "socket.create_connection(('127.0.0.1', 9), 1)",
    "lookup": "socket.getaddrinfo('localhost', 80)",
}


@pytest.mark.parametrize("attempt", ATTEMPTS.values(), ids=ATTEMPTS.keys())
def test_parser_process_cannot_change_files_start_processes_or_connect(attempt, tmp_path):
    kept = tmp_path / "kept"
    kept.write_text("private")
    before = kept.stat().st_mtime_ns
    program = (
        "import os, shutil, socket, subprocess, sys\n"
        "from textora_analysis.worker_limits import configure_worker\n"
        "root = sys.argv[1]\n"
        "configure_worker()\n"
        f"try:\n    {attempt}\n"
        "except PermissionError:\n    print('blocked')\n"
    )
    result = subprocess.run(
        [sys.executable, "-B", "-c", program, str(tmp_path)],
        cwd=SERVICE,
        env={key: os.environ[key] for key in ("SYSTEMROOT", "WINDIR") if key in os.environ},
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert result.stdout == "blocked\n", result.stderr
    assert [path.name for path in tmp_path.iterdir()] == ["kept"]
    assert kept.read_text() == "private"
    assert kept.stat().st_mtime_ns == before
