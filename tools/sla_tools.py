"""
Canonical Single Source of Truth for CivicPulse Categories, Departments,
Statuses, SLA Rules, Breach Detection, Urgency Scanner & Escalation Logic.
Served directly to the frontend via GET /api/meta.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

from security.guardrails import detect_emergency

DEFAULT_COORDS: List[float] = [77.2167, 28.6229]  # Central New Delhi fallback
IST_OFFSET = timezone(timedelta(hours=5, minutes=30))

CANONICAL_CATEGORIES: List[Dict[str, str]] = [
    {"value": "Garbage", "label": "Garbage", "department": "Sanitation & Waste", "basePriority": "Medium", "description": "Overflowing bins, uncollected waste, littering"},
    {"value": "Road and Potholes", "label": "Road and Potholes", "department": "Roads & Infrastructure", "basePriority": "Medium", "description": "Potholes, asphalt cracks, damaged footpaths"},
    {"value": "Water Supply", "label": "Water Supply", "department": "Water Works", "basePriority": "High", "description": "Low pressure, pipeline seepage, outages"},
    {"value": "Drainage", "label": "Drainage", "department": "Stormwater & Drainage", "basePriority": "High", "description": "Blocked grates, silt buildup, sewage backup"},
    {"value": "Streetlights", "label": "Streetlights", "department": "Street Lighting & Power", "basePriority": "Medium", "description": "Outages, flickering poles, exposed wiring"},
    {"value": "Waterlogging", "label": "Waterlogging", "department": "Stormwater & Drainage", "basePriority": "High", "description": "Standing water on roads or metro ramps"},
    {"value": "Other", "label": "Other", "department": "Municipal Operations", "basePriority": "Low", "description": "Signage upkeep and general civic issues"},
]

CATEGORY_DEPT_MAP: Dict[str, str] = {c["value"]: c["department"] for c in CANONICAL_CATEGORIES}
CATEGORY_PRIORITY_MAP: Dict[str, str] = {c["value"]: c["basePriority"] for c in CANONICAL_CATEGORIES}
VALID_CATEGORIES: List[str] = [c["value"] for c in CANONICAL_CATEGORIES]
VALID_STATUSES: List[str] = ["Pending", "Assigned", "Info Requested", "In Progress", "Resolved", "Rejected"]
PRIORITY_ORDER: List[str] = ["Low", "Medium", "High", "Critical"]

SLA_HOURS_MAP: Dict[str, int] = {
    "Critical": 12,
    "High": 24,
    "Medium": 48,
    "Low": 72,
}

UPVOTE_ESCALATION_THRESHOLD = 5

CRITICAL_KEYWORDS: List[str] = [
    "live wire", "live electric wire", "flood", "flooded", "flooding", "accident",
    "hospital", "school", "burst", "sewage", "fire", "danger", "dangerous",
    "emergency", "collapsed", "open manhole", "electrocution", "sinkhole",
    "sparks", "gas leak", "aag", "bijli ka taar", "blast",
]

HIGH_KEYWORDS: List[str] = [
    "leak", "leakage", "blocked", "overflow", "overflowing", "slippery",
    "highway", "no water", "outage", "dark", "deep pothole", "broken main",
    "hazard", "stagnant", "contaminated", "foul smell",
]

STOP_WORDS = {
    "the", "and", "for", "near", "opp", "opposite", "road", "street", "lane",
    "marg", "avenue", "circle", "main", "area", "sector", "block", "gate",
    "in", "at", "of", "on", "to", "a", "an", "is", "are", "was", "with",
}


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def iso_utc(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def iso_ist(dt: datetime) -> str:
    return dt.astimezone(IST_OFFSET).strftime("%Y-%m-%dT%H:%M:%S+05:30")


def hours_from_now_iso(hours: float) -> str:
    return iso_utc(utc_now() + timedelta(hours=hours))


def get_platform_meta() -> Dict[str, Any]:
    """Return canonical platform metadata for GET /api/meta (single source of truth)."""
    now = utc_now()
    return {
        "platformName": "CivicPulse",
        "ticketFormat": "SCG-YYYY-NNNN",
        "repoLabel": "agentic-ai",
        "emergencyNumber": "112",
        "serverTimeUtc": iso_utc(now),
        "serverTimeIst": iso_ist(now),
        "categories": CANONICAL_CATEGORIES,
        "departments": sorted(set(CATEGORY_DEPT_MAP.values())),
        "statuses": VALID_STATUSES,
        "priorities": PRIORITY_ORDER,
        "slaRules": {
            prio: {
                "hours": SLA_HOURS_MAP[prio],
                "label": f"{SLA_HOURS_MAP[prio]}h SLA",
            }
            for prio in reversed(PRIORITY_ORDER)
        },
        "upvoteEscalationThreshold": UPVOTE_ESCALATION_THRESHOLD,
        "defaultCoords": {"lng": DEFAULT_COORDS[0], "lat": DEFAULT_COORDS[1], "label": "Central New Delhi"},
        "maxUploadBytes": 2 * 1024 * 1024,
        "limits": {
            "chatMaxChars": 1000,
            "descriptionMaxChars": 2000,
            "descriptionMinRecommended": 20,
            "titleMaxChars": 120,
        },
    }


def detect_urgency(category: str, description: str) -> Dict[str, Any]:
    """Deterministic keyword scanner for priority, emergency flag, and SLA hours."""
    text = (description or "").lower()
    emergency_hits = detect_emergency(text)
    if emergency_hits:
        return {
            "priority": "Critical",
            "sla_hours": SLA_HOURS_MAP["Critical"],
            "matched_keywords": emergency_hits[:4],
            "is_emergency": True,
            "reason": f"Emergency triggers detected ({', '.join(repr(k) for k in emergency_hits[:3])}). Call 112 for immediate danger.",
        }

    matched_critical = [kw for kw in CRITICAL_KEYWORDS if kw in text]
    if matched_critical:
        return {
            "priority": "Critical",
            "sla_hours": SLA_HOURS_MAP["Critical"],
            "matched_keywords": matched_critical[:4],
            "is_emergency": False,
            "reason": f"Critical urgency triggers detected: {', '.join(repr(k) for k in matched_critical[:3])}.",
        }

    matched_high = [kw for kw in HIGH_KEYWORDS if kw in text]
    if matched_high:
        return {
            "priority": "High",
            "sla_hours": SLA_HOURS_MAP["High"],
            "matched_keywords": matched_high[:4],
            "is_emergency": False,
            "reason": f"High-risk keywords detected: {', '.join(repr(k) for k in matched_high[:3])}.",
        }

    base = CATEGORY_PRIORITY_MAP.get(category, "Medium")
    return {
        "priority": base,
        "sla_hours": SLA_HOURS_MAP.get(base, 48),
        "matched_keywords": [],
        "is_emergency": False,
        "reason": f"Baseline SLA priority assigned for category '{category}'.",
    }


def parse_iso(value: Optional[str]) -> Optional[datetime]:
    if not value:
        return None
    try:
        cleaned = str(value).replace("Z", "+00:00")
        dt = datetime.fromisoformat(cleaned)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


def calculate_sla_deadline(priority: str, submitted_at_iso: Optional[str] = None) -> Tuple[int, str]:
    clean_prio = priority if priority in SLA_HOURS_MAP else "Medium"
    hours = SLA_HOURS_MAP[clean_prio]
    base_dt = parse_iso(submitted_at_iso) if submitted_at_iso else utc_now()
    if not base_dt:
        base_dt = utc_now()
    return hours, iso_utc(base_dt + timedelta(hours=hours))


def evaluate_sla_status(status: str, sla_deadline_iso: Optional[str]) -> Dict[str, Any]:
    if status == "Resolved":
        return {
            "key": "met",
            "label": "Met",
            "sortRank": 1,
            "hoursRemaining": None,
            "detail": "Closed under SLA tracking",
        }
    if status == "Rejected":
        return {
            "key": "met",
            "label": "Closed",
            "sortRank": 1,
            "hoursRemaining": None,
            "detail": "Rejected / closed with reason",
        }

    deadline_dt = parse_iso(sla_deadline_iso)
    if not deadline_dt:
        return {
            "key": "on-track",
            "label": "On Track",
            "sortRank": 2,
            "hoursRemaining": None,
            "detail": "SLA window active",
        }

    hours_left = (deadline_dt - utc_now()).total_seconds() / 3600.0
    if hours_left < 0:
        overdue = max(1, abs(round(hours_left)))
        return {
            "key": "breached",
            "label": "Breached",
            "sortRank": 4,
            "hoursRemaining": round(hours_left, 1),
            "detail": f"{overdue}h overdue",
        }
    if hours_left <= 6:
        return {
            "key": "at-risk",
            "label": "At Risk",
            "sortRank": 3,
            "hoursRemaining": round(hours_left, 1),
            "detail": f"{hours_left:.1f}h left",
        }
    return {
        "key": "on-track",
        "label": "On Track",
        "sortRank": 2,
        "hoursRemaining": round(hours_left, 1),
        "detail": f"{round(hours_left)}h left",
    }


def escalate_priority_on_upvote(current_priority: str, upvotes: int, status: str) -> Tuple[str, bool]:
    if status in ("Resolved", "Rejected") or upvotes < UPVOTE_ESCALATION_THRESHOLD:
        return current_priority, False
    if current_priority not in PRIORITY_ORDER:
        return current_priority, False
    idx = PRIORITY_ORDER.index(current_priority)
    if idx < len(PRIORITY_ORDER) - 1:
        return PRIORITY_ORDER[idx + 1], True
    return current_priority, False


def tokenize_location(value: str) -> List[str]:
    cleaned = "".join(ch.lower() if ch.isalnum() or ch.isspace() else " " for ch in (value or ""))
    return [tok for tok in cleaned.split() if len(tok) >= 3 and tok not in STOP_WORDS]
