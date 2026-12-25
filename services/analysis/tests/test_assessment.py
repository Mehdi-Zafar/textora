import json
import logging
import os
import re
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from benchmark_ai_assessment import candidate_manifest

from textora_analysis.app import create_app
from textora_analysis.assessment import MAX_WINDOWS, MODEL, PROFILE, assess, decide
from textora_analysis.assessment_worker import execute

SENTENCE = "The field team recorded the water temperature and noted how the vegetation changed. "
BODY = {"text": (SENTENCE * 12).strip(), "excludedRanges": []}


class TestClassifier:
    __test__ = False
    profile = PROFILE

    def __init__(self):
        self.tokenizer = self

    def encode(self, text):
        spans = [(0, 0), *(item.span() for item in re.finditer(r"\S+", text)), (0, 0)]
        return SimpleNamespace(ids=list(range(len(spans))), offsets=spans)

    def classify(self, _encoding):
        return 0.65


def original_slice(text, span):
    start, end = span
    return text.encode("utf-16-le")[2 * start : 2 * end].decode("utf-16-le")


def test_pinned_runtime_matches_the_h01_candidate_and_cutoffs_abstain():
    assert MODEL == candidate_manifest()["models"][0]
    assert decide(0.6, None) == "uncertain"
    assert decide(0.2, (0.2, 0.8)) == "low"
    assert decide(0.8, (0.2, 0.8)) == "elevated"


def test_original_offsets_exclude_quotes_marked_ranges_tables_code_and_references():
    prefix = "📚 Cafe\u0301\r\n“Quoted observations”\r\nA | B | C\r\n```\nexcluded code\n```\n"
    text = prefix + BODY["text"] + "\r\n\r\nReferences\r\n[1] A separate source."
    start = len("📚 Cafe\u0301".encode("utf-16-le")) // 2
    outcome = assess({"text": text, "excludedRanges": [[0, start]]}, TestClassifier())
    assert outcome["status"] == "available"
    (row,) = outcome["passages"]
    assert original_slice(text, row["range"]) == BODY["text"]
    assert row["state"] == "uncertain"
    assert row["score"] == 0.65
    assert outcome["coverage"]["scoredUtf16"] == len(BODY["text"])
    assert outcome["coverage"]["reviewedUtf16"] == outcome["coverage"]["totalUtf16"]


def test_short_non_english_unreadable_and_invalid_input_abstain():
    for text, reason in [
        ("The team met.", "short-text"),
        ("これは 日本語 の 文書 です。 " * 50, "unsupported-language"),
        ("\ufffd " + BODY["text"], "damaged-text"),
    ]:
        result = assess({"text": text, "excludedRanges": []}, TestClassifier())
        assert result["status"] == "unsupported"
        assert result["passages"][0]["reason"] == reason
        assert result["passages"][0]["score"] is None
    with pytest.raises(ValueError, match="UTF-16"):
        assess({"text": "📚 text", "excludedRanges": [[1, 2]]}, TestClassifier())
    assert execute(b'{"text":"abc","excludedRanges":[[true,2]]}', Path("missing")) == {
        "status": "invalid"
    }


def test_large_documents_report_truncation_and_never_split_words():
    text = "the a we " * 8000
    outcome = assess({"text": text, "excludedRanges": []}, TestClassifier())
    assert len(outcome["passages"]) == MAX_WINDOWS
    assert outcome["coverage"]["truncated"] is True
    assert outcome["coverage"]["reviewedUtf16"] < outcome["coverage"]["totalUtf16"]
    assert [row["tokenCount"] for row in outcome["passages"]] == [512] * MAX_WINDOWS
    for row in outcome["passages"]:
        assert set(original_slice(text, row["range"]).split()) <= {"the", "a", "we"}


@pytest.mark.anyio
async def test_experimental_route_requires_service_token_and_configuration():
    app = create_app(logging.getLogger("assessment-test"), "dev-token")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        url = "/v1/ai-assessment"
        assert (await client.post(url, json=BODY)).status_code == 401
        headers = {"Authorization": "Bearer dev-token"}
        assert (await client.post(url, json=BODY, headers=headers)).status_code == 503


@pytest.mark.anyio
async def test_real_assessment_passages_in_private_worker():
    artifacts = os.environ.get("TEXTORA_H01_TEST_ARTIFACTS")
    if not artifacts:
        pytest.skip("requires opt-in pinned classifier artifacts")
    app = create_app(
        logging.getLogger("assessment-real"), "dev-token", assessment_directory=Path(artifacts)
    )
    text = "📚 Cafe\u0301. " + (SENTENCE * 90).strip()
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.post(
            "/v1/ai-assessment",
            json={"text": text, "excludedRanges": []},
            headers={"Authorization": "Bearer dev-token"},
        )
    assert response.status_code == 200, response.text
    result = json.loads(response.content)
    assert result["profile"] == PROFILE
    assert result["status"] == "available"
    assert len(result["passages"]) > 1
    assert original_slice(text, result["passages"][0]["range"]).startswith("📚 Cafe\u0301.")
    scored = [row for row in result["passages"] if row["score"] is not None]
    assert len(scored) > 1
    assert all(
        128 <= row["tokenCount"] <= 512 and 0 <= row["score"] <= 1 and row["state"] == "uncertain"
        for row in scored
    )
