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

import asyncio
import base64
import hashlib
import math
import os
import re
import secrets
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import List, Optional

import httpx
from dotenv import load_dotenv
from fastapi import BackgroundTasks, Body, Depends, FastAPI, File, Header, HTTPException, Query, Request, UploadFile

load_dotenv()
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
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
    AVATARS_DIR,
    UPLOADS_DIR,
    approve_complaint_for_map,
    authenticate_citizen,
    change_citizen_password,
    create_citizen_user,
    create_complaint,
    create_session,
    delete_citizen_avatar,
    delete_session,
    delete_user_account,
    export_admin_backup,
    export_user_data,
    find_duplicate_complaints,
    get_all_complaints_internal,
    get_analytics_data,
    get_approved_map_complaints,
    get_audit_logs,
    get_citizen_stats,
    get_complaint_internal,
    get_complaints_by_user,
    get_dashboard_stats,
    get_notification_logs,
    get_user_by_id,
    init_db,
    log_audit_event,
    reset_citizen_password_by_email,
    reset_map_data,
    reset_seed_data,
    serialize_admin_complaint,
    serialize_public_complaint,
    set_citizen_avatar,
    submit_rating,
    update_citizen_profile,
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
    AVATARS_DIR.mkdir(parents=True, exist_ok=True)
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
_PINCODE_RE = re.compile(r"^\d{6}$")


class ComplaintCreateRequest(BaseModel):
    category: str = Field(..., min_length=1, max_length=60)
    description: str = Field(..., min_length=1, max_length=MAX_DESCRIPTION_CHARS)
    location: str = Field(..., min_length=3, max_length=300)
    street_area: Optional[str] = Field(default="", max_length=250)
    landmark: Optional[str] = Field(default="", max_length=200)
    pincode: Optional[str] = Field(default="", max_length=10)
    coords: Optional[List[float]] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    contactPrivate: Optional[str] = Field(default="", max_length=120)
    consentAccepted: bool = True
    evidenceDataUrl: Optional[str] = None
    photoId: Optional[str] = None


class ApproveMapRequest(BaseModel):
    status: Optional[str] = None


def _is_valid_lat_lng(lat: Optional[float], lng: Optional[float]) -> bool:
    if lat is None or lng is None:
        return False
    try:
        lat_f = float(lat)
        lng_f = float(lng)
    except (TypeError, ValueError):
        return False
    return math.isfinite(lat_f) and math.isfinite(lng_f) and (-90.0 <= lat_f <= 90.0) and (-180.0 <= lng_f <= 180.0)


def _postcode_matches(raw_postcode: object, expected_pincode: str) -> bool:
    if not expected_pincode:
        return True
    digits = "".join(ch for ch in str(raw_postcode or "") if ch.isdigit())
    return digits.startswith(expected_pincode)


def geocode_india_location(location_text: str, pincode: str = "") -> Optional[tuple[float, float]]:
    """
    Exact India-wide geocoding using:
      1. OpenStreetMap Nominatim (countrycodes=in, User-Agent: CivicPulseApp/1.0, 4s timeout)
      2. Photon (Komoot) fallback when Nominatim returns empty or mismatches the given pincode
      3. Structured postalcode lookup (`pincode, India`) so a same-named locality in another
         district/state never overrides the user's 6-digit Indian pincode.
    Returns (latitude, longitude) or None.
    """
    q = (location_text or "").strip()
    pin = "".join(ch for ch in str(pincode or "") if ch.isdigit())
    pin = pin if len(pin) == 6 else ""
    if len(q) < 2 and not pin:
        return None
    headers = {"User-Agent": "CivicPulseApp/1.0"}
    nom_limit = 5 if pin else 1

    # 1. Primary: OpenStreetMap Nominatim (India)
    unverified_fallback: Optional[tuple[float, float]] = None
    if q:
        try:
            with httpx.Client(timeout=4.0, headers=headers) as client:
                res = client.get(
                    "https://nominatim.openstreetmap.org/search",
                    params={
                        "format": "json",
                        "limit": nom_limit,
                        "countrycodes": "in",
                        "addressdetails": 1,
                        "q": q,
                    },
                )
                if res.status_code == 200:
                    items = res.json()
                    if isinstance(items, list) and items:
                        for item in items:
                            lat_f = float(item["lat"])
                            lng_f = float(item["lon"])
                            if not _is_valid_lat_lng(lat_f, lng_f):
                                continue
                            coord = (round(lat_f, 6), round(lng_f, 6))
                            if not pin:
                                return coord
                            item_post = (item.get("address") or {}).get("postcode")
                            if _postcode_matches(item_post, pin):
                                return coord
                            if unverified_fallback is None:
                                unverified_fallback = coord
        except Exception:
            pass

    # 2. Fallback: Photon (Komoot) — check exact pincode match when pincode is provided
    if q:
        try:
            with httpx.Client(timeout=4.0, headers=headers) as client:
                res = client.get(
                    "https://photon.komoot.io/api/",
                    params={"q": q, "limit": nom_limit},
                )
                if res.status_code == 200:
                    data = res.json()
                    features = data.get("features") if isinstance(data, dict) else None
                    if isinstance(features, list) and features:
                        for feat in features:
                            geom = feat.get("geometry") or {}
                            coords = geom.get("coordinates") or []
                            if not (isinstance(coords, list) and len(coords) >= 2):
                                continue
                            lng_f = float(coords[0])
                            lat_f = float(coords[1])
                            if not _is_valid_lat_lng(lat_f, lng_f):
                                continue
                            coord = (round(lat_f, 6), round(lng_f, 6))
                            if not pin:
                                return coord
                            feat_post = (feat.get("properties") or {}).get("postcode")
                            if _postcode_matches(feat_post, pin):
                                return coord
                            if unverified_fallback is None:
                                unverified_fallback = coord
        except Exception:
            pass

    # 3. Structured pincode fallback (keeps pin strictly inside the user's pincode area)
    if pin:
        try:
            with httpx.Client(timeout=4.0, headers=headers) as client:
                res = client.get(
                    "https://nominatim.openstreetmap.org/search",
                    params={
                        "format": "json",
                        "limit": 1,
                        "countrycodes": "in",
                        "postalcode": pin,
                        "addressdetails": 1,
                    },
                )
                if res.status_code == 200:
                    items = res.json()
                    if isinstance(items, list) and items:
                        lat_f = float(items[0]["lat"])
                        lng_f = float(items[0]["lon"])
                        if _is_valid_lat_lng(lat_f, lng_f):
                            return round(lat_f, 6), round(lng_f, 6)
        except Exception:
            pass

    return unverified_fallback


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
    user_name: Optional[str] = Field(default=None, max_length=80)


