"""
CivicPulse — Hardened FastAPI Server
Problem #19: AI-Based Municipal Civic Grievance Operations System

Includes:
  - Security headers middleware & restricted CORS (no wildcard with credentials)
  - In-memory sliding-window rate limiting (5/min login, 20/min chat, 10/min intake)
  - Server-side PBKDF2 citizen auth & env-configured Admin Bearer session auth
  - Protected admin mutations, typed RESET confirmation & SQLite audit log
  - Magic-byte verified UUID photo uploads served strictly to owner or admin
  - Canonical GET /api/meta & GET /api/config (optional Google Maps key)
  - Public allowlisted complaint routes (ZERO email, phone, password_hash, user_id leaks)
"""

from __future__ import annotations

import base64
import os
import re
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import List, Optional

import httpx
from dotenv import load_dotenv
from fastapi import BackgroundTasks, Depends, FastAPI, File, Header, HTTPException, Query, Request, UploadFile

load_dotenv()
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from agents.llm_client import get_llm_client
from agents.orchestrator import run_assistant_chat, run_grievance_pipeline
from rag.retriever import get_policy_retriever
from security.guardrails import (
    MAX_CHAT_CHARS,
    MAX_DESCRIPTION_CHARS,
    MAX_UPLOAD_BYTES,
    constant_time_equals,
    extract_client_ip,
    rate_limiter,
    safe_filename_ext,
    validate_image_magic_bytes,
)
from tools.db_tools import (
    UPLOADS_DIR,
    authenticate_citizen,
    create_citizen_user,
    create_complaint,
    create_session,
    delete_session,
    delete_user_account,
    export_admin_backup,
    export_user_data,
    find_duplicate_complaints,
    get_all_complaints_internal,
    get_analytics_data,
    get_audit_logs,
    get_complaint_internal,
    get_complaints_by_user,
    get_dashboard_stats,
    get_notification_logs,
    get_user_by_id,
    init_db,
    log_audit_event,
    reset_seed_data,
    serialize_admin_complaint,
    serialize_public_complaint,
    submit_rating,
    update_complaint,
    upvote_complaint,
    validate_session,
)
from tools.email_tools import send_event_notification
from tools.sla_tools import VALID_CATEGORIES, VALID_STATUSES, get_platform_meta, iso_utc, utc_now

PROJECT_ROOT = Path(__file__).resolve().parent
FRONTEND_DIR = PROJECT_ROOT / "frontend"

# Environment-configured Admin Auth (never exposed in UI)
_IS_PROD = bool(os.getenv("RENDER") or os.getenv("PRODUCTION") or os.getenv("ENV", "").lower() == "production")
_ADMIN_EMAIL = (os.getenv("ADMIN_EMAIL") or ("" if _IS_PROD else "admin@civicpulse.gov")).strip().lower()
_ADMIN_PASSWORD = (os.getenv("ADMIN_PASSWORD") or ("" if _IS_PROD else "admin123")).strip()

_RAW_ORIGINS = os.getenv("ALLOWED_ORIGINS", "http://localhost:8000,http://127.0.0.1:8000")
ALLOWED_ORIGINS = [o.strip() for o in _RAW_ORIGINS.split(",") if o.strip() and o.strip() != "*"]

_FILENAME_RE = re.compile(r"^[0-9a-f]{32}\.(jpg|png|webp)$")
_EMAIL_BASIC_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    retriever = get_policy_retriever()
    llm = get_llm_client()
    # Non-secret startup diagnostics for Render Logs (never prints keys, emails, or passwords)
    email_prov = (os.getenv("EMAIL_PROVIDER") or "none").strip().lower()
    print(
        f"[startup] CivicPulse ready | env={'prod' if _IS_PROD else 'dev'} "
        f"| rag_chunks={len(retriever.chunks)} "
        f"| gemini_live={llm.is_live} "
        f"| gemini_model={llm.model if llm.is_live else 'fallback'} "
        f"| admin_configured={bool(_ADMIN_EMAIL and _ADMIN_PASSWORD)} "
        f"| email_provider={email_prov}"
    )
    yield


app = FastAPI(
    title="CivicPulse Agentic AI Grievance API",
    version="2.4.0",
    description="Problem #19 — AI-Based Municipal Civic Grievance Operations System (FastAPI + SQLite + Gemini + RAG)",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)


