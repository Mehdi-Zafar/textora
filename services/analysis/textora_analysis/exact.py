import re
import unicodedata
from collections import defaultdict
from dataclasses import dataclass
from heapq import merge

from .preprocess import MAX_TEXT, MAX_WORDS, LimitExceeded, utf16_offsets

EXACT_PROFILE = "exact-alignment-v2"
SEED_WORDS = 5
EXTENSION_CHUNK_WORDS = 256
MAX_MATCHES = 1000
MAX_EXACT_BODY = 24 * 1024 * 1024
APOSTROPHES = "'’＇"
ASCII_WORD = re.compile(r"[A-Za-z0-9]+(?:'[A-Za-z0-9]+)*")


@dataclass(frozen=True, slots=True)
class Word:
    value: str
    start: int
    end: int


def words(text: str) -> list[Word]:
    if len(text) > MAX_TEXT:
        raise LimitExceeded
    if text.isascii():
        tokens = []
        for match in ASCII_WORD.finditer(text):
            if len(tokens) == MAX_WORDS:
                raise LimitExceeded
            tokens.append(Word(match[0].lower(), *match.span()))
        return tokens
    offsets = utf16_offsets(text)
    if offsets[-1] > MAX_TEXT:
        raise LimitExceeded
    tokens = []
    end = 0
    while end < len(text):
        if not text[end].isalnum():
            end += 1
            continue
        start = end
        end += 1
        while end < len(text):
            character = text[end]
            if character.isalnum() or unicodedata.category(character).startswith("M"):
                end += 1
            elif character in APOSTROPHES and end + 1 < len(text) and text[end + 1].isalnum():
                end += 1
            else:
                break
        if len(tokens) == MAX_WORDS:
            raise LimitExceeded
        value = unicodedata.normalize("NFKC", text[start:end]).casefold().replace("’", "'")
        tokens.append(Word(value, offsets[start], offsets[end]))
    return tokens


def exact_matches(submitted_text: str, source_text: str) -> dict:
    submitted = words(submitted_text)
    source = words(source_text)
    # Share equal word values so repeated chunks can compare by object identity.
    vocabulary: dict[str, str] = {}
    source_values = [vocabulary.setdefault(word.value, word.value) for word in source]
    submitted_values = [vocabulary.setdefault(word.value, word.value) for word in submitted]
    source_index: dict[tuple[str, ...], dict[str | None, list[int]]] = defaultdict(dict)
    for start in range(len(source) - SEED_WORDS + 1):
        seed = tuple(source_values[start : start + SEED_WORDS])
        previous = source_values[start - 1] if start else None
        source_index[seed].setdefault(previous, []).append(start)

    matches = []
    result = {
        "profile": EXACT_PROFILE,
        "minimumWordsPerMatch": SEED_WORDS,
        "submittedWordCount": len(submitted),
        "sourceWordCount": len(source),
        "matches": matches,
        "outputTruncated": False,
    }
    for start in range(len(submitted) - SEED_WORDS + 1):
        seed = tuple(submitted_values[start : start + SEED_WORDS])
        groups = source_index.get(seed)
        if groups is None:
            continue
        previous = submitted_values[start - 1] if start else None
        # A shared predecessor means an earlier seed already covers this alignment.
        positions = merge(
            *(
                group
                for preceding, group in groups.items()
                if previous is None or preceding != previous
            )
        )
        for position in positions:
            if len(matches) == MAX_MATCHES:
                return {**result, "outputTruncated": True}
            count = SEED_WORDS
            limit = min(len(submitted) - start, len(source) - position)
            # Compare long equal runs in bulk, then locate the exact end word by word.
            chunk_end = count + EXTENSION_CHUNK_WORDS
            while (
                chunk_end <= limit
                and submitted_values[start + count : start + chunk_end]
                == source_values[position + count : position + chunk_end]
            ):
                count = chunk_end
                chunk_end += EXTENSION_CHUNK_WORDS
            while (
                count < limit and submitted_values[start + count] == source_values[position + count]
            ):
                count += 1
            matches.append(
                {
                    "submitted": [submitted[start].start, submitted[start + count - 1].end],
                    "source": [source[position].start, source[position + count - 1].end],
                    "submittedWordStart": start,
                    "sourceWordStart": position,
                    "wordCount": count,
                }
            )
    return result
