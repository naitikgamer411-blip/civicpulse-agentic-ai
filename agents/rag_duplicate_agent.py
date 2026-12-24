"""
Agent 2: Policy RAG & SQLite Duplicate Detection Agent.
Retrieves relevant clauses from municipal_sla_policy.md via TF-IDF similarity
and searches open SQLite complaints for potential nearby duplicates.
"""

from __future__ import annotations

import time
from typing import Any, Dict

from rag.retriever import get_policy_retriever
from tools.db_tools import find_duplicate_complaints


def run_rag_duplicate_agent(state: Dict[str, Any]) -> Dict[str, Any]:
    """Execute Agent 2 and populate state['rag'] and state['duplicates']."""
    t0 = time.perf_counter()

    triage = state.get("triage", {})
    category = triage.get("recommended_category") or state.get("category") or "Other"
    description = state.get("description") or ""
    location = state.get("location") or ""

    # 1. Policy RAG Retrieval
    retriever = get_policy_retriever()
    query = f"{category} SLA priority escalation safety keyword HITL duplicate {description}"
    policy_hits = retriever.retrieve(query, top_k=3)

    # 2. SQLite Duplicate Detection
    duplicates = find_duplicate_complaints(category=category, location=location, limit=3)
    top_dup = duplicates[0] if duplicates else None
    dup_status = (
        f"Possible duplicate: {top_dup['id']} ({top_dup['location']}, {top_dup['upvotes']} upvotes)"
        if top_dup
        else "No duplicate found"
    )

    state["rag"] = {
        "chunks": policy_hits,
        "top_citation": policy_hits[0]["citation"] if policy_hits else "municipal_sla_policy.md#sla-priority-tiers-response-deadlines",
    }
    state["duplicates"] = {
        "found": bool(duplicates),
        "matches": [
            {
                "id": d["id"],
                "title": d["title"],
                "location": d["location"],
                "upvotes": d["upvotes"],
                "priority": d["priority"],
            }
            for d in duplicates
        ],
        "status_text": dup_status,
    }

    elapsed_ms = round((time.perf_counter() - t0) * 1000)
    citation_list = ", ".join(c["title"] for c in policy_hits[:2]) or "Municipal SLA Policy"
    state.setdefault("agent_trace", []).append({
        "agent": "Agent 2: Policy RAG & Duplicate Check",
        "status": "completed",
        "mode": "rag+sqlite",
        "durationMs": elapsed_ms,
        "summary": f"Retrieved {len(policy_hits)} policy clause(s) ({citation_list}). Duplicate scan: {dup_status}.",
    })
    return state
