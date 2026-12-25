import re
import unicodedata

from .citations import citation_extraction
from .writing import writing_analysis

MAX_TEXT = 2_000_000
MAX_WORDS = 50_000
MAX_RANGES = 100_000
PROFILE = "textora-extraction-v1"


class LimitExceeded(ValueError):
    pass


def utf16_offsets(text: str) -> list[int]:
    offsets = [0]
    for character in text:
        offsets.append(offsets[-1] + (2 if ord(character) > 0xFFFF else 1))
    return offsets


def paragraph_ranges(text: str) -> list[tuple[int, int]]:
    ranges = []
    start = 0
    for boundary in re.finditer(r"(?>\r\n|\r|\n)(?:[^\S\r\n]*(?>\r\n|\r|\n))+", text):
        ranges.append((start, boundary.start()))
        start = boundary.end()
    return [*ranges, (start, len(text))]


UNITS = re.compile(r"\s+|[^\s]", re.UNICODE)
SENTENCE_END = re.compile(r"[.!?]+[\"'”’»)]*(?=\s|$)")
ABBREVIATION = re.compile(r"(?:\b(?:Mr|Mrs|Ms|Dr|Prof|St|vs|etc)|\b[A-Z])\.$")
WORD = re.compile(r"[^\W_]+(?:['’][^\W_]+)*", re.UNICODE)
CITATION = re.compile(
    r"\[(?:\d{1,5}(?:\s?[-–,;]\s?\d{1,5})*)\]"
    r"|\([^()\n]{1,120}\b(?:18|19|20)\d{2}[a-z]?[^()\n]{0,50}\)"
    r"|\b[A-Z][\w’'-]{1,40} (?:et al\. )?\((?:18|19|20)\d{2}[a-z]?\)"
)
QUOTE = re.compile(r'“[^”\r\n]+”|"[^"\r\n]+"|‘[^’\r\n]+’')
BIBLIOGRAPHY = re.compile(r"(?im)^[^\S\r\n]*(?:references|bibliography|works cited)[^\S\r\n]*\r?$")


def normalize(text: str, offsets: list[int]) -> tuple[str, list[list[int | bool]]]:
    """Map each normalized UTF-16 run to the original half-open span.

    The fifth value marks linear runs. Other runs map to their full source span.
    """
    units = []
    runs = []
    position = 0
    linear = False
    end_of_text = len(text.rstrip())
    start_of_text = len(text) - len(text.lstrip())
    iterator = iter(UNITS.finditer(text))
    match = next(iterator, None)
    while match is not None:
        start, end = match.span()
        space = match[0].isspace()
        match = next(iterator, None)
        while (
            not space
            and match is not None
            and len(match[0]) == 1
            and unicodedata.category(match[0]).startswith("M")
        ):
            end = match.end()
            match = next(iterator, None)
        if space and (start < start_of_text or end > end_of_text):
            continue
        source = text[start:end]
        unit = " " if space else unicodedata.normalize("NFKC", source).casefold().replace("’", "'")
        length = len(unit.encode("utf-16-le")) // 2
        next_position = position + length
        original_start, original_end = offsets[start], offsets[end]
        direct = length == original_end - original_start and (space or end - start == 1)
        if linear and direct and runs[-1][3] == original_start:
            runs[-1][1] = next_position
            runs[-1][3] = original_end
        else:
            runs.append([position, next_position, original_start, original_end, direct])
        linear = direct
        units.append(unit)
        position = next_position
        if position > MAX_TEXT or len(runs) > MAX_RANGES:
            raise LimitExceeded
    return "".join(units), runs


def preprocess(
    text: str,
    paragraphs: list[tuple[int, int]],
    pages: list[tuple[int, int]],
    headings: list[tuple[int, int, int]],
) -> dict:
    if len(text) > MAX_TEXT or "\0" in text:
        raise LimitExceeded
    offsets = utf16_offsets(text)
    if offsets[-1] > MAX_TEXT or len(paragraphs) > MAX_RANGES:
        raise LimitExceeded

    def span(start: int, end: int) -> list[int]:
        return [offsets[start], offsets[end]]

    def trim(start: int, end: int) -> tuple[int, int]:
        value = text[start:end]
        return start + len(value) - len(value.lstrip()), start + len(value.rstrip())

    words = 0
    for _ in WORD.finditer(text):
        words += 1
        if words > MAX_WORDS:
            raise LimitExceeded

    sentences = []
    paragraph_spans = []
    for start, end in paragraphs:
        start, end = trim(start, end)
        if start >= end:
            continue
        paragraph_spans.append(span(start, end))
        sentence_start = start
        for match in SENTENCE_END.finditer(text, start, end):
            if ABBREVIATION.search(text[max(sentence_start, match.start() - 8) : match.end()]):
                continue
            left, right = trim(sentence_start, match.end())
            if left < right:
                sentences.append(span(left, right))
            sentence_start = match.end()
        left, right = trim(sentence_start, end)
        if left < right:
            sentences.append(span(left, right))
        if len(sentences) > MAX_RANGES:
            raise LimitExceeded

    def markers(pattern: re.Pattern) -> list[list[int]]:
        found = []
        for match in pattern.finditer(text):
            found.append(span(*match.span()))
            if len(found) > MAX_RANGES:
                raise LimitExceeded
        return found

    bibliography = BIBLIOGRAPHY.search(text)
    normalized, mapping = normalize(text, offsets)
    citation_data = citation_extraction(text, offsets)
    quotations = markers(QUOTE)
    return {
        "text": text,
        "normalizedText": normalized,
        "mapping": mapping,
        "paragraphs": paragraph_spans,
        "sentences": sentences,
        "pages": [span(*page) for page in pages],
        "headings": [{"level": level, "range": span(start, end)} for level, start, end in headings],
        "quotations": quotations,
        "citations": markers(CITATION),
        "bibliography": span(bibliography.start(), len(text)) if bibliography else None,
        "citationExtraction": citation_data,
        "writingAnalysis": writing_analysis(
            text, offsets, paragraph_spans, sentences, citation_data, quotations
        ),
        "statistics": {"words": words, "characters": offsets[-1]},
    }
