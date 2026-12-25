"""Experimental CPU classifier and assessment of original English passages."""

import json
import math
import re
import unicodedata
from bisect import bisect_left, bisect_right
from collections.abc import Iterator
from itertools import islice
from pathlib import Path

from .citations import AFTER_REFERENCES, HEADING
from .embeddings import CPU_THREADS, checked_bytes
from .preprocess import MAX_TEXT, QUOTE, utf16_offsets
from .writing import SAMPLE_WORDS, WORD, dictionary, eligible_english, word_key

MODEL = json.loads(Path(__file__).with_name("assessment_model.json").read_bytes())
MIN_TOKENS = 128
MAX_TOKENS = 512
MAX_PASSAGE = 8192
MAX_SCAN = 32_768
MAX_WINDOWS = 12
MAX_EXCLUSIONS = 4096
PROFILE = f"{MODEL['id']}@{MODEL['revision']}/english-passages-v1"
NON_PROSE = re.compile(r"(?m)^[^\r\n]*(?:\t|\|)[^\r\n]*(?:\t|\|)[^\r\n]*|`[^`\r\n]+`")
STRUCTURED_LINE = re.compile(
    r"(?m)^(?:[ \t]{0,3}#{1,6}[ \t]+|[ \t]{0,3}</?(?:table|tr|td|pre)\b|[ \t]*(?:def|class|function)[ \t]+\w+[ \t]*[(\{])[^\r\n]*"
)
FENCE = re.compile(r"(?m)^[ \t]{0,3}(?:`{3,}|~{3,})[^\r\n]*")
WHITESPACE = re.compile(r"\s+")


class CpuClassifier:
    def __init__(self, directory: Path, pin=MODEL):
        import onnxruntime as ort
        from tokenizers import Tokenizer

        if pin["labels"] != ["human", "ai_generated"]:
            raise ValueError("Unexpected classifier labels")
        self.profile = f"{pin['id']}@{pin['revision']}/english-passages-v1"
        self.tokenizer = Tokenizer.from_str(checked_bytes(directory, pin["tokenizer"]).decode())
        self.tokenizer.no_truncation()
        self.tokenizer.no_padding()
        ort.disable_telemetry_events()
        options = ort.SessionOptions()
        options.intra_op_num_threads = CPU_THREADS
        options.inter_op_num_threads = 1
        options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        self.session = ort.InferenceSession(
            checked_bytes(directory, pin["weights"]),
            sess_options=options,
            providers=["CPUExecutionProvider"],
        )
        self.session.disable_fallback()
        inputs = {item.name: item.type for item in self.session.get_inputs()}
        if (
            self.session.get_providers() != ["CPUExecutionProvider"]
            or inputs
            != {
                "input_ids": "tensor(int64)",
                "attention_mask": "tensor(int64)",
            }
            or [item.name for item in self.session.get_outputs()] != ["logits"]
        ):
            raise ValueError("Unexpected classifier model signature")

    def classify(self, encoding) -> float:
        import numpy as np

        if not MIN_TOKENS <= len(encoding.ids) <= MAX_TOKENS:
            raise ValueError("Unsupported token count")
        ids = np.asarray([encoding.ids], dtype=np.int64)
        mask = np.asarray([encoding.attention_mask], dtype=np.int64)
        (logits,) = self.session.run(["logits"], {"input_ids": ids, "attention_mask": mask})
        if logits.shape != (1, 2) or not np.isfinite(logits).all():
            raise ValueError("Unexpected classifier output")
        difference = float(logits[0, 1]) - float(logits[0, 0])
        tail = math.exp(-abs(difference))
        return 1 / (1 + tail) if difference >= 0 else tail / (1 + tail)


def decide(score: float, cutoffs: tuple[float, float] | None) -> str:
    if cutoffs is not None:
        lower, upper = cutoffs
        if score <= lower:
            return "low"
        if score >= upper:
            return "elevated"
    return "uncertain"


def spans_between_exclusions(
    end: int, excluded: list[tuple[int, int]]
) -> Iterator[tuple[int, int]]:
    position = 0
    for left, right in sorted(excluded):
        if left >= end:
            break
        if left > position:
            yield position, left
        position = max(position, right)
    if position < end:
        yield position, end


def local_exclusions(text: str) -> Iterator[tuple[int, int]]:
    for regex in (QUOTE, NON_PROSE, STRUCTURED_LINE):
        yield from (match.span() for match in regex.finditer(text))
    start = None
    for match in FENCE.finditer(text):
        if start is None:
            start = match.start()
        else:
            yield start, match.end()
            start = None
    if start is not None:
        yield start, len(text)
    if heading := HEADING.search(text):
        end = AFTER_REFERENCES.search(text, heading.end())
        yield heading.start(), end.start() if end else len(text)