# ---------------------------------------------------------------------------
# Security Headers & Global Exception Handler
# ---------------------------------------------------------------------------
@app.middleware("http")
async def security_headers_middleware(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "geolocation=(self), microphone=(self), camera=(self)"
    if request.url.path.startswith("/api/"):
        response.headers.setdefault("Cache-Control", "no-store")
    return response


@app.exception_handler(Exception)
async def safe_global_exception_handler(_request: Request, _exc: Exception):
    # Never leak Python tracebacks, file paths, or secrets
    return JSONResponse(
        status_code=500,
        content={"detail": "An unexpected server error occurred. Please try again later."},
    )


# ---------------------------------------------------------------------------
# Auth & Rate Limit Helpers
# ---------------------------------------------------------------------------
def _extract_bearer(authorization: Optional[str]) -> str:
    if not authorization:
        return ""
    parts = authorization.strip().split(" ", 1)
    if len(parts) == 2 and parts[0].lower() == "bearer":
        return parts[1].strip()
    return ""


def _require_admin(authorization: Optional[str] = Header(default=None)) -> dict:
    token = _extract_bearer(authorization)
    session = validate_session(token, required_role="admin")
    if not session:
        raise HTTPException(status_code=401, detail="Admin authentication required.")
    return session


def _require_citizen(authorization: Optional[str] = Header(default=None)) -> dict:
    token = _extract_bearer(authorization)
    session = validate_session(token, required_role="citizen")
    if not session or not session.get("userId"):
        raise HTTPException(status_code=401, detail="Citizen sign-in required.")
    return session


def _optional_citizen(authorization: Optional[str]) -> Optional[dict]:
    token = _extract_bearer(authorization)
    if not token:
        return None
    return validate_session(token, required_role="citizen")


def _enforce_rate_limit(request: Request, bucket: str, limit: int, window: int = 60) -> None:
    ip = extract_client_ip(dict(request.headers), request.client.host if request.client else "127.0.0.1")
    allowed, retry_after = rate_limiter.check(f"{bucket}:{ip}", limit=limit, window_seconds=window)
    if not allowed:
        raise HTTPException(
            status_code=429,
            detail=f"Too many requests. Please wait {retry_after} seconds and try again.",
            headers={"Retry-After": str(retry_after)},
        )


def _save_validated_image(raw: bytes, route: str) -> tuple[str, str, str]:
    """Validate magic bytes + 2 MB limit, store with random UUID name, return (filename, mime, ext)."""
    if len(raw) > MAX_UPLOAD_BYTES:
        log_audit_event("anonymous", "invalid_file_size", event_type="guardrail_event", route=route, action_taken="rejected_over_2mb")
        raise HTTPException(status_code=400, detail="Uploaded image exceeds the 2 MB maximum size.")
    ext = validate_image_magic_bytes(raw)
    if not ext:
        log_audit_event("anonymous", "invalid_file_magic_bytes", event_type="guardrail_event", route=route, action_taken="rejected_spoofed_file")
        raise HTTPException(status_code=400, detail="Unsupported or invalid image file. Only genuine JPEG, PNG, and WebP images are accepted.")
    safe_ext = safe_filename_ext(ext)
    filename = f"{uuid.uuid4().hex}.{safe_ext}"
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    dest = (UPLOADS_DIR / filename).resolve()
    if dest.parent != UPLOADS_DIR.resolve():
        raise HTTPException(status_code=400, detail="Invalid upload path.")
    dest.write_bytes(raw)
    mime = {"jpg": "image/jpeg", "png": "image/png", "webp": "image/webp"}[safe_ext]
    return filename, mime, safe_ext


def _decode_data_url_image(data_url: Optional[str]) -> Optional[bytes]:
    if not data_url:
        return None
    m = re.match(r"^data:image/[a-zA-Z0-9.+-]+;base64,(.+)$", data_url, re.DOTALL)
    if not m:
        raise HTTPException(status_code=400, detail="Invalid image upload payload.")
    try:
        return base64.b64decode(m.group(1), validate=True)
    except Exception:
        raise HTTPException(status_code=400, detail="Malformed image encoding.")


# ---------------------------------------------------------------------------
# Request Models
# ---------------------------------------------------------------------------
class ComplaintCreateRequest(BaseModel):
    category: str = Field(..., min_length=1, max_length=60)
    description: str = Field(..., min_length=1, max_length=MAX_DESCRIPTION_CHARS)
    location: str = Field(..., min_length=3, max_length=300)
    landmark: Optional[str] = Field(default="", max_length=200)
    coords: Optional[List[float]] = None
    contactPrivate: Optional[str] = Field(default="", max_length=120)
    consentAccepted: bool = True
    evidenceDataUrl: Optional[str] = None
    photoId: Optional[str] = None


class ComplaintUpdateRequest(BaseModel):
    status: Optional[str] = None
    department: Optional[str] = None
    assignedOfficer: Optional[str] = Field(default=None, max_length=120)
    resolutionNote: Optional[str] = Field(default=None, max_length=1000)
    timelineNote: Optional[str] = Field(default=None, max_length=500)
    hitlRequired: Optional[bool] = None


class RatingRequest(BaseModel):
    score: int = Field(..., ge=1, le=5)
    feedback: Optional[str] = Field(default="", max_length=500)


class ChatTurn(BaseModel):
    role: str = Field(..., pattern="^(user|assistant|model|ai)$")
    content: str = Field(..., min_length=1, max_length=MAX_CHAT_CHARS)


class ChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=MAX_CHAT_CHARS)
    history: Optional[List[ChatTurn]] = None