class LoginRequest(BaseModel):
    email: str = Field(..., min_length=3, max_length=160)
    password: str = Field(..., min_length=1, max_length=200)


class SignupRequest(BaseModel):
    fullName: str = Field(..., min_length=2, max_length=120)
    email: str = Field(..., min_length=5, max_length=160)
    password: str = Field(..., min_length=8, max_length=200)
    phoneOptional: Optional[str] = Field(default="", max_length=30)
    wardArea: Optional[str] = Field(default="", max_length=120)


class OtpSendRequest(BaseModel):
    target: str = Field(..., min_length=5, max_length=160)
    purpose: str = Field(default="phone_verify", pattern="^(phone_verify|password_reset)$")


class OtpVerifyRequest(BaseModel):
    target: str = Field(..., min_length=5, max_length=160)
    purpose: str = Field(default="phone_verify", pattern="^(phone_verify|password_reset)$")
    otp: str = Field(..., min_length=6, max_length=6, pattern=r"^\d{6}$")


class PasswordResetRequest(BaseModel):
    email: str = Field(..., min_length=5, max_length=160)
    resetToken: str = Field(..., min_length=16, max_length=120)
    newPassword: str = Field(..., min_length=8, max_length=200)


# Strict Indian mobile validation (normalizes optional +91/spaces/dashes)
_INDIAN_PHONE_RE = re.compile(r"^[6-9]\d{9}$")
_FAKE_PHONES = {"1234567890", "0123456789"}


def _normalize_indian_phone(raw: str) -> str:
    """Validate optional Indian mobile number. Returns normalized 10 digits or raises HTTP 400."""
    cleaned = (raw or "").strip()
    if not cleaned:
        return ""
    digits = re.sub(r"[\s\-()+]", "", cleaned)
    if not digits.isdigit():
        raise HTTPException(status_code=400, detail="Enter a valid 10-digit Indian mobile number starting with 6–9.")
    if digits.startswith("91") and len(digits) == 12:
        digits = digits[2:]
    elif digits.startswith("0") and len(digits) == 11:
        digits = digits[1:]
    if not _INDIAN_PHONE_RE.match(digits) or len(set(digits)) == 1 or digits in _FAKE_PHONES:
        raise HTTPException(status_code=400, detail="Enter a valid 10-digit Indian mobile number starting with 6–9.")
    return digits


# Hashed 6-digit OTP verification store (in-memory, process-wide, 5-min TTL, max 5 attempts)
_otp_store: dict[str, dict] = {}
_reset_tokens: dict[str, tuple[str, float]] = {}
_OTP_TTL_SEC = 300.0
_OTP_MAX_ATTEMPTS = 5


class ConfirmActionRequest(BaseModel):
    confirm: str = Field(..., min_length=1, max_length=32)


