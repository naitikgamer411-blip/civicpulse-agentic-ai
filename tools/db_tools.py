"""
SQLite Database Tools for CivicPulse.
Tables:
  - complaints  (seeded with 12 realistic records; supports private contact, user_id, photo_path, emergency_flag)
  - users       (citizen accounts with PBKDF2-SHA256 salted password hashes)
  - sessions    (server-side expiring Bearer tokens with idle & absolute timeout)
  - audit_logs  (admin mutations + sanitized guardrail events — never stores raw redacted PII)
"""

from __future__ import annotations

import json
import re
import secrets
import sqlite3
import uuid
from datetime import timedelta
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from security.guardrails import hash_password, redact_pii, verify_password
from tools.sla_tools import (
    CANONICAL_CATEGORIES,
    CATEGORY_DEPT_MAP,
    DEFAULT_COORDS,
    calculate_sla_deadline,
    escalate_priority_on_upvote,
    evaluate_sla_status,
    hours_from_now_iso,
    iso_utc,
    parse_iso,
    tokenize_location,
    utc_now,
)

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = PROJECT_ROOT / "data"
UPLOADS_DIR = DATA_DIR / "uploads"
AVATARS_DIR = UPLOADS_DIR / "avatars"
DB_PATH = DATA_DIR / "civicpulse.db"

SESSION_ABSOLUTE_HOURS = 12
SESSION_IDLE_MINUTES = 120

MONTHLY_TREND_BASE = [
    {"label": "Jul", "submitted": 42, "resolved": 36},
    {"label": "Aug", "submitted": 58, "resolved": 49},
    {"label": "Sep", "submitted": 51, "resolved": 46},
    {"label": "Oct", "submitted": 47, "resolved": 44},
    {"label": "Nov", "submitted": 63, "resolved": 57},
]


def _get_connection() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    AVATARS_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    return conn