class LoginRequest(BaseModel):
    email: str = Field(..., min_length=3, max_length=160)
    password: str = Field(..., min_length=1, max_length=200)


class SignupRequest(BaseModel):
    fullName: str = Field(..., min_length=2, max_length=120)
    email: str = Field(..., min_length=5, max_length=160)
    password: str = Field(..., min_length=6, max_length=200)
    phoneOptional: Optional[str] = Field(default="", max_length=30)
    wardArea: Optional[str] = Field(default="", max_length=120)


class ConfirmActionRequest(BaseModel):
    confirm: str = Field(..., min_length=1, max_length=32)


# ---------------------------------------------------------------------------
# Public Config, Meta & Health Endpoints
# ---------------------------------------------------------------------------
@app.get("/api/meta")
def api_get_meta():
    return get_platform_meta()


@app.get("/api/config")
def api_get_config():
    return {
        "googleMapsApiKey": (os.getenv("GOOGLE_MAPS_API_KEY") or "").strip(),
        "defaultMapProvider": "leaflet",
    }


@app.api_route("/api/health", methods=["GET", "HEAD"])
def health_check():
    retriever = get_policy_retriever()
    llm = get_llm_client()
    stats = get_dashboard_stats()
    return {
        "status": "ok",
        "version": "2.4.0",
        "database": "sqlite (data/civicpulse.db)",
        "complaintsCount": stats["total"],
        "ragChunks": len(retriever.chunks),
        "adminAuthConfigured": bool(_ADMIN_EMAIL and _ADMIN_PASSWORD),
        "emailProvider": (os.getenv("EMAIL_PROVIDER") or "none").strip().lower(),
        "llm": llm.status(),
    }


@app.get("/api/stats")
def api_get_stats():
    return get_dashboard_stats()


# ---------------------------------------------------------------------------
# Public Allowlisted Complaint Routes (ZERO PII leaked)
# ---------------------------------------------------------------------------
@app.get("/api/complaints")
def api_list_complaints(
    category: Optional[str] = None,
    priority: Optional[str] = None,
    status: Optional[str] = None,
    department: Optional[str] = None,
    search: Optional[str] = None,
):
    items = get_all_complaints_internal()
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
            c for c in items
            if q in c["id"].lower()
            or q in c["title"].lower()
            or q in c["location"].lower()
            or q in c["category"].lower()
            or q in c["department"].lower()
        ]
    return {"complaints": [serialize_public_complaint(c) for c in items], "count": len(items)}


@app.get("/api/complaints/duplicates")
def api_find_duplicates(
    category: str = Query(..., min_length=1),
    location: str = Query(..., min_length=2),
):
    matches = find_duplicate_complaints(category=category, location=location, limit=3)
    return {"matches": matches, "found": len(matches) > 0}


