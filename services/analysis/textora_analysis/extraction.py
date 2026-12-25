import re
from collections.abc import Iterator
from io import BytesIO
from xml.etree.ElementTree import Element, ParseError
from zipfile import ZIP_DEFLATED, ZIP_STORED, BadZipFile, ZipFile

from defusedxml.common import DefusedXmlException
from defusedxml.ElementTree import fromstring
from pypdf import PdfReader, apply_configuration
from pypdf.errors import LimitReachedError, PdfReadError

from .preprocess import MAX_RANGES, MAX_TEXT, PROFILE, LimitExceeded, paragraph_ranges, preprocess

MAX_BYTES = 10 * 1024 * 1024
MAX_JATS_BYTES = 2 * 1024 * 1024
MAX_ZIP_BYTES = 32 * 1024 * 1024
MAX_XML_BYTES = 8 * 1024 * 1024
MAX_PAGES = 100
MAX_RESPONSE_BYTES = 32 * 1024 * 1024

TXT = "text/plain"
PDF = "application/pdf"
DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
JATS = "application/vnd.textora.jats+xml"
MEDIA_TYPES = {TXT, PDF, DOCX, JATS}
MAIN_PART = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"
CONTENT_TYPES = "{http://schemas.openxmlformats.org/package/2006/content-types}"
RELATIONSHIPS = "{http://schemas.openxmlformats.org/package/2006/relationships}"
OFFICE_DOCUMENT = {
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument",
    "http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument",
}
WORD_NAMESPACES = (
    "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}",
    "{http://purl.oclc.org/ooxml/wordprocessingml/main}",
)


def outcome(status: str) -> dict:
    return {"profile": PROFILE, "status": status}


def plain_text(data: bytes) -> str:
    encoding = "utf-16" if data.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
    text = data.decode(encoding)
    if re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", text):
        raise ValueError
    return text


def xml_file(archive: ZipFile, path: str):
    with archive.open(path) as entry:
        data = entry.read(MAX_XML_BYTES + 1)
    if len(data) > MAX_XML_BYTES:
        raise LimitExceeded
    return fromstring(data, forbid_dtd=True, forbid_entities=True, forbid_external=True)


def docx_parts(data: bytes) -> list[tuple[str, int | None]]:
    if not data.startswith(b"PK\x03\x04"):
        raise ValueError
    with ZipFile(BytesIO(data)) as archive:
        entries = archive.infolist()
        if len(entries) > 1024 or sum(info.file_size for info in entries) > MAX_ZIP_BYTES:
            raise LimitExceeded
        names = set()
        for info in entries:
            name = info.filename
            if (
                name in names
                or name.startswith("/")
                or "\\" in name
                or ":" in name
                or any(part in {".", ".."} for part in name.split("/"))
                or info.flag_bits & 1
                or info.compress_type not in {ZIP_STORED, ZIP_DEFLATED}
            ):
                raise ValueError
            names.add(name)
        relationships = xml_file(archive, "_rels/.rels")
        targets = [
            entry.get("Target", "").removeprefix("/")
            for entry in relationships.findall(RELATIONSHIPS + "Relationship")
            if entry.get("Type") in OFFICE_DOCUMENT
            and entry.get("TargetMode", "Internal") == "Internal"
        ]
        if (
            relationships.tag != RELATIONSHIPS + "Relationships"
            or len(targets) != 1
            or targets[0] not in names
        ):
            raise ValueError
        part = targets[0]
        types = xml_file(archive, "[Content_Types].xml")
        declarations = [
            entry.get("ContentType")
            for entry in types.findall(CONTENT_TYPES + "Override")
            if entry.get("PartName") == f"/{part}"
        ]
        if types.tag != CONTENT_TYPES + "Types" or declarations != [MAIN_PART]:
            raise ValueError
        document = xml_file(archive, part)
        namespace = next((uri for uri in WORD_NAMESPACES if document.tag == uri + "document"), None)
        if namespace is None:
            raise ValueError
        body = document.find(namespace + "body")
        if body is None:
            raise ValueError

    paragraphs = []
    characters = 0
    body_nodes = list(reversed(body))
    while body_nodes:
        paragraph = body_nodes.pop()
        if paragraph.tag in {namespace + "del", namespace + "moveFrom", namespace + "txbxContent"}:
            continue
        if paragraph.tag != namespace + "p":
            body_nodes.extend(reversed(paragraph))
            continue
        nodes = list(reversed(paragraph))
        pieces = []
        while nodes:
            item = nodes.pop()
            if item.tag in {
                namespace + "del",
                namespace + "moveFrom",
                namespace + "p",
                namespace + "txbxContent",
            }:
                continue
            if item.tag == namespace + "t":
                pieces.append(item.text or "")
            elif item.tag == namespace + "tab":
                pieces.append("\t")
            elif item.tag in {namespace + "br", namespace + "cr"}:
                pieces.append("\n")
            nodes.extend(reversed(item))
        text = "".join(pieces)
        characters += len(text) + 2
        if characters > MAX_TEXT or len(paragraphs) >= MAX_RANGES:
            raise LimitExceeded
        level = None
        style = paragraph.find(f"{namespace}pPr/{namespace}pStyle")
        if style is not None:
            heading = re.fullmatch(
                r"Heading\s?([1-9])", style.get(namespace + "val", ""), re.IGNORECASE
            )
            if heading:
                level = int(heading[1])
        outline = paragraph.find(f"{namespace}pPr/{namespace}outlineLvl")
        if outline is not None:
            value = outline.get(namespace + "val", "")
            level = int(value) + 1 if re.fullmatch(r"[0-8]", value) else None
        paragraphs.append((text, level))
    return paragraphs


