"""Evaluate frozen local evidence fixtures and single-job CPU performance."""

import argparse
import ctypes
import hashlib
import json
import math
import os
import platform
import statistics
import subprocess
import sys
import time
from pathlib import Path
from random import Random

from textora_analysis.exact import EXACT_PROFILE, exact_matches, words
from textora_analysis.extraction import extract
from textora_analysis.near_exact import NEAR_EXACT_PROFILE, bigrams, near_exact_matches

CORPUS = Path(__file__).resolve().parents[2] / "tests/fixtures/similarity/corpus.json"
SEED = 71295


def token_positions(span, gaps=()):
    return set(range(*span)).difference(gaps)


def prediction(match, exact):
    start = match["submittedWordStart"]
    if exact:
        length = match["wordCount"]
        return (
            [start, start + length],
            [
                match["sourceWordStart"],
                match["sourceWordStart"] + length,
            ],
            set(range(start, start + length)),
        )
    position = start
    aligned = set()
    for step in match["alignment"]:
        operation, length = step["operation"], step["wordCount"]
        if operation in {"equal", "substitution"}:
            aligned.update(range(position, position + length))
        if operation != "deletion":
            position += length
    source = match["sourceWordStart"]
    return [start, position], [source, source + match["sourceWordCount"]], aligned


def iou(left, right):
    intersection = max(0, min(left[1], right[1]) - max(left[0], right[0]))
    return intersection / (left[1] - left[0] + right[1] - right[0] - intersection)


def passage_hits(guesses, labels):
    # Maximum one-to-one pairing across passages meeting the threshold on both axes.
    assignment = {}

    def assign(guess, seen):
        left, right, _ = guesses[guess]
        for label, gold in enumerate(labels):
            if label in seen or min(iou(left, gold["submitted"]), iou(right, gold["source"])) < 0.5:
                continue
            seen.add(label)
            if label not in assignment or assign(assignment[label], seen):
                assignment[label] = guess
                return True
        return False

    return sum(assign(i, set()) for i in range(len(guesses)))


def counts(guesses, labels):
    predicted = set().union(*(guess[2] for guess in guesses))
    expected = set().union(
        *(token_positions(gold["submitted"], gold.get("submittedOnly", [])) for gold in labels)
    )
    return [len(predicted & expected), len(predicted - expected), len(expected - predicted)]


def metrics(counts):
    tp, fp, fn = counts
    return {
        "precision": tp / (tp + fp) if tp + fp else int(not fn),
        "recall": tp / (tp + fn) if tp + fn else int(not fp),
        "f1": 2 * tp / (2 * tp + fp + fn) if tp + fp + fn else 1,
    }


def add(rows):
    return [sum(row[i] for row in rows) for i in range(3)]


def quality(cases):
    results = []
    for case in cases:
        totals = {
            name: {"tokens": [0, 0, 0], "spans": [0, 0, 0]} for name in ("exact", "nearExact")
        }
        issues = []
        for source in case["sources"]:
            left, right = case["submitted"], source["text"]
            left_words, right_words = words(left), words(right)
            for name, compare in (("exact", exact_matches), ("nearExact", near_exact_matches)):
                outcome = compare(left, right)
                assert not outcome["outputTruncated"] and not outcome.get(
                    "candidateSearchTruncated"
                )
                guesses = []
                for match in outcome["matches"]:
                    left_span, right_span, evidence = prediction(match, name == "exact")
                    for key, original, (start, end), tokens in (
                        ("submitted", left, left_span, left_words),
                        ("source", right, right_span, right_words),
                    ):
                        first, last = tokens[start], tokens[end - 1]
                        assert match[key] == [first.start, last.end]
                        assert original.encode("utf-16-le")[2 * first.start : 2 * last.end].decode(
                            "utf-16-le"
                        )
                    guesses.append((left_span, right_span, evidence))
                labels = source[name]
                tokens = counts(guesses, labels)
                hits = passage_hits(guesses, labels)
                spans = [hits, len(guesses) - hits, len(labels) - hits]
                totals[name]["tokens"] = add([totals[name]["tokens"], tokens])
                totals[name]["spans"] = add([totals[name]["spans"], spans])
                if sum(tokens[1:]) or sum(spans[1:]):
                    issues.append(
                        {"source": source["id"], "type": name, "tokens": tokens, "spans": spans}
                    )
        results.append(
            {
                "id": case["id"],
                "slice": case["slice"],
                "split": case["split"],
                "totals": totals,
                "issues": issues,
            }
        )
    return results


def summarize(results, split):
    rows = [row for row in results if row["split"] == split]
    raw = {}
    random = Random(SEED)
    for category in ("exact", "nearExact"):
        counts_by_document = [row["totals"][category]["tokens"] for row in rows]
        # Include positives and false-positive documents in the macro average.
        measured = [count for count in counts_by_document if any(count)]
        measures = [metrics(count) for count in measured]
        boot = sorted(
            metrics(add(random.choices(counts_by_document, k=len(rows))))["f1"] for _ in range(1000)
        )
        raw[category] = {
            "tokenCounts": add(counts_by_document),
            "tokenMicro": metrics(add(counts_by_document)),
            "documentMacro": {
                key: statistics.mean(row[key] for row in measures)
                for key in ("precision", "recall", "f1")
            },
            "tokenMicroF1CI95": [boot[25], boot[974]],
            "spanCounts": add([row["totals"][category]["spans"] for row in rows]),
            "span": metrics(add([row["totals"][category]["spans"] for row in rows])),
        }
    clean = [row for row in rows if row["slice"] in {"unrelated", "shared-terminology"}]
    raw["cleanDocuments"] = len(clean)
    raw["falsePositiveDocuments"] = sum(bool(row["issues"]) for row in clean)
    return raw