@app.get("/api/track/{complaint_id}")
@app.get("/api/complaints/{complaint_id}")
def api_get_complaint(complaint_id: str):
    rec = get_complaint_internal(complaint_id)
    if not rec:
        raise HTTPException(status_code=404, detail=f"Complaint {complaint_id} not found.")
    return serialize_public_complaint(rec)


@app.post("/api/uploads")
async def api_upload_photo(request: Request, file: UploadFile = File(...)):
    _enforce_rate_limit(request, "upload", limit=15, window=60)
    raw = await file.read(MAX_UPLOAD_BYTES + 1)
    filename, mime, _ext = _save_validated_image(raw, "/api/uploads")
    return {"photoId": filename, "mime": mime, "size": len(raw)}


@app.get("/api/uploads/{filename}")
def api_get_upload(filename: str, authorization: Optional[str] = Header(default=None)):
    """Serve evidence photos strictly to authenticated ticket owner or Admin."""
    if not _FILENAME_RE.match(filename):
        raise HTTPException(status_code=404, detail="File not found.")
    token = _extract_bearer(authorization)
    session = validate_session(token)
    if not session:
        raise HTTPException(status_code=401, detail="Authentication required to view evidence photo.")

    # Admin can view all evidence; citizen can view ONLY their own ticket's evidence
    if session["role"] != "admin":
        items = get_complaints_by_user(session["userId"] or "")
        if not any(c.get("photoUrl") == f"/api/uploads/{filename}" for c in items):
            raise HTTPException(status_code=403, detail="Access denied to this evidence file.")

    path = (UPLOADS_DIR / filename).resolve()
    if path.parent != UPLOADS_DIR.resolve() or not path.exists():
        raise HTTPException(status_code=404, detail="File not found.")
    return FileResponse(path, headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store"})


@app.post("/api/complaints", status_code=201)
def api_create_complaint(
    request: Request,
    payload: ComplaintCreateRequest,
    background_tasks: BackgroundTasks,
    authorization: Optional[str] = Header(default=None),
):
    _enforce_rate_limit(request, "complaint_create", limit=10, window=60)
    if payload.category not in VALID_CATEGORIES:
        raise HTTPException(status_code=400, detail="Invalid complaint category.")

    citizen = _optional_citizen(authorization)
    photo_path = None
    image_bytes = None
    image_mime = None

    if payload.photoId:
        if not _FILENAME_RE.match(payload.photoId):
            raise HTTPException(status_code=400, detail="Invalid photo reference.")
        candidate = (UPLOADS_DIR / payload.photoId).resolve()
        if candidate.parent == UPLOADS_DIR.resolve() and candidate.exists():
            raw = candidate.read_bytes()
            ext = validate_image_magic_bytes(raw)
            if ext:
                photo_path = payload.photoId
                image_bytes = raw
                image_mime = {"jpg": "image/jpeg", "png": "image/png", "webp": "image/webp"}[ext]
    elif payload.evidenceDataUrl:
        raw = _decode_data_url_image(payload.evidenceDataUrl)
        if raw:
            photo_path, image_mime, _ext = _save_validated_image(raw, "/api/complaints")
            image_bytes = raw

    record = run_grievance_pipeline(
        category=payload.category,
        description=payload.description,
        location=payload.location,
        landmark=payload.landmark or "",
        coords=payload.coords,
        photo_path=photo_path,
        image_bytes=image_bytes,
        image_mime=image_mime,
        user_id=citizen["userId"] if citizen else None,
        contact_private=payload.contactPrivate or "",
    )
    saved = create_complaint(record)
    background_tasks.add_task(send_event_notification, saved, "registered", saved["status"], "")
    out = serialize_public_complaint(saved)
    out["emergencyBanner"] = record.get("emergencyBanner")
    out["govtIdWarning"] = record.get("govtIdWarning")
    out["redactedTypes"] = record.get("redactedTypes", [])
    return out


@app.post("/api/complaints/{complaint_id}/upvote")
def api_upvote_complaint(request: Request, complaint_id: str):
    _enforce_rate_limit(request, "upvote", limit=30, window=60)
    result = upvote_complaint(complaint_id)
    if not result:
        raise HTTPException(status_code=404, detail=f"Complaint {complaint_id} not found.")
    return result


@app.post("/api/complaints/{complaint_id}/rating")
def api_rate_complaint(request: Request, complaint_id: str, payload: RatingRequest):
    _enforce_rate_limit(request, "rating", limit=15, window=60)
    updated = submit_rating(complaint_id, payload.score, payload.feedback or "")
    if not updated:
        raise HTTPException(status_code=404, detail=f"Complaint {complaint_id} not found.")
    return updated


# ---------------------------------------------------------------------------
# AI Civic Assistant & Geocoding Proxies
# ---------------------------------------------------------------------------
@app.post("/api/assistant/chat")
def api_assistant_chat(request: Request, payload: ChatRequest):
    _enforce_rate_limit(request, "assistant_chat", limit=20, window=60)
    history_dicts = [t.model_dump() for t in (payload.history or [])]
    return run_assistant_chat(payload.message, history=history_dicts)


@app.get("/api/rag/policy")
def api_search_policy(q: str = Query("SLA priority tiers", min_length=1), top_k: int = Query(3, ge=1, le=6)):
    retriever = get_policy_retriever()
    return {"query": q, "results": retriever.retrieve(q, top_k=top_k)}


@app.get("/api/geocode/search")
async def api_geocode_search(q: str = Query(..., min_length=3, max_length=200)):
    try:
        async with httpx.AsyncClient(timeout=6.0, headers={"User-Agent": "CivicPulse-Grievance-Platform/2.4"}) as client:
            res = await client.get(
                "https://nominatim.openstreetmap.org/search",
                params={"q": q, "format": "jsonv2", "limit": 1, "addressdetails": 1},
            )
            if res.status_code != 200:
                raise HTTPException(status_code=502, detail="Geocoding service temporarily unavailable.")
            items = res.json()
            if not items:
                return {"found": False, "message": f"No coordinates matched '{q}'."}
            top = items[0]
            return {
                "found": True,
                "lat": round(float(top["lat"]), 6),
                "lng": round(float(top["lon"]), 6),
                "displayName": top.get("display_name", q),
            }
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=502, detail="Unable to reach geocoding service (rate limit or network).")


