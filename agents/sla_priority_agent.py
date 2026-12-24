"""
Agent 3: Urgency, SLA & Explainability Agent.
Determines final priority tier (Critical/High/Medium/Low), calculates binding
SLA hours & deadline timestamp, and produces a policy-cited rationale.
"""

from __future__ import annotations

import time
from typing import Any, Dict

from agents.llm_client import get_llm_client
from tools.sla_tools import PRIORITY_ORDER, SLA_HOURS_MAP, calculate_sla_deadline, detect_urgency


def run_sla_priority_agent(state: Dict[str, Any]) -> Dict[str, Any]:
    """Execute Agent 3 and populate state['sla_decision']."""
    t0 = time.perf_counter()
    llm = get_llm_client()

    triage = state.get("triage", {})
    rag = state.get("rag", {})
    category = triage.get("recommended_category") or state.get("category") or "Other"
    description = state.get("description") or ""
    submitted_at = state.get("submitted_at")

    # Deterministic policy baseline (safety floor)
    baseline = detect_urgency(category, description)
    policy_snippets = "\n".join(
        f"- [{c['citation']}] {c['title']}: {c['snippet']}"
        for c in rag.get("chunks", [])
    )

    system_prompt = (
        "You are the CivicPulse SLA & Priority Agent. Assign priority STRICTLY from: "
        "Critical (12h), High (24h), Medium (48h), Low (72h) grounded in the retrieved municipal policy. "
        'Return strict JSON: {"priority": str, "rationale": str, "policy_citation": str}.'
    )
    user_prompt = (
        f"Category: {category}\n"
        f"Description: {description}\n"
        f"Baseline keyword scan: {baseline['priority']} ({baseline['reason']})\n"
        f"Retrieved Policy Clauses:\n{policy_snippets}\n"
        "Decide the final SLA priority and explain why concisely with one policy citation."
    )

    ai_result = llm.generate_json(user_prompt, system_instruction=system_prompt)
    mode = "gemini" if ai_result else "fallback"

    if ai_result and ai_result.get("priority") in PRIORITY_ORDER:
        proposed = ai_result["priority"]
        # Never downgrade below critical safety keyword floor
        if PRIORITY_ORDER.index(baseline["priority"]) > PRIORITY_ORDER.index(proposed):
            final_prio = baseline["priority"]
            rationale = f"{baseline['reason']} (Safety floor enforced over {proposed}.)"
        else:
            final_prio = proposed
            rationale = str(ai_result.get("rationale") or baseline["reason"]).strip()
        citation = str(ai_result.get("policy_citation") or rag.get("top_citation") or "municipal_sla_policy.md")
    else:
        final_prio = baseline["priority"]
        citation = rag.get("top_citation") or "municipal_sla_policy.md#2-sla-priority-tiers-response-deadlines"
        rationale = f"{baseline['reason']} Assigned {SLA_HOURS_MAP[final_prio]}h SLA per policy."

    sla_hours, sla_deadline = calculate_sla_deadline(final_prio, submitted_at)

    state["sla_decision"] = {
        "priority": final_prio,
        "sla_hours": sla_hours,
        "sla_deadline": sla_deadline,
        "matched_keywords": baseline["matched_keywords"],
        "rationale": rationale,
        "policy_citation": citation,
        "mode": mode,
    }

    elapsed_ms = round((time.perf_counter() - t0) * 1000)
    state.setdefault("agent_trace", []).append({
        "agent": "Agent 3: SLA & Priority Explainability",
        "status": "completed",
        "mode": mode,
        "durationMs": elapsed_ms,
        "summary": f"Set priority to {final_prio} ({sla_hours}h SLA). Grounded in {citation}.",
    })
    return state
