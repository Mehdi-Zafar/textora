import json

from benchmark_similarity import CORPUS, quality, quality_passes, summarize


def test_frozen_local_similarity_quality_gate():
    cases = json.loads(CORPUS.read_bytes())["cases"]
    results = quality(cases)
    assert quality_passes(summarize(results, "holdout"))