@app.get("/api/geocode/reverse")
async def api_geocode_reverse(lat: float = Query(...), lng: float = Query(...)):
    try:
        async with httpx.AsyncClient(timeout=6.0, headers={"User-Agent": "CivicPulse-Grievance-Platform/2.4"}) as client:
            res = await client.get(
                "https://nominatim.openstreetmap.org/reverse",
                params={"lat": lat, "lon": lng, "format": "jsonv2"},
            )
            if res.status_code != 200:
                raise HTTPException(status_code=502, detail="Reverse geocoding temporarily unavailable.")
            data = res.json()
            return {"found": bool(data.get("display_name")), "address": data.get("display_name", f"{lat:.5f}, {lng:.5f}")}
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=502, detail="Unable to reverse-geocode coordinates right now.")


# ---------------------------------------------------------------------------
# Citizen Auth & Self-Service Profile Routes
# ---------------------------------------------------------------------------
@app.post("/api/auth/signup", status_code=201)
def api_citizen_signup(request: Request, payload: SignupRequest):
    _enforce_rate_limit(request, "auth_signup", limit=5, window=60)
    if not _EMAIL_BASIC_RE.match(payload.email.strip()):
        raise HTTPException(status_code=400, detail="Please enter a valid email address.")
    user = create_citizen_user(
        full_name=payload.fullName,
        email=payload.email,
        password=payload.password,
        phone_optional=payload.phoneOptional or "",
        ward_area=payload.wardArea or "",
    )
    if not user:
        raise HTTPException(status_code=409, detail="An account with this email already exists.")
    session = create_session(user["email"], "citizen", user_id=user["id"])
    return {"token": session["token"], "expiresAt": session["expiresAt"], "user": user}


@app.post("/api/auth/login")
def api_citizen_login(request: Request, payload: LoginRequest):
    _enforce_rate_limit(request, "auth_login", limit=5, window=60)
    user = authenticate_citizen(payload.email, payload.password)
    if not user:
        raise HTTPException(status_code=401, detail="Invalid email or password.")
    session = create_session(user["email"], "citizen", user_id=user["id"])
    return {"token": session["token"], "expiresAt": session["expiresAt"], "user": user}


@app.post("/api/auth/logout")
def api_citizen_logout(authorization: Optional[str] = Header(default=None)):
    delete_session(_extract_bearer(authorization))
    return {"status": "logged_out"}


