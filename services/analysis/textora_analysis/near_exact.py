from collections import defaultdict
from itertools import groupby

from .exact import Word, words

NEAR_EXACT_PROFILE = "near-exact-alignment-v1"
MIN_WORDS = 6
MIN_EQUAL_WORDS = 5
MAX_WORDS_PER_PASSAGE = 64
MAX_EDITS = 6
MAX_ANCHOR_CONTEXT = 16
MAX_SEED_OCCURRENCES = 32
MAX_CANDIDATE_PAIRS = 2048  # Per direction, before ranking.
MAX_ALIGNMENTS = 256  # Per direction.
MAX_NEAR_MATCHES = 128


def bigrams(values: list[str]) -> dict[tuple[str, str], list[int]]:
    positions = defaultdict(list)
    for start in range(len(values) - 2):
        positions[values[start], values[start + 1]].append(start)
    return positions


def candidates(submitted: list[str], source: list[str]) -> tuple[list[tuple[int, int]], bool]:
    submitted_index = bigrams(submitted)
    source_index = bigrams(source)
    shared = submitted_index.keys() & source_index.keys()
    ranked_seeds = sorted(
        shared, key=lambda seed: (len(submitted_index[seed]) * len(source_index[seed]), seed)
    )
    ranked_pairs = []
    examined = 0
    truncated = False
    for seed in ranked_seeds:
        submitted_starts, source_starts = submitted_index[seed], source_index[seed]
        if max(len(submitted_starts), len(source_starts)) > MAX_SEED_OCCURRENCES:
            truncated = True
            continue
        for left in submitted_starts:
            left_context = set(submitted[left : left + MAX_ANCHOR_CONTEXT])
            for right in source_starts:
                # Use the last bigram of a contiguous run, adjacent to the first possible edit.
                if submitted[left + 2] == source[right + 2]:
                    continue
                examined += 1
                if examined > MAX_CANDIDATE_PAIRS:
                    ranked_pairs.sort()
                    return [(i, j) for _, i, j in ranked_pairs[:MAX_ALIGNMENTS]], True
                right_context = set(source[right : right + MAX_ANCHOR_CONTEXT])
                similarity = len(left_context & right_context) / len(left_context | right_context)
                ranked_pairs.append((-similarity, left, right))
    ranked_pairs.sort()
    return (
        [(i, j) for _, i, j in ranked_pairs[:MAX_ALIGNMENTS]],
        truncated or len(ranked_pairs) > MAX_ALIGNMENTS,
    )


def align_suffix(
    submitted: list[str], source: list[str], anchor_count: int
) -> tuple[int, int, list[str]] | None:
    # Each reachable cell records its edit distance, negated equal count, and traceback step.
    cells = {(0, 0): (0, 0, "")}
    best = (0, 0)
    best_rank = (0, 0)
    for i in range(len(submitted) + 1):
        for j in range(max(0, i - MAX_EDITS), min(len(source), i + MAX_EDITS) + 1):
            if i == j == 0:
                continue
            steps = []
            if i and j and (previous := cells.get((i - 1, j - 1))) is not None:
                if submitted[i - 1] == source[j - 1]:
                    steps.append((previous[0], previous[1] - 1, "equal"))
                else:
                    steps.append((previous[0] + 1, previous[1], "substitution"))
            if (previous := cells.get((i - 1, j))) is not None:
                steps.append((previous[0] + 1, previous[1], "insertion"))
            if (previous := cells.get((i, j - 1))) is not None:
                steps.append((previous[0] + 1, previous[1], "deletion"))
            if not steps:
                continue
            distance, negative_equal, operation = min(steps)
            if distance > MAX_EDITS:
                continue
            cells[i, j] = distance, negative_equal, operation
            equal_words = anchor_count - negative_equal
            rank = (equal_words, -distance)
            if (
                operation == "equal"
                and distance > 0
                and anchor_count + min(i, j) >= MIN_WORDS
                and equal_words >= MIN_EQUAL_WORDS
                and 3 * distance <= equal_words
                and rank > best_rank
            ):
                best, best_rank = (i, j), rank
    if best == (0, 0):
        return None

    i, j = best
    operations = []
    while i or j:
        operation = cells[i, j][2]
        operations.append(operation)
        i -= operation != "deletion"
        j -= operation != "insertion"
    return *best, ["equal"] * anchor_count + operations[::-1]


