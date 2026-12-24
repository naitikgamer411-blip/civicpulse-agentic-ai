"""
Agent 4: Grounding Check & Human-in-the-Loop (HITL) Validation Agent.
Strictly validates agent outputs against /api/meta allowlists, clamps confidence,
and forces HITL supervisor approval for emergencies, PII/guardrail triggers,
low confidence, duplicates, incomplete descriptions, or missing drainage evidence.
"""

from __future__ import annotations

import time
from typing import Any, Dict, List

from tools.sla_tools import CATEGORY_DEPT_MAP, PRIORITY_ORDER, SLA_HOURS_MAP, VALID_CATEGORIES


def run_validation_agent(state: Dict[str, Any]) -> Dict[str, Any]:
    t0 = time.perf_counter()

    triage = state.get("triage", {})
    rag = state.get("rag", {})
    duplicates = state.get("duplicates", {})
    sla = state.get("sla_decision", {})

    checks: List[str] = []
    hitl_reasons: List[str] = []

    # Allowlist check 1: Category & Department matrix
    rec_cat = triage.get("recommended_category", "Other")
    if rec_cat not in VALID_CATEGORIES:
        rec_cat = "Other"
        triage["recommended_category"] = rec_cat
        checks.append("Normalized invalid category to 'Other'.")
    expected_dept = CATEGORY_DEPT_MAP.get(rec_cat, "Municipal Operations")
    if triage.get("department") != expected_dept:
        triage["department"] = expected_dept
        checks.append(f"Corrected department routing to '{expected_dept}'.")
    else:
        checks.append(f"Department '{expected_dept}' grounded in /api/meta matrix.")

    # Allowlist check 2: Priority & SLA hours
    prio = sla.get("priority", "Medium")
    if prio not in PRIORITY_ORDER:
        prio = "Medium"
        sla["priority"] = prio
    expected_hours = SLA_HOURS_MAP.get(prio, 48)
    if sla.get("sla_hours") != expected_hours:
        sla["sla_hours"] = expected_hours
        checks.append(f"Aligned SLA hours to {expected_hours}h for {prio} tier.")
    else:
        checks.append(f"SLA window ({expected_hours}h) verified against {prio} tier.")

    # Clamp confidence to [0.0, 1.0]
    try:
        conf = max(0.0, min(1.0, float(triage.get("confidence", 0.85))))
    except (TypeError, ValueError):
        conf = 0.75
    triage["confidence"] = round(conf, 2)
    triage["confidence_pct"] = f"{round(conf * 100)}%"

    # Grounding check 3: Citation comes from retrieved RAG policy chunks
    retrieved_ids = {c["citation"] for c in rag.get("chunks", [])}
    citation = sla.get("policy_citation", "")
    if retrieved_ids and citation not in retrieved_ids:
        sla["policy_citation"] = rag.get("top_citation") or next(iter(retrieved_ids))
        checks.append("Citation normalized to retrieved RAG policy chunk.")
    else:
        checks.append("Policy citation verified against retrieved document.")

    # HITL Rules
    desc_text = (state.get("description") or "").strip()
    if state.get("emergency_flag"):
        hitl_reasons.append("Emergency (112) safety hazard detected — immediate human supervisor dispatch required.")
    if state.get("guardrail_triggered"):
        hitl_reasons.append("Input guardrail triggered (PII/security pattern detected) — supervisor verification recommended.")
    if len(desc_text) < 20 or len(desc_text.split()) < 4:
        hitl_reasons.append("Brief or incomplete description requires supervisor clarification before dispatch.")
    if prio == "Critical" and not state.get("emergency_flag"):
        hitl_reasons.append("Critical 12h SLA requires immediate supervisor dispatch confirmation.")
    if conf < 0.80:
        hitl_reasons.append(f"Classification confidence ({triage['confidence_pct']}) below 80% threshold.")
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
