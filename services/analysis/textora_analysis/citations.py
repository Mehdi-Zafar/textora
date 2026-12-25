"""Extract bounded citation markers from original document text."""

import re
from heapq import merge

PROFILE = "ieee-apa-citations-v2"
MAX_MARKERS = 2_000
MAX_TARGETS = 32
MAX_AUTHORS = 20
MAX_AUTHOR_LENGTH = 80
YEAR = r"(?:(?:1[5-9]|20|21)[0-9]{2}[a-z]?|n\.d\.)"
NUMBER = r"[1-9][0-9]{0,4}"
DASH = r"[-–—]"
LETTER = r"[^\W\d_]"
NAME_WORD = rf"{LETTER}(?:{LETTER}|[\u0300-\u036f’'\-]){{0,48}}"
SURNAME = rf"(?:(?:al|da|de|del|della|di|du|la|le|van|von)[ \t]+){{0,3}}{NAME_WORD}"
NAME_PAIR = rf"{SURNAME}(?:[ \t]+(?:and|&)[ \t]+{SURNAME})?"
AUTHOR_EXPRESSION = re.compile(rf"{NAME_PAIR}(?:[ \t]+et[ \t]+al\.)?")
NARRATIVE = re.compile(rf"(?<!\w)(?P<author>{AUTHOR_EXPRESSION.pattern})[ \t]+$")
GROUP_AUTHOR = re.compile(rf"{NAME_WORD}(?:[ \t]+{NAME_WORD}){{1,5}}")
AUTHOR_CONNECTOR = re.compile(r"[ \t]+(?:and|&)[ \t]+")
PARENTHETICAL = re.compile(r"(?<!\()\(([^()]{1,420})\)(?!\))")
SOFT_SPACING = r"[ \t]*(?:(?>\r\n|\r|\n)[ \t]*)?"
NUMBERED = re.compile(
    rf"(?<![\w\[])(?:\[([0-9][^\[\]]{{0,119}})\])"
    rf"(?:{SOFT_SPACING}{DASH}{SOFT_SPACING}\[({NUMBER})\])?(?![\w\]])"
)
NUMBER_RANGE = re.compile(rf"({NUMBER})(?:[ \t]*{DASH}[ \t]*({NUMBER}))?")
YEAR_TOKEN = re.compile(YEAR)
YEAR_LIST = re.compile(rf"{YEAR}(?:[ \t]*,[ \t]*{YEAR})*")
LOCATOR = re.compile(
    rf"(?:p{{1,2}}\.|paras?\.|chap\.|sec\.)[ \t]+[0-9]{{1,6}}"
    rf"(?:[ \t]*{DASH}[ \t]*[0-9]{{1,6}})?"
)
NUMBERED_LOCATOR = re.compile(rf"({NUMBER})[ \t]*,[ \t]*{LOCATOR.pattern}")

HEADING = re.compile(
    r"(?i)(?:^|(?<=[\r\n]))[ \t]*(?:references|bibliography|works cited)[ \t]*:?[ \t]*(?=[\r\n]|$)"
)
AFTER_REFERENCES = re.compile(
    r"(?i)(?:^|(?<=[\r\n]))[ \t]*"
    r"(?:appendices|appendix(?:[ \t]+[a-z0-9]{1,3})?(?:[.:][^\r\n]{0,100})?"
    r"|acknowledg(?:e)?ments|supplementary materials)[ \t]*:?[ \t]*(?=[\r\n]|$)"
)
LINE = re.compile(r"[^\r\n]+")
BLANK = re.compile(r"(?>\r\n|\r|\n)[ \t]*(?:\r\n|\r|\n)")
LINE_BREAK_SPACES = str.maketrans("\r\n", "  ")
REFERENCE_LABEL = re.compile(rf"\[({NUMBER})\][ \t\r\n]*")
REFERENCE_AUTHOR = re.compile(rf"(?P<author>{SURNAME}),[ \t\r\n]*(?:{LETTER}\.[ \t\r\n]*){{1,6}}")
REFERENCE_DATE = re.compile(rf"[ \t\r\n]*\(({YEAR})(?:,[^()\r\n]{{1,36}})?\)[ \t]*\.")
GROUP_REFERENCE = re.compile(
    rf"(?P<author>{GROUP_AUTHOR.pattern})\.[ \t\r\n]*"
    rf"\((?P<year>{YEAR})(?:,[^()\r\n]{{1,36}})?\)[ \t]*\."
)


def numbered_key(first: str, last: str | None = None) -> dict:
    return {"kind": "numbered", "first": int(first), "last": int(last or first)}


def author_year(authors: list[str], year: str, et_al: bool = False) -> dict:
    return {"kind": "author-year", "authors": authors, "year": year, "etAl": et_al}


def author_names(expression: str) -> tuple[list[str], bool] | None:
    if AUTHOR_EXPRESSION.fullmatch(expression):
        abbreviated = re.search(r"[ \t]+et[ \t]+al\.$", expression)
        explicit = expression[: abbreviated.start()] if abbreviated else expression
        names = AUTHOR_CONNECTOR.split(explicit)
        if abbreviated and len(names) != 1:
            return None
        if all(name.split()[-1][0].isupper() and len(name) <= MAX_AUTHOR_LENGTH for name in names):
            return [" ".join(name.split()) for name in names], abbreviated is not None
    if (
        GROUP_AUTHOR.fullmatch(expression)
        and len(expression) <= MAX_AUTHOR_LENGTH
        and all(word[0].isupper() for word in expression.split())
    ):
        return [" ".join(expression.split())], False
    return None