def candidates(text: str, start: int, end: int, tokenizer):
    breaks = [match.start() for match in WHITESPACE.finditer(text, start, end)]
    cursor = start
    while cursor < end:
        while cursor < end and text[cursor].isspace():
            cursor += 1
        if cursor == end:
            break
        tail = min(end, cursor + MAX_PASSAGE)
        if tail < end:
            index = bisect_right(breaks, tail) - 1
            if index < 0 or breaks[index] <= cursor:
                following = bisect_right(breaks, tail)
                next_cursor = breaks[following] if following < len(breaks) else end
                yield cursor, next_cursor, None
                cursor = next_cursor
                continue
            tail = breaks[index]
        tail = cursor + len(text[cursor:tail].rstrip())
        encoding = tokenizer.encode(text[cursor:tail])
        if len(encoding.ids) > MAX_TOKENS:
            boundary = cursor + encoding.offsets[MAX_TOKENS - 2][1]
            index = bisect_right(breaks, boundary) - 1
            while index >= 0 and breaks[index] > cursor:
                tail = breaks[index]
                encoding = tokenizer.encode(text[cursor:tail])
                if len(encoding.ids) <= MAX_TOKENS:
                    break
                index -= 1
            else:
                following = bisect_right(breaks, cursor)
                next_cursor = breaks[following] if following < len(breaks) else end
                yield cursor, next_cursor, None
                cursor = next_cursor
                continue
        yield cursor, tail, encoding
        cursor = tail


def eligible_passage(text: str, encoding) -> str | None:
    if encoding is None:
        return "input-limit"
    if len(encoding.ids) < MIN_TOKENS:
        return "short-text"
    if "\ufffd" in text or any(
        unicodedata.category(char) in {"Cc", "Cf", "Cs"} and char not in "\r\n\t" for char in text
    ):
        return "damaged-text"
    sample = [word_key(match[0]) for match in islice(WORD.finditer(text), SAMPLE_WORDS)]
    letters = [char for char in text if char.isalpha()]
    non_latin = sum("LATIN" not in unicodedata.name(char, "") for char in letters)
    if not sample or non_latin * 20 > len(letters) or not eligible_english(sample, dictionary()):
        return "unsupported-language"
    return None


def assessment_input(body):
    if not isinstance(body, dict) or set(body) != {"text", "excludedRanges"}:
        raise ValueError("Invalid assessment input")
    text = body["text"]
    if not isinstance(text, str) or not text.strip() or len(text) > MAX_TEXT or "\0" in text:
        raise ValueError("Invalid assessment text")
    length = len(text.encode("utf-16-le")) // 2
    ranges = body["excludedRanges"]
    if length > MAX_TEXT or not isinstance(ranges, list) or len(ranges) > MAX_EXCLUSIONS:
        raise ValueError("Invalid assessment ranges")
    for span in ranges:
        if not isinstance(span, list) or len(span) != 2 or any(type(n) is not int for n in span):
            raise ValueError("Invalid assessment range")
        start, end = span
        if not 0 <= start < end <= length:
            raise ValueError("Invalid assessment range")
    return text, length, ranges


def assess(body, model, cutoffs: tuple[float, float] | None = None):
    text, length, excluded_ranges = assessment_input(body)
    offsets = utf16_offsets(text)
    prefix_end = bisect_right(offsets, MAX_SCAN) - 1
    text = text[:prefix_end]
    excluded = list(local_exclusions(text))
    for start, end in excluded_ranges:
        left, right = bisect_left(offsets, start), bisect_left(offsets, end)
        if offsets[left] != start or offsets[right] != end:
            raise ValueError("Assessment range splits a UTF-16 character")
        excluded.append((left, right))

    windows = []
    scanned = 0
    truncated = offsets[prefix_end] < length
    for left, right in spans_between_exclusions(prefix_end, excluded):
        for start, end, encoding in candidates(text, left, right, model.tokenizer):
            if len(windows) == MAX_WINDOWS:
                truncated = True
                break
            reason = eligible_passage(text[start:end], encoding)
            score = None if reason else model.classify(encoding)
            windows.append(
                {
                    "range": [offsets[start], offsets[end]],
                    "tokenCount": len(encoding.ids) if encoding is not None else None,
                    "state": "unsupported" if score is None else decide(score, cutoffs),
                    "reason": reason,
                    "score": score,
                }
            )
            scanned = offsets[end]
        else:
            continue
        break
    else:
        scanned = offsets[prefix_end]
    return {
        "profile": model.profile,
        "status": "available"
        if any(row["score"] is not None for row in windows)
        else "unsupported",
        "coverage": {
            "totalUtf16": length,
            "reviewedUtf16": scanned,
            "scoredUtf16": sum(
                end - start
                for row in windows
                if row["score"] is not None
                for start, end in [row["range"]]
            ),
            "truncated": truncated,
        },
        "passages": windows,
    }
