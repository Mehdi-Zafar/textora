import io
import json
import subprocess
import unittest

import pytest
from httpx import ASGITransport, AsyncClient

from textora_analysis.app import create_app
from textora_analysis.exact import MAX_MATCHES, exact_matches, words
from textora_analysis.logging import create_logger
from textora_analysis.preprocess import MAX_WORDS, LimitExceeded


def test_ascii_tokenization_matches_the_unicode_path():
    text = "Zero_10b, O'REILLY and don't-stop; 'gaps''here' fox.\r\nseven"
    assert [(token.value, token.start + 3, token.end + 3) for token in words(text)] == [
        (token.value, token.start, token.end) for token in words(f"📚 {text}")
    ]


def test_exact_matches_keep_original_utf16_ranges():
    submitted = "📖 Intro\r\nＣＡＦÉ Straße ﬁles don’t change\r\n𐐀 today. End"
    source = "𐐀 — cafe\u0301 STRASSE files don't CHANGE 𐐨 TODAY"
    result = exact_matches(submitted, source)
    assert result["submittedWordCount"] == 9
    assert result["sourceWordCount"] == 8
    assert len(result["matches"]) == 1
    assert result["matches"][0]["submittedWordStart"] == 1
    assert result["matches"][0]["sourceWordStart"] == 1
    assert result["matches"][0]["wordCount"] == 7

    payload = json.dumps({"submitted": submitted, "source": source, "result": result})
    subprocess.run(
        [
            "node",
            "-e",
            """
        const assert = require('node:assert/strict');
        const input = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
        const [match] = input.result.matches;
        assert.equal(input.submitted.slice(...match.submitted),
          'ＣＡＦÉ Straße ﬁles don’t change\\r\\n𐐀 today');
        assert.equal(input.source.slice(...match.source),
          "cafe\\u0301 STRASSE files don't CHANGE 𐐨 TODAY");
        """,
        ],
        input=payload.encode(),
        check=True,
        timeout=20,
    )


def test_partial_document_copy_returns_one_maximal_passage():
    result = exact_matches(
        "Intro red fox runs across open fields ending", "red fox runs across open fields"
    )
    assert result["matches"] == [
        {
            "submitted": [6, 37],
            "source": [0, 31],
            "submittedWordStart": 1,
            "sourceWordStart": 0,
            "wordCount": 6,
        },
    ]
    for other in (
        "fox red runs across open",
        "red fox walks across open",
        "red fox runs across",
        "whole document on marine biology",
        "",
    ):
        assert not exact_matches("red fox runs across open", other)["matches"]


def test_separate_runs_stop_at_mismatches_on_the_same_alignment():
    result = exact_matches("a b c d e f X g h i j k l", "a b c d e f Y g h i j k l")
    assert [
        (m["submittedWordStart"], m["sourceWordStart"], m["wordCount"]) for m in result["matches"]
    ] == [(0, 0, 6), (7, 7, 6)]


def test_repeated_phrases_preserve_distinct_alignments_in_source_order():
    result = exact_matches(
        "shared a b c d e tail",
        "shared a b c d e left marker a b c d e tail other a b c d e right marker a b c d e",
    )
    assert [
        (m["submittedWordStart"], m["sourceWordStart"], m["wordCount"]) for m in result["matches"]
    ] == [(0, 0, 6), (1, 8, 6), (1, 15, 5), (1, 22, 5)]


def test_redundant_seeds_do_not_count_toward_the_output_cap():
    text = " ".join(f"word{number}" for number in range(MAX_MATCHES + 5))
    result = exact_matches(f"{text} ending", f"{text} conclusion")
    assert result["matches"] == [
        {
            "submitted": [0, len(text)],
            "source": [0, len(text)],
            "submittedWordStart": 0,
            "sourceWordStart": 0,
            "wordCount": MAX_MATCHES + 5,
        }
    ]
    assert not result["outputTruncated"]


def test_repeated_matches_remain_deterministic_with_an_explicit_output_cap():
    phrase = "a a a a a"
    at_limit = "a " * (MAX_MATCHES + 3) + "a"
    complete = exact_matches(phrase, at_limit)
    assert len(complete["matches"]) == MAX_MATCHES
    assert not complete["outputTruncated"]
    truncated = exact_matches(phrase, at_limit + " a")
    assert truncated["matches"] == complete["matches"]
    assert truncated["outputTruncated"]
    with pytest.raises(LimitExceeded):
        exact_matches(phrase, "a " * (MAX_WORDS + 1))


class ExactEndpointTests(unittest.IsolatedAsyncioTestCase):
    async def test_worker_comparison_requires_authentication_and_valid_text(self):
        logs = io.StringIO()
        transport = ASGITransport(app=create_app(create_logger(stream=logs), "test-token"))
        async with AsyncClient(transport=transport, base_url="http://testserver") as client:
            phrase = "This private phrase contains words"
            body = {"submittedText": phrase, "sourceText": phrase}
            assert (await client.post("/v1/exact", json=body)).status_code == 401
            headers = {"Authorization": "Bearer test-token"}
            invalid = await client.post("/v1/exact", json={"sourceText": 1}, headers=headers)
            assert invalid.status_code == 422
            assert invalid.json()["error"]["code"] == "INVALID_REQUEST"
            valid = await client.post("/v1/exact", json=body, headers=headers)
            assert valid.status_code == 200
            assert valid.headers["cache-control"] == "no-store"
            assert valid.json() == exact_matches(phrase, phrase)
            oversized = await client.post(
                "/v1/exact", json={**body, "sourceText": "a " * (MAX_WORDS + 1)}, headers=headers
            )
            assert oversized.status_code == 413
        assert phrase not in logs.getvalue()