def quality_passes(holdout):
    return (
        holdout["exact"]["tokenMicro"]["precision"] >= 0.95
        and holdout["exact"]["tokenMicro"]["recall"] >= 0.95
        and holdout["nearExact"]["tokenMicro"]["precision"] >= 0.90
        and holdout["nearExact"]["tokenMicro"]["recall"] >= 0.75
        and holdout["falsePositiveDocuments"] == 0
    )


def cpu_affinity():
    if hasattr(os, "sched_getaffinity"):
        cpus = sorted(os.sched_getaffinity(0))[:4]
        os.sched_setaffinity(0, cpus)
        return len(cpus)
    if sys.platform == "win32":
        kernel = ctypes.windll.kernel32
        kernel.GetCurrentProcess.restype = ctypes.c_void_p
        process = ctypes.c_void_p(kernel.GetCurrentProcess())
        available, system = ctypes.c_size_t(), ctypes.c_size_t()
        if kernel.GetProcessAffinityMask(process, ctypes.byref(available), ctypes.byref(system)):
            bits = [i for i in range(ctypes.sizeof(available) * 8) if available.value & (1 << i)][
                :4
            ]
            if kernel.SetProcessAffinityMask(
                process, ctypes.c_size_t(sum(1 << bit for bit in bits))
            ):
                return len(bits)
    return None


def peak_rss_bytes():
    if sys.platform == "win32":
        from ctypes import wintypes

        class Counters(ctypes.Structure):
            _fields_ = [
                ("size", wintypes.DWORD),
                ("faults", wintypes.DWORD),
                *[(f"value{i}", ctypes.c_size_t) for i in range(8)],
            ]

        data = Counters()
        data.size = ctypes.sizeof(data)
        kernel = ctypes.windll.kernel32
        kernel.GetCurrentProcess.restype = ctypes.c_void_p
        if ctypes.windll.psapi.GetProcessMemoryInfo(
            ctypes.c_void_p(kernel.GetCurrentProcess()), ctypes.byref(data), data.size
        ):
            return data.value0
        raise OSError("Could not measure peak working set")
    import resource

    value = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return value if sys.platform == "darwin" else value * 1024


def performance(runs):
    left_words = [f"submission{i}" for i in range(5000)]
    query = " ".join(left_words)
    sources = []
    for number in range(20):
        tokens = [f"source{number}word{i}" for i in range(5000)]
        if number < 10:
            start = 160 * number
            tokens[200:240] = left_words[start : start + 40]
            if number % 2:
                tokens[212] = "edited"
        sources.append(" ".join(tokens))

    def once():
        for source in sources:
            exact_matches(query, source)
            near_exact_matches(query, source)

    start = time.perf_counter()
    subprocess.run(
        [sys.executable, "-B", "-c", "from textora_analysis import exact, near_exact"],
        cwd=Path(__file__).resolve().parent,
        check=True,
    )
    cold_import = time.perf_counter() - start
    start = time.perf_counter()
    assert extract(query.encode(), "text/plain")["status"] == "ready"
    extraction = time.perf_counter() - start
    source_tokens = [word.value for word in words(sources[0])]
    start = time.perf_counter()
    bigrams(source_tokens)
    index = time.perf_counter() - start
    start = time.perf_counter()
    once()
    first_job = time.perf_counter() - start
    durations = []
    for _ in range(runs):
        start = time.perf_counter()
        once()
        durations.append(time.perf_counter() - start)
    return {
        "submittedWords": 5000,
        "sourceWords": [5000] * 20,
        "warmSeconds": durations,
        "coldProcessImportSeconds": cold_import,
        "txtExtractionSeconds": extraction,
        "sourceBigramIndexSeconds": index,
        "firstJobSeconds": first_job,
        "p50Seconds": statistics.median(durations),
        "p95Seconds": sorted(durations)[math.ceil(runs * 0.95) - 1],
        "peakRssBytes": peak_rss_bytes(),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runs", type=int, default=30)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.runs < 0:
        parser.error("runs must be nonnegative")
    affinity = cpu_affinity()
    corpus = CORPUS.read_bytes()
    rows = quality(json.loads(corpus)["cases"])
    development = summarize(rows, "development")
    holdout = summarize(rows, "holdout")
    perf = performance(args.runs) if args.runs else None
    passed = quality_passes(holdout) and (
        perf is None
        or (args.runs >= 30 and perf["p95Seconds"] <= 10 and perf["peakRssBytes"] <= 2**31)
    )
    report = {
        "gatePassed": passed,
        "python": platform.python_version(),
        "system": platform.platform(),
        "processor": platform.processor(),
        "affinityLogicalCpus": affinity,
        "analysisProcesses": 1,
        "corpusSha256": hashlib.sha256(corpus).hexdigest(),
        "engineSha256": {
            name: hashlib.sha256(
                Path(sys.modules[f"textora_analysis.{name}"].__file__).read_bytes()
            ).hexdigest()
            for name in ("exact", "near_exact")
        },
        "profiles": [EXACT_PROFILE, NEAR_EXACT_PROFILE],
        "bootstrapSeed": SEED,
        "development": development,
        "holdout": holdout,
        "cases": rows,
        "performance": perf,
    }
    payload = json.dumps(report, indent=2) + "\n"
    if args.output:
        args.output.write_text(payload, encoding="utf-8")
    print(
        json.dumps(
            {
                "gatePassed": passed,
                "holdout": holdout,
                "performance": {k: v for k, v in perf.items() if k != "warmSeconds"}
                if perf
                else None,
            }
        )
    )
    return 0 if passed else 1


if __name__ == "__main__":
    sys.exit(main())
