"""
Multi-Agent Orchestrator for CivicPulse.
Coordinates state sharing sequentially across:
  1. Triage Agent (Intake & Multimodal Triage)
  2. RAG & Duplicate Detection Agent
  3. SLA & Priority Explainability Agent
  4. Validation & HITL Guard Agent
Also powers the RAG-grounded AI Civic Assistant chat endpoint.
"""

from __future__ import annotations

import re
from typing import Any, Dict, List, Optional

from agents.llm_client import get_llm_client
from agents.rag_duplicate_agent import run_rag_duplicate_agent
from agents.sla_priority_agent import run_sla_priority_agent
from agents.triage_agent import run_triage_agent
from agents.validation_agent import run_validation_agent
from rag.retriever import get_policy_retriever
from tools.db_tools import get_complaint_by_id, get_next_complaint_id
from tools.sla_tools import CATEGORY_DEPT_MAP, DEFAULT_COORDS, detect_urgency, evaluate_sla_status, iso_utc, utc_now


def run_grievance_pipeline(
    category: str,
    description: str,
    location: str,
    landmark: str = "",
    coords: Optional[List[float]] = None,
    evidence_data_url: Optional[str] = None,
) -> Dict[str, Any]:
    """Execute the 4-agent pipeline and return a complete SQLite-ready complaint record."""
    now_iso = iso_utc(utc_now())
    complaint_id = get_next_complaint_id()

    safe_coords = (
        [round(float(coords[0]), 5), round(float(coords[1]), 5)]
        if coords and len(coords) == 2
        else list(DEFAULT_COORDS)
    )

    state: Dict[str, Any] = {
        "complaint_id": complaint_id,
        "category": category.strip(),
        "description": description.strip(),
        "location": location.strip(),
        "landmark": (landmark or "").strip(),
        "coords": safe_coords,
        "evidence_data_url": evidence_data_url,
        "submitted_at": now_iso,
        "agent_trace": [],
    }

    # Sequential multi-agent execution with shared state dictionary
    run_triage_agent(state)
    run_rag_duplicate_agent(state)
    run_sla_priority_agent(state)
    run_validation_agent(state)

    triage = state["triage"]
    duplicates = state["duplicates"]
    sla = state["sla_decision"]
    validation = state["validation"]

    hitl_note = (
        f"Flagged for supervisor review: {validation['hitl_summary']}"
        if validation["hitl_required"]
        else "Passed grounding checks; queued for dispatch."
    )

    return {
        "id": complaint_id,
        "title": triage["title"],
        "category": triage["recommended_category"],
        "description": state["description"],
        "location": state["location"],
        "landmark": state["landmark"],
        "coords": safe_coords,
        "department": triage["department"],
        "priority": sla["priority"],
        "slaHours": sla["sla_hours"],
        "slaDeadline": sla["sla_deadline"],
        "status": "Pending",
        "upvotes": 1,
        "assignedOfficer": "",
        "resolutionNote": "",
        "rating": None,
        "submittedAt": now_iso,
        "updatedAt": now_iso,
        "evidenceDataUrl": evidence_data_url,
        "hitlRequired": validation["hitl_required"],
        "hitlReason": validation["hitl_summary"],
        "aiAnalysis": {
            "recommendedCategory": triage["recommended_category"],
            "confidence": triage["confidence_pct"],
            "duplicateStatus": duplicates["status_text"],
            "recommendedDepartment": triage["department"],
            "recommendedPriority": sla["priority"],
            "policyCitation": sla["policy_citation"],
            "visualObservation": triage["visual_observation"],
            "summary": sla["rationale"],
            "mode": "gemini" if (triage["mode"] == "gemini" or sla["mode"] == "gemini") else "policy-fallback",
        },
        "agentTrace": state["agent_trace"],
        "timeline": [
            {"step": "Complaint Registered", "date": now_iso, "note": "Submitted via Citizen Portal.", "done": True},
            {
                "step": "4-Agent AI Triage & SLA",
                "date": now_iso,
                "note": f"Assigned {sla['priority']} ({sla['sla_hours']}h SLA) → {triage['department']}.",
                "done": True,
            },
            {"step": "Admin Review", "date": None, "note": hitl_note, "done": False, "current": True},
            {"step": "Department Action", "date": None, "note": "Awaiting field officer dispatch.", "done": False},
            {"step": "Resolved & Closed", "date": None, "note": "Completion update will appear here.", "done": False},
        ],
    }


_CHAT_CATEGORY_KEYWORDS = [
    ("Waterlogging", ["waterlog", "waterlogging", "flood", "flooded", "standing water", "stagnant water", "submerged"]),
    ("Drainage", ["drain", "drainage", "sewage", "sewer", "manhole", "clogged", "gutter"]),
    ("Water Supply", ["water supply", "drinking water", "no water", "low pressure", "pipeline", "water pipe", "leak", "seepage", "burst pipe"]),
    ("Road and Potholes", ["pothole", "road", "footpath", "crater", "crack", "curb", "asphalt", "paving", "highway"]),
    ("Streetlights", ["streetlight", "street light", "lamp", "pole", "dark road", "flicker", "light out", "broken light"]),
    ("Garbage", ["garbage", "trash", "waste", "bin", "litter", "dump", "rubbish", "smell", "sanitation"]),
]