def join_parts(parts: list[str], separator: str) -> tuple[str, list[tuple[int, int]]]:
    position = 0
    spans = []
    for part in parts:
        spans.append((position, position + len(part)))
        position += len(part) + len(separator)
    return separator.join(parts), spans


def pdf_parts(data: bytes) -> list[str] | None:
    if not re.match(rb"%PDF-[12]\.\d(?:\r|\n)", data) or not data.rstrip().endswith(b"%%EOF"):
        raise ValueError
    with apply_configuration(
        jbig2dec_binary=None,
        zlib_maximum_output_length=MAX_XML_BYTES,
        lzw_maximum_output_length=MAX_XML_BYTES,
        run_length_maximum_output_length=MAX_XML_BYTES,
        array_based_stream_maximum_output_length=MAX_ZIP_BYTES,
    ):
        return read_pdf_pages(data)


def read_pdf_pages(data: bytes) -> list[str] | None:
    reader = PdfReader(BytesIO(data), strict=True, xref_stream_maximum_entries=100_000)
    if reader.is_encrypted:
        return None
    if len(reader.pages) > MAX_PAGES:
        raise LimitExceeded

    pages = []
    characters = 0
    for page in reader.pages:
        text = page.extract_text()
        characters += len(text) + 2
        if characters > MAX_TEXT:
            raise LimitExceeded
        pages.append(text)
    return pages


JATS_INLINE = {
    "bold",
    "italic",
    "underline",
    "monospace",
    "sub",
    "sup",
    "small-caps",
    "named-content",
    "styled-content",
    "ext-link",
    "xref",
}


def jats_inline_text(element: Element) -> Iterator[str]:
    yield element.text or ""
    for child in element:
        if child.tag in JATS_INLINE:
            yield from jats_inline_text(child)
        yield child.tail or ""


def jats_paragraphs(section: Element) -> Iterator[str]:
    for child in section:
        if child.tag == "sec":
            yield from jats_paragraphs(child)
        elif child.tag == "p":
            text = "".join(jats_inline_text(child)).strip()
            if text:
                yield text


