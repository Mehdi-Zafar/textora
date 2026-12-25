from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient

from textora_analysis.app import create_app
from textora_analysis.extraction import JATS, extract
from textora_analysis.logging import create_logger

ARTICLE = (
    Path(__file__).resolve().parents[3] / "tests/fixtures/documents/europe-pmc-article.xml"
).read_bytes()
LICENSE = b"https://creativecommons.org/licenses/by/3.0/"


def test_jats_extracts_licensed_body_prose_with_utf16_offsets():
    result = extract(ARTICLE, JATS)
    assert result["status"] == "ready"
    assert result["articleId"] == "PMC123456"
    assert result["articleLicense"] == LICENSE.decode()
    expected = [
        "Field notes 📚 describe sheltered coastal wetlands.",
        "Native sedges grow beside the inlet.",
        "Closing observations record stronger winds.",
    ]
    assert result["text"] == "\n\n".join(expected)
    utf16 = result["text"].encode("utf-16-le")
    assert [
        utf16[2 * start : 2 * end].decode("utf-16-le") for start, end in result["paragraphs"]
    ] == expected


def test_jats_accepts_an_explicit_cc0_license_reference():
    cc0 = b"https://creativecommons.org/publicdomain/zero/1.0/"
    data = ARTICLE.replace(
        b'<license xlink:href="' + LICENSE + b'">',
        b"<license><ali:license_ref>" + cc0 + b"</ali:license_ref>",
    )
    result = extract(data, JATS)
    assert result["status"] == "ready"
    assert result["articleLicense"] == cc0.decode()


def test_jats_accepts_one_article_in_an_efetch_response():
    xml = ARTICLE.split(b"?>", maxsplit=1)[1]
    assert (
        extract(b"<pmc-articleset>" + xml + b"</pmc-articleset>", JATS)["articleId"] == "PMC123456"
    )
    assert (
        extract(b"<pmc-articleset>" + xml * 2 + b"</pmc-articleset>", JATS)["status"] == "invalid"
    )


def test_jats_checks_publisher_grant_alongside_pmc_textmining_reference():
    grant = b'<ext-link xlink:href="' + LICENSE + b'">Creative Commons</ext-link>'
    ref = b'<ali:license_ref specific-use="textmining" content-type="ccbylicense">'
    data = ARTICLE.replace(
        b'<license xlink:href="' + LICENSE + b'">',
        b"<license>" + ref + LICENSE + b"</ali:license_ref>",
    )
    assert extract(data, JATS)["status"] == "invalid"
    licensed = data.replace(b"</license-p>", grant + b"</license-p>")
    assert extract(licensed, JATS)["articleLicense"] == LICENSE.decode()
    conflicting = licensed.replace(grant, grant.replace(b"by/3.0", b"by-nc/3.0"))
    assert extract(conflicting, JATS)["status"] == "invalid"


@pytest.mark.parametrize(
    "data",
    [
        b"<article>",
        ARTICLE.replace(LICENSE, b""),
        ARTICLE.replace(LICENSE, b"https://creativecommons.org/licenses/by-nc/3.0/"),
        ARTICLE.replace(
            b"</license>",
            b"<ali:license_ref>https://creativecommons.org/publicdomain/zero/1.0/"
            b"</ali:license_ref></license>",
        ),
        ARTICLE.replace(b'pub-id-type="pmc"', b'pub-id-type="doi"'),
    ],
    ids=["malformed", "missing-license", "restricted", "conflicting-rights", "missing-pmcid"],
)
def test_jats_withholds_evidence_when_rights_or_identity_are_unclear(data):
    result = extract(data, JATS)
    assert result["status"] == "invalid"
    assert "text" not in result
    assert "articleLicense" not in result


def test_jats_distinguishes_empty_and_oversized_body():
    data = ARTICLE.split(b"<body>")[0] + b"<body></body></article>"
    assert extract(data, JATS)["status"] == "empty"
    assert extract(ARTICLE + (b" " * 2_097_152), JATS)["status"] == "limit"


@pytest.mark.anyio
@pytest.mark.parametrize("anyio_backend", ["asyncio"])
async def test_jats_is_supported_by_the_authenticated_extraction_worker():
    token = "fixture-token-for-jats-extraction"
    app = create_app(create_logger("error"), token)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        refused = await client.post("/v1/extract", headers={"Content-Type": JATS}, content=ARTICLE)
        response = await client.post(
            "/v1/extract",
            headers={"Authorization": f"Bearer {token}", "Content-Type": JATS},
            content=ARTICLE,
        )
        oversized = await client.post(
            "/v1/extract",
            headers={"Authorization": f"Bearer {token}", "Content-Type": JATS},
            content=ARTICLE + b" " * 2_097_152,
        )
    assert refused.status_code == 401
    assert response.status_code == 200
    assert response.json()["articleId"] == "PMC123456"
    assert oversized.status_code == 413