def _extract_location(text: str) -> str:
    match = re.search(
        r"\b(?:near|at|in|on|outside|opposite|along|beside|around)\s+([A-Za-z0-9][A-Za-z0-9\s,'#-]{2,48}?)(?:[.!?;]|$|\s+(?:that|which|is|are|has|have|since|and\s+it|causing))",
        text,
        re.IGNORECASE,
    )
    return match.group(1).rstrip(".,").strip() if match else ""


def _detect_issue_intent(message: str) -> Optional[Dict[str, Any]]:
    if re.match(r"^(how|what|which|when|where|can i|who)\b", message.strip(), re.IGNORECASE):
        return None
    q = message.lower()
    for cat, terms in _CHAT_CATEGORY_KEYWORDS:
        if any(t in q for t in terms):
            urgency = detect_urgency(cat, message)
            return {
                "category": cat,
                "department": CATEGORY_DEPT_MAP[cat],
                "location": _extract_location(message),
                "description": message.strip(),
                "priority": urgency["priority"],
                "slaHours": urgency["sla_hours"],
            }
    return None


def run_assistant_chat(message: str) -> Dict[str, Any]:
    """Handle citizen assistant queries with Complaint ID lookup, RAG, and optional Gemini."""
    text = (message or "").strip()
    if not text:
        return {"reply": "Please enter a civic question, complaint description, or Tracking ID.", "mode": "fallback"}

    # 1. Direct Complaint ID lookup from SQLite
    id_match = re.search(r"SCG-\d{4}-\d+", text, re.IGNORECASE)
    if id_match:
        cid = id_match.group(0).upper()
        rec = get_complaint_by_id(cid)
        if rec:
            sla = evaluate_sla_status(rec["status"], rec["slaDeadline"])
            return {
                "type": "tracking",
                "mode": "sqlite",
                "complaint": rec,
                "reply": (
                    f"Complaint {rec['id']} ({rec['category']} at {rec['location']}) is currently "
                    f"'{rec['status']}' with {rec['priority']} priority (SLA: {sla['label']}). "
                    f"Department: {rec['department']}. Officer: {rec['assignedOfficer'] or 'Pending assignment'}."
                ),
            }
        return {
            "type": "not_found",
            "mode": "sqlite",
            "reply": f"No complaint matched {cid} in the database. Try SCG-2026-1048, SCG-2026-1047, or SCG-2026-1046.",
        }

    # 2. Retrieve policy context for RAG grounding
    retriever = get_policy_retriever()
    policy_hits = retriever.retrieve(text, top_k=2)
    citations = [p["citation"] for p in policy_hits]

    # 3. Detect complaint intake intent for 1-click Auto-Fill CTA
    detected_issue = _detect_issue_intent(text)
    if detected_issue:
        llm = get_llm_client()
        ai_note = llm.generate_text(
            f"Citizen described a civic issue: '{text}'. Category: {detected_issue['category']}, "
            f"Priority: {detected_issue['priority']} ({detected_issue['slaHours']}h SLA). "
            "Write 1-2 short reassuring sentences telling them to use the Auto-Fill button below.",
            system_instruction="Be concise, helpful, and grounded in municipal grievance policy.",
        )
        reply_text = ai_note or (
            f"I identified a {detected_issue['category']} issue routed to {detected_issue['department']} "
            f"with an estimated {detected_issue['priority']} priority ({detected_issue['slaHours']}h SLA)."
        )
        return {
            "type": "autofill",
            "mode": "gemini" if ai_note else "rag",
            "detectedIssue": detected_issue,
            "citations": citations,
            "reply": reply_text,
        }

    # 4. General Policy / Workflow Q&A via Gemini + RAG
    llm = get_llm_client()
    policy_context = "\n".join(f"- [{p['citation']}] {p['title']}: {p['snippet']}" for p in policy_hits)
    ai_reply = llm.generate_text(
        f"User question: {text}\n\nRetrieved Policy Context:\n{policy_context}",
        system_instruction=(
            "You are the CivicPulse Guide assistant. Answer concisely (2-4 short sentences or bullets) "
            "grounded strictly in the municipal policy context."
        ),
    )
    if ai_reply:
        return {
            "type": "qa",
            "mode": "gemini+rag",
            "citations": citations,
            "reply": ai_reply,
        }

    # 5. Deterministic RAG fallback answer
    if policy_hits:
        best = policy_hits[0]
        return {
            "type": "qa",
            "mode": "rag-fallback",
            "citations": citations,
            "reply": f"Based on municipal policy ({best['title']}): {best['snippet']}",
        }

    return {
        "type": "qa",
        "mode": "fallback",
        "citations": [],
        "reply": "Describe a civic problem (e.g., 'Huge pothole near Connaught Place') for 1-click complaint auto-fill, or enter a Tracking ID like SCG-2026-1047.",
    }
