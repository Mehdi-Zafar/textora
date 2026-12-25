import json
from pathlib import Path
from types import SimpleNamespace

import evaluate_ai_assessment
import pytest
from evaluate_ai_assessment import (
    DOMAINS,
    PROTOCOL,
    SEED,
    calibrate,
    corpus,
    digest,
    evaluate,
    failures,
    read_pinned,
    slices,
    wilson_interval,
)

from textora_analysis.assessment import decide


def cohort():
    return [
        {
            "label": label,
            "domain": domain,
            "background": "first-language" if index % 2 else "additional-language",
            "tokens": 200 if index % 2 else 400,
            "score": 0.1 if label == "human" else 0.9,
        }
        for domain in DOMAINS
        for label in ("human", "generated")
        for index in range(100)
    ]


def test_model_selection_and_slice_false_positive_gate():
    rows = cohort()
    fit = calibrate(rows)
    assert fit[1] == (0.1, 0.9)
    measured = fit[2]["overall"]
    assert measured["falsePositives"] == 0
    assert measured["recall"] == measured["coverage"] == 1
    assert wilson_interval(0, 100)[1] == pytest.approx(0.03699, abs=0.00001)

    for row in rows[:6]:
        row["score"] = 0.95
    results = slices(rows, lambda score: decide(score, fit[1]), ())
    issues = failures(results, None)
    assert "domain:humanities:false-positive-limit" in issues
    assert "overall:false-positive-limit" not in issues


def test_abstentions_count_as_generated_misses():
    rows = cohort()
    for row in rows:
        if row["label"] == "generated":
            row["score"] = 0.5
    report = slices(rows, lambda score: decide(score, (0.2, 0.8)), ())["overall"]
    assert report["generatedMisses"] == 300
    assert report["recall"] == 0
    assert report["coverage"] == 0.5


def test_pinned_review_and_group_validation(tmp_path: Path):
    def row(index):
        text = f"Local fixture case {index}."
        return {
            "id": f"case-{index}",
            "group": f"group-{index}",
            "label": "human",
            "writer": "same-writer",
            "background": "first-language",
            "domain": "humanities",
            "text": text,
            "textSha256": digest(text.encode()),
            "provenance": {
                "rightsReceipt": "fixture-rights",
                "originReceipt": "fixture-origin",
                "basis": "consented-draft-history",
            },
        }

    payload = {
        "protocol": PROTOCOL,
        "split": "calibration",
        "seed": SEED,
        "review": {
            "receipt": "test",
            "rights": True,
            "grouping": True,
            "nearDuplicates": True,
            "upstreamOverlap": True,
        },
        "cases": [row(1), row(2)],
    }
    text = json.dumps(payload).encode()
    manifest = tmp_path / "cases.json"
    manifest.write_bytes(text)
    with pytest.raises(ValueError, match="frozen SHA-256"):
        read_pinned(manifest, "0" * 64)
    with pytest.raises(ValueError, match="connected group"):
        corpus(manifest, digest(text), "calibration")


def test_no_corpus_receipt_withholds_release():
    result = evaluate(SimpleNamespace(stage="status"))
    root = Path(__file__).resolve().parents[3]
    receipt = root / "tests/fixtures/ai-assessment/h04-current.json"
    assert json.loads(receipt.read_bytes()) == result
    assert result["status"] == "blocked"
    assert result["independentHoldout"] is None
    assert result["releaseEligible"] is False


def test_mixed_passages_and_controls_are_separate(monkeypatch):
    origins = [{"range": [0, 200], "label": "human"}, {"range": [200, 400], "label": "generated"}]
    mixed = {"label": "mixed", "origins": origins, "reviewerOrigins": origins}
    short = {"label": "short-text"}
    predictions = [
        (
            mixed,
            [
                {"range": [0, 180], "score": 0.1},
                {"range": [180, 250], "score": 0.5},
                {"range": [250, 400], "score": 0.9},
            ],
        ),
        (short, [{"range": [0, 10], "score": None}]),
    ]
    monkeypatch.setattr(evaluate_ai_assessment, "outcomes", lambda *_: iter(predictions))
    rows, report = evaluate_ai_assessment.evaluate_corpus([], None, (0.2, 0.8))
    assert rows == []
    assert report["mixedDocuments"]["exactBoundaryAgreement"] == 2
    assert report["mixedPassages"] == {
        "human:low": 1,
        "boundary-or-indeterminate:uncertain": 1,
        "generated:elevated": 1,
    }
    assert report["controls"]["short-text"] == {"abstained": 1}
