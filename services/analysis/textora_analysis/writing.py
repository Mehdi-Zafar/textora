"""Deterministic English writing review on immutable extracted text."""

import re
import unicodedata
from bisect import bisect_left
from collections import Counter
from collections.abc import Iterator
from functools import lru_cache
from heapq import merge
from itertools import islice

from spellchecker import SpellChecker

METRICS_PROFILE = "writing-metrics-v1"
FEEDBACK_PROFILE = "english-feedback-v1"
MAX_SUGGESTIONS = 200
MAX_UNKNOWN_WORDS = 200
SAMPLE_WORDS = 240
FUNCTION_WORDS = frozenset(
    "a about after all also an and are as at be been before between both but by can could did do "
    "does each for from had has have he her him his how i if in into is it its may more most must "
    "not of on one or our out over she should so some such than that the their them then there "
    "these they this those through to under up us was we were what when where which who will "
    "with would you your".split()
)
LETTER = r"[^\W\d_]"
WORD = re.compile(rf"(?<!\w){LETTER}(?:{LETTER}|[\u0300-\u036f])*(?:['’]{LETTER}+)*(?!\w)")
NONSPACE = re.compile(r"[^\s<>]+")
EMAIL = re.compile(r"[\w.+-]+@[\w.-]+\.[a-z]{2,}", re.IGNORECASE)
GRAMMAR = re.compile(
    r"(?P<repeated>\b(?P<word>the|a|an|and|to|of|in)[ \t]+(?P=word)\b)"
    r"|\b(?:could|should|would|might|must)[ \t]+(?P<modal>of)\b(?![ \t]+course\b)"
    r"|\b(?:(?:we|they|you)[ \t]+(?P<plural>is)|(?:he|she|it)[ \t]+(?P<singular>are))\b",
    re.IGNORECASE,
)
VOWELS = re.compile(r"[aeiouy]+")
CONJUNCTION = re.compile(r"\b(?:and|or|nor)\s+$", re.IGNORECASE)


@lru_cache(maxsize=1)
def dictionary() -> SpellChecker:
    return SpellChecker(language="en", distance=1)


def word_key(value: str) -> str:
    return unicodedata.normalize("NFC", value).casefold().replace("’", "'")


def syllables(word: str) -> int:
    letters = "".join(
        letter for letter in unicodedata.normalize("NFKD", word) if "a" <= letter <= "z"
    )
    groups = len(VOWELS.findall(letters))
    if groups > 1 and letters.endswith("e") and not re.search(r"[^aeiouy]le$", letters):
        groups -= 1
    return max(1, groups)


def overlap_test(spans: list[list[int]]):
    merged: list[list[int]] = []
    for start, end in sorted(spans):
        if merged and start <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], end)
        else:
            merged.append([start, end])
    starts = [span[0] for span in merged]

    def overlaps(start: int, end: int) -> bool:
        index = bisect_left(starts, end) - 1
        return index >= 0 and merged[index][1] > start

    return overlaps


def eligible_english(words: list[str], spell: SpellChecker) -> bool:
    sample = words[:SAMPLE_WORDS]
    recognized = len(sample) - sum(word not in spell for word in sample)
    english_markers = sum(word in FUNCTION_WORDS for word in sample)
    return recognized * 5 >= len(sample) * 3 and (
        english_markers * 7 >= len(sample)
        if len(sample) >= 5
        else english_markers > 0 or recognized == len(sample)
    )


def counts_in_ranges(starts: list[int], ranges: list[list[int]]) -> list[int]:
    return [bisect_left(starts, end) - bisect_left(starts, start) for start, end in ranges]


def writing_metrics(words: list[str], starts: list[int], sentences: list, paragraphs: list) -> dict:
    sentence_sizes = [size for size in counts_in_ranges(starts, sentences) if size]
    paragraph_sizes = [size for size in counts_in_ranges(starts, paragraphs) if size]
    frequencies = Counter(words)
    syllable_count = sum(syllables(word) * count for word, count in frequencies.items())
    sentence_average = len(words) / max(1, len(sentence_sizes))
    syllable_average = syllable_count / len(words)
    repeats = sorted(
        (
            (word, count)
            for word, count in frequencies.items()
            if count > 1 and word not in FUNCTION_WORDS
        ),
        key=lambda row: (-row[1], row[0]),
    )
    return {
        "words": len(words),
        "sentences": len(sentence_sizes),
        "paragraphs": len(paragraph_sizes),
        "syllables": syllable_count,
        "uniqueWords": len(frequencies),
        "averageWordsPerSentence": round(sentence_average, 2),
        "averageWordsPerParagraph": round(len(words) / max(1, len(paragraph_sizes)), 2),
        "longestSentenceWords": max(sentence_sizes, default=0),
        "fleschReadingEase": round(206.835 - 1.015 * sentence_average - 84.6 * syllable_average, 2),
        "fleschKincaidGrade": round(0.39 * sentence_average + 11.8 * syllable_average - 15.59, 2),
        "repeatedWords": [
            {"word": word, "count": count} for word, count in repeats[:10] if len(word) <= 80
        ],
    }


