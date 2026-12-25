import pytest

from textora_analysis.citations import MAX_MARKERS, MAX_TARGETS
from textora_analysis.extraction import TXT, extract


def original(text, marker):
    start, end = marker["range"]
    return text.encode("utf-16-le")[2 * start : 2 * end].decode("utf-16-le")


def data_for(text):
    result = extract(text.encode(), TXT)
    assert result["status"] == "ready"
    assert result["text"] == text
    return result["citationExtraction"]


def test_ieee_extracts_intervals_and_locators_before_references():
    text = (
        "📚 Compare [1], [2]–[4] and [5, 7–9]. See [3, pp. 5–10].\r\n"
        "\r\nReferences\r\n[1] A. Rivera, Sample records.\r\n"
        "   Part two continued here.\r\n[2] L. Olson, Second record.\r\n"
        "Appendix A: Supporting notes\r\nAn additional note cites [9]."
    )
    data = data_for(text)
    assert data["profile"] == "ieee-apa-citations-v2"
    assert [original(text, marker) for marker in data["citations"]] == [
        "[1]",
        "[2]–[4]",
        "[5, 7–9]",
        "[3, pp. 5–10]",
        "[9]",
    ]
    assert data["citations"][1]["targets"] == [{"kind": "numbered", "first": 2, "last": 4}]
    assert data["citations"][2]["targets"] == [
        {"kind": "numbered", "first": 5, "last": 5},
        {"kind": "numbered", "first": 7, "last": 9},
    ]
    assert [original(text, row) for row in data["references"]] == [
        "[1] A. Rivera, Sample records.\r\n   Part two continued here.",
        "[2] L. Olson, Second record.",
    ]
    assert data["references"][1]["key"] == {"kind": "numbered", "first": 2, "last": 2}
    assert "Appendix" not in original(text, {"range": data["bibliographySection"]})
    assert not data["truncated"]


def test_apa_extracts_unicode_authors_dates_and_wrapped_references():
    text = (
        "📚 Garci\u0301a and O’Neil (2020a) observed this (Vale, 2018, 2019; "
        "Chen et al., 2021, p. 15; River Archive, n.d.).\n"
        "Bibliography:\n"
        "Garci\u0301a, M., & O’Neil, J. (2020a). Sample atlas.\n"
        "Vale, A.,\nChen, J., & North, C. (2018). Wrapped authors.\n"
        "River Archive. (n.d.). A digitized collection.\n"
        "Dietz, M. (2021, May 3). Field records."
    )
    data = data_for(text)
    narrative, parenthetical = data["citations"]
    assert original(text, narrative) == "Garci\u0301a and O’Neil (2020a)"
    assert narrative["form"] == "narrative"
    assert narrative["targets"] == [
        {
            "kind": "author-year",
            "authors": ["Garci\u0301a", "O’Neil"],
            "year": "2020a",
            "etAl": False,
        }
    ]
    assert [target["year"] for target in parenthetical["targets"]] == [
        "2018",
        "2019",
        "2021",
        "n.d.",
    ]
    assert parenthetical["targets"][2]["etAl"]
    assert parenthetical["targets"][3]["authors"] == ["River Archive"]
    assert [row["key"]["authors"] for row in data["references"]] == [
        ["Garci\u0301a", "O’Neil"],
        ["Vale", "Chen", "North"],
        ["River Archive"],
        ["Dietz"],
    ]
    assert data["references"][-1]["key"]["year"] == "2021"
    assert original(text, data["references"][1]).endswith("Wrapped authors.")


@pytest.mark.parametrize(
    "text",
    [
        "Arrays use item[2] and nested [[3]]. An invalid range is [7–4].",
        "The measurements were recorded in (2020) and summarized (in 2021).",
        "An incomplete attribution reads (Roe, 20x1) and the other is [0].",
    ],
)
def test_malformed_or_incidental_text_has_no_structured_citations(text):
    data = data_for(text)
    assert data["citations"] == []
    assert data["references"] == []
    assert data["bibliographySection"] is None