def near_match(
    submitted: list[str], source: list[str], left: int, right: int
) -> tuple[int, int, int, int, list[str]] | None:
    left_end, right_end = left + 2, right + 2
    while (
        left > 0
        and right > 0
        and left_end - left < MAX_ANCHOR_CONTEXT
        and submitted[left - 1] == source[right - 1]
    ):
        left -= 1
        right -= 1
    alignment = align_suffix(
        submitted[left_end : left + MAX_WORDS_PER_PASSAGE],
        source[right_end : right + MAX_WORDS_PER_PASSAGE],
        left_end - left,
    )
    if alignment is None:
        return None
    submitted_count, source_count, operations = alignment
    return left, left_end + submitted_count, right, right_end + source_count, operations


def word_range(tokens: list[Word], start: int, end: int) -> list[int]:
    return [tokens[start].start, tokens[end - 1].end]


def near_exact_matches(submitted_text: str, source_text: str) -> dict:
    submitted = words(submitted_text)
    source = words(source_text)
    submitted_values = [word.value for word in submitted]
    source_values = [word.value for word in source]
    matches = {}
    search_truncated = False
    if min(len(submitted), len(source)) >= MIN_WORDS and submitted_values != source_values:
        for reverse in (False, True):
            left_values = submitted_values[::-1] if reverse else submitted_values
            right_values = source_values[::-1] if reverse else source_values
            anchors, truncated = candidates(left_values, right_values)
            search_truncated |= truncated
            for left, right in anchors:
                match = near_match(left_values, right_values, left, right)
                if match is None:
                    continue
                i, end_i, j, end_j, operations = match
                if reverse:
                    i, end_i = len(submitted) - end_i, len(submitted) - i
                    j, end_j = len(source) - end_j, len(source) - j
                    operations.reverse()
                key = (i, j, end_i, end_j)
                equal_count = operations.count("equal")
                edit_distance = len(operations) - equal_count
                previous = matches.get(key)
                if previous is not None and (
                    previous["editDistance"],
                    -previous["matchingWordCount"],
                ) <= (
                    edit_distance,
                    -equal_count,
                ):
                    continue
                matches[key] = {
                    "submitted": word_range(submitted, i, end_i),
                    "source": word_range(source, j, end_j),
                    "submittedWordStart": i,
                    "sourceWordStart": j,
                    "submittedWordCount": end_i - i,
                    "sourceWordCount": end_j - j,
                    "matchingWordCount": equal_count,
                    "editDistance": edit_distance,
                    "alignment": [
                        {"operation": operation, "wordCount": sum(1 for _ in group)}
                        for operation, group in groupby(operations)
                    ],
                }
    retained = [matches[key] for key in sorted(matches)[:MAX_NEAR_MATCHES]]
    for match in retained:
        i, j = match["submittedWordStart"], match["sourceWordStart"]
        ranges = []
        for step in match["alignment"]:
            operation, count = step["operation"], step["wordCount"]
            end_i = i if operation == "deletion" else i + count
            end_j = j if operation == "insertion" else j + count
            ranges.append(
                {
                    "submitted": word_range(submitted, i, end_i) if i < end_i else None,
                    "source": word_range(source, j, end_j) if j < end_j else None,
                }
            )
            i, j = end_i, end_j
        match["alignmentRanges"] = ranges
    return {
        "profile": NEAR_EXACT_PROFILE,
        "submittedWordCount": len(submitted),
        "sourceWordCount": len(source),
        "candidateSearchTruncated": search_truncated,
        "outputTruncated": len(matches) > MAX_NEAR_MATCHES,
        "matches": retained,
    }
