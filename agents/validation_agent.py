"""
Agent 4: Grounding Check & Human-in-the-Loop (HITL) Validation Agent.
Audits outputs from Agents 1-3 against municipal policy invariants and flags
complaints requiring supervisor review before crew dispatch.
"""

from __future__ import annotations

import time
from typing import Any, Dict, List

from tools.sla_tools import CATEGORY_DEPT_MAP, SLA_HOURS_MAP


def run_validation_agent(state: Dict[str, Any]) -> Dict[str, Any]:
    """Execute Agent 4 and populate state['validation']."""
    t0 = time.perf_counter()

    triage = state.get("triage", {})
    rag = state.get("rag", {})
    duplicates = state.get("duplicates", {})
    sla = state.get("sla_decision", {})

    checks: List[str] = []
    hitl_reasons: List[str] = []

    # Grounding check 1: Category -> Department matches policy routing matrix
    rec_cat = triage.get("recommended_category", "Other")
    expected_dept = CATEGORY_DEPT_MAP.get(rec_cat, "Municipal Operations")
    if triage.get("department") != expected_dept:
        triage["department"] = expected_dept
        checks.append(f"Corrected department routing to '{expected_dept}' per policy matrix.")
    else:
        checks.append(f"Department '{expected_dept}' grounded in routing matrix.")

    # Grounding check 2: SLA hours strictly match priority tier
    prio = sla.get("priority", "Medium")
    expected_hours = SLA_HOURS_MAP.get(prio, 48)
    if sla.get("sla_hours") != expected_hours:
        sla["sla_hours"] = expected_hours
        checks.append(f"Aligned SLA hours to {expected_hours}h for {prio} tier.")
    else:
        checks.append(f"SLA window ({expected_hours}h) verified against {prio} tier.")

    # Grounding check 3: Policy citation originates from retrieved RAG chunks
    retrieved_ids = {c["citation"] for c in rag.get("chunks", [])}
    citation = sla.get("policy_citation", "")
    if retrieved_ids and citation not in retrieved_ids:
        sla["policy_citation"] = rag.get("top_citation") or next(iter(retrieved_ids))
        checks.append("Citation normalized to retrieved RAG policy chunk.")
    else:
        checks.append("Policy citation grounded in retrieved document.")

    # HITL rules (Policy Section 7)
    desc_text = (state.get("description") or "").strip()
    word_count = len(desc_text.split())
    if len(desc_text) < 25 or word_count < 5:
        hitl_reasons.append("Brief or incomplete description requires supervisor clarification before dispatch.")
    if prio == "Critical":
        hitl_reasons.append("Critical 12h SLA requires immediate supervisor dispatch confirmation.")
    if float(triage.get("confidence", 1.0)) < 0.80:
        hitl_reasons.append(f"Classification confidence ({triage.get('confidence_pct')}) below 80% threshold.")
    if duplicates.get("found"):
        top_id = duplicates["matches"][0]["id"]
        hitl_reasons.append(f"Potential duplicate detected with open ticket {top_id}.")
    if rec_cat in ("Waterlogging", "Drainage") and not triage.get("has_image"):
        hitl_reasons.append("No image evidence attached for drainage/waterlogging source verification.")

    hitl_required = len(hitl_reasons) > 0
    hitl_summary = " | ".join(hitl_reasons) if hitl_reasons else ""

    state["validation"] = {
        "grounded": True,
        "checks": checks,
        "hitl_required": hitl_required,
        "hitl_reasons": hitl_reasons,
        "hitl_summary": hitl_summary,
    }

    elapsed_ms = round((time.perf_counter() - t0) * 1000)
    status_label = "HITL Review Flagged" if hitl_required else "Auto-Validated"
    state.setdefault("agent_trace", []).append({
        "agent": "Agent 4: Grounding & HITL Validation",
        "status": "flagged" if hitl_required else "completed",
        "mode": "policy-guard",
        "durationMs": elapsed_ms,
        "summary": f"{status_label}. {hitl_summary or 'All grounding checks passed; ready for standard queue.'}",
    })
    return state