class ProfileUpdateRequest(BaseModel):
    fullName: Optional[str] = Field(default=None, min_length=2, max_length=120)
    displayName: Optional[str] = Field(default=None, max_length=80)
    username: Optional[str] = Field(default=None, max_length=40)
    phoneOptional: Optional[str] = Field(default=None, max_length=30)
    wardArea: Optional[str] = Field(default=None, max_length=120)
    defaultAddress: Optional[str] = Field(default=None, max_length=220)
    bio: Optional[str] = Field(default=None, max_length=160)
    preferredLanguage: Optional[str] = Field(default=None, max_length=30)
    notifyEmail: Optional[bool] = None
    notifyResolution: Optional[bool] = None
    coverTheme: Optional[str] = Field(default=None, max_length=30)
    avatarStyle: Optional[dict] = None


class ChangePasswordRequest(BaseModel):
    currentPassword: str = Field(..., min_length=1, max_length=200)
    newPassword: str = Field(..., min_length=8, max_length=200)


_VALID_COVER_THEMES = {"ocean", "midnight", "emerald", "sunset", "indigo", "slate", "teal", "amber"}
_VALID_LANGUAGES = {"English", "Hindi", "Hinglish"}
_VALID_AVATAR_MODES = {"photo", "preset", "initials"}
_VALID_GRADIENTS = {"ocean", "emerald", "sunset", "indigo", "rose", "teal", "slate", "amber"}
_VALID_PRESETS = {f"citizen-{i}" for i in range(1, 11)}
_USERNAME_RE = re.compile(r"^[A-Za-z0-9_.\-]{0,30}$")
_HEX_COLOR_RE = re.compile(r"^#[0-9A-Fa-f]{6}$")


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
    # Approval-gated public map feed: strictly map_approved = 1 and valid coordinates
    items = get_approved_map_complaints()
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

    clean_pincode = (payload.pincode or "").strip()
    if clean_pincode and not _PINCODE_RE.match(clean_pincode):
        raise HTTPException(status_code=400, detail="Please enter a valid 6-digit Indian pincode.")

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

    clean_street_area = (payload.street_area or "").strip()[:250]

    # Resolve exact coordinates: explicit lat/lng -> explicit coords -> server-side India geocoding
    resolved_lat: Optional[float] = None
    resolved_lng: Optional[float] = None
    resolved_coords: Optional[List[float]] = None

    if _is_valid_lat_lng(payload.latitude, payload.longitude):
        resolved_lat = round(float(payload.latitude), 6)
        resolved_lng = round(float(payload.longitude), 6)
        resolved_coords = [resolved_lng, resolved_lat]
    elif payload.coords and len(payload.coords) == 2 and _is_valid_lat_lng(payload.coords[1], payload.coords[0]):
        resolved_lng = round(float(payload.coords[0]), 6)
        resolved_lat = round(float(payload.coords[1]), 6)
        resolved_coords = [resolved_lng, resolved_lat]
    else:
        full_loc = ", ".join(p for p in [clean_street_area, payload.location.strip()] if p)
        queries: List[str] = []
        if clean_pincode:
            if clean_street_area:
                queries.append(f"{full_loc}, {clean_pincode}, India")
            queries.append(f"{payload.location.strip()}, {clean_pincode}, India")
            if payload.landmark:
                queries.append(f"{payload.landmark.strip()}, {full_loc}, {clean_pincode}, India")
        if clean_street_area:
            queries.append(f"{full_loc}, India")
        queries.append(f"{payload.location.strip()}, India")
        if payload.landmark:
            queries.append(f"{payload.landmark.strip()}, {payload.location.strip()}, India")
        if clean_pincode:
            queries.append(f"{clean_pincode}, India")

        geo = None
        for q_candidate in queries:
            geo = geocode_india_location(q_candidate, pincode=clean_pincode)
            if geo:
                break
        if geo:
            resolved_lat, resolved_lng = geo
            resolved_coords = [resolved_lng, resolved_lat]

    record = run_grievance_pipeline(
        category=payload.category,
        description=payload.description,
        location=payload.location,
        street_area=clean_street_area,
        landmark=payload.landmark or "",
        pincode=clean_pincode,
        coords=resolved_coords,
        latitude=resolved_lat,
        longitude=resolved_lng,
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
    out["geocoded"] = bool(resolved_lat is not None and resolved_lng is not None)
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
def api_assistant_chat(
    request: Request,
    payload: ChatRequest,
    authorization: Optional[str] = Header(default=None),
):
    _enforce_rate_limit(request, "assistant_chat", limit=20, window=60)
    history_dicts = [t.model_dump() for t in (payload.history or [])]
    effective_name = (payload.user_name or "").strip() or None
    if not effective_name:
        citizen = _optional_citizen(authorization)
        if citizen and citizen.get("userId"):
            user_rec = get_user_by_id(citizen["userId"])
            if user_rec:
                effective_name = (user_rec.get("displayName") or user_rec.get("fullName") or "").strip() or None
    return run_assistant_chat(payload.message, history=history_dicts, user_name=effective_name)


@app.get("/api/rag/policy")
def api_search_policy(q: str = Query("SLA priority tiers", min_length=1), top_k: int = Query(3, ge=1, le=6)):
    retriever = get_policy_retriever()
    return {"query": q, "results": retriever.retrieve(q, top_k=top_k)}


# ---------------------------------------------------------------------------
# Nominatim Geocoding Proxy Helpers (Explicit Search Only — NO Autocomplete)
# NOTE: _nominatim_lock & TTL caches are PROCESS-WIDE (single worker), NOT
# distributed across multiple Uvicorn workers or Render horizontal instances.
# For multi-worker deployments or true autocomplete, use a dedicated provider
# (e.g., Geoapify) or shared Redis throttling.
# ---------------------------------------------------------------------------
_nominatim_lock = asyncio.Lock()
_nominatim_last_call = 0.0
_geocode_search_cache: dict[str, tuple[float, dict]] = {}
_geocode_reverse_cache: dict[str, tuple[float, dict]] = {}
_SEARCH_CACHE_TTL_SEC = 900.0   # 15 min
_REVERSE_CACHE_TTL_SEC = 3600.0  # 60 min
_MAX_CACHE_ENTRIES = 256


def _cache_get(store: dict[str, tuple[float, dict]], key: str) -> Optional[dict]:
    entry = store.get(key)
    if not entry:
        return None
    expires_at, value = entry
    if time.monotonic() > expires_at:
        store.pop(key, None)
        return None
    return value


def _cache_set(store: dict[str, tuple[float, dict]], key: str, value: dict, ttl: float) -> None:
    if len(store) >= _MAX_CACHE_ENTRIES:
        oldest_key = min(store.keys(), key=lambda k: store[k][0])
        store.pop(oldest_key, None)
    store[key] = (time.monotonic() + ttl, value)


async def _nominatim_get_json(url: str, params: dict) -> dict | list:
    """Enforce global process-wide 1 req/sec throttle against public Nominatim."""
    global _nominatim_last_call
    async with _nominatim_lock:
        elapsed = time.monotonic() - _nominatim_last_call
        if elapsed < 1.05:
            await asyncio.sleep(1.05 - elapsed)
        try:
            async with httpx.AsyncClient(timeout=8.0, headers={"User-Agent": "CivicPulse-Grievance-Platform/2.4"}) as client:
                res = await client.get(url, params=params)
        finally:
            _nominatim_last_call = time.monotonic()
        if res.status_code != 200:
            raise HTTPException(status_code=502, detail="Geocoding service temporarily unavailable.")
        return res.json()


@app.get("/api/geocode/search")
async def api_geocode_search(
    request: Request,
    q: str = Query(..., min_length=3, max_length=200),
    limit: int = Query(5, ge=1, le=8),
):
    """Explicit search submission only (no keystroke autocomplete). Returns up to `limit` matches."""
    _enforce_rate_limit(request, "geocode_search", limit=20, window=60)
    norm_q = " ".join(q.strip().lower().split())
    cache_key = f"{norm_q}|{limit}"
    cached = _cache_get(_geocode_search_cache, cache_key)
    if cached is not None:
        return {**cached, "cached": True}

    try:
        items = await _nominatim_get_json(
            "https://nominatim.openstreetmap.org/search",
            {"q": q.strip(), "format": "jsonv2", "limit": limit, "addressdetails": 1},
        )
        if not isinstance(items, list) or not items:
            payload = {"found": False, "results": [], "message": f"No coordinates matched '{q.strip()}'."}
            _cache_set(_geocode_search_cache, cache_key, payload, _SEARCH_CACHE_TTL_SEC)
            return payload

        parsed_results = []
        for item in items[:limit]:
            try:
                lat_val = round(float(item["lat"]), 6)
                lng_val = round(float(item["lon"]), 6)
            except (KeyError, TypeError, ValueError):
                continue
            if not (-90.0 <= lat_val <= 90.0 and -180.0 <= lng_val <= 180.0):
                continue
            parsed_results.append({
                "lat": lat_val,
                "lng": lng_val,
                "displayName": str(item.get("display_name", q.strip())),
                "type": str(item.get("type", "")),
            })

        if not parsed_results:
            return {"found": False, "results": [], "message": f"No valid coordinates matched '{q.strip()}'."}

        top = parsed_results[0]
        payload = {
            "found": True,
            "lat": top["lat"],
            "lng": top["lng"],
            "displayName": top["displayName"],
            "results": parsed_results,
            "cached": False,
        }
        _cache_set(_geocode_search_cache, cache_key, payload, _SEARCH_CACHE_TTL_SEC)
        return payload
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(status_code=502, detail="Unable to reach geocoding service (rate limit or network).")


def _dedupe_location_parts(parts: List[str]) -> str:
    seen = set()
    cleaned: List[str] = []
    for p in parts:
        val = (p or "").strip()
        if not val:
            continue
        key = val.lower()
        if key in seen:
            continue
        seen.add(key)
        cleaned.append(val)
    return ", ".join(cleaned)


@app.get("/api/pincode/{pincode}")
def api_lookup_pincode(request: Request, pincode: str):
    """Lookup Indian pincode via India Post API (fallback to Nominatim) and return location + map preview coords."""
    _enforce_rate_limit(request, "pincode_lookup", limit=30, window=60)
    pin = (pincode or "").strip()
    if not _PINCODE_RE.match(pin):
        return {"found": False, "pincode": pin, "message": "Invalid pincode — please check or enter location manually."}

    headers = {"User-Agent": "CivicPulseApp/1.0"}
    area = ""
    district = ""
    state = ""
    location_label = ""
    found = False

    # 1. Primary: India Post API
    try:
        with httpx.Client(timeout=4.5, headers=headers) as client:
            res = client.get(f"https://api.postalpincode.in/pincode/{pin}")
            if res.status_code == 200:
                body = res.json()
                if isinstance(body, list) and body and body[0].get("Status") == "Success":
                    offices = body[0].get("PostOffice") or []
                    if offices:
                        po = offices[0]
                        area = str(po.get("Name") or "").strip()
                        district = str(po.get("District") or po.get("Block") or "").strip()
                        state = str(po.get("State") or "").strip()
                        location_label = _dedupe_location_parts([area, district, state])
                        found = bool(location_label)
    except Exception:
        pass

    # 2. Nominatim lookup for preview coordinates (and fallback label if India Post returned empty)
    lat_val: Optional[float] = None
    lng_val: Optional[float] = None
    try:
        with httpx.Client(timeout=4.5, headers=headers) as client:
            res = client.get(
                "https://nominatim.openstreetmap.org/search",
                params={
                    "format": "json",
                    "postalcode": pin,
                    "country": "India",
                    "limit": 1,
                    "addressdetails": 1,
                },
            )
            if res.status_code == 200:
                items = res.json()
                if isinstance(items, list) and items:
                    top = items[0]
                    lat_f = float(top["lat"])
                    lng_f = float(top["lon"])
                    if _is_valid_lat_lng(lat_f, lng_f):
                        lat_val = round(lat_f, 6)
                        lng_val = round(lng_f, 6)
                    if not found:
                        ad = top.get("address") or {}
                        area = str(ad.get("suburb") or ad.get("neighbourhood") or ad.get("village") or ad.get("town") or "").strip()
                        district = str(ad.get("city") or ad.get("state_district") or ad.get("county") or "").strip()
                        state = str(ad.get("state") or "").strip()
                        location_label = _dedupe_location_parts([area, district, state])
                        if not location_label and top.get("display_name"):
                            location_label = ", ".join(s.strip() for s in str(top["display_name"]).split(",")[:3] if s.strip())
                        found = bool(location_label)
    except Exception:
        pass

    # Photon fallback for preview coords if Nominatim had none
    if found and (lat_val is None or lng_val is None) and location_label:
        geo = geocode_india_location(f"{location_label}, {pin}, India", pincode=pin)
        if geo:
            lat_val, lng_val = geo

    if not found:
        return {"found": False, "pincode": pin, "message": "Invalid pincode — please check or enter location manually."}

    return {
        "found": True,
        "pincode": pin,
        "area": area,
        "district": district,
        "state": state,
        "location": location_label,
        "lat": lat_val,
        "lng": lng_val,
    }


@app.get("/api/geocode/reverse")
async def api_geocode_reverse(
    request: Request,
    lat: float = Query(..., ge=-90.0, le=90.0),
    lng: float = Query(..., ge=-180.0, le=180.0),
):
    _enforce_rate_limit(request, "geocode_reverse", limit=20, window=60)
    cache_key = f"{round(lat, 4)},{round(lng, 4)}"
    cached = _cache_get(_geocode_reverse_cache, cache_key)
    if cached is not None:
        return {**cached, "cached": True}
    try:
        data = await _nominatim_get_json(
            "https://nominatim.openstreetmap.org/reverse",
            {"lat": lat, "lon": lng, "format": "jsonv2", "addressdetails": 1},
        )
        addr = data.get("display_name", "") if isinstance(data, dict) else ""
        ad = (data.get("address") or {}) if isinstance(data, dict) else {}
        raw_post = ad.get("postcode") or ""
        post_digits = "".join(ch for ch in str(raw_post) if ch.isdigit())[:6]
        postcode = post_digits if len(post_digits) == 6 else ""
        street_part = _dedupe_location_parts([
            str(ad.get("house_number") or ""),
            str(ad.get("road") or ad.get("pedestrian") or ad.get("residential") or ""),
            str(ad.get("neighbourhood") or ad.get("quarter") or ""),
        ])
        loc_part = _dedupe_location_parts([
            str(ad.get("suburb") or ad.get("city_district") or ad.get("village") or ad.get("town") or ""),
            str(ad.get("city") or ad.get("state_district") or ad.get("county") or ""),
            str(ad.get("state") or ""),
        ])
        payload = {
            "found": bool(addr),
            "address": addr or "",
            "location": loc_part or addr,
            "streetArea": street_part,
            "postcode": postcode,
            "cached": False,
        }
        _cache_set(_geocode_reverse_cache, cache_key, payload, _REVERSE_CACHE_TTL_SEC)
        return payload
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
    clean_phone = _normalize_indian_phone(payload.phoneOptional or "")
    user = create_citizen_user(
        full_name=payload.fullName,
        email=payload.email,
        password=payload.password,
        phone_optional=clean_phone,
        ward_area=payload.wardArea or "",
    )
    if not user:
        raise HTTPException(status_code=409, detail="An account with this email already exists.")
    session = create_session(user["email"], "citizen", user_id=user["id"])
    return {"token": session["token"], "expiresAt": session["expiresAt"], "user": user}


@app.post("/api/auth/send-otp")
def api_send_otp(request: Request, payload: OtpSendRequest):
    _enforce_rate_limit(request, "auth_send_otp", limit=5, window=60)
    if payload.purpose == "phone_verify":
        target = _normalize_indian_phone(payload.target)
        if not target:
            raise HTTPException(status_code=400, detail="Enter a valid 10-digit Indian mobile number starting with 6–9.")
        channel = "sms"
    else:
        target = payload.target.strip().lower()
        if not _EMAIL_BASIC_RE.match(target):
            raise HTTPException(status_code=400, detail="Please enter a valid email address.")
        channel = "email"

    code = f"{secrets.randbelow(900000) + 100000:06d}"
    salt = secrets.token_hex(8)
    digest = hashlib.sha256(f"{salt}:{code}".encode("utf-8")).hexdigest()
    key = f"{payload.purpose}:{target}"
    _otp_store[key] = {
        "salt": salt,
        "hash": digest,
        "expiresAt": time.monotonic() + _OTP_TTL_SEC,
        "attempts": 0,
    }

    # No paid SMS gateway active by default — clearly label Demo Verification Mode
    sms_configured = bool(os.getenv("SMS_API_KEY", "").strip())
    email_configured = (os.getenv("EMAIL_PROVIDER") or "none").strip().lower() in ("resend", "brevo") and bool(os.getenv("EMAIL_API_KEY", "").strip())
    is_live_channel = (channel == "sms" and sms_configured) or (channel == "email" and email_configured)
    resp = {
        "sent": True,
        "purpose": payload.purpose,
        "expiresInSeconds": int(_OTP_TTL_SEC),
        "demoMode": not is_live_channel,
        "message": (
            f"6-digit verification code prepared for {channel.upper()}."
            if is_live_channel
            else "Demo Verification Mode (no SMS/email gateway active) — use the code shown on screen."
        ),
    }
    if not is_live_channel:
        resp["demoOtp"] = code
    return resp


@app.post("/api/auth/verify-otp")
def api_verify_otp(request: Request, payload: OtpVerifyRequest):
    _enforce_rate_limit(request, "auth_verify_otp", limit=10, window=60)
    if payload.purpose == "phone_verify":
        target = _normalize_indian_phone(payload.target)
    else:
        target = payload.target.strip().lower()
    key = f"{payload.purpose}:{target}"
    entry = _otp_store.get(key)
    if not entry:
        raise HTTPException(status_code=400, detail="No active OTP found. Please request a new code.")
    if time.monotonic() > entry["expiresAt"]:
        _otp_store.pop(key, None)
        raise HTTPException(status_code=400, detail="OTP expired. Please request a new 6-digit code.")
    if entry["attempts"] >= _OTP_MAX_ATTEMPTS:
        _otp_store.pop(key, None)
        raise HTTPException(status_code=429, detail="Too many wrong OTP attempts. Please request a new code.")

    check_hash = hashlib.sha256(f"{entry['salt']}:{payload.otp}".encode("utf-8")).hexdigest()
    if not constant_time_equals(check_hash, entry["hash"]):
        entry["attempts"] += 1
        left = max(0, _OTP_MAX_ATTEMPTS - entry["attempts"])
        raise HTTPException(status_code=400, detail=f"Incorrect OTP code. {left} attempt(s) remaining.")

    _otp_store.pop(key, None)
    out = {"verified": True, "purpose": payload.purpose}
    if payload.purpose == "password_reset":
        reset_tok = secrets.token_urlsafe(24)
        _reset_tokens[reset_tok] = (target, time.monotonic() + 600.0)
        out["resetToken"] = reset_tok
    return out


@app.post("/api/auth/reset-password")
def api_reset_password(request: Request, payload: PasswordResetRequest):
    _enforce_rate_limit(request, "auth_reset_password", limit=5, window=60)
    info = _reset_tokens.get(payload.resetToken)
    if not info:
        raise HTTPException(status_code=400, detail="Invalid or expired password reset token.")
    email, exp = info
    if time.monotonic() > exp or email != payload.email.strip().lower():
        _reset_tokens.pop(payload.resetToken, None)
        raise HTTPException(status_code=400, detail="Reset token expired or does not match this email.")
    _reset_tokens.pop(payload.resetToken, None)
    ok = reset_citizen_password_by_email(email, payload.newPassword)
    if not ok:
        raise HTTPException(status_code=404, detail="No account found with this email.")
    return {"status": "reset", "message": "Password reset successfully. Please sign in."}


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
    return {
        "user": user,
        "stats": get_citizen_stats(user["id"]),
        "complaints": get_complaints_by_user(user["id"]),
    }


@app.patch("/api/auth/profile")
def api_citizen_update_profile(payload: ProfileUpdateRequest, session: dict = Depends(_require_citizen)):
    updates = {}
    if payload.fullName is not None:
        updates["fullName"] = payload.fullName.strip()[:120]
    if payload.displayName is not None:
        updates["displayName"] = payload.displayName.strip()[:80]
    if payload.username is not None:
        uname = payload.username.strip().lstrip("@")
        if not _USERNAME_RE.match(uname):
            raise HTTPException(status_code=400, detail="Username may only contain letters, numbers, dots, hyphens, and underscores (max 30 chars).")
        updates["username"] = uname
    if payload.phoneOptional is not None:
        updates["phoneOptional"] = _normalize_indian_phone(payload.phoneOptional)
    if payload.wardArea is not None:
        updates["wardArea"] = payload.wardArea.strip()[:120]
    if payload.defaultAddress is not None:
        updates["defaultAddress"] = payload.defaultAddress.strip()[:220]
    if payload.bio is not None:
        updates["bio"] = payload.bio.strip()[:160]
    if payload.preferredLanguage is not None:
        updates["preferredLanguage"] = payload.preferredLanguage if payload.preferredLanguage in _VALID_LANGUAGES else "English"
    if payload.notifyEmail is not None:
        updates["notifyEmail"] = bool(payload.notifyEmail)
    if payload.notifyResolution is not None:
        updates["notifyResolution"] = bool(payload.notifyResolution)
    if payload.coverTheme is not None:
        if payload.coverTheme not in _VALID_COVER_THEMES:
            raise HTTPException(status_code=400, detail="Invalid cover theme.")
        updates["coverTheme"] = payload.coverTheme
    if payload.avatarStyle is not None and isinstance(payload.avatarStyle, dict):
        raw_s = payload.avatarStyle
        clean_s = {}
        if raw_s.get("mode") in _VALID_AVATAR_MODES:
            clean_s["mode"] = raw_s["mode"]
        if raw_s.get("preset_id") in _VALID_PRESETS:
            clean_s["preset_id"] = raw_s["preset_id"]
        if raw_s.get("gradient") in _VALID_GRADIENTS:
            clean_s["gradient"] = raw_s["gradient"]
        if isinstance(raw_s.get("ring_color"), str) and _HEX_COLOR_RE.match(raw_s["ring_color"]):
            clean_s["ring_color"] = raw_s["ring_color"]
        if isinstance(raw_s.get("initials"), str):
            clean_s["initials"] = re.sub(r"[^A-Za-z0-9]", "", raw_s["initials"])[:2].upper() or "CP"
        if raw_s.get("badge_icon") in {"none", "shield", "leaf", "spark", "city", "heart"}:
            clean_s["badge_icon"] = raw_s["badge_icon"]
        updates["avatarStyle"] = clean_s

    updated = update_citizen_profile(session["userId"], updates)
    if not updated:
        raise HTTPException(status_code=404, detail="Account not found.")
    return {"user": updated, "stats": get_citizen_stats(updated["id"])}


@app.post("/api/auth/change-password")
def api_citizen_change_password(
    request: Request,
    payload: ChangePasswordRequest,
    session: dict = Depends(_require_citizen),
):
    _enforce_rate_limit(request, "change_password", limit=5, window=60)
    ok, msg = change_citizen_password(session["userId"], payload.currentPassword, payload.newPassword)
    if not ok:
        raise HTTPException(status_code=400, detail=msg)
    return {"status": "updated", "message": msg}


@app.post("/api/auth/avatar")
async def api_citizen_upload_avatar(
    request: Request,
    file: UploadFile = File(...),
    session: dict = Depends(_require_citizen),
):
    _enforce_rate_limit(request, "avatar_upload", limit=15, window=60)
    raw = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(raw) > MAX_UPLOAD_BYTES:
        log_audit_event("citizen", "invalid_avatar_size", event_type="guardrail_event", route="/api/auth/avatar", action_taken="rejected_over_2mb")
        raise HTTPException(status_code=400, detail="Avatar image exceeds the 2 MB maximum size.")
    ext = validate_image_magic_bytes(raw)
    if not ext:
        log_audit_event("citizen", "invalid_avatar_magic_bytes", event_type="guardrail_event", route="/api/auth/avatar", action_taken="rejected_spoofed_file")
        raise HTTPException(status_code=400, detail="Unsupported or invalid image file. Only genuine JPEG, PNG, and WebP images are accepted.")
    safe_ext = safe_filename_ext(ext)
    filename = f"{uuid.uuid4().hex}.{safe_ext}"
    AVATARS_DIR.mkdir(parents=True, exist_ok=True)
    dest = (AVATARS_DIR / filename).resolve()
    if dest.parent != AVATARS_DIR.resolve():
        raise HTTPException(status_code=400, detail="Invalid upload path.")
    dest.write_bytes(raw)
    user = set_citizen_avatar(session["userId"], filename)
    if not user:
        dest.unlink(missing_ok=True)
        raise HTTPException(status_code=404, detail="Account not found.")
    return {"user": user, "avatarUrl": user["avatarUrl"]}


@app.delete("/api/auth/avatar")
def api_citizen_delete_avatar(session: dict = Depends(_require_citizen)):
    user = delete_citizen_avatar(session["userId"])
    if not user:
        raise HTTPException(status_code=404, detail="Account not found.")
    return {"user": user}


@app.get("/api/avatars/{filename}")
def api_get_avatar(filename: str):
    if not _FILENAME_RE.match(filename):
        raise HTTPException(status_code=404, detail="Avatar not found.")
    path = (AVATARS_DIR / filename).resolve()
    if path.parent != AVATARS_DIR.resolve() or not path.exists():
        raise HTTPException(status_code=404, detail="Avatar not found.")
    return FileResponse(path, headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "public, max-age=3600"})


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
    if payload.status == "Rejected" and len((payload.resolutionNote or "").strip()) < 5:
        raise HTTPException(status_code=400, detail="Please provide a rejection reason (at least 5 characters) in Resolution / Action Note.")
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
        action_name = "complaint_rejected" if payload.status == "Rejected" else "status_changed"
        log_audit_event(session["email"], action_name, complaint_id, old["status"], payload.status, "admin_action", f"/api/complaints/{complaint_id}", "rejected_with_reason" if payload.status == "Rejected" else "updated_status")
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


