"""Evaluate H04 with a frozen calibration plan and independently reviewed cohorts."""

import argparse
import hashlib
import json
import math
import os
import platform
import re
import sys
import unicodedata
from collections import Counter, defaultdict
from importlib.metadata import version
from pathlib import Path
from random import Random
from statistics import median
from time import perf_counter

from benchmark_ai_assessment import candidate_manifest
from benchmark_similarity import cpu_affinity, peak_rss_bytes

from textora_analysis.assessment import assess, decide

PROTOCOL = "h04-v1"
SEED = 20261220
DOMAINS = ("humanities", "social-science", "natural-science")
BACKGROUNDS = ("first-language", "additional-language", "unknown")
PRIMARY = ("human", "generated")
CONTROLS = ("short-text", "unsupported-language")
CLASSES = (*PRIMARY, "mixed", *CONTROLS)
GRID = tuple(step / 20 for step in range(1, 20))
DEFAULT_OUTPUT = Path("test-results/h04-evaluation.json")


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def engine_digest() -> str:
    package = Path(__file__).with_name("textora_analysis")
    modules = [
        Path(__file__),
        *(
            package / name
            for name in ("assessment.py", "citations.py", "preprocess.py", "writing.py")
        ),
    ]
    return digest("".join(digest(module.read_bytes()) for module in modules).encode("ascii"))


def read_pinned(path: Path, expected: str):
    with path.open("rb") as stream:
        data = stream.read(32 * 1024 * 1024 + 1)
    if len(data) > 32 * 1024 * 1024 or digest(data) != expected.lower():
        raise ValueError("Evaluation input does not match the frozen SHA-256")
    return json.loads(data)


def identifier(value):
    if not isinstance(value, str) or not re.fullmatch(r"[a-zA-Z0-9._:-]{1,128}", value):
        raise ValueError("Invalid evaluation identifier")
    return value


def corpus(path: Path, expected: str, split: str):
    data = read_pinned(path, expected)
    if data["protocol"] != PROTOCOL or data["split"] != split or data["seed"] != SEED:
        raise ValueError("Mismatched evaluation cohort")
    review = data["review"]
    identifier(review["receipt"])
    if not all(
        review[key] is True for key in ("rights", "grouping", "nearDuplicates", "upstreamOverlap")
    ):
        raise ValueError("Evaluation cohort is missing required reviews")
    cases = data["cases"]
    if not isinstance(cases, list) or not 1 <= len(cases) <= 5000:
        raise ValueError("Invalid evaluation cohort size")
    seen_ids, group_labels, seen_text, groups, generators = set(), set(), set(), {}, set()
    for case in cases:
        case_id, group, label = identifier(case["id"]), identifier(case["group"]), case["label"]
        if (
            case_id in seen_ids
            or label not in CLASSES
            or case["domain"] not in DOMAINS
            or case["background"] not in BACKGROUNDS
            or (group, label) in group_labels
        ):
            raise ValueError("Duplicate or invalid evaluation case")
        provenance = case["provenance"]
        identifier(provenance["rightsReceipt"])
        identifier(provenance["originReceipt"])
        if label == "human" and provenance["basis"] != "consented-draft-history":
            raise ValueError("Human gate cases need consent and draft histories")
        if label == "generated":
            if provenance["basis"] != "local-generation-log":
                raise ValueError("Generated gate cases need a generation log")
            generators.add(identifier(case["generatorFamily"]))
        if label == "mixed" and (
            provenance["basis"] != "adjudicated-edit-history"
            or provenance.get("secondReview") is not True
        ):
            raise ValueError("Mixed cases need adjudicated edit histories")
        text = case["text"]
        encoded = text.encode("utf-16-le")
        if (
            not text.strip()
            or len(encoded) > 131_072
            or digest(text.encode("utf-8")) != case["textSha256"]
        ):
            raise ValueError("Invalid evaluation text or text hash")
        exact = digest(
            " ".join(unicodedata.normalize("NFKC", text).casefold().split()).encode("utf-8")
        )
        if exact in seen_text:
            raise ValueError("Duplicate normalized text in evaluation cohort")
        for key in ("writer", "promptFamily", "sourceArticle"):
            if case.get(key) is not None:
                related = f"{key}:{identifier(case[key])}"
                if groups.setdefault(related, group) != group:
                    raise ValueError("Related cases must share a connected group")
        if (label == "human" and not case.get("writer")) or (
            label == "generated" and not case.get("promptFamily")
        ):
            raise ValueError("Missing independent grouping metadata")
        if label == "mixed":
            validate_origins(case["origins"], encoded)
            validate_origins(case["reviewerOrigins"], encoded)
        seen_ids.add(case_id)
        group_labels.add((group, label))
        seen_text.add(exact)
        groups[f"group:{group}"] = group
    return cases, {
        "groups": sorted(groups),
        "textHashes": sorted(seen_text),
        "generators": sorted(generators),
    }