def numbered_markers(text: str, start: int, end: int):
    for match in NUMBERED.finditer(text, start, end):
        head, tail = match.groups()
        if BLANK.search(head):
            continue
        head = head.translate(LINE_BREAK_SPACES)
        locator = NUMBERED_LOCATOR.fullmatch(head.strip())
        if locator and not tail:
            yield match.start(), match.end(), "numbered", [numbered_key(locator[1])]
            continue
        pieces = re.split(r"[;,]", head)
        ranges = []
        for piece in pieces:
            bounds = NUMBER_RANGE.fullmatch(piece.strip())
            if not bounds:
                break
            first, last = bounds.groups()
            if tail and (len(pieces) != 1 or last):
                break
            key = numbered_key(first, tail or last)
            if key["last"] < key["first"]:
                break
            ranges.append(key)
        else:
            yield match.start(), match.end(), "numbered", ranges


def parenthetical_targets(body: str) -> list[dict]:
    targets = []
    for part in body.split(";"):
        name, *parts = [piece.strip() for piece in part.split(",")]
        name = re.sub(r"^(?:see(?: also)?|cf\.)[ \t]+", "", name)
        authors = author_names(name)
        if not authors:
            return []
        if parts and LOCATOR.fullmatch(parts[-1]):
            parts.pop()
        if not parts or any(not YEAR_TOKEN.fullmatch(year) for year in parts):
            return []
        names, abbreviated = authors
        targets.extend(author_year(names, year, abbreviated) for year in parts)
    return targets


def author_year_markers(text: str, start: int, end: int):
    for match in PARENTHETICAL.finditer(text, start, end):
        if BLANK.search(match[1]):
            continue
        body = match[1].translate(LINE_BREAK_SPACES).strip()
        if YEAR_LIST.fullmatch(body):
            prefix_start = max(start, match.start() - 180)
            preceding = text[prefix_start : match.start()]
            # Preserve character positions while treating wrapped lines as spaces.
            paragraph_start = 0
            for blank in BLANK.finditer(preceding):
                paragraph_start = blank.end()
            candidate = NARRATIVE.search(preceding.translate(LINE_BREAK_SPACES), paragraph_start)
            if not candidate:
                continue
            authors = author_names(candidate["author"])
            if authors:
                names, abbreviated = authors
                years = YEAR_TOKEN.findall(body)
                yield (
                    prefix_start + candidate.start(),
                    match.end(),
                    "narrative",
                    [author_year(names, year, abbreviated) for year in years],
                )
        else:
            targets = parenthetical_targets(body)
            if targets:
                yield match.start(), match.end(), "parenthetical", targets


def reference_key(entry: str) -> dict | None:
    numbered = REFERENCE_LABEL.match(entry)
    if numbered and any(character.isalnum() for character in entry[numbered.end() :]):
        return numbered_key(numbered[1])
    group = GROUP_REFERENCE.match(entry)
    if group and entry[group.end() :].strip():
        group_name = author_names(group["author"])
        if group_name:
            return author_year(group_name[0], group["year"])
    position = 0
    names = []
    while author := REFERENCE_AUTHOR.match(entry, position):
        name = author["author"]
        if len(name) > MAX_AUTHOR_LENGTH or not name.split()[-1][0].isupper():
            return None
        names.append(" ".join(name.split()))
        position = author.end()
        date = REFERENCE_DATE.match(entry, position)
        if date and entry[date.end() :].strip():
            return author_year(names, date[1])
        if len(names) == MAX_AUTHORS:
            break
        separator = re.match(r",[ \t\r\n]*(?:&[ \t\r\n]*)?", entry[position:])
        if separator is None:
            break
        position += separator.end()
    return None


def reference_ranges(text: str, start: int, end: int):
    entry_start = entry_end = None
    for line in LINE.finditer(text, start, end):
        cleaned = line[0].strip()
        if not cleaned:
            continue
        left = line.start() + len(line[0]) - len(line[0].lstrip())
        right = left + len(cleaned)
        begins_entry = bool(
            re.match(r"\[[0-9]", cleaned)
            or REFERENCE_AUTHOR.match(cleaned)
            or GROUP_REFERENCE.match(cleaned)
        )
        if entry_start is not None:
            author_continuation = text[entry_end - 1] == "," and REFERENCE_AUTHOR.match(cleaned)
            if BLANK.search(text, entry_end, left) or (begins_entry and not author_continuation):
                yield entry_start, entry_end
                entry_start = None
        if entry_start is None:
            entry_start = left
        entry_end = right
    if entry_start is not None:
        yield entry_start, entry_end


def citation_extraction(text: str, offsets: list[int]) -> dict:
    def span(start: int, end: int) -> list[int]:
        return [offsets[start], offsets[end]]

    heading = HEADING.search(text)
    bibliography_section = None
    ranges = [(0, len(text))]
    references = []
    citations = []
    truncated = False
    if heading:
        next_section = AFTER_REFERENCES.search(text, heading.end())
        end = next_section.start() if next_section else len(text)
        bibliography_section = span(heading.start(), end)
        ranges = [(0, heading.start()), (end, len(text))]
        for left, right in reference_ranges(text, heading.end(), end):
            if len(references) == MAX_MARKERS:
                truncated = True
                break
            references.append({"range": span(left, right), "key": reference_key(text[left:right])})
    for start, end in ranges:
        for left, right, form, targets in merge(
            numbered_markers(text, start, end), author_year_markers(text, start, end)
        ):
            if len(citations) == MAX_MARKERS:
                truncated = True
                break
            truncated |= len(targets) > MAX_TARGETS
            citations.append(
                {"range": span(left, right), "form": form, "targets": targets[:MAX_TARGETS]}
            )
    return {
        "profile": PROFILE,
        "citations": citations,
        "references": references,
        "bibliographySection": bibliography_section,
        "truncated": truncated,
    }