def _build_seed_complaints() -> List[Dict[str, Any]]:
    """Return 12 realistic seeded records within Central New Delhi (2 Breached, 2 At-Risk)."""
    return [
        {
            "id": "SCG-2026-1048",
            "title": "Sewage overflow near district school gate",
            "category": "Drainage",
            "description": "Open drain has backed up with sewage right beside the primary school entrance, forcing students onto the main carriageway during morning arrival.",
            "location": "Connaught Place Outer Circle",
            "landmark": "Near North Market School Gate",
            "coords": [77.2195, 28.6328],
            "department": "Stormwater & Drainage",
            "priority": "Critical",
            "slaHours": 12,
            "slaDeadline": hours_from_now_iso(-6),
            "status": "Pending",
            "upvotes": 9,
            "assignedOfficer": "",
            "resolutionNote": "",
            "rating": None,
            "submittedAt": hours_from_now_iso(-18),
            "updatedAt": hours_from_now_iso(-18),
            "photoPath": None,
            "emergencyFlag": False,
            "hitlRequired": True,
            "isDefault": True,
            "mapApproved": True,
            "hitlReason": "Critical 12h SLA breach requires immediate human supervisor dispatch.",
            "aiAnalysis": {
                "recommendedCategory": "Drainage",
                "confidence": "97%",
                "duplicateStatus": "No duplicate found",
                "recommendedDepartment": "Stormwater & Drainage",
                "recommendedPriority": "Critical",
                "policyCitation": "municipal_sla_policy.md#2-sla-priority-tiers-response-deadlines",
                "summary": "Urgency signals ('sewage', 'school') escalated ticket to a 12-hour Critical SLA.",
                "mode": "seeded",
            },
            "timeline": [
                {"step": "Complaint Registered", "date": hours_from_now_iso(-18), "note": "Logged via Citizen Portal with high-impact location details.", "done": True},
                {"step": "AI Triage & Auto-Priority", "date": hours_from_now_iso(-17.9), "note": "Classified as Critical (12h SLA) and routed to Stormwater & Drainage.", "done": True},
                {"step": "Admin Review", "date": None, "note": "Immediate dispatch review required — SLA breached.", "done": False, "current": True},
                {"step": "Department Action", "date": None, "note": "Pending officer assignment.", "done": False},
                {"step": "Resolved & Closed", "date": None, "note": "Completion update will appear here.", "done": False},
            ],
        },
        {
            "id": "SCG-2026-1047",
            "title": "Deep pothole slowing evening traffic",
            "category": "Road and Potholes",
            "description": "A wide pothole has developed on the left lane close to the pedestrian crossing, making braking dangerous for two-wheelers during peak hours.",
            "location": "Janpath Road Junction",
            "landmark": "Opposite Central Bus Shelter",
            "coords": [77.2182, 28.6215],
            "department": "Roads & Infrastructure",
            "priority": "High",
            "slaHours": 24,
            "slaDeadline": hours_from_now_iso(-4),
            "status": "In Progress",
            "upvotes": 6,
            "assignedOfficer": "R. Sharma (Zone B)",
            "resolutionNote": "Cold-mix asphalt unit dispatched; lane cones placed for evening safety.",
            "rating": None,
            "submittedAt": hours_from_now_iso(-28),
            "updatedAt": hours_from_now_iso(-3),
            "photoPath": None,
            "emergencyFlag": False,
            "hitlRequired": False,
            "hitlReason": "",
            "aiAnalysis": {
                "recommendedCategory": "Road and Potholes",
                "confidence": "96%",
                "duplicateStatus": "Related nearby: SCG-2026-1039",
                "recommendedDepartment": "Roads & Infrastructure",
                "recommendedPriority": "High",
                "policyCitation": "municipal_sla_policy.md#2-sla-priority-tiers-response-deadlines",
                "summary": "Safety hazard terms ('pothole', 'dangerous') and 6 citizen upvotes prioritized this repair.",
                "mode": "seeded",
            },
            "timeline": [
                {"step": "Complaint Registered", "date": hours_from_now_iso(-28), "note": "Logged with road junction coordinates.", "done": True},
                {"step": "AI Triage & Auto-Priority", "date": hours_from_now_iso(-27.9), "note": "Escalated to High priority (24h SLA).", "done": True},
                {"step": "Admin Review", "date": hours_from_now_iso(-22), "note": "Reviewed and assigned to Roads Zone B squad.", "done": True},
                {"step": "Department Action", "date": hours_from_now_iso(-3), "note": "Cold-mix asphalt unit dispatched; lane cones placed for evening safety.", "done": False, "current": True},
                {"step": "Resolved & Closed", "date": None, "note": "Awaiting post-patch inspection.", "done": False},
            ],
        },
        {
            "id": "SCG-2026-1046",
            "title": "Streetlight outage along park walkway",
            "category": "Streetlights",
            "description": "Three consecutive LED streetlight poles along the evening walking stretch are not turning on after sunset.",
            "location": "Lodhi Garden Perimeter",
            "landmark": "East Gate Walkway",
            "coords": [77.2248, 28.5931],
            "department": "Street Lighting & Power",
            "priority": "Medium",
            "slaHours": 48,
            "slaDeadline": hours_from_now_iso(-96),
            "status": "Resolved",
            "upvotes": 4,
            "assignedOfficer": "A. Verma (Lighting South)",
            "resolutionNote": "Replaced faulty dusk-to-dawn relay contactor and verified all three poles are lit.",
            "rating": {"score": 5, "feedback": "Resolved quickly before the weekend. Thank you!", "submittedAt": "2026-12-15T10:15:00Z"},
            "submittedAt": "2026-12-10T18:55:00Z",
            "updatedAt": "2026-12-12T16:10:00Z",
            "photoPath": None,
            "emergencyFlag": False,
            "hitlRequired": False,
            "hitlReason": "",
            "aiAnalysis": {
                "recommendedCategory": "Streetlights",
                "confidence": "98%",
                "duplicateStatus": "No duplicate found",
                "recommendedDepartment": "Street Lighting & Power",
                "recommendedPriority": "Medium",
                "policyCitation": "municipal_sla_policy.md#2-sla-priority-tiers-response-deadlines",
                "summary": "Matches electrical pole maintenance queue.",
                "mode": "seeded",
            },
            "timeline": [
                {"step": "Complaint Registered", "date": "2026-12-10T18:55:00Z", "note": "Evening visibility issue reported.", "done": True},
                {"step": "AI Triage & Auto-Priority", "date": "2026-12-10T18:56:00Z", "note": "Routed to Street Lighting & Power (48h SLA).", "done": True},
                {"step": "Admin Review", "date": "2026-12-11T09:30:00Z", "note": "Assigned to Lighting South field unit.", "done": True},
                {"step": "Department Action", "date": "2026-12-12T14:40:00Z", "note": "Faulty relay contactor replaced.", "done": True},
                {"step": "Resolved & Closed", "date": "2026-12-12T16:10:00Z", "note": "Replaced faulty dusk-to-dawn relay contactor and verified all three poles are lit.", "done": True},
            ],
        },
        {
            "id": "SCG-2026-1045",
            "title": "Low drinking water pressure in morning",
            "category": "Water Supply",
            "description": "Residential block C has received very low water pressure during the 6 AM to 8 AM supply window for three days.",
            "location": "Karol Bagh Block C",
            "landmark": "Behind Community Clinic",
            "coords": [77.1905, 28.6512],
            "department": "Water Works",
            "priority": "High",
            "slaHours": 24,
            "slaDeadline": hours_from_now_iso(3.5),
            "status": "In Progress",
            "upvotes": 7,
            "assignedOfficer": "M. Nair (Water Zone W)",
            "resolutionNote": "Distribution valve inspection underway; temporary tanker stand-by arranged.",
            "rating": None,
            "submittedAt": hours_from_now_iso(-20.5),
            "updatedAt": hours_from_now_iso(-4),
            "photoPath": None,
            "emergencyFlag": False,
            "hitlRequired": False,
            "hitlReason": "",
            "aiAnalysis": {
                "recommendedCategory": "Water Supply",
                "confidence": "95%",
                "duplicateStatus": "No duplicate found",
                "recommendedDepartment": "Water Works",
                "recommendedPriority": "High",
                "policyCitation": "municipal_sla_policy.md#2-sla-priority-tiers-response-deadlines",
                "summary": "Essential utility disruption affecting multiple households.",
                "mode": "seeded",
            },
            "timeline": [
                {"step": "Complaint Registered", "date": hours_from_now_iso(-20.5), "note": "Submitted with supply timing details.", "done": True},
                {"step": "AI Triage & Auto-Priority", "date": hours_from_now_iso(-20.4), "note": "Classified as High priority (24h SLA).", "done": True},
                {"step": "Admin Review", "date": hours_from_now_iso(-16), "note": "Assigned to Water Zone W unit.", "done": True},
                {"step": "Department Action", "date": hours_from_now_iso(-4), "note": "Distribution valve inspection underway; temporary tanker stand-by arranged.", "done": False, "current": True},
                {"step": "Resolved & Closed", "date": None, "note": "Awaiting morning flow verification.", "done": False},
            ],
        },
        {
            "id": "SCG-2026-1044",
            "title": "Blocked roadside stormwater drain",
            "category": "Drainage",
            "description": "Dry leaves and construction silt have clogged the corner drain grate, raising overflow risk near the bus stop.",
            "location": "Gole Market Circle",
            "landmark": "East Corner Crossing",
            "coords": [77.2044, 28.6335],
            "department": "Stormwater & Drainage",
            "priority": "High",
            "slaHours": 24,
            "slaDeadline": hours_from_now_iso(5),
            "status": "Pending",
            "upvotes": 3,
            "assignedOfficer": "",
            "resolutionNote": "",
            "rating": None,
            "submittedAt": hours_from_now_iso(-19),
            "updatedAt": hours_from_now_iso(-19),
            "photoPath": None,
            "emergencyFlag": False,
            "hitlRequired": False,
            "hitlReason": "",
            "aiAnalysis": {
                "recommendedCategory": "Drainage",
                "confidence": "92%",
                "duplicateStatus": "No duplicate found",
                "recommendedDepartment": "Stormwater & Drainage",
                "recommendedPriority": "High",
                "policyCitation": "municipal_sla_policy.md#2-sla-priority-tiers-response-deadlines",
                "summary": "Preventive drainage clearance flagged before peak congestion.",
                "mode": "seeded",
            },
            "timeline": [
                {"step": "Complaint Registered", "date": hours_from_now_iso(-19), "note": "Citizen logged blockage location.", "done": True},
                {"step": "AI Triage & Auto-Priority", "date": hours_from_now_iso(-18.9), "note": "Recommended Stormwater & Drainage (24h SLA).", "done": True},
                {"step": "Admin Review", "date": None, "note": "Pending administrator review.", "done": False, "current": True},
                {"step": "Department Action", "date": None, "note": "Not yet assigned.", "done": False},
                {"step": "Resolved & Closed", "date": None, "note": "Pending clearance.", "done": False},
            ],
        },
        {
            "id": "SCG-2026-1043",
            "title": "Standing water near metro exit ramp",
            "category": "Waterlogging",
            "description": "Water collects near the pedestrian ramp outside Exit Gate 2 after nearby line flushing, making the walkway slippery.",
            "location": "Rajiv Chowk Sector",
            "landmark": "Exit Gate 2 Ramp",
            "coords": [77.2167, 28.6315],
            "department": "Stormwater & Drainage",
            "priority": "High",
            "slaHours": 24,
            "slaDeadline": hours_from_now_iso(14),
            "status": "Info Requested",
            "upvotes": 4,
            "assignedOfficer": "S. Iyer (Central Squad)",
            "resolutionNote": "Requested a clear daytime photo to confirm drain grate vs. utility line source.",
            "rating": None,
            "submittedAt": hours_from_now_iso(-10),
            "updatedAt": hours_from_now_iso(-2),
            "photoPath": None,
            "emergencyFlag": False,
            "hitlRequired": True,
            "hitlReason": "No image evidence attached; source ambiguity requires visual verification.",
            "aiAnalysis": {
                "recommendedCategory": "Waterlogging",
                "confidence": "89%",
                "duplicateStatus": "No duplicate found",
                "recommendedDepartment": "Stormwater & Drainage",
                "recommendedPriority": "High",
                "policyCitation": "municipal_sla_policy.md#7-human-in-the-loop-hitl-approval-rules",
                "summary": "Location photo requested to distinguish drain overflow vs. pipe leak.",
                "mode": "seeded",
            },
            "timeline": [
                {"step": "Complaint Registered", "date": hours_from_now_iso(-10), "note": "Submitted without image evidence.", "done": True},
                {"step": "AI Triage & Auto-Priority", "date": hours_from_now_iso(-9.9), "note": "Routed to Stormwater & Drainage (24h SLA).", "done": True},
                {"step": "Admin Review", "date": hours_from_now_iso(-2), "note": "Requested clearer landmark photo from reporter.", "done": False, "current": True},
                {"step": "Department Action", "date": None, "note": "On hold pending clarification.", "done": False},
                {"step": "Resolved & Closed", "date": None, "note": "Pending resolution.", "done": False},
            ],
        },
        {
            "id": "SCG-2026-1042",
            "title": "Overflowing community waste bin",
            "category": "Garbage",
            "description": "The roadside waste collection bin near the market lane needs clearance as litter is spilling onto the footpath.",
            "location": "Mandi House Road",
            "landmark": "Near Public Library Gate",
            "coords": [77.2342, 28.6256],
            "department": "Sanitation & Waste",
            "priority": "Medium",
            "slaHours": 48,
            "slaDeadline": hours_from_now_iso(36),
            "status": "Pending",
            "upvotes": 2,
            "assignedOfficer": "",
            "resolutionNote": "",
            "rating": None,
            "submittedAt": hours_from_now_iso(-12),
            "updatedAt": hours_from_now_iso(-12),
            "photoPath": None,
            "emergencyFlag": False,
            "hitlRequired": False,
            "hitlReason": "",
            "aiAnalysis": {
                "recommendedCategory": "Garbage",
                "confidence": "94%",
                "duplicateStatus": "No duplicate found",
                "recommendedDepartment": "Sanitation & Waste",
                "recommendedPriority": "Medium",
                "policyCitation": "municipal_sla_policy.md#2-sla-priority-tiers-response-deadlines",
                "summary": "Routine compactor clearance scheduled inside 48-hour SLA.",
                "mode": "seeded",
            },
            "timeline": [
                {"step": "Complaint Registered", "date": hours_from_now_iso(-12), "note": "Reported via Citizen Portal.", "done": True},
                {"step": "AI Triage & Auto-Priority", "date": hours_from_now_iso(-11.9), "note": "Suggested Sanitation & Waste (48h SLA).", "done": True},
                {"step": "Admin Review", "date": None, "note": "Awaiting dispatch slot.", "done": False, "current": True},
                {"step": "Department Action", "date": None, "note": "Pending assignment.", "done": False},
                {"step": "Resolved & Closed", "date": None, "note": "Pending clearance.", "done": False},
            ],
        },
        {
            "id": "SCG-2026-1041",
            "title": "Irregular morning garbage pickup",
            "category": "Garbage",
            "description": "Door-to-door collection vehicle skipped Lane 4 twice this week causing temporary waste buildup.",
            "location": "Lajpat Nagar Sector 2",
            "landmark": "Lane 4 Corner Shop",
            "coords": [77.2432, 28.5677],
            "department": "Sanitation & Waste",
            "priority": "Low",
            "slaHours": 72,
            "slaDeadline": "2026-11-27T09:45:00Z",
            "status": "Resolved",
            "upvotes": 3,
            "assignedOfficer": "P. Kulkarni (Sanitation S)",
            "resolutionNote": "Route supervisor updated driver checklist and confirmed daily 7:30 AM pickup.",
            "rating": {"score": 4, "feedback": "Pickup resumed properly the next morning.", "submittedAt": "2026-11-28T08:00:00Z"},
            "submittedAt": "2026-11-24T09:45:00Z",
            "updatedAt": "2026-11-26T15:00:00Z",
            "photoPath": None,
            "emergencyFlag": False,
            "hitlRequired": False,
            "hitlReason": "",
            "aiAnalysis": {
                "recommendedCategory": "Garbage",
                "confidence": "93%",
                "duplicateStatus": "No duplicate found",
                "recommendedDepartment": "Sanitation & Waste",
                "recommendedPriority": "Low",
                "policyCitation": "municipal_sla_policy.md#2-sla-priority-tiers-response-deadlines",
                "summary": "Schedule deviation report for sanitation route.",
                "mode": "seeded",
            },
            "timeline": [
                {"step": "Complaint Registered", "date": "2026-11-24T09:45:00Z", "note": "Schedule complaint logged.", "done": True},
                {"step": "AI Triage & Auto-Priority", "date": "2026-11-24T09:46:00Z", "note": "Routed to Sanitation & Waste (72h SLA).", "done": True},
                {"step": "Admin Review", "date": "2026-11-25T10:15:00Z", "note": "Assigned to Sanitation South unit.", "done": True},
                {"step": "Department Action", "date": "2026-11-26T08:30:00Z", "note": "Route schedule corrected and audited.", "done": True},
                {"step": "Resolved & Closed", "date": "2026-11-26T15:00:00Z", "note": "Route supervisor updated driver checklist and confirmed daily 7:30 AM pickup.", "done": True},
            ],
        },
        {
            "id": "SCG-2026-1040",
            "title": "Faded public signage board",
            "category": "Other",
            "description": "The directional road sign near the municipal park turning is heavily faded and hard to read at night.",
            "location": "Chanakyapuri Avenue",
            "landmark": "Near West Roundabout",
            "coords": [77.1855, 28.5982],
            "department": "Municipal Operations",
            "priority": "Low",
            "slaHours": 72,
            "slaDeadline": hours_from_now_iso(58),
            "status": "Pending",
            "upvotes": 1,
            "assignedOfficer": "",
            "resolutionNote": "",
            "rating": None,
            "submittedAt": hours_from_now_iso(-14),
            "updatedAt": hours_from_now_iso(-14),
            "photoPath": None,
            "emergencyFlag": False,
            "hitlRequired": False,
            "hitlReason": "",
            "aiAnalysis": {
                "recommendedCategory": "Other",
                "confidence": "84%",
                "duplicateStatus": "No duplicate found",
                "recommendedDepartment": "Municipal Operations",
                "recommendedPriority": "Low",
                "policyCitation": "municipal_sla_policy.md#2-sla-priority-tiers-response-deadlines",
                "summary": "General civic signage upkeep; no immediate safety obstruction.",
                "mode": "seeded",
            },
            "timeline": [
                {"step": "Complaint Registered", "date": hours_from_now_iso(-14), "note": "Logged for general maintenance.", "done": True},
                {"step": "AI Triage & Auto-Priority", "date": hours_from_now_iso(-13.9), "note": "Suggested Municipal Operations (72h SLA).", "done": True},
                {"step": "Admin Review", "date": None, "note": "Awaiting review.", "done": False, "current": True},
                {"step": "Department Action", "date": None, "note": "Pending assignment.", "done": False},
                {"step": "Resolved & Closed", "date": None, "note": "Pending update.", "done": False},
            ],
        },
        {
            "id": "SCG-2026-1039",
            "title": "Minor road edge cracking",
            "category": "Road and Potholes",
            "description": "Surface cracks are widening along the outer edge of the approach road near the parking exit.",
            "location": "Janpath Road North",
            "landmark": "Near Parking Exit B",
            "coords": [77.2179, 28.6242],
            "department": "Roads & Infrastructure",
            "priority": "Low",
            "slaHours": 72,
            "slaDeadline": hours_from_now_iso(46),
            "status": "In Progress",
            "upvotes": 2,
            "assignedOfficer": "R. Sharma (Zone B)",
            "resolutionNote": "Bundled with Janpath resurfacing work order for material efficiency.",
            "rating": None,
            "submittedAt": hours_from_now_iso(-26),
            "updatedAt": hours_from_now_iso(-8),
            "photoPath": None,
            "emergencyFlag": False,
            "hitlRequired": False,
            "hitlReason": "",
            "aiAnalysis": {
                "recommendedCategory": "Road and Potholes",
                "confidence": "91%",
                "duplicateStatus": "Related nearby: SCG-2026-1047",
                "recommendedDepartment": "Roads & Infrastructure",
                "recommendedPriority": "Low",
                "policyCitation": "municipal_sla_policy.md#5-duplicate-detection-community-upvote-escalation",
                "summary": "Preventive resurfacing recommended alongside nearby pothole repair.",
                "mode": "seeded",
            },
            "timeline": [
                {"step": "Complaint Registered", "date": hours_from_now_iso(-26), "note": "Submitted with location notes.", "done": True},
                {"step": "AI Triage & Auto-Priority", "date": hours_from_now_iso(-25.9), "note": "Routed to Roads & Infrastructure (72h SLA).", "done": True},
                {"step": "Admin Review", "date": hours_from_now_iso(-20), "note": "Grouped with Janpath maintenance batch.", "done": True},
                {"step": "Department Action", "date": hours_from_now_iso(-8), "note": "Bundled with Janpath resurfacing work order for material efficiency.", "done": False, "current": True},
                {"step": "Resolved & Closed", "date": None, "note": "Pending completion.", "done": False},
            ],
        },
        {
            "id": "SCG-2026-1038",
            "title": "Water pipeline seepage near curb",
            "category": "Water Supply",
            "description": "Continuous clean water seepage observed along the curb joint outside the community hall.",
            "location": "Patel Nagar East",
            "landmark": "Outside Community Hall",
            "coords": [77.1715, 28.6458],
            "department": "Water Works",
            "priority": "High",
            "slaHours": 24,
            "slaDeadline": "2026-11-13T07:50:00Z",
            "status": "Resolved",
            "upvotes": 5,
            "assignedOfficer": "K. Mehta (Pipeline Crew)",
            "resolutionNote": "Excavated curb joint, replaced gasket collar, and restored pressure test.",
            "rating": {"score": 5, "feedback": "Saved a lot of wasted water—great response time.", "submittedAt": "2026-11-14T11:20:00Z"},
            "submittedAt": "2026-11-12T07:50:00Z",
            "updatedAt": "2026-11-13T06:40:00Z",
            "photoPath": None,
            "emergencyFlag": False,
            "hitlRequired": False,
            "hitlReason": "",
            "aiAnalysis": {
                "recommendedCategory": "Water Supply",
                "confidence": "97%",
                "duplicateStatus": "No duplicate found",
                "recommendedDepartment": "Water Works",
                "recommendedPriority": "High",
                "policyCitation": "municipal_sla_policy.md#2-sla-priority-tiers-response-deadlines",
                "summary": "Active leakage indicator prioritized for water conservation.",
                "mode": "seeded",
            },
            "timeline": [
                {"step": "Complaint Registered", "date": "2026-11-12T07:50:00Z", "note": "Reported early morning.", "done": True},
                {"step": "AI Triage & Auto-Priority", "date": "2026-11-12T07:51:00Z", "note": "High priority leak alert (24h SLA).", "done": True},
                {"step": "Admin Review", "date": "2026-11-12T10:10:00Z", "note": "Assigned to Pipeline Crew unit.", "done": True},
                {"step": "Department Action", "date": "2026-11-12T22:25:00Z", "note": "Joint gasket collar replaced.", "done": True},
                {"step": "Resolved & Closed", "date": "2026-11-13T06:40:00Z", "note": "Excavated curb joint, replaced gasket collar, and restored pressure test.", "done": True},
            ],
        },
        {
            "id": "SCG-2026-1037",
            "title": "Flickering streetlight pole #14",
            "category": "Streetlights",
            "description": "Streetlight pole #14 near the cycle lane flickers intermittently every few minutes during evening hours.",
            "location": "India Gate Radial Road",
            "landmark": "Cycle Lane Pole #14",
            "coords": [77.2295, 28.6129],
            "department": "Street Lighting & Power",
            "priority": "Low",
            "slaHours": 72,
            "slaDeadline": "2026-10-22T19:15:00Z",
            "status": "Resolved",
            "upvotes": 2,
            "assignedOfficer": "A. Verma (Lighting South)",
            "resolutionNote": "Swapped LED driver module on Pole #14 and tested overnight cycle.",
            "rating": {"score": 4, "feedback": "Fixed cleanly; cycle path feels safer now.", "submittedAt": "2026-10-23T09:10:00Z"},
            "submittedAt": "2026-10-19T19:15:00Z",
            "updatedAt": "2026-10-21T15:50:00Z",
            "photoPath": None,
            "emergencyFlag": False,
            "hitlRequired": False,
            "hitlReason": "",
            "aiAnalysis": {
                "recommendedCategory": "Streetlights",
                "confidence": "95%",
                "duplicateStatus": "No duplicate found",
                "recommendedDepartment": "Street Lighting & Power",
                "recommendedPriority": "Low",
                "policyCitation": "municipal_sla_policy.md#2-sla-priority-tiers-response-deadlines",
                "summary": "Intermittent driver fault on single fixture.",
                "mode": "seeded",
            },
            "timeline": [
                {"step": "Complaint Registered", "date": "2026-10-19T19:15:00Z", "note": "Pole number supplied.", "done": True},
                {"step": "AI Triage & Auto-Priority", "date": "2026-10-19T19:16:00Z", "note": "Assigned to lighting team (72h SLA).", "done": True},
                {"step": "Admin Review", "date": "2026-10-20T09:05:00Z", "note": "Assigned to Lighting South field unit.", "done": True},
                {"step": "Department Action", "date": "2026-10-21T11:40:00Z", "note": "LED driver module replaced.", "done": True},
                {"step": "Resolved & Closed", "date": "2026-10-21T15:50:00Z", "note": "Swapped LED driver module on Pole #14 and tested overnight cycle.", "done": True},
            ],
        },
    ]


