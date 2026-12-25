import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from benchmark_ai_assessment import (
    CPU_BUDGET,
    MANIFEST,
    TOKEN_BUDGETS,
    candidate_manifest,
    probe_ids,
)

from textora_analysis.embeddings import checked_bytes


def test_probe_lengths_keep_the_tokenizer_boundaries():
    encoding = SimpleNamespace(
        ids=[101, *range(1000, 1600), 102], special_tokens_mask=[1] + [0] * 600 + [1]
    )
    for length in TOKEN_BUDGETS:
        ids = probe_ids(encoding, length)
        assert len(ids) == length
        assert ids[0] == 101
        assert ids[-1] == 102
    for length in (127, 513):
        with pytest.raises(ValueError, match="Unsupported probe length"):
            probe_ids(encoding, length)
    encoding.special_tokens_mask[-1] = 0
    with pytest.raises(ValueError, match="opening and closing tokens"):
        probe_ids(encoding, 128)


def test_asset_verification_rejects_equal_size_changes(tmp_path):
    path = tmp_path / "fixture.onnx"
    expected = b"weights"
    path.write_bytes(expected)
    pin = {
        "filename": path.name,
        "path": path.name,
        "bytes": len(expected),
        "sha256": hashlib.sha256(expected).hexdigest(),
    }
    assert checked_bytes(tmp_path, pin) == expected
    path.write_bytes(b"tamper!")
    with pytest.raises(ValueError, match="does not match its pin"):
        checked_bytes(tmp_path, pin)


def test_recorded_cpu_run_matches_the_frozen_profiles():
    report = json.loads(MANIFEST.with_name("h01-cpu-results.json").read_bytes())
    assert hashlib.sha256(MANIFEST.read_bytes()).hexdigest() == report["manifestSha256"]
    assert report["runsPerWorkload"] == 30
    assert report["cpuBudget"] == CPU_BUDGET
    assert [entry["id"] for entry in candidate_manifest()["models"]] == [
        entry["candidate"] for entry in report["measurements"]
    ]
    for entry in report["measurements"]:
        assert entry["provider"] == "CPUExecutionProvider"
        assert entry["affinityLogicalCpus"] == 4
        assert entry["meetsCpuBudget"] is True
        for length in TOKEN_BUDGETS:
            assert len(entry["workloads"][str(length)]["samplesMs"]) == 30


@pytest.mark.parametrize("candidate", [entry["id"] for entry in candidate_manifest()["models"]])
def test_real_candidate_loads_offline(candidate):
    artifacts = os.environ.get("TEXTORA_H01_TEST_ARTIFACTS")
    if not artifacts:
        pytest.skip("requires opt-in pinned classifier artifacts")
    script = Path(__file__).resolve().parents[1] / "benchmark_ai_assessment.py"
    result = subprocess.run(
        [
            sys.executable,
            str(script),
            "--single-profile",
            candidate,
            "--artifacts",
            artifacts,
            "--runs",
            "1",
        ],
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert result.returncode == 0, result.stderr
    report = json.loads(result.stdout)
    assert report["candidate"] == candidate
    assert report["provider"] == "CPUExecutionProvider"
    for length in TOKEN_BUDGETS:
        assert len(report["workloads"][str(length)]["logits"]) == 2
        assert report["workloads"][str(length)]["repeatMaxAbsoluteDifference"] <= 1e-5