def jats_license(license_element: Element) -> str:
    attribute = "{http://www.w3.org/1999/xlink}href"
    if license_element.get("specific-use"):
        raise ValueError("Conditional article rights")
    links = [
        link.get(attribute)
        for link in license_element.findall("./license-p/ext-link")
        if link.get("specific-use") is None
        and re.match(r"https?://creativecommons\.org/", link.get(attribute, ""))
    ]
    direct = license_element.get(attribute)
    refs = license_element.findall("{http://www.niso.org/schemas/ali/1.0/}license_ref")
    for ref in refs:
        # PMC can add a mining-specific tag alongside the publisher's general grant.
        if ref.attrib and not (
            ref.attrib == {"specific-use": "textmining", "content-type": "ccbylicense"}
            and (direct or links)
            and re.fullmatch(
                r"https?://creativecommons\.org/licenses/by/(?:2\.0|2\.5|3\.0|4\.0)/?",
                (ref.text or "").strip(),
            )
        ):
            raise ValueError("Conditional article rights")
    values = [direct, *links, *(ref.text for ref in refs)]
    paths = set()
    for value in filter(None, values):
        match = re.fullmatch(
            r"https?://creativecommons\.org/(licenses/by/(?:2\.0|2\.5|3\.0|4\.0)"
            r"|publicdomain/zero/1\.0)/?",
            value.strip(),
        )
        if not match:
            raise ValueError("Article license is outside the retrieval policy")
        paths.add(match[1])
    if len(paths) != 1:
        raise ValueError("Missing or conflicting article rights")
    return "https://creativecommons.org/" + paths.pop() + "/"


def jats_article(data: bytes) -> tuple[list[str], str, str]:
    if len(data) > MAX_JATS_BYTES:
        raise LimitExceeded()
    # A JATS document can declare a public DTD. Never resolve it or allow entities.
    article = fromstring(data, forbid_entities=True, forbid_external=True)
    if article.tag == "pmc-articleset" and len(article) == 1:
        article = article[0]
    if article.tag != "article":
        raise ValueError("Expected a single JATS article")
    meta = article.find("./front/article-meta")
    body = article.find("./body")
    if meta is None or body is None:
        raise ValueError("Missing article metadata or body")
    ids = {
        element.text.strip().removeprefix("PMC")
        for element in meta.findall("article-id")
        if element.text and element.get("pub-id-type") in {"pmc", "pmcid"}
    }
    if len(ids) != 1 or not re.fullmatch(r"[1-9][0-9]{0,10}", next(iter(ids))):
        raise ValueError("Missing article identifier")
    licenses = meta.findall("./permissions/license")
    if len(licenses) != 1:
        raise ValueError("Missing or ambiguous article rights")
    license_url = jats_license(licenses[0])
    parts = []
    for paragraph in jats_paragraphs(body):
        parts.append(paragraph)
        if len(parts) > MAX_RANGES:
            raise LimitExceeded()
    return parts, license_url, "PMC" + next(iter(ids))


def extract(data: bytes, media_type: str) -> dict:
    if len(data) > MAX_BYTES:
        return outcome("limit")
    if not data or media_type not in MEDIA_TYPES:
        return outcome("invalid")

    try:
        pages = []
        headings = []
        metadata = {}
        if media_type == PDF:
            parts = pdf_parts(data)
            if parts is None:
                return outcome("encrypted")
            text, pages = join_parts(parts, "\n\n")
            if not text.strip():
                return {**outcome("no_text"), "pageCount": len(pages)}
            paragraphs = paragraph_ranges(text)
        elif media_type == DOCX:
            parts = docx_parts(data)
            text, paragraphs = join_parts([value for value, _ in parts], "\n\n")
            headings = [
                (level, start, end)
                for (_, level), (start, end) in zip(parts, paragraphs, strict=True)
                if level is not None and start < end
            ]
        elif media_type == JATS:
            parts, license_url, article_id = jats_article(data)
            text, paragraphs = join_parts(parts, "\n\n")
            metadata = {"articleLicense": license_url, "articleId": article_id}
        else:
            text = plain_text(data)
            paragraphs = paragraph_ranges(text)
        if not text.strip():
            return outcome("empty")
        return {**outcome("ready"), **preprocess(text, paragraphs, pages, headings), **metadata}
    except (LimitExceeded, LimitReachedError, MemoryError, RecursionError):
        return outcome("limit")
    except (
        BadZipFile,
        DefusedXmlException,
        ParseError,
        PdfReadError,
        KeyError,
        ValueError,
        EOFError,
        OSError,
        NotImplementedError,
        TypeError,
        IndexError,
    ):
        return outcome("invalid")