DEFAULT_SEED_IDS = (
    "SCG-2026-1037",
    "SCG-2026-1038",
    "SCG-2026-1039",
    "SCG-2026-1040",
    "SCG-2026-1041",
    "SCG-2026-1042",
    "SCG-2026-1043",
    "SCG-2026-1044",
    "SCG-2026-1045",
    "SCG-2026-1046",
    "SCG-2026-1047",
    "SCG-2026-1048",
)


def _ensure_column(conn: sqlite3.Connection, table: str, column: str, definition: str) -> None:
    cols = {r[1] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
    if column not in cols:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")


def init_db() -> None:
    """Create/migrate all tables and seed 12 complaints if empty."""
    with _get_connection() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS complaints (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                category TEXT NOT NULL,
                description TEXT NOT NULL,
                location TEXT NOT NULL,
                landmark TEXT DEFAULT '',
                lng REAL NOT NULL,
                lat REAL NOT NULL,
                department TEXT NOT NULL,
                priority TEXT NOT NULL,
                sla_hours INTEGER NOT NULL DEFAULT 48,
                sla_deadline TEXT,
                status TEXT NOT NULL DEFAULT 'Pending',
                upvotes INTEGER NOT NULL DEFAULT 1,
                assigned_officer TEXT DEFAULT '',
                resolution_note TEXT DEFAULT '',
                rating_score INTEGER,
                rating_feedback TEXT,
                rating_submitted_at TEXT,
                submitted_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                evidence_data_url TEXT,
                ai_analysis_json TEXT DEFAULT '{}',
                timeline_json TEXT DEFAULT '[]',
                agent_trace_json TEXT DEFAULT '[]',
                hitl_required INTEGER DEFAULT 0,
                hitl_reason TEXT DEFAULT '',
                user_id TEXT,
                contact_private TEXT DEFAULT '',
                photo_path TEXT,
                emergency_flag INTEGER DEFAULT 0,
                latitude REAL,
                longitude REAL,
                is_default INTEGER DEFAULT 0,
                map_approved INTEGER DEFAULT 0,
                pincode TEXT DEFAULT '',
                street_area TEXT DEFAULT ''
            )
            """
        )
        # Safe migrations for pre-existing databases
        _ensure_column(conn, "complaints", "user_id", "TEXT")
        _ensure_column(conn, "complaints", "contact_private", "TEXT DEFAULT ''")
        _ensure_column(conn, "complaints", "photo_path", "TEXT")
        _ensure_column(conn, "complaints", "emergency_flag", "INTEGER DEFAULT 0")
        _ensure_column(conn, "complaints", "resolved_at", "TEXT")
        _ensure_column(conn, "complaints", "latitude", "REAL")
        _ensure_column(conn, "complaints", "longitude", "REAL")
        _ensure_column(conn, "complaints", "is_default", "INTEGER DEFAULT 0")
        _ensure_column(conn, "complaints", "map_approved", "INTEGER DEFAULT 0")
        _ensure_column(conn, "complaints", "pincode", "TEXT DEFAULT ''")
        _ensure_column(conn, "complaints", "street_area", "TEXT DEFAULT ''")

        # Backfill resolved_at for existing Resolved rows that lacked it
        conn.execute(
            "UPDATE complaints SET resolved_at = updated_at WHERE status = 'Resolved' AND (resolved_at IS NULL OR resolved_at = '')"
        )
        # Backfill latitude/longitude from existing lat/lng columns without losing data
        conn.execute(
            "UPDATE complaints SET latitude = lat WHERE latitude IS NULL AND lat IS NOT NULL"
        )
        conn.execute(
            "UPDATE complaints SET longitude = lng WHERE longitude IS NULL AND lng IS NOT NULL"
        )
        # Mark original 12 seeded complaints as default and approved for live map
        placeholders = ",".join("?" for _ in DEFAULT_SEED_IDS)
        conn.execute(
            f"UPDATE complaints SET is_default = 1, map_approved = 1 WHERE id IN ({placeholders})",
            DEFAULT_SEED_IDS,
        )

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS notification_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                complaint_id TEXT NOT NULL,
                event_type TEXT NOT NULL,
                status_value TEXT NOT NULL,
                delivery_state TEXT NOT NULL,
                error_summary TEXT DEFAULT '',
                created_at TEXT NOT NULL,
                UNIQUE(complaint_id, event_type, status_value)
            )
            """
        )

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                full_name TEXT NOT NULL,
                email TEXT NOT NULL UNIQUE,
                phone_optional TEXT DEFAULT '',
                ward_area TEXT DEFAULT '',
                password_hash TEXT NOT NULL,
                salt TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'citizen',
                created_at TEXT NOT NULL
            )
            """
        )
        # Non-destructive v2.2 citizen profile & avatar customization columns
        _ensure_column(conn, "users", "display_name", "TEXT DEFAULT ''")
        _ensure_column(conn, "users", "username", "TEXT DEFAULT ''")
        _ensure_column(conn, "users", "bio", "TEXT DEFAULT ''")
        _ensure_column(conn, "users", "default_address", "TEXT DEFAULT ''")
        _ensure_column(conn, "users", "preferred_language", "TEXT DEFAULT 'English'")
        _ensure_column(conn, "users", "notify_email", "INTEGER DEFAULT 1")
        _ensure_column(conn, "users", "notify_resolution", "INTEGER DEFAULT 1")
        _ensure_column(conn, "users", "cover_theme", "TEXT DEFAULT 'ocean'")
        _ensure_column(conn, "users", "avatar_url", "TEXT DEFAULT ''")
        _ensure_column(conn, "users", "avatar_style", "TEXT DEFAULT '{}'")
        _ensure_column(conn, "users", "updated_at", "TEXT DEFAULT ''")

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS sessions (
                token TEXT PRIMARY KEY,
                user_id TEXT,
                email TEXT NOT NULL,
                role TEXT NOT NULL,
                created_at TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                last_seen_at TEXT NOT NULL
            )
            """
        )

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS audit_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                created_at TEXT NOT NULL,
                actor_email TEXT NOT NULL,
                action TEXT NOT NULL,
                target_id TEXT DEFAULT '',
                old_value TEXT DEFAULT '',
                new_value TEXT DEFAULT '',
                event_type TEXT DEFAULT 'admin_action',
                route TEXT DEFAULT '',
                action_taken TEXT DEFAULT ''
            )
            """
        )

        count = conn.execute("SELECT COUNT(*) FROM complaints").fetchone()[0]
        if count == 0:
            for rec in _build_seed_complaints():
                rec["is_default"] = 1
                rec["map_approved"] = 1
                _insert_complaint_row(conn, rec)
        conn.commit()


def _insert_complaint_row(conn: sqlite3.Connection, rec: Dict[str, Any]) -> None:
    rating = rec.get("rating") or {}
    coords = rec.get("coords") or DEFAULT_COORDS
    raw_lat = rec.get("latitude")
    raw_lng = rec.get("longitude")
    lat_val = float(raw_lat) if raw_lat is not None else float(coords[1])
    lng_val = float(raw_lng) if raw_lng is not None else float(coords[0])
    is_default_val = 1 if (rec.get("is_default") or rec.get("isDefault") or rec["id"] in DEFAULT_SEED_IDS) else 0
    map_approved_val = 1 if (rec.get("map_approved") or rec.get("mapApproved") or is_default_val) else 0
    conn.execute(
        """
        INSERT INTO complaints (
            id, title, category, description, location, landmark,
            lng, lat, latitude, longitude, department, priority, sla_hours, sla_deadline,
            status, upvotes, assigned_officer, resolution_note,
            rating_score, rating_feedback, rating_submitted_at,
            submitted_at, updated_at, evidence_data_url,
            ai_analysis_json, timeline_json, agent_trace_json,
            hitl_required, hitl_reason,
            user_id, contact_private, photo_path, emergency_flag, resolved_at,
            is_default, map_approved, pincode, street_area
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            rec["id"],
            rec["title"],
            rec["category"],
            rec["description"],
            rec["location"],
            rec.get("landmark", ""),
            lng_val,
            lat_val,
            lat_val,
            lng_val,
            rec["department"],
            rec["priority"],
            int(rec.get("slaHours", 48)),
            rec.get("slaDeadline"),
            rec["status"],
            int(rec.get("upvotes", 1)),
            rec.get("assignedOfficer", ""),
            rec.get("resolutionNote", ""),
            rating.get("score") if rating else None,
            rating.get("feedback") if rating else None,
            rating.get("submittedAt") if rating else None,
            rec["submittedAt"],
            rec["updatedAt"],
            None,  # Keep raw base64 out of DB when photo_path is used
            json.dumps(rec.get("aiAnalysis") or {}),
            json.dumps(rec.get("timeline") or []),
            json.dumps(rec.get("agentTrace") or []),
            1 if rec.get("hitlRequired") else 0,
            rec.get("hitlReason", ""),
            rec.get("userId"),
            rec.get("contactPrivate", ""),
            rec.get("photoPath"),
            1 if rec.get("emergencyFlag") else 0,
            rec.get("resolvedAt") or (rec.get("updatedAt") if rec.get("status") == "Resolved" else None),
            is_default_val,
            map_approved_val,
            str(rec.get("pincode") or "").strip(),
            str(rec.get("street_area") or "").strip(),
        ),
    )


