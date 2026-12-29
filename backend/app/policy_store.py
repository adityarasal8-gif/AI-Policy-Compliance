from __future__ import annotations

import math
import os
import re
import uuid
from collections import Counter
from functools import lru_cache
from pathlib import Path

from .models import PolicyReference

STOP = set("and are but for from have into must not only our shall that the their this through use was will with you your".split())
CLAUSE = re.compile(r"(?im)^(?:policy|section|article|clause)\s+\d+(?:\.\d+)*\b[^\n]{0,110}$")


def tokenize(text: str) -> list[str]:
    words = re.findall(r"[^\W_]{3,}", text.casefold())
    return [w.removesuffix("s") if len(w) > 4 else w for w in words if w not in STOP]


def chunk_text(text: str, size: int = 700, overlap: int = 90) -> list[str]:
    """Keep paragraphs/sentences intact where possible, even for a single long line."""
    if not 0 <= overlap < size // 2:
        raise ValueError("Invalid chunk overlap")
    parts = []
    start = 0
    while start < len(text):
        end = start + size
        if end < len(text):
            for sep in ("\n\n", "\n", ". ", " "):
                boundary = text.rfind(sep, start + size // 2, end)
                if boundary >= 0:
                    end = boundary + len(sep)
                    break
        part = text[start:end].strip()
        if part:
            parts.append(part)
        if end >= len(text):
            break
        start = end - overlap
        space = text.find(" ", start, end)
        if space >= 0:
            start = space + 1
    return parts


@lru_cache(maxsize=1)
def encoder():
    path = os.getenv("EMBEDDING_MODEL_DIR")
    if path:
        from sentence_transformers import SentenceTransformer
        return SentenceTransformer(str(Path(path).resolve(strict=True)), device="cpu")
    return None


def normalized(words, weights):
    vec = {word: (1 + math.log(count)) * weights[word]
           for word, count in Counter(words).items() if word in weights}
    norm = math.sqrt(sum(x*x for x in vec.values())) or 1
    return {word: x / norm for word, x in vec.items()}


class PolicyStore:
    def __init__(self) -> None:
        self.load_references([])

    @property
    def chunk_count(self):
        return len(self.active)

    @property
    def references(self):
        return list(self._references)

    def load_seed_policies(self):
        root = Path(__file__).resolve().parents[2] / "data" / "policy_files"
        for path in sorted(root.glob("*_policy.txt")):
            self.add_policy_text(path.read_text(encoding="utf-8"), path.stem.replace("_", " ").title(), owner="Baseline")

    def load_references(self, references: list[PolicyReference]):
        latest = {}
        for ref in references:
            latest[ref.policy] = max(ref.version, latest.get(ref.policy, 0))
        active = [r for r in references if r.enabled and r.version == latest[r.policy]]
        words = [tokenize(r.section + " " + r.text) for r in active]
        freq = Counter(term for row in words for term in set(row))
        weights = {k: 1 + math.log((1 + len(active)) / (1 + n)) for k, n in freq.items()}
        self.vectors = [normalized(row, weights) for row in words]
        self.weights = weights
        self.dense = encoder().encode([r.text for r in active], normalize_embeddings=True) if active and encoder() else None
        self.active = active
        self._references = list(references)

    def add_policy_text(self, text: str, policy: str, section: str = "Uploaded policy",
                        owner: str = "Compliance", department: str = "All", version: int = 1,
                        createdAt: str | None = None):
        text = text.replace("\r\n", "\n").strip()
        headings = list(CLAUSE.finditer(text))
        starts = sorted({0, *(h.start() for h in headings), len(text)})
        refs = []
        for start, end in zip(starts, starts[1:]):
            part = text[start:end].strip()
            heading = CLAUSE.match(part)
            if headings and not heading and part.upper().startswith("POLICY CATEGORY") and "\n" not in part:
                continue
            for chunk in chunk_text(part):
                refs.append(PolicyReference(
                    id="pol-" + uuid.uuid4().hex, policy=policy,
                    section=heading.group() if heading else section, owner=owner,
                    department=department, text=chunk, version=version, createdAt=createdAt,
                ))
        self.load_references(self._references + refs)
        return refs

    def retrieve(self, query: str, top_k: int = 5, department: str | None = None):
        if not self.active or not query.strip():
            return []
        query_vector = normalized(tokenize(query), self.weights)
        dense = self.dense @ encoder().encode(query, normalize_embeddings=True) if self.dense is not None else None
        ranked = []
        for i, ref in enumerate(self.active):
            if department and ref.department not in ("All", department):
                continue
            score = sum(x * query_vector.get(w, 0) for w, x in self.vectors[i].items())
            if dense is not None and dense[i] >= 0.36:
                score = 0.45 * score + 0.55 * float(dense[i])
            if score > 0:
                ranked.append((score, ref))
        ranked.sort(key=lambda pair: pair[0], reverse=True)
        return [r.model_copy(update={"score": round(s, 4)}) for s, r in ranked[:top_k]]
