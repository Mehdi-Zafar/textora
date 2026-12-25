from textora_analysis.extraction import TXT, extract
from textora_analysis.preprocess import paragraph_ranges, preprocess
from textora_analysis.writing import MAX_SUGGESTIONS


def review(text: str) -> dict:
    return preprocess(text, paragraph_ranges(text), [], [])["writingAnalysis"]


def test_known_readability_scores_use_versioned_counts():
    result = review("The cat sat on the mat.")
    assert result["metricsProfile"] == "writing-metrics-v1"
    assert result["feedbackProfile"] == "english-feedback-v1"
    assert result["status"] == "available"
    assert result["metrics"] == {
        "words": 6,
        "sentences": 1,
        "paragraphs": 1,
        "syllables": 6,
        "uniqueWords": 5,
        "averageWordsPerSentence": 6,
        "averageWordsPerParagraph": 6,
        "longestSentenceWords": 6,
        "fleschReadingEase": 116.15,
        "fleschKincaidGrade": -1.45,
        "repeatedWords": [],
    }


def test_repetition_and_structure_exclude_bibliography_and_urls():
    result = review(
        "The marsh is quiet. The marsh has reeds.\r\n\r\n"
        "We walk to the shore. https://example.test/marsh\r\n\r\n"
        "References\r\n[1] The marsh is quiet."
    )
    metrics = result["metrics"]
    assert metrics["words"] == 13
    assert metrics["sentences"] == 3
    assert metrics["paragraphs"] == 2
    assert metrics["longestSentenceWords"] == 5
    assert metrics["repeatedWords"] == [{"word": "marsh", "count": 2}]


def test_writing_suggestions_slice_original_utf16_after_emoji_and_combining_marks():
    text = "📚 Cafe\u0301. The the coast will change. We is ready and we could of made a diferent plan."
    result = extract(text.encode(), TXT)["writingAnalysis"]
    assert result["status"] == "available"
    original = text.encode("utf-16-le")
    findings = [
        (item["category"], original[2 * start : 2 * end].decode("utf-16-le"), item["replacement"])
        for item in result["suggestions"]
        for start, end in [item["range"]]
    ]
    assert findings == [
        ("grammar", "The the", "The"),
        ("grammar", "is", "are"),
        ("grammar", "of", "have"),
        ("spelling", "diferent", "different"),
    ]


def test_empty_and_unsupported_language_do_not_produce_feedback():
    empty = review("📚 123 !!")
    assert empty["status"] == "empty"
    assert empty["metrics"] is None
    for text in [
        "これは日本語の文章です。書き方はここでは確認できません。",
        "Les chercheurs observent les oiseaux près de la rivière chaque matin.",
    ]:
        foreign = review(text)
        assert foreign["status"] == "unsupported-language"
        assert foreign["metrics"] is None
        assert foreign["suggestions"] == []


def test_suggestions_ignore_quoted_and_reference_text_and_signal_caps():
    result = review(
        "We read “the the diferent text” in the report.\n\nReferences\n[1] We is ready."
    )
    assert result["status"] == "available"
    assert result["suggestions"] == []
    assert review("We could of course stay. You and she are ready.")["suggestions"] == []
    capped = review("The the birds are here. " * (MAX_SUGGESTIONS + 1))
    assert capped["truncated"] is True
    assert len(capped["suggestions"]) == MAX_SUGGESTIONS
    assert capped["metrics"]["sentences"] == MAX_SUGGESTIONS + 1
