from __future__ import annotations

import math
import re
import uuid
from collections import Counter
from .embeddings import encoder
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
            refs = self.add_policy_text(path.read_text(encoding="utf-8"), path.stem.replace("_", " ").title(), owner="Baseline")
            # An unsaved cloud workspace is reconstructed per request. A starter switch
            # must address the same clause until the first durable write.
            for index, ref in enumerate(refs):
                key = f"complylens/starter/{path.name}/{index}/{ref.text}"
                ref.id = "pol-" + uuid.uuid5(uuid.NAMESPACE_URL, key).hex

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
        self.model = encoder() if active else None
        # For large libraries, only embed the in-scope lexical shortlist at query time.
        self.dense = self.model.index([r.text for r in active]) if self.model and len(active) <= 48 else None
        self.active = active
        self._references = list(references)

    def add_policy_text(self, text: str, policy: str, section: str = "Uploaded policy",
                        owner: str = "Compliance", department: str = "All", version: int = 1,
                        createdAt: str | None = None, paged: bool = False):
        refs = []
        pages = text.split("\f") if paged or "\f" in text else [text]
        for number, text in enumerate(pages, 1):
            label = f"Page {number}" if paged or len(pages) > 1 else section
            text = text.replace("\r\n", "\n").strip()
            headings = list(CLAUSE.finditer(text))
            starts = sorted({0, *(h.start() for h in headings), len(text)})
            for start, end in zip(starts, starts[1:]):
                part = text[start:end].strip()
                heading = CLAUSE.match(part)
                if headings and not heading and part.upper().startswith("POLICY CATEGORY") and "\n" not in part:
                    continue
                title = label
                if heading:
                    title = f"{label} · {heading.group()}" if paged else heading.group()
                for chunk in chunk_text(part):
                    refs.append(PolicyReference(
                        id="pol-" + uuid.uuid4().hex, policy=policy,
                        section=title, owner=owner,
                        department=department, text=chunk, version=version, createdAt=createdAt,
                    ))
        if not refs or len(self._references) + len(refs) > 2000:
            raise ValueError("Invalid or oversized policy library")
        self.load_references(self._references + refs)
        return refs

    def retrieve(self, query: str, top_k: int = 5, department: str | None = None):
        if not self.active or not query.strip():
            return []
        query_vector = normalized(tokenize(query), self.weights)
        candidates = [(sum(x * query_vector.get(w, 0) for w, x in self.vectors[i].items()), i)
                      for i, ref in enumerate(self.active) if not department or ref.department in ("All", department)]
        if not candidates:
            return []
        similarities = None
        if self.model:
            if self.dense is None:
                candidates.sort(key=lambda item: item[0], reverse=True)
                candidates = candidates[:max(18, top_k)]
                vectors = self.model.index([self.active[i].text for _, i in candidates])
            else:
                vectors = self.dense[[i for _, i in candidates]]
            samples = [query[:900]]
            if len(query) > 900:
                samples.append(query[-900:])
            if len(query) > 1800:
                mid = len(query) // 2
                samples.append(query[mid-450:mid+450])
            similarities = (vectors @ self.model.encode(samples).T).max(axis=1)
        ranked = []
        for row, (score, i) in enumerate(candidates):
            if similarities is not None and similarities[row] >= 0.36:
                score = 0.45 * score + 0.55 * float(similarities[row])
            if score > 0:
                ranked.append((score, self.active[i]))
        ranked.sort(key=lambda pair: pair[0], reverse=True)
        return [r.model_copy(update={"score": round(s, 4)}) for s, r in ranked[:top_k]]
