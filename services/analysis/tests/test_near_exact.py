import io
import unittest

import pytest
from httpx import ASGITransport, AsyncClient

from textora_analysis import near_exact
from textora_analysis.app import create_app
from textora_analysis.exact import words
from textora_analysis.logging import create_logger
from textora_analysis.preprocess import MAX_WORDS

SOURCE = "Coastal researchers carefully measure winter tides beside the bridge every morning"


@pytest.mark.parametrize(
    ("variant", "operation", "distance"),
    [
        ("spring tides", "substitution", 1),
        ("late winter tides", "insertion", 1),
        ("tides", "deletion", 1),
        ("tides winter", "insertion", 2),
    ],
)
def test_minor_edits_are_localized_to_original_passages(variant, operation, distance):
    submitted = SOURCE.replace("winter tides", variant)
    result = near_exact.near_exact_matches(
        f"Start. {submitted}. Ending.", f"Before. {SOURCE}. After."
    )
    assert not result["candidateSearchTruncated"]
    assert not result["outputTruncated"]
    (match,) = result["matches"]
    assert match["submitted"] == [7, 7 + len(submitted)]
    assert match["source"] == [8, 8 + len(SOURCE)]
    assert match["submittedWordStart"] == match["sourceWordStart"] == 1
    assert match["submittedWordCount"] == len(submitted.split())
    assert match["sourceWordCount"] == len(SOURCE.split())
    assert match["editDistance"] == distance
    assert operation in {step["operation"] for step in match["alignment"]}

    i = j = equal_words = edits = 0
    left, right = words(submitted), words(SOURCE)
    for step, ranges in zip(match["alignment"], match["alignmentRanges"], strict=True):
        left_start, right_start = i, j
        for _ in range(step["wordCount"]):
            op = step["operation"]
            if op in ("equal", "substitution"):
                assert (left[i].value == right[j].value) == (op == "equal")
            i += op != "deletion"
            j += op != "insertion"
            equal_words += op == "equal"
            edits += op != "equal"
        assert ranges["submitted"] == (
            [7 + left[left_start].start, 7 + left[i - 1].end] if i > left_start else None
        )
        assert ranges["source"] == (
            [8 + right[right_start].start, 8 + right[j - 1].end] if j > right_start else None
        )
    assert (i, j) == (len(left), len(right))
    assert equal_words == match["matchingWordCount"]
    assert edits == distance


@pytest.mark.parametrize(
    "other",
    [
        SOURCE,
        SOURCE.replace("winter tides", "Winter, Tides!"),
        "marine biologists catalog fish throughout the tropical reef",
        "Coastal researchers catalog diverse species around the volcanic island",
        " ".join(reversed(SOURCE.split())),
        "",
    ],
)
def test_exact_punctuation_and_unrelated_text_do_not_add_near_matches(other):
    result = near_exact.near_exact_matches(other, SOURCE)
    assert result["matches"] == []
    assert not result["outputTruncated"]
    assert not result["candidateSearchTruncated"]


def test_reverse_search_includes_an_edit_after_one_initial_equal_word():
    submitted = SOURCE.replace("researchers", "engineers")
    (match,) = near_exact.near_exact_matches(submitted, SOURCE)["matches"]
    assert match["submitted"] == [0, len(submitted)]
    assert match["source"] == [0, len(SOURCE)]
    assert match["alignment"][:2] == [
        {"operation": "equal", "wordCount": 1},
        {"operation": "substitution", "wordCount": 1},
    ]


def test_unchanged_windows_do_not_exhaust_the_candidate_budget():
    tokens = [f"word{number:05}" for number in range(5_000)]
    original = " ".join(tokens)
    tokens[-10] = "changed"
    result = near_exact.near_exact_matches(" ".join(tokens), original)
    assert not result["candidateSearchTruncated"]
    assert any(m["submittedWordStart"] <= 4_990 for m in result["matches"])
    assert all(m["editDistance"] == 1 for m in result["matches"])
    assert all(m["submittedWordCount"] <= 64 for m in result["matches"])


def test_candidate_and_output_truncation_have_separate_flags(monkeypatch):
    submitted = SOURCE.replace("winter", "spring")
    result = near_exact.near_exact_matches(submitted, f"{SOURCE}. Again. {SOURCE}")
    assert len(result["matches"]) == 2
    assert not result["candidateSearchTruncated"] and not result["outputTruncated"]

    monkeypatch.setattr(near_exact, "MAX_NEAR_MATCHES", 1)
    clipped = near_exact.near_exact_matches(submitted, f"{SOURCE}. Again. {SOURCE}")
    assert clipped["matches"] == result["matches"][:1]
    assert clipped["outputTruncated"] and not clipped["candidateSearchTruncated"]

    repeated = "common words here " * 40
    restricted = near_exact.near_exact_matches(repeated + "first", repeated + "second")
    assert restricted["matches"] == []
    assert restricted["candidateSearchTruncated"] and not restricted["outputTruncated"]


class NearExactEndpointTests(unittest.IsolatedAsyncioTestCase):
    async def test_word_layout_uses_match_tokenizer_and_original_utf16_ranges(self):
        transport = ASGITransport(app=create_app(create_logger(stream=io.StringIO()), "test-token"))
        async with AsyncClient(transport=transport, base_url="http://testserver") as client:
            headers = {"Authorization": "Bearer test-token"}
            text = "📘 Café\u0301\r\n𐐀"
            response = await client.post("/v1/word-ranges", json={"text": text}, headers=headers)
            assert response.status_code == 200
            assert response.json() == {"wordRanges": [[3, 8], [10, 12]]}
            invalid = await client.post(
                "/v1/word-ranges", json={"text": text, "sourceText": text}, headers=headers
            )
            assert invalid.status_code == 422

    async def test_near_exact_worker_authentication_limits_and_response(self):
        logs = io.StringIO()
        transport = ASGITransport(app=create_app(create_logger(stream=logs), "test-token"))
        async with AsyncClient(transport=transport, base_url="http://testserver") as client:
            submitted = SOURCE.replace("winter", "spring")
            body = {"submittedText": submitted, "sourceText": SOURCE}
            path = "/v1/near-exact"
            assert (await client.post(path, json=body)).status_code == 401
            headers = {"Authorization": "Bearer test-token"}
            invalid = await client.post(path, json={"submittedText": 1}, headers=headers)
            assert invalid.status_code == 422
            valid = await client.post(path, json=body, headers=headers)
            assert valid.status_code == 200
            assert valid.headers["cache-control"] == "no-store"
            assert valid.json() == near_exact.near_exact_matches(submitted, SOURCE)
            oversized = await client.post(
                path, json={**body, "sourceText": "a " * (MAX_WORDS + 1)}, headers=headers
            )
            assert oversized.status_code == 413
        assert SOURCE not in logs.getvalue()
