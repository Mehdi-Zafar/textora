"""Measure H01 candidate loading and CPU cost with local, pinned artifacts."""

import argparse
import hashlib
import json
import os
import platform
import subprocess
import sys
import time
from datetime import UTC, datetime
from importlib.metadata import version
from pathlib import Path

from benchmark_embeddings import distribution
from benchmark_similarity import cpu_affinity, peak_rss_bytes

from textora_analysis.embeddings import CPU_THREADS, checked_bytes
from textora_analysis.worker_limits import limit_operations

ROOT = Path(__file__).resolve().parents[2]
MANIFEST = ROOT / "tests/fixtures/ai-assessment/h01-models.json"
TOKEN_BUDGETS = (128, 512)
CPU_BUDGET = {"coldLoadMs": 5000, "warm512P95Ms": 500, "peakRssBytes": 1024**3}


def candidate_manifest():
    return json.loads(MANIFEST.read_bytes())


def probe_ids(encoding, length):
    """Prepare exact benchmark lengths with the tokenizer's boundary tokens."""
    if not TOKEN_BUDGETS[0] <= length <= TOKEN_BUDGETS[-1] or length > len(encoding.ids):
        raise ValueError("Unsupported probe length")
    if len(encoding.ids) < 2 or not all(encoding.special_tokens_mask[index] for index in (0, -1)):
        raise ValueError("Probe tokenizer must add opening and closing tokens")
    return [*encoding.ids[: length - 1], encoding.ids[-1]]


def measure(candidate, directory, runs, passage):
    os.environ["TOKENIZERS_PARALLELISM"] = "false"
    cpus = cpu_affinity()
    sys.addaudithook(limit_operations)
    started = time.perf_counter()

    import numpy as np
    import onnxruntime as ort
    from tokenizers import Tokenizer

    ort.disable_telemetry_events()
    tokenizer = Tokenizer.from_str(checked_bytes(directory, candidate["tokenizer"]).decode())
    tokenizer.no_padding()
    tokenizer.no_truncation()
    options = ort.SessionOptions()
    options.intra_op_num_threads = CPU_THREADS
    options.inter_op_num_threads = 1
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    session = ort.InferenceSession(
        checked_bytes(directory, candidate["weights"]),
        sess_options=options,
        providers=["CPUExecutionProvider"],
    )
    session.disable_fallback()
    if session.get_providers() != ["CPUExecutionProvider"] or {
        item.name: item.type for item in session.get_inputs()
    } != {"input_ids": "tensor(int64)", "attention_mask": "tensor(int64)"}:
        raise ValueError("Unexpected classifier provider or inputs")
    loaded = time.perf_counter()
    encoding = tokenizer.encode((passage + " ") * 16)

    def run(ids):
        inputs = np.asarray([ids], dtype=np.int64)
        (logits,) = session.run(
            ["logits"], {"input_ids": inputs, "attention_mask": np.ones_like(inputs)}
        )
        if logits.shape != (1, 2) or not np.isfinite(logits).all():
            raise ValueError("Unexpected classifier output")
        return logits[0]

    workloads = {}
    for length in TOKEN_BUDGETS:
        ids = probe_ids(encoding, length)
        before = time.perf_counter()
        first = run(ids)
        first_ms = (time.perf_counter() - before) * 1000
        samples = []
        difference = 0.0
        for _ in range(runs):
            before = time.perf_counter()
            repeated = run(ids)
            samples.append((time.perf_counter() - before) * 1000)
            difference = max(difference, float(np.max(np.abs(first - repeated))))
        if difference > 1e-5:
            raise ValueError("Repeated classifier logits drifted beyond tolerance")
        workloads[str(length)] = {
            "firstInferenceMs": first_ms,
            "logits": first.tolist(),
            "repeatMaxAbsoluteDifference": difference,
            **distribution(samples),
        }

    cold_ms = (loaded - started) * 1000
    rss = peak_rss_bytes()
    return {
        "candidate": candidate["id"],
        "provider": session.get_providers()[0],
        "affinityLogicalCpus": cpus,
        "onnxIntraOpThreads": CPU_THREADS,
        "assetBytes": candidate["weights"]["bytes"] + candidate["tokenizer"]["bytes"],
        "coldLoadMs": cold_ms,
        "peakRssBytes": rss,
        "workloads": workloads,
        "meetsCpuBudget": (
            cold_ms <= CPU_BUDGET["coldLoadMs"]
            and workloads["512"]["p95Ms"] <= CPU_BUDGET["warm512P95Ms"]
            and 0 < rss <= CPU_BUDGET["peakRssBytes"]
        ),
    }


def main():
    manifest = candidate_manifest()
    candidates = {entry["id"]: entry for entry in manifest["models"]}
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--artifacts", type=Path, required=True)
    parser.add_argument("--runs", type=int, choices=range(1, 101), metavar="1–100", default=30)
    parser.add_argument("--output", type=Path, default=ROOT / "test-results/h01-classifiers.json")
    parser.add_argument("--single-profile", choices=candidates, help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.single_profile:
        result = measure(
            candidates[args.single_profile], args.artifacts, args.runs, manifest["loadProbe"]
        )
        print(json.dumps(result, allow_nan=False))
        return

    measurements = []
    for candidate in candidates:
        child = subprocess.run(
            [
                sys.executable,
                __file__,
                "--single-profile",
                candidate,
                "--artifacts",
                str(args.artifacts.resolve()),
                "--runs",
                str(args.runs),
            ],
            capture_output=True,
            text=True,
            timeout=180,
            check=True,
        )
        measurements.append(json.loads(child.stdout))
    report = {
        "measuredAt": datetime.now(UTC).isoformat(),
        "system": platform.platform(),
        "processor": platform.processor(),
        "python": platform.python_version(),
        "packages": {name: version(name) for name in ("numpy", "onnxruntime", "tokenizers")},
        "manifestSha256": hashlib.sha256(MANIFEST.read_bytes()).hexdigest(),
        "runsPerWorkload": args.runs,
        "cpuBudget": CPU_BUDGET,
        "measurements": measurements,
    }
    args.output.parent.mkdir(exist_ok=True, parents=True)
    args.output.write_text(json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(f"Wrote {args.output}")


if __name__ == "__main__":
    main()