def preserve_case(source: str, replacement: str) -> str:
    if source.isupper():
        return replacement.upper()
    return replacement.capitalize() if source.istitle() else replacement


def grammar_suggestions(text: str, offsets: list[int], skip) -> Iterator[dict]:
    for match in GRAMMAR.finditer(text):
        group = match.lastgroup
        assert group is not None
        start, end = (offsets[index] for index in match.span(group))
        if skip(offsets[match.start()], offsets[match.end()]):
            continue
        if group == "repeated":
            rule, replacement, message = "repeated-word", match["word"], "Review the repeated word."
        elif group == "modal":
            rule, replacement, message = "modal-have", "have", "Use ‘have’ after this modal verb."
        else:
            if CONJUNCTION.search(text[max(0, match.start() - 32) : match.start()]):
                continue
            rule = "subject-verb-agreement"
            replacement = "are" if group == "plural" else "is"
            message = "Check subject–verb agreement."
        yield {
            "category": "grammar",
            "rule": rule,
            "range": [start, end],
            "replacement": preserve_case(match[group], replacement),
            "message": message,
        }


def spelling_suggestions(tokens: list, spell: SpellChecker, skip, budget: dict) -> Iterator[dict]:
    checked: dict[str, str | None] = {}
    for start, end, original, word in tokens:
        if not (word.isascii() and word.isalpha() and 4 <= len(word) <= 20 and original.islower()):
            continue
        if skip(start, end) or word in spell:
            continue
        if word not in checked:
            if len(checked) == MAX_UNKNOWN_WORDS:
                budget["truncated"] = True
                continue
            candidates = spell.candidates(word) or set()
            ranked = sorted(candidates, key=lambda form: (-spell[form], form))
            checked[word] = ranked[0] if ranked and spell[ranked[0]] >= 100 else None
        if replacement := checked[word]:
            yield {
                "category": "spelling",
                "rule": "dictionary-spelling",
                "range": [start, end],
                "replacement": replacement,
                "message": "Check this spelling against the English dictionary.",
            }


def writing_analysis(
    text: str,
    offsets: list[int],
    paragraphs: list,
    sentences: list,
    citations: dict,
    quotations: list,
) -> dict:
    bibliography = [citations["bibliographySection"]] if citations["bibliographySection"] else []
    links = []
    for match in NONSPACE.finditer(text):
        token = match[0].strip(".,;!?()[]\"'“”")
        if token.lower().startswith(("https://", "http://", "www.")) or (
            len(token) <= 254 and "@" in token and EMAIL.fullmatch(token)
        ):
            links.append([offsets[match.start()], offsets[match.end()]])
    omit = overlap_test(bibliography + links)
    tokens = []
    for match in WORD.finditer(text):
        start, end = offsets[match.start()], offsets[match.end()]
        if not omit(start, end):
            tokens.append((start, end, match[0], word_key(match[0])))
    words = [token[3] for token in tokens]
    result = {
        "metricsProfile": METRICS_PROFILE,
        "feedbackProfile": FEEDBACK_PROFILE,
        "status": "empty",
        "metrics": None,
        "suggestions": [],
        "truncated": False,
    }
    if not words:
        return result
    spell = dictionary()
    if not eligible_english(words, spell):
        return {**result, "status": "unsupported-language"}
    ignore = overlap_test(
        bibliography + links + quotations + [item["range"] for item in citations["citations"]]
    )
    budget = {"truncated": False}
    suggestions = list(
        islice(
            merge(
                grammar_suggestions(text, offsets, ignore),
                spelling_suggestions(tokens, spell, ignore, budget),
                key=lambda item: tuple(item["range"]),
            ),
            MAX_SUGGESTIONS + 1,
        )
    )
    return {
        **result,
        "status": "available",
        "metrics": writing_metrics(words, [token[0] for token in tokens], sentences, paragraphs),
        "suggestions": suggestions[:MAX_SUGGESTIONS],
        "truncated": budget["truncated"] or len(suggestions) > MAX_SUGGESTIONS,
    }