@app.post("/api/admin/complaints/{complaint_id}/approve")
def api_admin_approve_complaint_map(
    complaint_id: str,
    payload: Optional[ApproveMapRequest] = Body(default=None),
    session: dict = Depends(_require_admin),
):
    new_status = payload.status if (payload and payload.status) else None
    if new_status and new_status not in VALID_STATUSES:
        raise HTTPException(status_code=400, detail="Invalid workflow status.")
    updated = approve_complaint_for_map(
        complaint_id=complaint_id,
        status=new_status,
        actor_email=session["email"],
    )
    if not updated:
        raise HTTPException(status_code=404, detail=f"Complaint {complaint_id} not found.")
    return serialize_admin_complaint(updated)


@app.post("/api/admin/reset-map")
def api_admin_reset_map(session: dict = Depends(_require_admin)):
    deleted_count, items = reset_map_data(actor_email=session["email"])
    return {
        "status": "reset",
        "deletedCount": deleted_count,
        "count": len(items),
        "complaints": [serialize_admin_complaint(c) for c in items],
    }


@app.post("/api/admin/reset")
def api_reset_data(payload: ConfirmActionRequest, session: dict = Depends(_require_admin)):
    if payload.confirm.strip().upper() != "RESET":
        raise HTTPException(status_code=400, detail="Please type RESET to confirm resetting the dataset.")
    items = reset_seed_data(actor_email=session["email"])
    return {"status": "reset", "count": len(items)}


# ---------------------------------------------------------------------------
# Convenience Redirects to Admin Login (auth is ALWAYS enforced server-side)
# ---------------------------------------------------------------------------
@app.get("/admin", include_in_schema=False)
@app.get("/admin/", include_in_schema=False)
@app.get("/admin-login", include_in_schema=False)
def redirect_to_admin_login():
    return RedirectResponse(url="/admin.html", status_code=302)


# ---------------------------------------------------------------------------
# Serve Frontend Static Files at Root (/)
# ---------------------------------------------------------------------------
if FRONTEND_DIR.exists():
    app.mount("/", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="frontend")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("app:app", host="127.0.0.1", port=8000, reload=True)