def test_malformed_reference_entries_keep_locatable_text_without_keys():
    text = (
        "See [3].\rReferences\r[03] Broken label.\r[3]\r"
        "Soto, J. (20x2). Bad date.\r\rUnstructured entry.\r"
    )
    data = data_for(text)
    assert [original(text, row) for row in data["references"]] == [
        "[03] Broken label.",
        "[3]",
        "Soto, J. (20x2). Bad date.",
        "Unstructured entry.",
    ]
    assert all(row["key"] is None for row in data["references"])


def test_marker_limit_reports_partial_coverage_and_keeps_source_offsets():
    text = " ".join(f"[{index}]" for index in range(1, MAX_MARKERS + 2))
    data = data_for(text)
    assert len(data["citations"]) == MAX_MARKERS
    assert data["truncated"]
    assert original(text, data["citations"][-1]) == f"[{MAX_MARKERS}]"


def test_wrapped_citations_retain_original_line_endings_and_offsets():
    text = (
        "📚 Rivera and\r\nOlson\r\n(2020a) observed this [1,\r\n 3]. "
        "See [4]–\r\n[6] and (Chen et al.,\r\n2021, p. 15).\r\n"
        "References\r\n[1] M. Rivera, Coastal notes."
    )
    data = data_for(text)
    assert [original(text, marker) for marker in data["citations"]] == [
        "Rivera and\r\nOlson\r\n(2020a)",
        "[1,\r\n 3]",
        "[4]–\r\n[6]",
        "(Chen et al.,\r\n2021, p. 15)",
    ]
    narrative, numbers, interval, parenthetical = data["citations"]
    assert narrative["targets"] == [
        {"kind": "author-year", "authors": ["Rivera", "Olson"], "year": "2020a", "etAl": False}
    ]
    assert [target["first"] for target in numbers["targets"]] == [1, 3]
    assert interval["targets"] == [{"kind": "numbered", "first": 4, "last": 6}]
    assert parenthetical["targets"] == [
        {"kind": "author-year", "authors": ["Chen"], "year": "2021", "etAl": True}
    ]


def test_a_blank_line_ends_a_citation_candidate():
    data = data_for("A note [1,\r\n \r\n2]. (Chen,\r\n \r\n2020). Chen\r\n \r\n(2018).")
    assert data["citations"] == []
    assert not data["truncated"]


@pytest.mark.parametrize(
    ("form", "marker", "field"),
    [
        ("numbered", "[" + ",".join(str(number) for number in range(1, 34)) + "]", "first"),
        ("narrative", "Chen (" + ",".join(str(year) for year in range(1970, 2003)) + ")", "year"),
        (
            "parenthetical",
            "(Chen, " + ",".join(str(year) for year in range(1970, 2003)) + ")",
            "year",
        ),
    ],
)
def test_oversized_citation_keeps_bounded_targets_and_reports_partial_coverage(form, marker, field):
    text = f"📖 Compare {marker}. A later note cites [50]."
    data = data_for(text)
    first, later = data["citations"]
    assert original(text, first) == marker
    assert first["form"] == form
    assert len(first["targets"]) == MAX_TARGETS
    assert int(first["targets"][-1][field]) == int(first["targets"][0][field]) + MAX_TARGETS - 1
    assert original(text, later) == "[50]"
    assert data["truncated"]


def test_target_limit_distinguishes_a_full_group_from_an_invalid_suffix():
    targets = ",".join(str(number) for number in range(1, MAX_TARGETS + 1))
    full = data_for(f"[{targets}]")
    assert len(full["citations"][0]["targets"]) == MAX_TARGETS
    assert not full["truncated"]
    malformed = data_for(f"[{targets},0]")
    assert not malformed["citations"]
    assert not malformed["truncated"]