def validate_origins(origins, encoded):
    previous_end = 0
    kinds = set()
    for origin in origins:
        start, end = origin["range"]
        if not 0 <= previous_end <= start < end <= len(encoded) // 2 or origin["label"] not in (
            *PRIMARY,
            "indeterminate",
        ):
            raise ValueError("Invalid mixed origin ranges")
        encoded[2 * start : 2 * end].decode("utf-16-le")
        previous_end = end
        kinds.add(origin["label"])
    if not set(PRIMARY) <= kinds:
        raise ValueError("Mixed origin ranges need both classes")


def wilson_interval(events: int, total: int):
    if not total:
        return None
    z = 1.959963984540054
    p = events / total
    center = p + z * z / (2 * total)
    radius = z * math.sqrt(p * (1 - p) / total + z * z / (4 * total**2))
    scale = 1 + z * z / total
    return [max(0, (center - radius) / scale), min(1, (center + radius) / scale)]


def summarize(cells: Counter):
    human = sum(cells["human", state] for state in ("elevated", "low", "uncertain"))
    generated = sum(cells["generated", state] for state in ("elevated", "low", "uncertain"))
    fp, tp = cells["human", "elevated"], cells["generated", "elevated"]
    fn = generated - tp
    abstained = cells["human", "uncertain"] + cells["generated", "uncertain"]
    fpr = fp / human if human else None
    recall = tp / generated if generated else None
    fpr_interval = wilson_interval(fp, human)
    precision = {}
    for prior in (0.01, 0.05, 0.10, 0.25):
        relevant = fpr is not None and recall is not None
        denominator = recall * prior + fpr * (1 - prior) if relevant else 0
        precision[str(prior)] = recall * prior / denominator if denominator else None
    return {
        "human": human,
        "generated": generated,
        "falsePositives": fp,
        "generatedMisses": fn,
        "falsePositiveRate": fpr,
        "falsePositive95": fpr_interval,
        "falsePositiveUpper95": fpr_interval[1] if fpr_interval else None,
        "recall": recall,
        "recall95": wilson_interval(tp, generated),
        "coverage": 1 - abstained / (human + generated) if human + generated else None,
        "humanCoverage": 1 - cells["human", "uncertain"] / human if human else None,
        "generatedCoverage": 1 - cells["generated", "uncertain"] / generated if generated else None,
        "f1": 2 * tp / (2 * tp + fp + fn) if 2 * tp + fp + fn else None,
        "precisionByPrevalence": precision,
        "confusion": {
            label: {state: cells[label, state] for state in ("low", "elevated", "uncertain")}
            for label in PRIMARY
        },
    }


def primary_metrics(rows, classify):
    return summarize(Counter((row["label"], classify(row["score"])) for row in rows))