def _row_to_internal(row: sqlite3.Row) -> Dict[str, Any]:
    keys = set(row.keys())
    rating = None
    if row["rating_score"] is not None:
        rating = {
            "score": int(row["rating_score"]),
            "feedback": row["rating_feedback"] or "",
            "submittedAt": row["rating_submitted_at"],
        }
    sla_info = evaluate_sla_status(row["status"], row["sla_deadline"])
    photo_name = row["photo_path"]
    lat_val = row["latitude"] if ("latitude" in keys and row["latitude"] is not None) else row["lat"]
    lng_val = row["longitude"] if ("longitude" in keys and row["longitude"] is not None) else row["lng"]
    is_default = int(row["is_default"] or 0) if "is_default" in keys else (1 if row["id"] in DEFAULT_SEED_IDS else 0)
    map_approved = int(row["map_approved"] or 0) if "map_approved" in keys else is_default
    pincode_val = str(row["pincode"] or "").strip() if "pincode" in keys else ""
    street_area_val = str(row["street_area"] or "").strip() if "street_area" in keys else ""
    return {
        "id": row["id"],
        "title": row["title"],
        "category": row["category"],
        "description": row["description"],
        "location": row["location"],
        "street_area": street_area_val,
        "landmark": row["landmark"] or "",
        "pincode": pincode_val,
        "coords": [lng_val, lat_val],
        "latitude": lat_val,
        "longitude": lng_val,
        "is_default": is_default,
        "map_approved": map_approved,
        "isDefault": bool(is_default),
        "mapApproved": bool(map_approved),
        "department": row["department"],
        "priority": row["priority"],
        "slaHours": row["sla_hours"],
        "slaDeadline": row["sla_deadline"],
        "sla": sla_info,
        "status": row["status"],
        "upvotes": row["upvotes"],
        "assignedOfficer": row["assigned_officer"] or "",
        "resolutionNote": row["resolution_note"] or "",
        "rating": rating,
        "submittedAt": row["submitted_at"],
        "updatedAt": row["updated_at"],
        "resolvedAt": row["resolved_at"] if "resolved_at" in keys else None,
        "aiAnalysis": json.loads(row["ai_analysis_json"] or "{}"),
        "timeline": json.loads(row["timeline_json"] or "[]"),
        "agentTrace": json.loads(row["agent_trace_json"] or "[]"),
        "hitlRequired": bool(row["hitl_required"]),
        "hitlReason": row["hitl_reason"] or "",
        "userId": row["user_id"],
        "contactPrivate": row["contact_private"] or "",
        "photoPath": photo_name,
        "photoUrl": f"/api/uploads/{photo_name}" if photo_name else None,
        "hasPhoto": bool(photo_name),
        "emergencyFlag": bool(row["emergency_flag"]),
    }