@app.get("/api/auth/me")
def api_citizen_me(session: dict = Depends(_require_citizen)):
    user = get_user_by_id(session["userId"])
    if not user:
        raise HTTPException(status_code=404, detail="Account not found.")
    return {"user": user, "complaints": get_complaints_by_user(user["id"])}


@app.get("/api/auth/export")
def api_citizen_export(session: dict = Depends(_require_citizen)):
    bundle = export_user_data(session["userId"])
    if not bundle:
        raise HTTPException(status_code=404, detail="Account not found.")
    return JSONResponse(
        content=bundle,
        headers={"Content-Disposition": 'attachment; filename="civicpulse-my-data.json"'},
    )


@app.delete("/api/auth/account")
def api_citizen_delete(payload: ConfirmActionRequest, session: dict = Depends(_require_citizen)):
    if payload.confirm.strip().upper() != "DELETE":
        raise HTTPException(status_code=400, detail="Please type DELETE to confirm account deletion.")
    deleted = delete_user_account(session["userId"])
    if not deleted:
        raise HTTPException(status_code=404, detail="Account not found.")
    log_audit_event("citizen", "account_deleted", target_id=session["userId"], event_type="privacy_action", route="/api/auth/account", action_taken="deleted_user_and_detached_pii")
    return {"status": "deleted"}


# ---------------------------------------------------------------------------
# Admin Server-Side Auth & Protected Mutations
# ---------------------------------------------------------------------------
@app.post("/api/admin/login")
def api_admin_login(request: Request, payload: LoginRequest):
    _enforce_rate_limit(request, "admin_login", limit=5, window=60)
    if not _ADMIN_EMAIL or not _ADMIN_PASSWORD:
        raise HTTPException(status_code=503, detail="Admin credentials are not configured on this server.")
    email_ok = constant_time_equals(payload.email.strip().lower(), _ADMIN_EMAIL)
    pass_ok = constant_time_equals(payload.password, _ADMIN_PASSWORD)
    if not (email_ok and pass_ok):
        log_audit_event("unknown", "admin_login_failed", event_type="security_event", route="/api/admin/login", action_taken="rejected_invalid_creds")
        raise HTTPException(status_code=401, detail="Invalid official credentials.")
    session = create_session(_ADMIN_EMAIL, "admin")
    log_audit_event(_ADMIN_EMAIL, "admin_login_success", event_type="admin_action", route="/api/admin/login", action_taken="issued_session_token")
    return {"token": session["token"], "expiresAt": session["expiresAt"], "email": _ADMIN_EMAIL}


@app.post("/api/admin/logout")
def api_admin_logout(authorization: Optional[str] = Header(default=None)):
    token = _extract_bearer(authorization)
    session = validate_session(token, required_role="admin")
    if session:
        log_audit_event(session["email"], "admin_logout", event_type="admin_action", route="/api/admin/logout", action_taken="revoked_session_token")
    delete_session(token)
    return {"status": "logged_out"}


@app.get("/api/admin/me")
def api_admin_me(session: dict = Depends(_require_admin)):
    return {"email": session["email"], "role": session["role"], "expiresAt": session["expiresAt"]}


@app.get("/api/admin/complaints")
def api_admin_list_complaints(_session: dict = Depends(_require_admin)):
    items = get_all_complaints_internal()
    return {"complaints": [serialize_admin_complaint(c) for c in items], "count": len(items)}


@app.get("/api/admin/audit-logs")
def api_admin_audit_logs(limit: int = Query(200, ge=1, le=500), _session: dict = Depends(_require_admin)):
    return {"logs": get_audit_logs(limit=limit)}