def slices(rows, classify, held_out):
    groups = {"overall": rows}
    groups.update(
        {f"domain:{key}": [row for row in rows if row["domain"] == key] for key in DOMAINS}
    )
    groups.update(
        {
            f"length:{name}": [row for row in rows if low <= row["tokens"] <= high]
            for name, low, high in (("128-255", 128, 255), ("256-512", 256, 512))
        }
    )
    for background in BACKGROUNDS:
        groups[f"background:{background}"] = [
            row for row in rows if row["label"] == "human" and row["background"] == background
        ]
        for domain in DOMAINS:
            groups[f"intersection:{domain}:{background}"] = [
                row for row in groups[f"background:{background}"] if row["domain"] == domain
            ]
    for family in sorted(held_out):
        groups[f"generator:{family}"] = [
            row for row in rows if row.get("generatorFamily") == family
        ]
    return {group: primary_metrics(items, classify) for group, items in groups.items()}


def failures(metrics, held_out):
    issues = []
    for key, result in metrics.items():
        if key.startswith("intersection:") or key == "background:unknown":
            continue
        overall = key == "overall"
        minimum = 300 if overall else 100
        if not key.startswith("generator:"):
            if result["human"] < minimum:
                issues.append(f"{key}:human-sample")
            elif result["falsePositiveRate"] > (0.02 if overall else 0.05) or result[
                "falsePositiveUpper95"
            ] > (0.05 if overall else 0.10):
                issues.append(f"{key}:false-positive-limit")
        if not key.startswith("background:") and result["generated"] < minimum:
            issues.append(f"{key}:generated-sample")
        if overall:
            if (result["coverage"] or 0) < 0.50:
                issues.append("overall:coverage")
            if (result["recall"] or 0) < 0.60:
                issues.append("overall:recall")
    if held_out is not None and len(held_out) < 2:
        issues.append("holdout:generator-families")
    return issues


def calibrate(rows):
    best = None
    for lower in GRID:
        for upper in GRID:
            if lower >= upper:
                continue
            metrics = slices(rows, lambda score: decide(score, (lower, upper)), ())
            if not failures(metrics, None):
                overall = metrics["overall"]
                ranking = (overall["recall"], overall["coverage"], upper, -lower)
                if best is None or ranking > best[0]:
                    best = (ranking, (lower, upper), metrics)
    return best


def calibration_diagnostics(rows):
    bins = [{"count": 0, "scores": 0.0, "generated": 0} for _ in range(10)]
    loss = 0.0
    for row in rows:
        score, truth = row["score"], int(row["label"] == "generated")
        loss += (score - truth) ** 2
        bucket = bins[min(9, int(score * 10))]
        bucket["count"] += 1
        bucket["scores"] += score
        bucket["generated"] += truth
    return {
        "brier": loss / len(rows) if rows else None,
        "bins": [
            {
                "count": value["count"],
                "meanScore": value["scores"] / value["count"] if value["count"] else None,
                "generatedFraction": value["generated"] / value["count"]
                if value["count"]
                else None,
            }
            for value in bins
        ],
    }


def paired_passage_bootstrap(groups: dict[str, Counter]):
    if not groups:
        return None
    pairs = list(groups.values())
    random = Random(SEED)
    fprs, recalls = [], []
    keys = [(label, state) for label in PRIMARY for state in ("low", "elevated", "uncertain")]
    counts = [tuple(item[key] for key in keys) for item in pairs]
    for _ in range(2000):
        total = [0] * len(keys)
        for _ in counts:
            for index, value in enumerate(random.choice(counts)):
                total[index] += value
        human = sum(total[:3])
        generated = sum(total[3:])
        if human:
            fprs.append(total[1] / human)
        if generated:
            recalls.append(total[4] / generated)

    def interval(values):
        if not values:
            return None
        values.sort()
        return [values[int(0.025 * (len(values) - 1))], values[int(0.975 * (len(values) - 1))]]

    return {"resamples": 2000, "falsePositive95": interval(fprs), "recall95": interval(recalls)}


