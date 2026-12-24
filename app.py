"""
CivicPulse — Agentic AI Municipal Civic Grievance Operations System
FastAPI server exposing REST APIs for the 4-Agent Gemini + RAG + SQLite backend
and serving the existing frontend from ./frontend/.
"""

from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path
from typing import List, Optional

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from agents.llm_client import get_llm_client
from agents.orchestrator import run_assistant_chat, run_grievance_pipeline
from rag.retriever import get_policy_retriever
from tools.db_tools import (
    create_complaint,
    find_duplicate_complaints,
    get_all_complaints,
    get_complaint_by_id,
    get_dashboard_stats,
    init_db,
    reset_seed_data,
    submit_rating,
    update_complaint,
    upvote_complaint,
)

PROJECT_ROOT = Path(__file__).resolve().parent
FRONTEND_DIR = PROJECT_ROOT / "frontend"


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    get_policy_retriever()
    yield


app = FastAPI(
    title="CivicPulse Agentic AI Grievance API",
    version="2.0.0",
    description="Problem #19 — AI-Based Municipal Civic Grievance Operations System (FastAPI + SQLite + Gemini + RAG)",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---------------------------------------------------------------------------
# Request Schemas
# ---------------------------------------------------------------------------
class ComplaintCreateRequest(BaseModel):
    category: str = Field(..., min_length=1)
    description: str = Field(..., min_length=10, max_length=1000)
    location: str = Field(..., min_length=3, max_length=300)
    landmark: Optional[str] = ""
    coords: Optional[List[float]] = None
    evidenceDataUrl: Optional[str] = None


class ComplaintUpdateRequest(BaseModel):
    status: Optional[str] = None
    assignedOfficer: Optional[str] = None
    resolutionNote: Optional[str] = None
    timelineNote: Optional[str] = None
    hitlRequired: Optional[bool] = None


class RatingRequest(BaseModel):
    score: int = Field(..., ge=1, le=5)
    feedback: Optional[str] = ""


class ChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=1000)


# ---------------------------------------------------------------------------
# API Routes
# ---------------------------------------------------------------------------
@app.get("/api/health")
def health_check():
    retriever = get_policy_retriever()
    llm = get_llm_client()
    stats = get_dashboard_stats()
    return {
        "status": "ok",
        "database": "sqlite (data/civicpulse.db)",
        "complaintsCount": stats["total"],
        "ragChunks": len(retriever.chunks),
        "llm": llm.status(),
    }


@app.get("/api/stats")
def api_get_stats():
    return get_dashboard_stats()


@app.get("/api/complaints")
def api_list_complaints(
    category: Optional[str] = None,
    priority: Optional[str] = None,
    status: Optional[str] = None,
    department: Optional[str] = None,
    search: Optional[str] = None,
):
    items = get_all_complaints()
    if category and category != "ALL":
        items = [c for c in items if c["category"] == category]
    if priority and priority != "ALL":
        items = [c for c in items if c["priority"] == priority]
    if department and department != "ALL":
        items = [c for c in items if c["department"] == department]
    if status and status != "ALL":
        if status == "PENDING_GROUP":
            items = [c for c in items if c["status"] in ("Pending", "Info Requested")]
        else:
            items = [c for c in items if c["status"] == status]
    if search:
        q = search.strip().lower()
        items = [
            c
            for c in items
            if q in c["id"].lower()
            or q in c["title"].lower()
            or q in c["location"].lower()
            or q in c["category"].lower()
            or q in c["department"].lower()
            or q in (c.get("assignedOfficer") or "").lower()
        ]
    return {"complaints": items, "count": len(items)}


@app.get("/api/complaints/duplicates")
def api_find_duplicates(
    category: str = Query(..., min_length=1),
    location: str = Query(..., min_length=2),
):
    matches = find_duplicate_complaints(category=category, location=location, limit=3)
    return {"matches": matches, "found": len(matches) > 0}


@app.get("/api/complaints/{complaint_id}")
def api_get_complaint(complaint_id: str):
    rec = get_complaint_by_id(complaint_id)
    if not rec:
        raise HTTPException(status_code=404, detail=f"Complaint {complaint_id} not found.")
    return rec


@app.post("/api/complaints", status_code=201)
def api_create_complaint(payload: ComplaintCreateRequest):
    record = run_grievance_pipeline(
        category=payload.category,
        description=payload.description,
        location=payload.location,
        landmark=payload.landmark or "",
        coords=payload.coords,
        evidence_data_url=payload.evidenceDataUrl,
    )
    saved = create_complaint(record)
    return saved


@app.patch("/api/complaints/{complaint_id}")
def api_update_complaint(complaint_id: str, payload: ComplaintUpdateRequest):
    updated = update_complaint(
        complaint_id=complaint_id,
        status=payload.status,
        assigned_officer=payload.assignedOfficer,
        resolution_note=payload.resolutionNote,
        timeline_note=payload.timelineNote,
        hitl_required=payload.hitlRequired,
    )
    if not updated:
        raise HTTPException(status_code=404, detail=f"Complaint {complaint_id} not found.")
    return updated


@app.post("/api/complaints/{complaint_id}/upvote")
def api_upvote_complaint(complaint_id: str):
    result = upvote_complaint(complaint_id)
    if not result:
        raise HTTPException(status_code=404, detail=f"Complaint {complaint_id} not found.")
    return result


@app.post("/api/complaints/{complaint_id}/rating")
def api_rate_complaint(complaint_id: str, payload: RatingRequest):
    updated = submit_rating(complaint_id, payload.score, payload.feedback or "")
    if not updated:
        raise HTTPException(status_code=404, detail=f"Complaint {complaint_id} not found.")
    return updated


@app.post("/api/assistant/chat")
def api_assistant_chat(payload: ChatRequest):
    return run_assistant_chat(payload.message)


@app.get("/api/rag/policy")
def api_search_policy(q: str = Query("SLA priority tiers", min_length=1), top_k: int = Query(3, ge=1, le=6)):
    retriever = get_policy_retriever()
    return {"query": q, "results": retriever.retrieve(q, top_k=top_k)}


@app.post("/api/admin/reset")
def api_reset_data():
    items = reset_seed_data()
    return {"status": "reset", "count": len(items)}


# ---------------------------------------------------------------------------
# Serve Frontend Static Files at Root (/)
# ---------------------------------------------------------------------------
if FRONTEND_DIR.exists():
    app.mount("/", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="frontend")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("app:app", host="127.0.0.1", port=8000, reload=True)
