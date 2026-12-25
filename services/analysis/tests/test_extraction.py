import io
import json
import subprocess
from zipfile import ZIP_DEFLATED, ZipFile

from httpx import ASGITransport, AsyncClient
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from textora_analysis.app import create_app
from textora_analysis.extraction import DOCX, PDF, TXT, extract
from textora_analysis.logging import create_logger


def docx(body: str, *, content_type: bool = True) -> bytes:
    buffer = io.BytesIO()
    with ZipFile(buffer, "w", compression=ZIP_DEFLATED) as archive:
        if content_type:
            archive.writestr(
                "[Content_Types].xml",
                '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                '<Override PartName="/word/document.xml" ContentType="'
                'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
                "</Types>",
            )
            archive.writestr(
                "_rels/.rels",
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" '
                'Target="word/document.xml"/></Relationships>',
            )
        archive.writestr(
            "word/document.xml",
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            f"<w:body>{body}</w:body></w:document>",
        )
    return buffer.getvalue()


def pdf(pages: list[str], *, encrypted: bool = False) -> bytes:
    writer = PdfWriter()
    for text in pages:
        page = writer.add_blank_page(400, 400)
        if not text:
            continue
        page[NameObject("/Resources")] = DictionaryObject(
            {
                NameObject("/Font"): DictionaryObject(
                    {
                        NameObject("/F1"): DictionaryObject(
                            {
                                NameObject("/Type"): NameObject("/Font"),
                                NameObject("/Subtype"): NameObject("/Type1"),
                                NameObject("/BaseFont"): NameObject("/Helvetica"),
                            }
                        )
                    }
                )
            }
        )
        stream = DecodedStreamObject()
        stream.set_data(f"BT /F1 12 Tf 10 20 Td ({text}) Tj ET".encode("ascii"))
        page.replace_contents(stream)
    if encrypted:
        writer.encrypt("fixture password")
    buffer = io.BytesIO()
    writer.write(buffer)
    return buffer.getvalue()


def test_plain_text_preserves_line_endings_and_recognizes_supported_boms():
    original = "First line.\r\n\r\nAnother paragraph.\r\n"
    for encoding in ("utf-8", "utf-8-sig", "utf-16"):
        result = extract(original.encode(encoding), TXT)
        assert result["status"] == "ready"
        assert result["text"] == original
        assert result["statistics"] == {"words": 4, "characters": len(original)}
        assert [original[start:end] for start, end in result["paragraphs"]] == [
            "First line.",
            "Another paragraph.",
        ]
    assert extract(b" \n ", TXT)["status"] == "empty"
    assert extract(b"One\r\nline", TXT)["paragraphs"] == [[0, 9]]
    assert extract(b"", TXT)["status"] == "invalid"
    assert extract(b"\x00\x01\x02\xff", TXT)["status"] == "invalid"
    assert extract(b"word " * 50_001, TXT)["status"] == "limit"


def test_docx_paragraphs_runs_and_table_cells_are_in_order():
    data = docx(
        '<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>First</w:t><w:tab/><w:t>line</w:t><w:br/><w:t>Next</w:t></w:r>'
        "<w:del><w:r><w:t>Hidden</w:t></w:r></w:del></w:p>"
        "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"
    )
    result = extract(data, DOCX)
    assert result["status"] == "ready"
    assert result["text"] == "First\tline\nNext\n\nCell"
    assert result["paragraphs"] == [[0, 15], [17, 21]]
    assert result["headings"] == [{"level": 2, "range": [0, 15]}]
    assert extract(docx("<w:p/>"), DOCX)["status"] == "empty"
    assert extract(docx("", content_type=False), DOCX)["status"] == "invalid"
    assert extract(docx("<w:p>"), DOCX)["status"] == "invalid"
    assert extract(data[:40], DOCX)["status"] == "invalid"


def test_docx_expanded_size_is_checked_before_reading_document_xml():
    data = docx("<w:p><w:r><w:t>" + "a" * (8 * 1024 * 1024) + "</w:t></w:r></w:p>")
    assert extract(data, DOCX)["status"] == "limit"