@app.get("/api/admin/analytics")
def api_admin_analytics(
    department: Optional[str] = Query(default=None, max_length=120),
    date_from: Optional[str] = Query(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$"),
    date_to: Optional[str] = Query(default=None, pattern=r"^\d{4}-\d{2}-\d{2}$"),
    _session: dict = Depends(_require_admin),
):
    return get_analytics_data(department=department, date_from=date_from, date_to=date_to)


@app.get("/api/admin/notifications")
def api_admin_notifications(limit: int = Query(200, ge=1, le=500), _session: dict = Depends(_require_admin)):
    return {"notifications": get_notification_logs(limit=limit)}


@app.get("/api/admin/backup")
def api_admin_backup(session: dict = Depends(_require_admin)):
    bundle = export_admin_backup()
    log_audit_event(
        session["email"],
        "db_backup_exported",
        target_id="sqlite",
        old_value="",
        new_value=f"{len(bundle['complaints'])}_complaints",
        event_type="admin_action",
        route="/api/admin/backup",
        action_taken="downloaded_json_backup",
    )
    stamp = iso_utc(utc_now())[:10]
    return JSONResponse(
        content=bundle,
        headers={"Content-Disposition": f'attachment; filename="civicpulse-db-backup-{stamp}.json"'},
    )


@app.patch("/api/complaints/{complaint_id}")
def api_update_complaint(
    complaint_id: str,
    payload: ComplaintUpdateRequest,
    background_tasks: BackgroundTasks,
    session: dict = Depends(_require_admin),
):
    if payload.status and payload.status not in VALID_STATUSES:
        raise HTTPException(status_code=400, detail="Invalid workflow status.")
    old = get_complaint_internal(complaint_id)
    if not old:
        raise HTTPException(status_code=404, detail=f"Complaint {complaint_id} not found.")

    updated = update_complaint(
        complaint_id=complaint_id,
        status=payload.status,
        department=payload.department,
        assigned_officer=payload.assignedOfficer,
        resolution_note=payload.resolutionNote,
        timeline_note=payload.timelineNote,
        hitl_required=payload.hitlRequired,
    )
    if not updated:
        raise HTTPException(status_code=404, detail=f"Complaint {complaint_id} not found.")

    # Audit every change (status, HITL approval, department reassignment, resolution note)
    if payload.status and payload.status != old["status"]:
        log_audit_event(session["email"], "status_changed", complaint_id, old["status"], payload.status, "admin_action", f"/api/complaints/{complaint_id}", "updated_status")
    if payload.hitlRequired is False and old["hitlRequired"]:
        log_audit_event(session["email"], "hitl_approved", complaint_id, "hitl_pending", "hitl_approved", "admin_action", f"/api/complaints/{complaint_id}", "approved_ai_triage")
    if payload.department and payload.department != old["department"]:
        log_audit_event(session["email"], "department_reassigned", complaint_id, old["department"], payload.department, "admin_action", f"/api/complaints/{complaint_id}", "reassigned_department")
    if payload.resolutionNote is not None and updated["resolutionNote"] != old["resolutionNote"]:
        log_audit_event(session["email"], "resolution_note_updated", complaint_id, old["resolutionNote"][:120], updated["resolutionNote"][:120], "admin_action", f"/api/complaints/{complaint_id}", "updated_resolution_note")

    # Queue non-blocking event-based email notifications (deduplicated in SQLite)
    dept_changed = bool(payload.department and payload.department != old["department"])
    officer_assigned = bool(payload.assignedOfficer and payload.assignedOfficer.strip() != old["assignedOfficer"])
    if (payload.status == "Assigned" and old["status"] != "Assigned") or dept_changed or officer_assigned:
        background_tasks.add_task(send_event_notification, updated, "assigned", updated["status"], updated["resolutionNote"])
    if payload.status and payload.status != old["status"]:
        if payload.status == "Resolved":
            background_tasks.add_task(send_event_notification, updated, "resolved", updated["status"], updated["resolutionNote"])
        elif payload.status != "Assigned":
            background_tasks.add_task(send_event_notification, updated, "status_changed", updated["status"], updated["resolutionNote"])

    return serialize_admin_complaint(updated)


@app.post("/api/admin/reset")
def api_reset_data(payload: ConfirmActionRequest, session: dict = Depends(_require_admin)):
    if payload.confirm.strip().upper() != "RESET":
        raise HTTPException(status_code=400, detail="Please type RESET to confirm resetting the dataset.")
    items = reset_seed_data(actor_email=session["email"])
    return {"status": "reset", "count": len(items)}


# ---------------------------------------------------------------------------
# Serve Frontend Static Files at Root (/)
# ---------------------------------------------------------------------------
if FRONTEND_DIR.exists():
    app.mount("/", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="frontend")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("app:app", host="127.0.0.1", port=8000, reload=True)
