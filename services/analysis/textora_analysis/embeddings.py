"""Optional, offline inference for the pinned English passage embedding profiles."""

import hashlib
import json
from pathlib import Path
from typing import TypedDict

MANIFEST = Path(__file__).with_name("embedding_models.json")
MAX_BATCH = 8
MAX_CHARACTERS = 4096
CPU_THREADS = 2
SELECTED_MODEL = "minilm-fp32"


class FilePin(TypedDict):
    path: str
    filename: str
    bytes: int
    sha256: str


class ModelPin(TypedDict):
    id: str
    repository: str
    revision: str
    license: str
    dimension: int
    maxTokens: int
    pooling: str
    weights: FilePin
    tokenizer: FilePin


def model_pins() -> dict[str, ModelPin]:
    return {model["id"]: model for model in json.loads(MANIFEST.read_bytes())["models"]}


def checked_bytes(directory: Path, pin: FilePin) -> bytes:
    with (directory / pin["filename"]).open("rb") as file:
        data = file.read(pin["bytes"] + 1)
    if len(data) != pin["bytes"] or hashlib.sha256(data).hexdigest() != pin["sha256"]:
        raise ValueError(f"Model artifact does not match its pin: {pin['filename']}")
    return data


class CpuEmbedder:
    def __init__(self, model_id: str, directory: Path):
        import onnxruntime as ort
        from tokenizers import Tokenizer

        self.pin = model_pins()[model_id]
        self.tokenizer = Tokenizer.from_str(
            checked_bytes(directory, self.pin["tokenizer"]).decode()
        )
        pad_id = self.tokenizer.token_to_id("[PAD]")
        if pad_id is None:
            raise ValueError("Pinned tokenizer is missing its padding token")
        self.tokenizer.enable_padding(pad_id=pad_id)
        self.tokenizer.enable_truncation(max_length=self.pin["maxTokens"])
        options = ort.SessionOptions()
        options.intra_op_num_threads = CPU_THREADS
        options.inter_op_num_threads = 1
        options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        self.session = ort.InferenceSession(
            checked_bytes(directory, self.pin["weights"]),
            sess_options=options,
            providers=["CPUExecutionProvider"],
        )
        self.session.disable_fallback()
        self.inputs = {item.name for item in self.session.get_inputs()}
        if self.inputs not in (
            {"input_ids", "attention_mask"},
            {"input_ids", "attention_mask", "token_type_ids"},
        ):
            raise ValueError("Unexpected embedding model inputs")

    def _encode(self, passages: list[str]):
        if not 1 <= len(passages) <= MAX_BATCH or any(
            not passage.strip() or len(passage) > MAX_CHARACTERS or "\0" in passage
            for passage in passages
        ):
            raise ValueError("Passages must be nonempty and within the embedding input limits")
        return self.tokenizer.encode_batch(passages)

    def embed(self, passages: list[str]):
        return self._embed(self._encode(passages))

    def embed_prefixes(self, passages: list[str]):
        encoded = self._encode(passages)
        vectors = self._embed(encoded)
        results = []
        for passage, item, vector in zip(passages, encoded, vectors, strict=True):
            end = max(end for _, end in item.offsets)
            results.append(
                {
                    "vector": vector.tolist(),
                    "endUtf16": len(passage[:end].encode("utf-16-le")) // 2,
                    "truncated": bool(item.overflowing),
                }
            )
        return results

    def _embed(self, encoded):
        import numpy as np

        mask = np.asarray([item.attention_mask for item in encoded], dtype=np.int64)
        feed = {
            "input_ids": np.asarray([item.ids for item in encoded], dtype=np.int64),
            "attention_mask": mask,
        }
        if "token_type_ids" in self.inputs:
            feed["token_type_ids"] = np.asarray([item.type_ids for item in encoded], dtype=np.int64)
        (hidden,) = self.session.run(["last_hidden_state"], feed)
        if hidden.shape != (*mask.shape, self.pin["dimension"]) or not np.isfinite(hidden).all():
            raise ValueError("Unexpected embedding model output")
        if self.pin["pooling"] == "mean":
            vectors = (hidden * mask[:, :, None].astype(hidden.dtype)).sum(axis=1)
            vectors /= mask.sum(axis=1, keepdims=True)
        else:
            vectors = hidden[:, 0, :]
        norms = np.linalg.norm(vectors, axis=1, keepdims=True)
        if not np.isfinite(norms).all() or np.any(norms <= 0):
            raise ValueError("Embedding has an invalid norm")
        return vectors / norms
