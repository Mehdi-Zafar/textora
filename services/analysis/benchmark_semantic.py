"""Evaluate the locked cosine policy on the public PAWS-Wiki test split."""

import argparse
import hashlib
import json
import math
import os
import platform
import statistics
from pathlib import Path
from time import perf_counter

from benchmark_similarity import cpu_affinity, peak_rss_bytes

from textora_analysis.embeddings import CPU_THREADS, SELECTED_MODEL, CpuEmbedder

ROOT = Path(__file__).resolve().parents[2]
POLICY = ROOT / "apps/api/src/semantic-policy.json"
PAWS_REVISION = "161ece9501cf0a11f3e48bd356eaa82de46d6a09"
PAWS_SHA256 = "ae342ff12bb84b84b95f468abf5db6cb7c7bd578271299fe9c99be75b8132f4d"
SAMPLE = "textora-f05-paws-v1"
PER_LABEL = 64
DISTRACTORS = (
    "Press the dotted corner of the envelope flat with the back of a teaspoon.",
    "Align both wooden pegs before turning the drawer face upward on the workbench.",
    "Set the wet measuring cup on a clean towel to keep the cupboard dry.",
    "Peel the green sticker from the jar and place it on the recycling checklist.",
    "Wipe the pencil shavings from the tray and move the eraser to the left compartment.",
    "Mix the blue thread with the spare wool only after sorting the fabric scraps.",
    "Fold the damp cleaning cloth once and hang it over the bottom shelf rail.",
    "Tug the boot laces gently while the hooks on the left side are still loose.",
)


def fixed_cases(rows):
    seen = set()
    counts = [0, 0]
    cases = []
    for row in sorted(
        rows, key=lambda pair: hashlib.sha256(f"{SAMPLE}:{pair['id']}".encode()).digest()
    ):
        pair = [row["sentence1"].strip(), row["sentence2"].strip()]
        normalized = [" ".join(text.casefold().split()) for text in pair]
        label = int(row["label"])
        if (
            counts[label] >= PER_LABEL
            or normalized[0] == normalized[1]
            or any(text in seen for text in normalized)
            or any(
                not 5 <= len(text.split()) or len(text.encode("utf-16-le")) > 1800 for text in pair
            )
        ):
            continue
        seen.update(normalized)
        counts[label] += 1
        distractor = DISTRACTORS[row["id"] % len(DISTRACTORS)]
        cases.append((row["id"], label, pair + [distractor]))
    if counts != [PER_LABEL, PER_LABEL]:
        raise ValueError("The fixed sample requires both sets of labeled pairs")
    return cases


def evaluate(dataset, artifacts):
    import numpy as np
    import pyarrow.parquet as parquet

    if hashlib.sha256(dataset.read_bytes()).hexdigest() != PAWS_SHA256:
        raise ValueError("PAWS-Wiki test data does not match the revision pin")
    policy = json.loads(POLICY.read_bytes())
    rows = parquet.read_table(dataset, columns=["id", "sentence1", "sentence2", "label"])
    cases = fixed_cases(rows.to_pylist())
    cores = cpu_affinity()
    started = perf_counter()
    model = CpuEmbedder(SELECTED_MODEL, artifacts)
    cold_ms = (perf_counter() - started) * 1000
    if policy["profile"] != f"{SELECTED_MODEL}@{model.pin['revision']}/windows-v1":
        raise ValueError("Evaluation and deployed embedding profiles differ")
    model.embed(cases[0][2])
    outputs = []
    latencies = []
    limited = 0
    true_positives = hard_false_positives = unrelated_false_positives = 0
    for row_id, label, passages in cases:
        started = perf_counter()
        embedded = model.embed_prefixes(passages)
        if any(passage["truncated"] for passage in embedded):
            limited += 1
        vectors = np.asarray([passage["vector"] for passage in embedded], dtype=np.float64)
        scores = (vectors[1:] @ vectors[0]) / (
            np.linalg.norm(vectors[1:], axis=1) * np.linalg.norm(vectors[0])
        )
        ordered = sorted(enumerate(scores), key=lambda entry: (-entry[1], entry[0]))
        selected = {
            index for index, score in ordered[: policy["topK"]] if score >= policy["minimumCosine"]
        }
        latencies.append((perf_counter() - started) * 1000)
        true_positives += int(bool(label) and 0 in selected)
        hard_false_positives += int(not label and 0 in selected)
        unrelated_false_positives += int(1 in selected)
        outputs.append(
            {
                "id": row_id,
                "label": label,
                "pairCosine": float(scores[0]),
                "unrelatedCosine": float(scores[1]),
                "pairSelected": 0 in selected,
                "unrelatedSelected": 1 in selected,
            }
        )
    predicted = true_positives + hard_false_positives + unrelated_false_positives
    precision = true_positives / predicted if predicted else 0
    recall = true_positives / PER_LABEL
    return {
        "sample": SAMPLE,
        "datasetRevision": PAWS_REVISION,
        "datasetSha256": PAWS_SHA256,
        "policy": policy,
        "python": platform.python_version(),
        "system": platform.platform(),
        "affinityLogicalCpus": cores,
        "onnxThreads": CPU_THREADS,
        "coldLoadMs": cold_ms,
        "peakRssBytes": peak_rss_bytes(),
        "latencyMs": {
            "p50": statistics.median(latencies),
            "p95": sorted(latencies)[math.ceil(len(latencies) * 0.95) - 1],
            "samples": latencies,
        },
        "queries": len(outputs),
        "coverage": len(outputs) / (2 * PER_LABEL),
        "truncatedQueries": limited,
        "truePositives": true_positives,
        "falseNegatives": PER_LABEL - true_positives,
        "hardFalsePositives": hard_false_positives,
        "unrelatedFalsePositives": unrelated_false_positives,
        "precision": precision,
        "recall": recall,
        "passed": precision >= 0.8 and recall >= 0.6,
        "results": outputs,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", type=Path, required=True)
    parser.add_argument("--artifacts", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    os.environ.update(OPENBLAS_NUM_THREADS="1", OMP_NUM_THREADS="1", TOKENIZERS_PARALLELISM="false")
    result = evaluate(args.dataset, args.artifacts)
    args.output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(
        f"Precision {result['precision']:.1%}, recall {result['recall']:.1%}; "
        f"release gate {'passed' if result['passed'] else 'failed'}"
    )


if __name__ == "__main__":
    main()