def serialize_public_complaint(c: Dict[str, Any]) -> Dict[str, Any]:
    """Explicit public-safe allowlist: ZERO user_id, email, phone, photoPath, or officer personal names."""
    return {
        "id": c["id"],
        "title": c["title"],
        "category": c["category"],
        "description": c["description"],
        "location": c["location"],
        "street_area": c.get("street_area", ""),
        "landmark": c["landmark"],
        "pincode": c.get("pincode", ""),
        "coords": c["coords"],
        "latitude": c.get("latitude", c["coords"][1] if c.get("coords") else None),
        "longitude": c.get("longitude", c["coords"][0] if c.get("coords") else None),
        "is_default": int(c.get("is_default", 1 if c.get("isDefault") else 0)),
        "map_approved": int(c.get("map_approved", 1 if c.get("mapApproved") else 0)),
        "department": c["department"],
        "priority": c["priority"],
        "slaHours": c["slaHours"],
        "slaDeadline": c["slaDeadline"],
        "sla": c["sla"],
        "status": c["status"],
        "upvotes": c["upvotes"],
        "assignedUnit": "Assigned Field Unit" if c["assignedOfficer"] else "Pending assignment",
        "resolutionNote": c["resolutionNote"],
        "rating": {"score": c["rating"]["score"], "submittedAt": c["rating"]["submittedAt"]} if c.get("rating") else None,
        "submittedAt": c["submittedAt"],
        "updatedAt": c["updatedAt"],
        "resolvedAt": c.get("resolvedAt"),
        "hasPhoto": bool(c.get("photoPath")),
        "emergencyFlag": bool(c.get("emergencyFlag")),
        "hitlRequired": bool(c.get("hitlRequired")),
        "isDemo": (c.get("aiAnalysis") or {}).get("mode") == "seeded",
        "timeline": c["timeline"],
    }


def serialize_admin_complaint(c: Dict[str, Any]) -> Dict[str, Any]:
    """Authenticated Admin view (excludes raw private contact secrets; includes photoUrl & trace)."""
    return {
        "id": c["id"],
        "title": c["title"],
        "category": c["category"],
        "description": c["description"],
        "location": c["location"],
        "street_area": c.get("street_area", ""),
        "landmark": c["landmark"],
        "pincode": c.get("pincode", ""),
        "coords": c["coords"],
        "latitude": c.get("latitude", c["coords"][1] if c.get("coords") else None),
        "longitude": c.get("longitude", c["coords"][0] if c.get("coords") else None),
        "is_default": int(c.get("is_default", 1 if c.get("isDefault") else 0)),
        "map_approved": int(c.get("map_approved", 1 if c.get("mapApproved") else 0)),
        "isDefault": bool(c.get("is_default", c.get("isDefault", False))),
        "mapApproved": bool(c.get("map_approved", c.get("mapApproved", False))),
        "department": c["department"],
        "priority": c["priority"],
        "slaHours": c["slaHours"],
        "slaDeadline": c["slaDeadline"],
        "sla": c["sla"],
        "status": c["status"],
        "upvotes": c["upvotes"],
        "assignedOfficer": c["assignedOfficer"],
        "resolutionNote": c["resolutionNote"],
        "rating": c["rating"],
        "submittedAt": c["submittedAt"],
        "updatedAt": c["updatedAt"],
        "resolvedAt": c.get("resolvedAt"),
        "hasPhoto": bool(c.get("photoPath")),
        "photoUrl": c.get("photoUrl"),
        "emergencyFlag": bool(c.get("emergencyFlag")),
        "aiAnalysis": c["aiAnalysis"],
        "timeline": c["timeline"],
        "agentTrace": c["agentTrace"],
        "hitlRequired": bool(c.get("hitlRequired")),
        "hitlReason": c["hitlReason"],
        "isDemo": (c.get("aiAnalysis") or {}).get("mode") == "seeded",
        "hasContactOnFile": bool(c.get("contactPrivate")),
    }


def serialize_owner_complaint(c: Dict[str, Any]) -> Dict[str, Any]:
    """Authenticated Citizen owner view (sees own photoUrl, rating feedback & timeline)."""
    return {
        "id": c["id"],
        "title": c["title"],
        "category": c["category"],
        "description": c["description"],
        "location": c["location"],
        "street_area": c.get("street_area", ""),
        "landmark": c["landmark"],
        "pincode": c.get("pincode", ""),
        "coords": c["coords"],
        "department": c["department"],
        "priority": c["priority"],
        "slaHours": c["slaHours"],
        "slaDeadline": c["slaDeadline"],
        "sla": c["sla"],
        "status": c["status"],
        "upvotes": c["upvotes"],
        "assignedUnit": "Assigned Field Unit" if c["assignedOfficer"] else "Pending assignment",
        "resolutionNote": c["resolutionNote"],
        "rating": c["rating"],
        "submittedAt": c["submittedAt"],
        "updatedAt": c["updatedAt"],
        "resolvedAt": c.get("resolvedAt"),
        "hasPhoto": bool(c.get("photoPath")),
        "photoUrl": c.get("photoUrl"),
        "emergencyFlag": bool(c.get("emergencyFlag")),
        "timeline": c["timeline"],
        "aiSummary": (c.get("aiAnalysis") or {}).get("summary", ""),
    }