class TimedModel:
    def __init__(self, model):
        self.model = model
        self.profile = model.profile
        self.tokenizer = self
        self.tokenization = []
        self.inference = []

    def encode(self, text):
        before = perf_counter()
        result = self.model.tokenizer.encode(text)
        self.tokenization.append((perf_counter() - before) * 1000)
        return result

    def classify(self, encoding):
        before = perf_counter()
        result = self.model.classify(encoding)
        self.inference.append((perf_counter() - before) * 1000)
        return result


def outcomes(cases, model):
    for case in cases:
        result = assess({"text": case["text"], "excludedRanges": case["excludedRanges"]}, model)
        yield case, result["passages"]


def evaluate_corpus(cases, model, cutoffs=None):
    rows, ineligible, controls = [], Counter(), defaultdict(Counter)
    extra, mixed = defaultdict(Counter), Counter()
    mixed_documents = Counter()
    for case, passages in outcomes(cases, model):
        label = case["label"]
        scored = [passage for passage in passages if passage["score"] is not None]
        if label in CONTROLS:
            controls[label]["abstained" if not scored else "scored"] += 1
        elif label == "mixed":
            mixed_documents["documents"] += 1
            mixed_documents["withEligiblePassages"] += bool(scored)
            origins = {(tuple(row["range"]), row["label"]) for row in case["origins"]}
            reviewed = {(tuple(row["range"]), row["label"]) for row in case["reviewerOrigins"]}
            mixed_documents["adjudicatedBoundaries"] += len(origins)
            mixed_documents["reviewerBoundaries"] += len(reviewed)
            mixed_documents["exactBoundaryAgreement"] += len(origins & reviewed)
            for passage in passages:
                start, end = passage["range"]
                origin = next(
                    (
                        record["label"]
                        for record in case["origins"]
                        if record["range"][0] <= start and end <= record["range"][1]
                    ),
                    "boundary-or-indeterminate",
                )
                state = (
                    decide(passage["score"], cutoffs)
                    if passage["score"] is not None
                    else "unsupported"
                )
                mixed[f"{origin}:{state}"] += 1
        elif scored:
            rows.append(
                {
                    "label": label,
                    "domain": case["domain"],
                    "background": case["background"],
                    "generatorFamily": case.get("generatorFamily"),
                    "score": scored[0]["score"],
                    "tokens": scored[0]["tokenCount"],
                }
            )
            if cutoffs is not None:
                for passage in scored:
                    extra[case["group"]][label, decide(passage["score"], cutoffs)] += 1
        else:
            ineligible[label] += 1
    return rows, {
        "excludedPrimary": dict(ineligible),
        "controls": {key: dict(value) for key, value in controls.items()},
        "mixedDocuments": dict(mixed_documents),
        "mixedPassages": dict(mixed),
        "dependentPassages": paired_passage_bootstrap(extra),
    }


def runtime(model, cold_ms, cpus):
    def times(values):
        if not values:
            return None
        return {
            "samples": len(values),
            "firstMs": values[0],
            "p50Ms": median(values),
            "p95Ms": sorted(values)[math.ceil(0.95 * len(values)) - 1],
        }

    return {
        "extraction": "pre-extracted corpus",
        "coldLoadMs": cold_ms,
        "peakRssBytes": peak_rss_bytes(),
        "threads": 2,
        "affinityLogicalCpus": cpus,
        "python": sys.version.split()[0],
        "system": platform.platform(),
        "processor": platform.processor(),
        "packages": {name: version(name) for name in ("onnxruntime", "numpy", "tokenizers")},
        "tokenization": times(model.tokenization),
        "inference": times(model.inference),
    }