def test_pdf_pages_encryption_empty_and_size_limits():
    read = extract(pdf(["First page", "", "Third page"]), PDF)
    assert read["status"] == "ready"
    assert [read["text"][start:end].strip() for start, end in read["pages"]] == [
        "First page",
        "",
        "Third page",
    ]
    assert extract(pdf([""]), PDF)["pageCount"] == 1
    assert extract(pdf([""]), PDF)["status"] == "no_text"
    assert extract(pdf(["Locked"], encrypted=True), PDF)["status"] == "encrypted"
    assert extract(pdf([""] * 101), PDF)["status"] == "limit"
    assert extract(b"%PDF-1.3\nBad fixture\n%%EOF\n", PDF)["status"] == "invalid"


def test_pdf_and_docx_preserve_citation_and_reference_coordinates():
    for media, data in (
        (PDF, pdf(["Read [1].", "References", "[1] A. Ross, Field notes."])),
        (
            DOCX,
            docx(
                "<w:p><w:r><w:t>Read [1].</w:t></w:r></w:p>"
                "<w:p><w:r><w:t>References</w:t></w:r></w:p>"
                "<w:p><w:r><w:t>[1] A. Ross, Field notes.</w:t></w:r></w:p>"
            ),
        ),
    ):
        result = extract(data, media)
        structured = result["citationExtraction"]
        text = result["text"].encode("utf-16-le")
        for key, expected in [
            ("citations", "[1]"),
            ("references", "[1] A. Ross, Field notes."),
        ]:
            [record] = structured[key]
            start, end = record["range"]
            assert text[2 * start : 2 * end].decode("utf-16-le") == expected


def test_preprocessing_spans_slice_original_in_javascript():
    source = "  Dr. Reid\treads Straße and oﬃce 📚. “A quote” [12].\r\n\r\nReferences\r\nDoe (2020).\r\nCafe\u0301 "
    result = extract(source.encode(), TXT)
    assert result["status"] == "ready"
    assert (
        result["normalizedText"]
        == "dr. reid reads strasse and office 📚. “a quote” [12]. references doe (2020). café"
    )
    script = """
const fs = require('node:fs')
const a = JSON.parse(fs.readFileSync(0, 'utf8'))
const assert = require('node:assert/strict')
const original = (spans) => spans.map(([start, end]) => a.text.slice(start, end))
assert.deepEqual(original(a.quotations), ['“A quote”'])
assert.deepEqual(original(a.citations), ['[12]', 'Doe (2020)'])
assert.equal(original(a.sentences)[0], 'Dr. Reid\\treads Straße and oﬃce 📚.')
assert.ok(original([a.bibliography])[0].startsWith('References\\r\\n'))
for (const [start, end, origStart, origEnd, linear] of a.mapping) {
  assert.ok(end > start && origEnd > origStart)
  if (linear) assert.equal(end - start, origEnd - origStart)
}
const span = (value) => a.mapping.find(([n, m]) => a.normalizedText.slice(n,m) === value)
assert.equal(a.text.slice(...span('ss').slice(2,4)), 'ß')
assert.equal(a.text.slice(...span('ffi').slice(2,4)), 'ﬃ')
assert.equal(a.text.slice(...span('é').slice(2,4)), 'e\\u0301')
"""
    subprocess.run(
        ["node", "-e", script], input=json.dumps(result), text=True, check=True, timeout=10
    )


async def service_request():
    secret = "x" * 43
    logs = io.StringIO()
    async with AsyncClient(
        transport=ASGITransport(app=create_app(create_logger(stream=logs), secret)),
        base_url="http://analyzer",
    ) as client:
        assert (await client.post("/v1/extract", content=b"private fixture")).status_code == 401
        auth = {"Authorization": f"Bearer {secret}"}
        assert (
            await client.post("/v1/extract", headers=auth, content=b"private fixture")
        ).status_code == 415
        headers = {**auth, "Content-Type": TXT}
        response = await client.post("/v1/extract", headers=headers, content=b"private fixture")
        assert response.status_code == 200
        assert response.json()["text"] == "private fixture"
        assert response.headers["cache-control"] == "no-store"
        assert (
            await client.post("/v1/extract", headers=headers, content=b"x" * (10 * 1024**2 + 1))
        ).status_code == 413
    assert "private fixture" not in logs.getvalue()
    assert secret not in logs.getvalue()


def test_authenticated_internal_service_runs_bounded_subprocess():
    import asyncio

    asyncio.run(service_request())