# ---------------------------------------------------------------------------
# Audit Logs & Sanitized Guardrail Events
# ---------------------------------------------------------------------------
def log_audit_event(
    actor_email: str,
    action: str,
    target_id: str = "",
    old_value: str = "",
    new_value: str = "",
    event_type: str = "admin_action",
    route: str = "",
    action_taken: str = "",
) -> None:
    with _get_connection() as conn:
        conn.execute(
            """
            INSERT INTO audit_logs (created_at, actor_email, action, target_id, old_value, new_value, event_type, route, action_taken)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                iso_utc(utc_now()),
                (actor_email or "system")[:120],
                action[:120],
                (target_id or "")[:80],
                str(old_value or "")[:300],
                str(new_value or "")[:300],
                event_type[:60],
                route[:120],
                action_taken[:160],
            ),
        )
        conn.commit()


def get_audit_logs(limit: int = 200) -> List[Dict[str, Any]]:
    with _get_connection() as conn:
        rows = conn.execute(
            "SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?", (min(500, max(1, limit)),)
        ).fetchall()
    return [
        {
            "id": r["id"],
            "createdAt": r["created_at"],
            "actorEmail": r["actor_email"],
            "action": r["action"],
            "targetId": r["target_id"],
            "oldValue": r["old_value"],
            "newValue": r["new_value"],
            "eventType": r["event_type"],
            "route": r["route"],
            "actionTaken": r["action_taken"],
        }
        for r in rows
    ]


# ---------------------------------------------------------------------------
# Users & Server-Side Sessions
# ---------------------------------------------------------------------------
def create_citizen_user(full_name: str, email: str, password: str, phone_optional: str = "", ward_area: str = "") -> Optional[Dict[str, Any]]:
    clean_email = (email or "").strip().lower()
    pw_hash, salt = hash_password(password)
    uid = f"usr_{uuid.uuid4().hex[:12]}"
    now_iso = iso_utc(utc_now())
    try:
        with _get_connection() as conn:
            conn.execute(
                """
                INSERT INTO users (id, full_name, email, phone_optional, ward_area, password_hash, salt, role, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, 'citizen', ?)
                """,
                (uid, full_name.strip()[:120], clean_email, (phone_optional or "").strip()[:30], (ward_area or "").strip()[:120], pw_hash, salt, now_iso),
            )
            conn.commit()
    except sqlite3.IntegrityError:
        return None
    return get_user_by_id(uid)


def _default_avatar_style(name: str = "") -> Dict[str, Any]:
    parts = [p for p in (name or "").strip().split() if p]
    initials = ((parts[0][0] + (parts[1][0] if len(parts) > 1 else "")) if parts else "CP").upper()[:2]
    return {
        "mode": "initials",
        "preset_id": "citizen-1",
        "gradient": "ocean",
        "ring_color": "#3b82f6",
        "initials": initials,
        "badge_icon": "none",
    }


def _row_to_user(row: sqlite3.Row) -> Dict[str, Any]:
    keys = set(row.keys())
    raw_style = row["avatar_style"] if "avatar_style" in keys and row["avatar_style"] else "{}"
    try:
        parsed_style = json.loads(raw_style) if isinstance(raw_style, str) else {}
    except Exception:
        parsed_style = {}
    style = {**_default_avatar_style(row["full_name"]), **(parsed_style if isinstance(parsed_style, dict) else {})}
    avatar_url = (row["avatar_url"] if "avatar_url" in keys else "") or ""
    if avatar_url and style.get("mode") == "photo":
        pass
    return {
        "id": row["id"],
        "fullName": row["full_name"],
        "displayName": ((row["display_name"] if "display_name" in keys else "") or "").strip() or row["full_name"],
        "username": ((row["username"] if "username" in keys else "") or "").strip(),
        "email": row["email"],
        "phoneOptional": row["phone_optional"] or "",
        "wardArea": row["ward_area"] or "",
        "defaultAddress": ((row["default_address"] if "default_address" in keys else "") or "").strip(),
        "bio": ((row["bio"] if "bio" in keys else "") or "").strip(),
        "preferredLanguage": ((row["preferred_language"] if "preferred_language" in keys else "") or "English"),
        "notifyEmail": bool(row["notify_email"]) if "notify_email" in keys and row["notify_email"] is not None else True,
        "notifyResolution": bool(row["notify_resolution"]) if "notify_resolution" in keys and row["notify_resolution"] is not None else True,
        "coverTheme": ((row["cover_theme"] if "cover_theme" in keys else "") or "ocean"),
        "avatarUrl": avatar_url,
        "avatarStyle": style,
        "role": row["role"],
        "createdAt": row["created_at"],
        "updatedAt": ((row["updated_at"] if "updated_at" in keys else "") or row["created_at"]),
    }


def get_user_by_id(user_id: str) -> Optional[Dict[str, Any]]:
    with _get_connection() as conn:
        row = conn.execute(
            """SELECT id, full_name, display_name, username, email, phone_optional, ward_area,
                      default_address, bio, preferred_language, notify_email, notify_resolution,
                      cover_theme, avatar_url, avatar_style, role, created_at, updated_at
                 FROM users WHERE id = ?""",
            (user_id,),
        ).fetchone()
    if not row:
        return None
    return _row_to_user(row)


def update_citizen_profile(user_id: str, updates: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Update allowed citizen profile & customization fields safely."""
    existing = get_user_by_id(user_id)
    if not existing:
        return None
    now_iso = iso_utc(utc_now())
    allowed_map = {
        "fullName": "full_name",
        "displayName": "display_name",
        "username": "username",
        "phoneOptional": "phone_optional",
        "wardArea": "ward_area",
        "defaultAddress": "default_address",
        "bio": "bio",
        "preferredLanguage": "preferred_language",
        "notifyEmail": "notify_email",
        "notifyResolution": "notify_resolution",
        "coverTheme": "cover_theme",
        "avatarStyle": "avatar_style",
    }
    sets: List[str] = ["updated_at = ?"]
    vals: List[Any] = [now_iso]
    for key, col in allowed_map.items():
        if key not in updates or updates[key] is None:
            continue
        v = updates[key]
        if key in ("notifyEmail", "notifyResolution"):
            vals.append(1 if v else 0)
        elif key == "avatarStyle":
            merged = {**existing["avatarStyle"], **(v if isinstance(v, dict) else {})}
            vals.append(json.dumps(merged))
        else:
            vals.append(str(v).strip())
        sets.append(f"{col} = ?")
    vals.append(user_id)
    with _get_connection() as conn:
        conn.execute(f"UPDATE users SET {', '.join(sets)} WHERE id = ?", vals)
        conn.commit()
    return get_user_by_id(user_id)


def change_citizen_password(user_id: str, current_password: str, new_password: str) -> Tuple[bool, str]:
    with _get_connection() as conn:
        row = conn.execute("SELECT password_hash, salt FROM users WHERE id = ?", (user_id,)).fetchone()
        if not row:
            return False, "Account not found."
        if not verify_password(current_password, row["password_hash"], row["salt"]):
            return False, "Current password is incorrect."
        new_hash, new_salt = hash_password(new_password)
        conn.execute(
            "UPDATE users SET password_hash = ?, salt = ?, updated_at = ? WHERE id = ?",
            (new_hash, new_salt, iso_utc(utc_now()), user_id),
        )
        conn.commit()
    return True, "Password updated successfully."


def reset_citizen_password_by_email(email: str, new_password: str) -> bool:
    clean_email = (email or "").strip().lower()
    new_hash, new_salt = hash_password(new_password)
    with _get_connection() as conn:
        row = conn.execute("SELECT id FROM users WHERE email = ?", (clean_email,)).fetchone()
        if not row:
            return False
        conn.execute(
            "UPDATE users SET password_hash = ?, salt = ?, updated_at = ? WHERE id = ?",
            (new_hash, new_salt, iso_utc(utc_now()), row["id"]),
        )
        conn.execute("DELETE FROM sessions WHERE user_id = ?", (row["id"],))
        conn.commit()
    return True


def _remove_avatar_file(avatar_url: str) -> None:
    if not avatar_url:
        return
    fname = avatar_url.rsplit("/", 1)[-1]
    if not re.match(r"^[0-9a-f]{32}\.(jpg|png|webp)$", fname):
        return
    path = (AVATARS_DIR / fname).resolve()
    if path.parent == AVATARS_DIR.resolve() and path.exists():
        try:
            path.unlink()
        except OSError:
            pass


def set_citizen_avatar(user_id: str, filename: str) -> Optional[Dict[str, Any]]:
    existing = get_user_by_id(user_id)
    if not existing:
        return None
    old_url = existing.get("avatarUrl") or ""
    new_url = f"/api/avatars/{filename}"
    style = {**existing["avatarStyle"], "mode": "photo"}
    with _get_connection() as conn:
        conn.execute(
            "UPDATE users SET avatar_url = ?, avatar_style = ?, updated_at = ? WHERE id = ?",
            (new_url, json.dumps(style), iso_utc(utc_now()), user_id),
        )
        conn.commit()
    if old_url and old_url != new_url:
        _remove_avatar_file(old_url)
    return get_user_by_id(user_id)


def delete_citizen_avatar(user_id: str) -> Optional[Dict[str, Any]]:
    existing = get_user_by_id(user_id)
    if not existing:
        return None
    old_url = existing.get("avatarUrl") or ""
    style = {**existing["avatarStyle"], "mode": "initials"}
    with _get_connection() as conn:
        conn.execute(
            "UPDATE users SET avatar_url = '', avatar_style = ?, updated_at = ? WHERE id = ?",
            (json.dumps(style), iso_utc(utc_now()), user_id),
        )
        conn.commit()
    if old_url:
        _remove_avatar_file(old_url)
    return get_user_by_id(user_id)


def get_citizen_stats(user_id: str) -> Dict[str, int]:
    comps = get_complaints_by_user(user_id)
    total = len(comps)
    resolved = sum(1 for c in comps if c["status"] == "Resolved")
    in_progress = sum(1 for c in comps if c["status"] in ("Assigned", "In Progress"))
    return {"total": total, "in_progress": in_progress, "resolved": resolved}


def authenticate_citizen(email: str, password: str) -> Optional[Dict[str, Any]]:
    clean_email = (email or "").strip().lower()
    with _get_connection() as conn:
        row = conn.execute("SELECT * FROM users WHERE email = ?", (clean_email,)).fetchone()
    if not row:
        return None
    if not verify_password(password, row["password_hash"], row["salt"]):
        return None
    return get_user_by_id(row["id"])


def create_session(email: str, role: str, user_id: Optional[str] = None) -> Dict[str, Any]:
    token = secrets.token_urlsafe(32)
    now = utc_now()
    expires = now + timedelta(hours=SESSION_ABSOLUTE_HOURS)
    with _get_connection() as conn:
        conn.execute(
            """
            INSERT INTO sessions (token, user_id, email, role, created_at, expires_at, last_seen_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (token, user_id, email.lower(), role, iso_utc(now), iso_utc(expires), iso_utc(now)),
        )
        conn.commit()
    return {"token": token, "expiresAt": iso_utc(expires), "role": role, "email": email.lower()}


def validate_session(token: str, required_role: Optional[str] = None) -> Optional[Dict[str, Any]]:
    if not token or len(token) < 16:
        return None
    with _get_connection() as conn:
        row = conn.execute("SELECT * FROM sessions WHERE token = ?", (token,)).fetchone()
        if not row:
            return None
        now = utc_now()
        exp = parse_iso(row["expires_at"])
        seen = parse_iso(row["last_seen_at"])
        if not exp or now > exp or (seen and (now - seen).total_seconds() > SESSION_IDLE_MINUTES * 60):
            conn.execute("DELETE FROM sessions WHERE token = ?", (token,))
            conn.commit()
            return None
        if required_role and row["role"] != required_role:
            return None
        conn.execute("UPDATE sessions SET last_seen_at = ? WHERE token = ?", (iso_utc(now), token))
        conn.commit()
        return {
            "token": row["token"],
            "userId": row["user_id"],
            "email": row["email"],
            "role": row["role"],
            "expiresAt": row["expires_at"],
        }


def delete_session(token: str) -> None:
    if not token:
        return
    with _get_connection() as conn:
        conn.execute("DELETE FROM sessions WHERE token = ?", (token,))
        conn.commit()


def get_complaints_by_user(user_id: str) -> List[Dict[str, Any]]:
    with _get_connection() as conn:
        rows = conn.execute(
            "SELECT * FROM complaints WHERE user_id = ? ORDER BY submitted_at DESC",
            (user_id,),
        ).fetchall()
    return [serialize_owner_complaint(_row_to_internal(r)) for r in rows]


def export_user_data(user_id: str) -> Optional[Dict[str, Any]]:
    user = get_user_by_id(user_id)
    if not user:
        return None
    return {
        "exportedAt": iso_utc(utc_now()),
        "platform": "CivicPulse",
        "profile": user,
        "complaints": get_complaints_by_user(user_id),
    }


def delete_user_account(user_id: str) -> bool:
    """Delete citizen account, avatar & sessions, and detach personal fields from complaints."""
    existing = get_user_by_id(user_id)
    if not existing:
        return False
    old_avatar = existing.get("avatarUrl") or ""
    with _get_connection() as conn:
        cur = conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
        if cur.rowcount == 0:
            return False
        conn.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
        conn.execute(
            "UPDATE complaints SET user_id = NULL, contact_private = '' WHERE user_id = ?",
            (user_id,),
        )
        conn.commit()
    if old_avatar:
        _remove_avatar_file(old_avatar)
    return True


# ---------------------------------------------------------------------------
# Complaints CRUD
# ---------------------------------------------------------------------------
def reset_seed_data(actor_email: str = "system") -> List[Dict[str, Any]]:
    with _get_connection() as conn:
        conn.execute("DELETE FROM complaints")
        for rec in _build_seed_complaints():
            rec["is_default"] = 1
            rec["map_approved"] = 1
            _insert_complaint_row(conn, rec)
        conn.commit()
    log_audit_event(
        actor_email=actor_email,
        action="dataset_reset",
        target_id="complaints",
        old_value="all_records",
        new_value="12_seeded_records",
        event_type="admin_action",
        route="/api/admin/reset",
        action_taken="restored_seed_dataset",
    )
    return get_all_complaints_internal()


def reset_map_data(actor_email: str = "system") -> Tuple[int, List[Dict[str, Any]]]:
    """Delete all non-default user complaints (is_default = 0) and keep/restore only the 12 clean defaults."""
    with _get_connection() as conn:
        deleted = conn.execute("DELETE FROM complaints WHERE COALESCE(is_default, 0) = 0").rowcount
        for rec in _build_seed_complaints():
            conn.execute("DELETE FROM complaints WHERE id = ?", (rec["id"],))
            rec["is_default"] = 1
            rec["map_approved"] = 1
            _insert_complaint_row(conn, rec)
        conn.commit()
    log_audit_event(
        actor_email=actor_email,
        action="map_reset",
        target_id="complaints",
        old_value=f"deleted_{deleted}_user_complaints",
        new_value="12_default_map_points",
        event_type="admin_action",
        route="/api/admin/reset-map",
        action_taken="restored_default_map_points",
    )
    return deleted, get_all_complaints_internal()


def approve_complaint_for_map(complaint_id: str, status: Optional[str] = None, actor_email: str = "system") -> Optional[Dict[str, Any]]:
    """Mark a complaint as approved for the live public map (map_approved = 1) and optionally update status."""
    existing = get_complaint_internal(complaint_id)
    if not existing:
        return None
    now_iso = iso_utc(utc_now())
    with _get_connection() as conn:
        conn.execute(
            "UPDATE complaints SET map_approved = 1, updated_at = ? WHERE id = ?",
            (now_iso, existing["id"]),
        )
        conn.commit()
    if status and status != existing["status"]:
        update_complaint(
            complaint_id=existing["id"],
            status=status,
            timeline_note="Approved for live public map by administrator.",
        )
    log_audit_event(
        actor_email=actor_email,
        action="map_approved",
        target_id=existing["id"],
        old_value=f"map_approved={existing.get('map_approved', 0)}",
        new_value="map_approved=1",
        event_type="admin_action",
        route=f"/api/admin/complaints/{existing['id']}/approve",
        action_taken="approved_for_public_map",
    )
    return get_complaint_internal(existing["id"])


def get_next_complaint_id() -> str:
    with _get_connection() as conn:
        rows = conn.execute("SELECT id FROM complaints").fetchall()
    max_num = 1048
    for row in rows:
        m = re.search(r"(\d+)$", row["id"])
        if m:
            max_num = max(max_num, int(m.group(1)))
    return f"SCG-2026-{max_num + 1}"


def get_all_complaints_internal() -> List[Dict[str, Any]]:
    with _get_connection() as conn:
        rows = conn.execute("SELECT * FROM complaints ORDER BY submitted_at DESC").fetchall()
    return [_row_to_internal(r) for r in rows]


def get_approved_map_complaints() -> List[Dict[str, Any]]:
    """Public live map feed: strictly complaints with map_approved = 1 and valid coordinates."""
    import math

    approved = []
    for c in get_all_complaints_internal():
        if int(c.get("map_approved", 0)) != 1:
            continue
        lat_val = c.get("latitude")
        lng_val = c.get("longitude")
        try:
            lat_f = float(lat_val)
            lng_f = float(lng_val)
        except (TypeError, ValueError):
            continue
        if not (math.isfinite(lat_f) and math.isfinite(lng_f)):
            continue
        if not (-90.0 <= lat_f <= 90.0 and -180.0 <= lng_f <= 180.0):
            continue
        approved.append(c)
    return approved


def get_complaint_internal(complaint_id: str) -> Optional[Dict[str, Any]]:
    target = (complaint_id or "").strip().upper()
    if not target:
        return None
    with _get_connection() as conn:
        row = conn.execute("SELECT * FROM complaints WHERE UPPER(id) = ?", (target,)).fetchone()
    return _row_to_internal(row) if row else None


def find_duplicate_complaints(category: str, location: str, limit: int = 3) -> List[Dict[str, Any]]:
    if not category or not location:
        return []
    tokens = tokenize_location(location)
    if not tokens:
        return []
    with _get_connection() as conn:
        rows = conn.execute(
            "SELECT * FROM complaints WHERE category = ? AND status NOT IN ('Resolved', 'Rejected') ORDER BY upvotes DESC, submitted_at DESC",
            (category,),
        ).fetchall()

    matches: List[Tuple[int, Dict[str, Any]]] = []
    for row in rows:
        haystack = f"{row['location']} {row['landmark'] or ''} {row['title']}"
        row_tokens = set(tokenize_location(haystack))
        overlap = sum(1 for tok in tokens if tok in row_tokens)
        if overlap > 0:
            matches.append((overlap, serialize_public_complaint(_row_to_internal(row))))
    matches.sort(key=lambda pair: (pair[0], pair[1]["upvotes"]), reverse=True)
    return [m[1] for m in matches[:limit]]


def create_complaint(record: Dict[str, Any]) -> Dict[str, Any]:
    with _get_connection() as conn:
        _insert_complaint_row(conn, record)
        conn.commit()
    return get_complaint_internal(record["id"]) or record


def update_complaint(
    complaint_id: str,
    status: Optional[str] = None,
    department: Optional[str] = None,
    assigned_officer: Optional[str] = None,
    resolution_note: Optional[str] = None,
    timeline_note: Optional[str] = None,
    hitl_required: Optional[bool] = None,
) -> Optional[Dict[str, Any]]:
    existing = get_complaint_internal(complaint_id)
    if not existing:
        return None

    new_status = status or existing["status"]
    new_dept = department or existing["department"]
    new_officer = assigned_officer if assigned_officer is not None else existing["assignedOfficer"]
    raw_note = resolution_note if resolution_note is not None else existing["resolutionNote"]
    new_note, _note_redactions = redact_pii(raw_note or "")
    new_note = new_note.strip()[:1000]
    safe_timeline_note, _tl_redactions = redact_pii(timeline_note or "")
    safe_timeline_note = safe_timeline_note.strip()[:500]
    new_hitl = hitl_required if hitl_required is not None else existing["hitlRequired"]
    now_iso = iso_utc(utc_now())

    if new_status == "Resolved":
        new_resolved_at = existing.get("resolvedAt") or now_iso
    else:
        new_resolved_at = None

    combined_note = " — ".join(p for p in [safe_timeline_note, new_note] if p)
    timeline = list(existing["timeline"])
    if status:
        for i, step in enumerate(timeline):
            if new_status == "Pending":
                step["done"] = i < 2
                step["current"] = i == 2
                if i == 2 and safe_timeline_note:
                    step["note"] = safe_timeline_note
            elif new_status == "Assigned":
                if i < 2:
                    step["done"] = True
                    step["current"] = False
                elif i == 2:
                    step["done"] = True
                    step["current"] = False
                    step["date"] = now_iso
                    step["note"] = combined_note or f"Assigned to {new_dept}."
                elif i == 3:
                    step["done"] = False
                    step["current"] = True
                    step["note"] = f"Queued for {new_dept} field unit."
                else:
                    step["done"] = False
                    step["current"] = False
            elif new_status == "Info Requested":
                step["done"] = i < 2
                step["current"] = i == 2
                if i == 2:
                    step["date"] = now_iso
                    step["note"] = combined_note or "Additional details requested from citizen."
            elif new_status == "In Progress":
                if i < 3:
                    step["done"] = True
                    step["current"] = False
                    step["date"] = step.get("date") or now_iso
                    if i == 2:
                        step["note"] = "Reviewed and authorized for field unit dispatch."
                elif i == 3:
                    step["done"] = False
                    step["current"] = True
                    step["date"] = now_iso
                    step["note"] = combined_note or "Field unit work in progress."
                else:
                    step["done"] = False
                    step["current"] = False
            elif new_status == "Resolved":
                step["done"] = True
                step["current"] = False
                step["date"] = step.get("date") or now_iso
                if i == 4:
                    step["note"] = new_note or safe_timeline_note or "Resolved and closed."
                elif i == 2:
                    step["note"] = "Assigned to municipal field unit."
            elif new_status == "Rejected":
                if i < 2:
                    step["done"] = True
                    step["current"] = False
                elif i == 2:
                    step["done"] = True
                    step["current"] = False
                    step["date"] = now_iso
                    step["note"] = f"Rejected: {new_note or safe_timeline_note}"
                elif i == 3:
                    step["done"] = False
                    step["current"] = False
                    step["note"] = "Closed without dispatch."
                else:
                    step["done"] = True
                    step["current"] = False
                    step["date"] = now_iso
                    step["note"] = f"Closed (Rejected) — {new_note or safe_timeline_note}"

    if new_status == "Rejected":
        new_hitl = False

    with _get_connection() as conn:
        conn.execute(
            """
            UPDATE complaints
               SET status = ?,
                   department = ?,
                   assigned_officer = ?,
                   resolution_note = ?,
                   hitl_required = ?,
                   timeline_json = ?,
                   updated_at = ?,
                   resolved_at = ?
             WHERE id = ?
            """,
            (new_status, new_dept, new_officer, new_note, 1 if new_hitl else 0, json.dumps(timeline), now_iso, new_resolved_at, existing["id"]),
        )
        conn.commit()
    return get_complaint_internal(existing["id"])


def upvote_complaint(complaint_id: str) -> Optional[Dict[str, Any]]:
    existing = get_complaint_internal(complaint_id)
    if not existing:
        return None
    new_upvotes = int(existing["upvotes"]) + 1
    new_prio, escalated = escalate_priority_on_upvote(existing["priority"], new_upvotes, existing["status"])
    new_sla_hours = existing["slaHours"]
    new_deadline = existing["slaDeadline"]
    ai_analysis = dict(existing["aiAnalysis"])
    timeline = list(existing["timeline"])
    now_iso = iso_utc(utc_now())

    if escalated:
        new_sla_hours, new_deadline = calculate_sla_deadline(new_prio, existing["submittedAt"])
        ai_analysis["recommendedPriority"] = new_prio
        ai_analysis["summary"] = f"Auto-escalated to {new_prio} priority after reaching {new_upvotes} citizen upvotes."
        cur_idx = next((i for i, t in enumerate(timeline) if t.get("current")), 1)
        timeline[cur_idx]["note"] = f"Auto-escalated to {new_prio} priority ({new_upvotes} upvotes)."

    with _get_connection() as conn:
        conn.execute(
            """
            UPDATE complaints
               SET upvotes = ?, priority = ?, sla_hours = ?, sla_deadline = ?,
                   ai_analysis_json = ?, timeline_json = ?, updated_at = ?
             WHERE id = ?
            """,
            (new_upvotes, new_prio, new_sla_hours, new_deadline, json.dumps(ai_analysis), json.dumps(timeline), now_iso, existing["id"]),
        )
        conn.commit()
    return {"complaint": serialize_public_complaint(get_complaint_internal(existing["id"])), "escalated": escalated}


def submit_rating(complaint_id: str, score: int, feedback: str = "") -> Optional[Dict[str, Any]]:
    existing = get_complaint_internal(complaint_id)
    if not existing:
        return None
    clean_score = max(1, min(5, int(score)))
    now_iso = iso_utc(utc_now())
    with _get_connection() as conn:
        conn.execute(
            "UPDATE complaints SET rating_score = ?, rating_feedback = ?, rating_submitted_at = ?, updated_at = ? WHERE id = ?",
            (clean_score, (feedback or "").strip()[:500], now_iso, now_iso, existing["id"]),
        )
        conn.commit()
    return serialize_public_complaint(get_complaint_internal(existing["id"]))


def get_dashboard_stats() -> Dict[str, Any]:
    items = get_all_complaints_internal()
    total = len(items)
    breached = sum(1 for c in items if c["sla"]["key"] == "breached")
    at_risk = sum(1 for c in items if c["sla"]["key"] == "at-risk")
    sla_compliance = round(((total - breached) / total) * 100) if total > 0 else 100
    rated = [c["rating"]["score"] for c in items if c.get("rating")]
    avg_rating = round(sum(rated) / len(rated), 1) if rated else None

    dept_counts = {d: 0 for d in sorted(set(CATEGORY_DEPT_MAP.values()))}
    cat_counts: Dict[str, int] = {}
    for c in items:
        dept_counts[c["department"]] = dept_counts.get(c["department"], 0) + 1
        cat_counts[c["category"]] = cat_counts.get(c["category"], 0) + 1

    return {
        "total": total,
        "pending": sum(1 for c in items if c["status"] in ("Pending", "Assigned", "Info Requested")),
        "inProgress": sum(1 for c in items if c["status"] == "In Progress"),
        "resolved": sum(1 for c in items if c["status"] == "Resolved"),
        "exactPending": sum(1 for c in items if c["status"] == "Pending"),
        "assignedCount": sum(1 for c in items if c["status"] == "Assigned"),
        "infoRequested": sum(1 for c in items if c["status"] == "Info Requested"),
        "rejectedCount": sum(1 for c in items if c["status"] == "Rejected"),
        "criticalOpen": sum(1 for c in items if c["priority"] == "Critical" and c["status"] not in ("Resolved", "Rejected")),
        "breachedCount": breached,
        "atRiskCount": at_risk,
        "slaCompliance": sla_compliance,
        "avgRating": avg_rating,
        "ratingCount": len(rated),
        "hitlCount": sum(1 for c in items if c.get("hitlRequired") and c["status"] not in ("Resolved", "Rejected")),
        "departmentCounts": dept_counts,
        "categoryCounts": cat_counts,
        "serverTimeUtc": iso_utc(utc_now()),
    }


# ---------------------------------------------------------------------------
# Notification Logs (Event Deduplication) & Private Recipient Lookup
# ---------------------------------------------------------------------------
def claim_notification_slot(complaint_id: str, event_type: str, status_value: str) -> bool:
    """Atomically reserve (complaint_id, event_type, status_value). Returns False if duplicate."""
    try:
        with _get_connection() as conn:
            conn.execute(
                """
                INSERT INTO notification_logs (complaint_id, event_type, status_value, delivery_state, error_summary, created_at)
                VALUES (?, ?, ?, 'pending', '', ?)
                """,
                (complaint_id, event_type, status_value, iso_utc(utc_now())),
            )
            conn.commit()
        return True
    except sqlite3.IntegrityError:
        return False


def finalize_notification_slot(
    complaint_id: str,
    event_type: str,
    status_value: str,
    delivery_state: str,
    error_summary: str = "",
) -> None:
    with _get_connection() as conn:
        conn.execute(
            """
            UPDATE notification_logs
               SET delivery_state = ?, error_summary = ?
             WHERE complaint_id = ? AND event_type = ? AND status_value = ?
            """,
            (delivery_state[:32], (error_summary or "")[:160], complaint_id, event_type, status_value),
        )
        conn.commit()


def get_notification_logs(limit: int = 200) -> List[Dict[str, Any]]:
    with _get_connection() as conn:
        rows = conn.execute(
            "SELECT * FROM notification_logs ORDER BY id DESC LIMIT ?",
            (min(500, max(1, limit)),),
        ).fetchall()
    return [
        {
            "id": r["id"],
            "complaintId": r["complaint_id"],
            "eventType": r["event_type"],
            "statusValue": r["status_value"],
            "deliveryState": r["delivery_state"],
            "errorSummary": r["error_summary"],
            "createdAt": r["created_at"],
        }
        for r in rows
    ]


def get_complaint_recipient_email(complaint_id: str) -> str:
    """Return private contact email or linked citizen profile email (server-side only)."""
    with _get_connection() as conn:
        row = conn.execute(
            "SELECT contact_private, user_id FROM complaints WHERE UPPER(id) = ?",
            ((complaint_id or "").strip().upper(),),
        ).fetchone()
        if not row:
            return ""
        contact = (row["contact_private"] or "").strip()
        if "@" in contact:
            return contact
        if row["user_id"]:
            u = conn.execute("SELECT email FROM users WHERE id = ?", (row["user_id"],)).fetchone()
            if u and u["email"]:
                return u["email"]
    return ""


# ---------------------------------------------------------------------------
# Live SQLite Analytics (4 Exact Charts — Zero Hardcoded Arrays)
# ---------------------------------------------------------------------------
def get_analytics_data(
    department: Optional[str] = None,
    date_from: Optional[str] = None,
    date_to: Optional[str] = None,
) -> Dict[str, Any]:
    items = get_all_complaints_internal()
    dept_filter = (department or "").strip()
    if dept_filter and dept_filter != "ALL":
        items = [c for c in items if c["department"] == dept_filter]

    from_dt = parse_iso(f"{date_from}T00:00:00Z") if date_from else None
    to_dt = parse_iso(f"{date_to}T23:59:59Z") if date_to else None
    if from_dt or to_dt:
        filtered: List[Dict[str, Any]] = []
        for c in items:
            sub_dt = parse_iso(c["submittedAt"])
            if not sub_dt:
                continue
            if from_dt and sub_dt < from_dt:
                continue
            if to_dt and sub_dt > to_dt:
                continue
            filtered.append(c)
        items = filtered

    # 1. Complaints by Category (canonical /api/meta order)
    cat_order = [c["value"] for c in CANONICAL_CATEGORIES]
    by_category_map = {cat: 0 for cat in cat_order}
    for c in items:
        by_category_map[c["category"]] = by_category_map.get(c["category"], 0) + 1
    by_category = [{"category": k, "count": by_category_map.get(k, 0)} for k in cat_order]

    # 2. Monthly Complaint Trend (grouped by YYYY-MM from submitted_at)
    monthly_map: Dict[str, Dict[str, int]] = {}
    for c in items:
        sub_dt = parse_iso(c["submittedAt"])
        if not sub_dt:
            continue
        key = sub_dt.strftime("%Y-%m")
        bucket = monthly_map.setdefault(key, {"submitted": 0, "resolved": 0})
        bucket["submitted"] += 1
        if c["status"] == "Resolved":
            bucket["resolved"] += 1
    monthly_trend = [
        {"month": m, "submitted": monthly_map[m]["submitted"], "resolved": monthly_map[m]["resolved"]}
        for m in sorted(monthly_map.keys())
    ]

    # 3. Pending vs Resolved Complaints
    pending_count = sum(1 for c in items if c["status"] in ("Pending", "Assigned", "Info Requested"))
    in_progress_count = sum(1 for c in items if c["status"] == "In Progress")
    resolved_count = sum(1 for c in items if c["status"] == "Resolved")
    rejected_count = sum(1 for c in items if c["status"] == "Rejected")
    pending_vs_resolved = {
        "pending": pending_count,
        "inProgress": in_progress_count,
        "openTotal": pending_count + in_progress_count,
        "resolved": resolved_count,
        "rejected": rejected_count,
        "total": len(items),
    }

    # 4. Average Resolution Time (hours per category, strictly from created -> resolved_at)
    res_buckets: Dict[str, List[float]] = {}
    skipped_missing_resolved_at = 0
    for c in items:
        if c["status"] != "Resolved":
            continue
        res_at = c.get("resolvedAt")
        sub_dt = parse_iso(c["submittedAt"])
        res_dt = parse_iso(res_at) if res_at else None
        if not sub_dt or not res_dt:
            skipped_missing_resolved_at += 1
            continue
        hours = (res_dt - sub_dt).total_seconds() / 3600.0
        if hours < 0:
            skipped_missing_resolved_at += 1
            continue
        res_buckets.setdefault(c["category"], []).append(hours)

    avg_resolution_time = []
    for cat in cat_order:
        vals = res_buckets.get(cat, [])
        if vals:
            avg_h = round(sum(vals) / len(vals), 1)
            avg_resolution_time.append({
                "category": cat,
                "avgHours": avg_h,
                "avgDays": round(avg_h / 24.0, 2),
                "resolvedCount": len(vals),
            })

    return {
        "filters": {
            "department": dept_filter or "ALL",
            "dateFrom": date_from or "",
            "dateTo": date_to or "",
        },
        "totalMatched": len(items),
        "byCategory": by_category,
        "monthlyTrend": monthly_trend,
        "pendingVsResolved": pending_vs_resolved,
        "avgResolutionTime": avg_resolution_time,
        "skippedMissingResolvedAt": skipped_missing_resolved_at,
        "generatedAtUtc": iso_utc(utc_now()),
    }


def export_admin_backup() -> Dict[str, Any]:
    """Safe Admin JSON backup of SQLite tables (excludes password_hash, salt, session tokens)."""
    with _get_connection() as conn:
        user_rows = conn.execute(
            "SELECT id, full_name, ward_area, role, created_at FROM users ORDER BY created_at DESC"
        ).fetchall()
    return {
        "backupType": "civicpulse_sqlite_json_backup",
        "exportedAtUtc": iso_utc(utc_now()),
        "note": "Excludes password hashes, salts, active session tokens, and raw private contacts.",
        "complaints": [serialize_admin_complaint(c) for c in get_all_complaints_internal()],
        "auditLogs": get_audit_logs(limit=500),
        "notificationLogs": get_notification_logs(limit=500),
        "citizenAccountsSummary": [
            {
                "id": r["id"],
                "fullName": r["full_name"],
                "wardArea": r["ward_area"] or "",
                "role": r["role"],
                "createdAt": r["created_at"],
            }
            for r in user_rows
        ],
    }
