"""
SLA Deadline Calculator, Breach Detector, Urgency Keyword Scanner & Escalation Logic.
Used by both the Agentic AI pipeline and SQLite database tool layer.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

DEFAULT_COORDS: List[float] = [77.2167, 28.6229]  # Central New Delhi fallback

CATEGORY_DEPT_MAP: Dict[str, str] = {
    "Garbage": "Sanitation & Waste",
    "Road and Potholes": "Roads & Infrastructure",
    "Water Supply": "Water Works",
    "Drainage": "Stormwater & Drainage",
    "Streetlights": "Street Lighting & Power",
    "Waterlogging": "Stormwater & Drainage",
    "Other": "Municipal Operations",
}

CATEGORY_PRIORITY_MAP: Dict[str, str] = {
    "Waterlogging": "High",
    "Water Supply": "High",
    "Drainage": "High",
    "Road and Potholes": "Medium",
    "Streetlights": "Medium",
    "Garbage": "Medium",
    "Other": "Low",
}

PRIORITY_ORDER: List[str] = ["Low", "Medium", "High", "Critical"]

SLA_HOURS_MAP: Dict[str, int] = {
    "Critical": 12,
    "High": 24,
    "Medium": 48,
    "Low": 72,
}

CRITICAL_KEYWORDS: List[str] = [
    "live wire", "flood", "flooded", "flooding", "accident", "hospital",
    "school", "burst", "sewage", "fire", "danger", "dangerous", "emergency",
    "collapsed", "open manhole", "electrocution", "sinkhole", "sparks", "gas leak",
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
    """Return current timezone-aware UTC datetime."""
    return datetime.now(timezone.utc)


def iso_utc(dt: datetime) -> str:
    """Format a datetime as ISO-8601 UTC string with trailing Z."""
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def hours_from_now_iso(hours: float) -> str:
    """Return an ISO-8601 timestamp offset by `hours` from current UTC time."""
    return iso_utc(utc_now() + timedelta(hours=hours))


def detect_urgency(category: str, description: str) -> Dict[str, Any]:
    """Deterministic keyword scanner for priority and SLA hours."""
    text = (description or "").lower()
    matched_critical = [kw for kw in CRITICAL_KEYWORDS if kw in text]
    if matched_critical:
        return {
            "priority": "Critical",
            "sla_hours": SLA_HOURS_MAP["Critical"],
            "matched_keywords": matched_critical[:4],
            "reason": f"Critical urgency triggers detected: {', '.join(repr(k) for k in matched_critical[:3])}.",
        }

    matched_high = [kw for kw in HIGH_KEYWORDS if kw in text]
    if matched_high:
        return {
            "priority": "High",
            "sla_hours": SLA_HOURS_MAP["High"],
            "matched_keywords": matched_high[:4],
            "reason": f"High-risk keywords detected: {', '.join(repr(k) for k in matched_high[:3])}.",
        }

    base = CATEGORY_PRIORITY_MAP.get(category, "Medium")
    return {
        "priority": base,
        "sla_hours": SLA_HOURS_MAP.get(base, 48),
        "matched_keywords": [],
        "reason": f"Baseline SLA priority assigned for category '{category}'.",
    }


def calculate_sla_deadline(priority: str, submitted_at_iso: Optional[str] = None) -> Tuple[int, str]:
    """Compute SLA window in hours and ISO deadline timestamp from priority."""
    clean_prio = priority if priority in SLA_HOURS_MAP else "Medium"
    hours = SLA_HOURS_MAP[clean_prio]
    if submitted_at_iso:
        base_dt = parse_iso(submitted_at_iso) or utc_now()
    else:
        base_dt = utc_now()
    return hours, iso_utc(base_dt + timedelta(hours=hours))


def parse_iso(value: Optional[str]) -> Optional[datetime]:
    """Safely parse an ISO-8601 timestamp string."""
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


def evaluate_sla_status(status: str, sla_deadline_iso: Optional[str]) -> Dict[str, Any]:
    """Determine SLA state: Met, Breached, At Risk, or On Track."""
    if status == "Resolved":
        return {
            "key": "met",
            "label": "Met",
            "sortRank": 1,
            "hoursRemaining": None,
            "detail": "Closed under SLA tracking",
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
    """Escalate complaint priority one tier when community upvotes reach 5+."""
    if status == "Resolved" or upvotes < 5:
        return current_priority, False
    if current_priority not in PRIORITY_ORDER:
        return current_priority, False
    idx = PRIORITY_ORDER.index(current_priority)
    if idx < len(PRIORITY_ORDER) - 1:
        return PRIORITY_ORDER[idx + 1], True
    return current_priority, False


def tokenize_location(value: str) -> List[str]:
    """Extract normalized meaningful location tokens for duplicate matching."""
    cleaned = "".join(ch.lower() if ch.isalnum() or ch.isspace() else " " for ch in (value or ""))
    return [tok for tok in cleaned.split() if len(tok) >= 3 and tok not in STOP_WORDS]
