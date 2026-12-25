import hashlib
import os
import re
from pathlib import Path

import pytest

from textora_analysis.embeddings import (
    MAX_BATCH,
    MAX_CHARACTERS,
    CpuEmbedder,
    checked_bytes,
    model_pins,
)


def test_models_pin_separate_weight_artifacts_and_versioned_preprocessing():
    pins = model_pins()
    assert set(pins) == {"minilm-fp32", "minilm-int8", "bge-fp32"}
    assert pins["minilm-fp32"]["tokenizer"] == pins["minilm-int8"]["tokenizer"]
    assert len({pin["weights"]["sha256"] for pin in pins.values()}) == len(pins)
    for pin in pins.values():
        assert re.fullmatch(r"[a-f0-9]{40}", pin["revision"])
        assert pin["license"] in {"Apache-2.0", "MIT"}
        assert pin["dimension"] == 384
        assert pin["maxTokens"] == 256
        for artifact in (pin["weights"], pin["tokenizer"]):
            assert Path(artifact["filename"]).name == artifact["filename"]
            assert re.fullmatch(r"[a-f0-9]{64}", artifact["sha256"])
            assert 0 < artifact["bytes"] < 134_000_000


def test_artifact_verification_rejects_same_size_tampering_and_wrong_lengths(tmp_path):
    data = b"known artifact"
    pin = {
        "path": "fixture",
        "filename": "fixture",
        "bytes": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
    }
    destination = tmp_path / pin["filename"]
    destination.write_bytes(data)
    assert checked_bytes(tmp_path, pin) == data
    for invalid in (b"altered bytes!", data[:-1], data + b"x"):
        destination.write_bytes(invalid)
        with pytest.raises(ValueError, match="does not match its pin"):
            checked_bytes(tmp_path, pin)


@pytest.mark.skipif(
    not os.getenv("TEXTORA_EMBEDDING_TEST_ARTIFACTS"),
    reason="requires opt-in pinned model artifacts",
)
@pytest.mark.parametrize("profile", model_pins())
def test_offline_cpu_embeddings_are_bounded_normalized_and_reproducible(profile):
    import numpy as np

    directory = Path(os.environ["TEXTORA_EMBEDDING_TEST_ARTIFACTS"])
    model = CpuEmbedder(profile, directory)
    passages = ["Researchers inspected the samples.", "A short text."]
    result = model.embed(passages)
    assert model.session.get_providers() == ["CPUExecutionProvider"]
    assert result.shape == (2, 384)
    assert result.dtype == np.float32
    np.testing.assert_allclose(np.linalg.norm(result, axis=1), 1, atol=1e-6)
    other_load = CpuEmbedder(profile, directory)
    np.testing.assert_allclose(result, other_load.embed(passages), atol=1e-6, rtol=0)
    if profile == "minilm-fp32":
        np.testing.assert_allclose(result[0], model.embed(passages[:1])[0], atol=1e-6, rtol=0)
    long = "forest " * 300
    np.testing.assert_allclose(
        model.embed([long]), model.embed([long + "different suffix"]), atol=1e-6, rtol=0
    )
    for invalid in (
        [],
        ["   "],
        ["bad\0input"],
        ["x" * (MAX_CHARACTERS + 1)],
        ["x"] * (MAX_BATCH + 1),
    ):
        with pytest.raises(ValueError, match="input limits"):
            model.embed(invalid)
