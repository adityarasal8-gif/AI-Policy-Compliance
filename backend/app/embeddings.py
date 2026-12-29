"""Quantized MiniLM inference. Only the fixed, verified model files go over the network."""
from functools import lru_cache
import hashlib
import logging
import os
from pathlib import Path
from threading import Lock

import requests

SOURCE = "https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/resolve/c9745ed1d9f207416be6d2e6f8de32d1f16199bf/"
FILES = {
    "tokenizer.json": "be50c3628f2bf5bb5e3a7f17b1f74611b2561a3a27eeab05e5aa30f411572037",
    "onnx/model_quint8_avx2.onnx": "b941bf19f1f1283680f449fa6a7336bb5600bdcd5f84d10ddc5cd72218a0fd21",
}
_lock = Lock()


def prepare(directory):
    directory.mkdir(exist_ok=True, parents=True)
    for name, digest in FILES.items():
        path = directory / Path(name).name
        if path.exists() and hashlib.sha256(path.read_bytes()).hexdigest() == digest:
            continue
        result = requests.get(SOURCE + name, timeout=(5, 30))
        result.raise_for_status()
        if hashlib.sha256(result.content).hexdigest() != digest:
            raise ValueError("Model checksum mismatch")
        path.write_bytes(result.content)


class MiniLM:
    def __init__(self, directory):
        import onnxruntime as ort
        from tokenizers import Tokenizer
        prepare(directory)
        self.tokenizer = Tokenizer.from_file(str(directory / "tokenizer.json"))
        self.tokenizer.enable_truncation(max_length=256)
        self.tokenizer.enable_padding()
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 1
        opts.inter_op_num_threads = 1
        opts.enable_cpu_mem_arena = False
        self.session = ort.InferenceSession(str(directory / "model_quint8_avx2.onnx"), opts,
                                            providers=["CPUExecutionProvider"])
        self.inference = Lock()

    def encode(self, texts):
        import numpy as np
        with self.inference:
            batch = self.tokenizer.encode_batch(texts)
            inputs = {key: np.asarray([getattr(t, attr) for t in batch], dtype=np.int64)
                      for key, attr in (("input_ids", "ids"), ("token_type_ids", "type_ids"),
                                        ("attention_mask", "attention_mask"))}
            output = self.session.run(None, inputs)[0]
            mask = inputs["attention_mask"][:, :, None].astype(np.float32)
            vectors = (output * mask).sum(axis=1) / mask.sum(axis=1).clip(min=1)
            return vectors / np.linalg.norm(vectors, axis=1, keepdims=True).clip(min=1e-9)

    @lru_cache(maxsize=256)
    def _policy_batch(self, texts):
        return self.encode(list(texts))

    def index(self, texts):
        import numpy as np
        return np.vstack([self._policy_batch(tuple(texts[i:i+6])) for i in range(0, len(texts), 6)])


@lru_cache(maxsize=1)
def _encoder():
    path = os.getenv("EMBEDDING_MODEL_DIR")
    if not path and not os.getenv("RENDER"):
        return None
    try:
        return MiniLM(Path(path or "/tmp/complylens-minilm"))
    except Exception as exc:
        logging.warning("MiniLM unavailable (%s). Using lexical retrieval.", type(exc).__name__)
        return None


def encoder():
    with _lock:
        return _encoder()