def evaluate(args):
    if args.stage == "status":
        return {
            "protocol": PROTOCOL,
            "status": "blocked",
            "reason": "independent-corpus-unavailable",
            "releaseEligible": False,
            "independentHoldout": None,
        }

    from textora_analysis.assessment import CpuClassifier

    stage = args.stage
    engine = engine_digest()
    pin = next(item for item in candidate_manifest()["models"] if item["id"] == args.candidate)
    plan = None
    cutoffs = None
    held_out = set()
    if stage == "holdout":
        plan = read_pinned(args.plan, args.plan_sha256)
        if (
            plan["protocol"] != PROTOCOL
            or plan["status"] != "calibrated"
            or plan["model"] != pin
            or plan["engineSha256"] != engine
        ):
            raise ValueError("Mismatched frozen calibration plan")
        lower, upper = plan["cutoffs"]
        if not (lower in GRID and upper in GRID and lower < upper):
            raise ValueError("Invalid frozen operating point")
        cutoffs = (lower, upper)
    cases, keys = corpus(args.corpus, args.corpus_sha256, stage)
    if plan is not None:
        for field in ("groups", "textHashes"):
            if set(plan["cohortKeys"][field]) & set(keys[field]):
                raise ValueError("Calibration and holdout overlap")
        held_out = set(keys["generators"]) - set(plan["cohortKeys"]["generators"])
    cpus = cpu_affinity()
    os.environ["TOKENIZERS_PARALLELISM"] = "false"

    def deny_network(event, _arguments):
        if event.startswith("socket."):
            raise PermissionError

    sys.addaudithook(deny_network)
    before = perf_counter()
    model = TimedModel(CpuClassifier(args.artifacts, pin))
    cold = (perf_counter() - before) * 1000
    rows, diagnostics = evaluate_corpus(cases, model, cutoffs)
    base = {
        "protocol": PROTOCOL,
        "model": pin,
        "engineSha256": engine,
        "corpusSha256": args.corpus_sha256,
        "runtime": runtime(model, cold, cpus),
        "diagnostics": diagnostics,
        "calibrationDiagnostics": calibration_diagnostics(rows),
        "baselines": {
            "alwaysLow": primary_metrics(rows, lambda _: "low"),
            "alwaysAbstain": primary_metrics(rows, lambda _: "uncertain"),
        },
    }
    if stage == "calibration":
        fit = calibrate(rows)
        if not fit:
            return {**base, "status": "no-operating-point", "releaseEligible": False}
        _, thresholds, metrics = fit
        return {
            **base,
            "status": "calibrated",
            "cutoffs": thresholds,
            "cohortKeys": keys,
            "metrics": metrics,
            "releaseEligible": False,
        }
    metrics = slices(rows, lambda score: decide(score, cutoffs), held_out)
    reasons = failures(metrics, held_out)
    if diagnostics["mixedDocuments"].get("documents", 0) < 100:
        reasons.append("holdout:mixed-sample")
    for label in CONTROLS:
        control = diagnostics["controls"].get(label, {})
        if control.get("abstained", 0) < 50 or control.get("scored", 0):
            reasons.append(f"holdout:{label}-controls")
    passed = not reasons and pin["id"] == "tamarillo-tiny-int8"
    return {
        **base,
        "status": "passed" if not reasons else "failed",
        "planSha256": args.plan_sha256,
        "cutoffs": cutoffs,
        "heldOutGenerators": sorted(held_out),
        "metrics": metrics,
        "failures": reasons,
        "releaseEligible": passed,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="stage", required=True)
    status = sub.add_parser("status")
    status.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    for stage in ("calibration", "holdout"):
        command = sub.add_parser(stage)
        command.add_argument("--artifacts", type=Path, required=True)
        command.add_argument("--corpus", type=Path, required=True)
        command.add_argument("--corpus-sha256", required=True)
        command.add_argument(
            "--candidate",
            choices=[entry["id"] for entry in candidate_manifest()["models"]],
            default="tamarillo-tiny-int8",
        )
        command.add_argument("--output", type=Path, required=True)
        if stage == "holdout":
            command.add_argument("--plan", type=Path, required=True)
            command.add_argument("--plan-sha256", required=True)
    args = parser.parse_args()
    try:
        report = evaluate(args)
    except (KeyError, TypeError, ValueError, UnicodeError):
        parser.exit(2, "Evaluation input failed validation.\n")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8", newline="\n"
    )
    print(f"Wrote {args.output}")


if __name__ == "__main__":
    main()
