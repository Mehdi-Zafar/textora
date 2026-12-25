"""Measure pinned, local CPU embedding profiles on original F01 fixtures."""

import argparse
import hashlib
import json
import math
import os
import platform
import statistics
import subprocess
import sys
import time
from datetime import UTC, datetime
from importlib.metadata import version
from pathlib import Path

from benchmark_similarity import cpu_affinity, peak_rss_bytes

from textora_analysis.embeddings import CPU_THREADS, MANIFEST, MAX_BATCH, CpuEmbedder, model_pins

ROOT = Path(__file__).resolve().parents[2]
CORPUS = ROOT / "tests/fixtures/similarity/embedding-feasibility.json"


def distribution(values):
    return {
        "p50Ms": statistics.median(values),
        "p95Ms": sorted(values)[math.ceil(len(values) * 0.95) - 1],
        "samplesMs": values,
    }


def measure(model, directory, runs):
    import numpy as np

    cpu_count = cpu_affinity()
    before = time.perf_counter()
    embedder = CpuEmbedder(model, directory)
    loaded = time.perf_counter()
    cases = json.loads(CORPUS.read_bytes())["cases"]
    first_query = [cases[0]["query"]]
    first = embedder.embed(first_query)
    first_finished = time.perf_counter()
    repeated = embedder.embed(first_query)
    np.testing.assert_allclose(first, repeated, atol=1e-6, rtol=0)
    np.testing.assert_allclose(np.linalg.norm(first, axis=1), 1.0, atol=1e-6, rtol=0)

    quality = []
    for case in cases:
        names = ["related", "hardNegative", "unrelated"]
        vectors = embedder.embed([case["query"], *(case[name] for name in names)])
        scores = (vectors[1:] * vectors[0]).sum(axis=1)
        quality.append({"id": case["id"], **dict(zip(names, map(float, scores), strict=True))})
    other_batch = embedder.embed([*first_query, cases[-1]["unrelated"]])[0]
    drift = float(np.linalg.norm(first[0] - other_batch))

    long_batch = [(cases[index % len(cases)]["related"] + " ") * 24 for index in range(MAX_BATCH)]
    assert all(
        len(item.ids) == embedder.pin["maxTokens"] and sum(item.attention_mask) == len(item.ids)
        for item in embedder.tokenizer.encode_batch(long_batch)
    ), "The stress batch must fill the token budget"
    timings = {}
    for name, passages in (("oneShortPassage", first_query), ("eightFullPassages", long_batch)):
        embedder.embed(passages)
        samples = []
        for _ in range(runs):
            start = time.perf_counter()
            embedder.embed(passages)
            samples.append((time.perf_counter() - start) * 1000)
        timings[name] = distribution(samples)

    return {
        "model": embedder.pin,
        "provider": embedder.session.get_providers()[0],
        "affinityLogicalCpus": cpu_count,
        "onnxIntraOpThreads": CPU_THREADS,
        "coldLoadMs": (loaded - before) * 1000,
        "firstEmbeddingMs": (first_finished - loaded) * 1000,
        "peakRssBytes": peak_rss_bytes(),
        "repeatMaxAbsoluteDifference": float(np.max(np.abs(first - repeated))),
        "batchCompositionL2Difference": drift,
        "relatedAboveUnrelated": sum(row["related"] > row["unrelated"] for row in quality),
        "relatedAboveHardNegative": sum(row["related"] > row["hardNegative"] for row in quality),
        "comparisons": quality,
        "latencies": timings,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--artifacts", type=Path, required=True)
    parser.add_argument("--runs", type=int, choices=range(1, 101), metavar="1–100", default=30)
    parser.add_argument("--output", type=Path, default=ROOT / "test-results/embeddings.json")
    parser.add_argument("--single-profile", choices=model_pins(), help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.single_profile:
        os.environ["TOKENIZERS_PARALLELISM"] = "false"
        print(json.dumps(measure(args.single_profile, args.artifacts, args.runs)))
        return

    def run_child(model):
        start = time.perf_counter()
        result = subprocess.run(
            [
                sys.executable,
                __file__,
                "--single-profile",
                model,
                "--artifacts",
                str(args.artifacts.resolve()),
                "--runs",
                str(args.runs),
            ],
            check=True,
            capture_output=True,
            text=True,
            timeout=180,
        )
        measurement = json.loads(result.stdout)
        measurement["processWallMs"] = (time.perf_counter() - start) * 1000
        return measurement

    measurements = [run_child(profile) for profile in model_pins()]
    report = {
        "measuredAt": datetime.now(UTC).isoformat(),
        "system": platform.platform(),
        "processor": platform.processor(),
        "python": platform.python_version(),
        "packages": {name: version(name) for name in ("numpy", "tokenizers", "onnxruntime")},
        "corpusSha256": hashlib.sha256(CORPUS.read_bytes()).hexdigest(),
        "manifestSha256": hashlib.sha256(MANIFEST.read_bytes()).hexdigest(),
        "runsPerWorkload": args.runs,
        "measurements": measurements,
    }
    args.output.parent.mkdir(exist_ok=True, parents=True)
    args.output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {args.output}")


if __name__ == "__main__":
    main()
