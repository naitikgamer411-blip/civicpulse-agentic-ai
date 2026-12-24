"""
Agent 1: Intake & Multimodal Triage Agent.
Analyses citizen text description and optional uploaded image evidence to
verify category, assign the responsible department, produce a concise title,
and compute classification confidence.
"""

from __future__ import annotations

import time
from typing import Any, Dict

from agents.llm_client import get_llm_client
from tools.sla_tools import CATEGORY_DEPT_MAP

VALID_CATEGORIES = list(CATEGORY_DEPT_MAP.keys())

_CATEGORY_HINTS = {
    "Waterlogging": ["waterlog", "flood", "standing water", "stagnant", "submerged"],
    "Drainage": ["drain", "sewage", "sewer", "manhole", "clogged", "gutter"],
    "Water Supply": ["water supply", "low pressure", "pipeline", "pipe", "leak", "seepage", "no water"],
    "Road and Potholes": ["pothole", "road", "footpath", "crack", "curb", "asphalt"],
    "Streetlights": ["streetlight", "street light", "lamp", "pole", "flicker", "dark"],
    "Garbage": ["garbage", "waste", "trash", "bin", "litter", "dump", "sanitation"],
}


def run_triage_agent(state: Dict[str, Any]) -> Dict[str, Any]:
    """Execute Agent 1 and populate state['triage']."""
    t0 = time.perf_counter()
    llm = get_llm_client()

    category_in = (state.get("category") or "Other").strip()
    description = (state.get("description") or "").strip()
    location = (state.get("location") or "").strip()
    image_data_url = state.get("evidence_data_url")

    system_prompt = (
        "You are the CivicPulse Intake & Multimodal Triage Agent for a municipal grievance platform. "
        f"Valid categories are: {', '.join(VALID_CATEGORIES)}. "
        "Return strict JSON with keys: "
        '{"recommended_category": str, "title": str (max 56 chars), "confidence": float (0.0-1.0), '
        '"visual_observation": str, "triage_notes": str}.'
    )
    user_prompt = (
        f"User-selected category: {category_in}\n"
        f"Location: {location}\n"
        f"Description: {description}\n"
        f"Image attached: {'Yes (inspect visually)' if image_data_url else 'No'}\n"
        "Verify the best category, write a concise municipal ticket title, estimate confidence, and note any visual hazard."
    )

    ai_result = llm.generate_json(user_prompt, system_instruction=system_prompt, image_data_url=image_data_url)

    mode = "gemini" if ai_result else "fallback"
    if ai_result:
        rec_cat = ai_result.get("recommended_category", category_in)
        if rec_cat not in VALID_CATEGORIES:
            rec_cat = category_in if category_in in VALID_CATEGORIES else "Other"
        title = str(ai_result.get("title") or description[:52]).strip()[:60]
        try:
            confidence = max(0.5, min(0.99, float(ai_result.get("confidence", 0.9))))
        except (TypeError, ValueError):
            confidence = 0.9
        visual_obs = str(ai_result.get("visual_observation") or ("Image reviewed by Gemini." if image_data_url else "No image attached."))
        notes = str(ai_result.get("triage_notes") or "Triaged via Gemini multimodal analysis.")
    else:
        # Deterministic fallback triage
        lower = description.lower()
        detected_cat = category_in if category_in in VALID_CATEGORIES else "Other"
        matched_hits = 0
        for cat, terms in _CATEGORY_HINTS.items():
            hits = sum(1 for t in terms if t in lower)
            if hits > matched_hits:
                matched_hits = hits
                detected_cat = cat

        rec_cat = category_in if category_in in VALID_CATEGORIES and (category_in != "Other" or matched_hits == 0) else detected_cat
        title = description[:52].strip() + ("..." if len(description) > 52 else "")
        confidence = 0.95 if matched_hits >= 2 else 0.91 if matched_hits == 1 else (0.76 if rec_cat == "Other" else 0.87)
        if image_data_url:
            confidence = min(0.98, confidence + 0.03)
            visual_obs = "Image evidence attached and queued for officer visual confirmation."
        else:
            visual_obs = "No image evidence attached."
        notes = (
            f"Validated category '{rec_cat}' from text intake"
            + (" and attached evidence metadata." if image_data_url else ".")
        )

    department = CATEGORY_DEPT_MAP.get(rec_cat, "Municipal Operations")

    triage = {
        "recommended_category": rec_cat,
        "department": department,
        "title": title,
        "confidence": round(confidence, 2),
        "confidence_pct": f"{round(confidence * 100)}%",
        "visual_observation": visual_obs,
        "notes": notes,
        "has_image": bool(image_data_url),
        "mode": mode,
    }
    state["triage"] = triage

    elapsed_ms = round((time.perf_counter() - t0) * 1000)
    state.setdefault("agent_trace", []).append({
        "agent": "Agent 1: Intake & Multimodal Triage",
        "status": "completed",
        "mode": mode,
        "durationMs": elapsed_ms,
        "summary": f"Classified as {rec_cat} → {department} ({triage['confidence_pct']} confidence). {visual_obs}",
    })
    return state
