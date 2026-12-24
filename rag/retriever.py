"""
Zero-Dependency TF-IDF + Keyword Similarity Retriever for Municipal Policy RAG.
Chunks markdown policy documents by section heading and returns ranked citations.
"""

from __future__ import annotations

import math
import re
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List

DOCUMENTS_DIR = Path(__file__).resolve().parent / "documents"

_STOP_WORDS = {
    "the", "and", "for", "with", "that", "this", "from", "are", "was", "were",
    "have", "has", "had", "not", "but", "can", "will", "into", "onto", "must",
    "may", "all", "any", "each", "their", "such", "when", "where", "which", "who",
    "its", "also", "been", "more", "than", "one", "two", "per", "via", "under",
}


_QUERY_EXPANSIONS = {
    "photo": ["photographic", "image", "evidence", "upload", "multimodal"],
    "picture": ["photographic", "image", "evidence"],
    "image": ["photographic", "evidence", "upload"],
    "upload": ["evidence", "photographic", "image"],
    "kachra": ["garbage", "waste", "sanitation", "bin"],
    "kuda": ["garbage", "waste", "sanitation"],
    "paani": ["water", "waterlogging", "supply", "leak"],
    "pani": ["water", "waterlogging", "supply"],
    "gaddha": ["pothole", "road", "asphalt"],
    "sadak": ["road", "pothole"],
    "bijli": ["streetlight", "electrical", "wire", "power"],
    "light": ["streetlight", "pole", "lighting"],
    "naala": ["drainage", "sewage", "drain"],
    "nali": ["drainage", "drain"],
    "sla": ["deadline", "hours", "tier", "response"],
    "urgent": ["critical", "safety", "emergency"],
    "approval": ["hitl", "human", "supervisor"],
}


def _tokenize(text: str, expand: bool = False) -> List[str]:
    words = re.findall(r"[a-z0-9]+", (text or "").lower())
    base = [w for w in words if len(w) >= 3 and w not in _STOP_WORDS]
    if not expand:
        return base
    out = list(base)
    for w in base:
        if w in _QUERY_EXPANSIONS:
            out.extend(_QUERY_EXPANSIONS[w])
    return out


def _slugify(title: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")


class PolicyRetriever:
    """In-memory TF-IDF retriever built from markdown policy documents."""

    def __init__(self, docs_dir: Path = DOCUMENTS_DIR) -> None:
        self.docs_dir = docs_dir
        self.chunks: List[Dict[str, Any]] = []
        self.idf: Dict[str, float] = {}
        self._chunk_tf: List[Dict[str, float]] = []
        self._load_and_index()

    def _load_and_index(self) -> None:
        self.chunks.clear()
        if not self.docs_dir.exists():
            return

        for md_path in sorted(self.docs_dir.glob("*.md")):
            raw = md_path.read_text(encoding="utf-8")
            sections = re.split(r"(?m)^##\s+", raw)
            for idx, part in enumerate(sections):
                part = part.strip()
                if not part:
                    continue
                if idx == 0 and part.startswith("# "):
                    continue
                lines = part.splitlines()
                title = lines[0].strip()
                body = "\n".join(lines[1:]).strip()
                if not body:
                    continue
                self.chunks.append({
                    "id": f"{md_path.name}#{_slugify(title)}",
                    "source": md_path.name,
                    "title": title,
                    "content": body,
                    "tokens": _tokenize(f"{title} {body}"),
                })

        n_docs = len(self.chunks)
        if n_docs == 0:
            return

        doc_freq: Counter[str] = Counter()
        self._chunk_tf = []
        for chunk in self.chunks:
            toks = chunk["tokens"]
            counts = Counter(toks)
            total = max(1, len(toks))
            self._chunk_tf.append({t: c / total for t, c in counts.items()})
            for unique_tok in counts.keys():
                doc_freq[unique_tok] += 1

        self.idf = {
            tok: math.log((n_docs + 1) / (df + 1)) + 1.0
            for tok, df in doc_freq.items()
        }

    def retrieve(self, query: str, top_k: int = 3) -> List[Dict[str, Any]]:
        """Retrieve top-k policy chunks ranked by cosine TF-IDF similarity."""
        if not self.chunks:
            return []

        q_tokens = _tokenize(query, expand=True)
        if not q_tokens:
            return [
                {
                    "citation": c["id"],
                    "title": c["title"],
                    "source": c["source"],
                    "score": 0.0,
                    "snippet": c["content"][:320],
                }
                for c in self.chunks[:top_k]
            ]

        q_counts = Counter(q_tokens)
        q_total = len(q_tokens)
        q_vec = {t: (c / q_total) * self.idf.get(t, 1.0) for t, c in q_counts.items()}
        q_norm = math.sqrt(sum(v * v for v in q_vec.values())) or 1.0

        scored = []
        for i, chunk in enumerate(self.chunks):
            tf_map = self._chunk_tf[i]
            dot = 0.0
            c_norm_sq = 0.0
            for tok, tf_val in tf_map.items():
                weight = tf_val * self.idf.get(tok, 1.0)
                c_norm_sq += weight * weight
                if tok in q_vec:
                    dot += weight * q_vec[tok]
            c_norm = math.sqrt(c_norm_sq) or 1.0
            cosine = dot / (q_norm * c_norm)

            # Mild keyword boost for exact section title matches
            title_lower = chunk["title"].lower()
            boost = sum(0.08 for tok in set(q_tokens) if tok in title_lower)
            score = round(cosine + boost, 4)

            if score > 0:
                snippet = re.sub(r"\s+", " ", chunk["content"]).strip()
                if len(snippet) > 340:
                    snippet = snippet[:337] + "..."
                scored.append({
                    "citation": chunk["id"],
                    "title": chunk["title"],
                    "source": chunk["source"],
                    "score": score,
                    "snippet": snippet,
                })

        scored.sort(key=lambda item: item["score"], reverse=True)
        return scored[:top_k]


# Shared singleton retriever instance
_retriever_instance: PolicyRetriever | None = None


def get_policy_retriever() -> PolicyRetriever:
    global _retriever_instance
    if _retriever_instance is None:
        _retriever_instance = PolicyRetriever()
    return _retriever_instance
