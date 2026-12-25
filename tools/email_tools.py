"""
Event-Based Email Notifications for CivicPulse (HTTPS Port 443 API Only — NO SMTP).

Supports env-driven providers:
  - EMAIL_PROVIDER=none   (default; safely skips and logs in notification_logs)
  - EMAIL_PROVIDER=resend (https://api.resend.com/emails)
  - EMAIL_PROVIDER=brevo  (https://api.brevo.com/v3/smtp/email)

Security & Privacy:
  - Uses existing httpx over HTTPS only (never smtplib / ports 25, 465, 587).
  - Deduplicates strictly by (complaint_id, event_type, status_value) in SQLite.
  - Sends only Ticket ID, category, status, safe tracking link, and PII-sanitized note.
  - Never prints API keys or recipient email addresses to stdout or error logs.
"""

from __future__ import annotations

import html
import os
import re
from typing import Any, Dict, Optional

import httpx

from security.guardrails import redact_pii
from tools.db_tools import (
    claim_notification_slot,
    finalize_notification_slot,
    get_complaint_recipient_email,
)

_EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$")

VALID_EVENTS = {"registered", "assigned", "status_changed", "resolved"}


def extract_valid_email(raw_value: Optional[str]) -> str:
    """Extract a single validated email string, or return empty string."""
    if not raw_value:
        return ""
    candidate = raw_value.strip().lower()
    if _EMAIL_RE.match(candidate):
        return candidate
    m = re.search(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}", candidate)
    return m.group(0).lower() if m else ""


def _config() -> Dict[str, str]:
    provider = (os.getenv("EMAIL_PROVIDER") or "none").strip().lower()
    if provider not in ("none", "resend", "brevo"):
        provider = "none"
    return {
        "provider": provider,
        "api_key": (os.getenv("EMAIL_API_KEY") or "").strip(),
        "email_from": (os.getenv("EMAIL_FROM") or "").strip(),
        "app_base_url": (os.getenv("APP_BASE_URL") or "https://civicpulse-agentic-ai.onrender.com").strip().rstrip("/"),
    }


def _build_message(complaint: Dict[str, Any], event_type: str, status_value: str, resolution_note: str, base_url: str) -> Dict[str, str]:
    cid = str(complaint.get("id", "SCG-UNKNOWN"))
    category = str(complaint.get("category", "Civic Issue"))
    department = str(complaint.get("department", "Municipal Operations"))
    track_url = f"{base_url}/track.html?id={cid}"

    safe_note, _ = redact_pii(resolution_note or complaint.get("resolutionNote") or "")
    safe_note = safe_note.strip()[:500]

    subjects = {
        "registered": f"CivicPulse Confirmation: Ticket {cid} Registered",
        "assigned": f"CivicPulse Update: Ticket {cid} Assigned to {department}",
        "status_changed": f"CivicPulse Update: Ticket {cid} is now {status_value}",
        "resolved": f"CivicPulse Resolved: Ticket {cid} Closed",
    }
    subject = subjects.get(event_type, f"CivicPulse Update: Ticket {cid}")

    lead_lines = {
        "registered": "Your civic grievance has been registered in CivicPulse.",
        "assigned": f"Your grievance has been assigned to {department}.",
        "status_changed": f"Your grievance status has changed to {status_value}.",
        "resolved": "Your grievance has been marked as Resolved.",
    }
    lead = lead_lines.get(event_type, "There is a new update on your civic grievance.")

    text_lines = [
        lead,
        "",
        f"Ticket ID   : {cid}",
        f"Category    : {category}",
        f"Department  : {department}",
        f"Status      : {status_value}",
    ]
    if safe_note:
        text_lines.append(f"Update Note : {safe_note}")
    text_lines.extend([
        "",
        f"Track status: {track_url}",
        "",
        "CivicPulse is not an emergency service. For immediate danger, call 112.",
    ])

    note_html = f"<p><strong>Update Note:</strong> {html.escape(safe_note)}</p>" if safe_note else ""
    body_html = (
        f"<div style='font-family:Arial,sans-serif;max-width:560px;color:#0f172a;line-height:1.5;'>"
        f"<h2 style='color:#1d4ed8;margin-bottom:8px;'>CivicPulse Update</h2>"
        f"<p>{html.escape(lead)}</p>"
        f"<table style='border-collapse:collapse;margin:12px 0;font-size:14px;'>"
        f"<tr><td style='padding:4px 12px 4px 0;color:#64748b;'>Ticket ID</td><td><strong>{html.escape(cid)}</strong></td></tr>"
        f"<tr><td style='padding:4px 12px 4px 0;color:#64748b;'>Category</td><td>{html.escape(category)}</td></tr>"
        f"<tr><td style='padding:4px 12px 4px 0;color:#64748b;'>Department</td><td>{html.escape(department)}</td></tr>"
        f"<tr><td style='padding:4px 12px 4px 0;color:#64748b;'>Status</td><td><strong>{html.escape(status_value)}</strong></td></tr>"
        f"</table>"
        f"{note_html}"
        f"<p><a href='{html.escape(track_url)}' style='display:inline-block;padding:10px 16px;background:#1d4ed8;color:#ffffff;text-decoration:none;border-radius:6px;'>Track Your Ticket</a></p>"
        f"<p style='font-size:12px;color:#64748b;margin-top:20px;'>CivicPulse is not an emergency service. For immediate danger, call 112.</p>"
        f"</div>"
    )
    return {"subject": subject, "text": "\n".join(text_lines), "html": body_html}


def _send_via_provider(cfg: Dict[str, str], to_email: str, msg: Dict[str, str]) -> Optional[str]:
    """Send over HTTPS port 443 via httpx. Returns None on success, sanitized error summary on failure."""
    provider = cfg["provider"]
    headers: Dict[str, str]
    url: str
    payload: Dict[str, Any]

    if provider == "resend":
        url = "https://api.resend.com/emails"
        headers = {
            "Authorization": f"Bearer {cfg['api_key']}",
            "Content-Type": "application/json",
        }
        payload = {
            "from": cfg["email_from"],
            "to": [to_email],
            "subject": msg["subject"],
            "text": msg["text"],
            "html": msg["html"],
        }
    elif provider == "brevo":
        url = "https://api.brevo.com/v3/smtp/email"
        headers = {
            "api-key": cfg["api_key"],
            "Content-Type": "application/json",
        }
        payload = {
            "sender": {"email": cfg["email_from"], "name": "CivicPulse"},
            "to": [{"email": to_email}],
            "subject": msg["subject"],
            "textContent": msg["text"],
            "htmlContent": msg["html"],
        }
    else:
        return "provider_not_configured"

    try:
        with httpx.Client(timeout=8.0) as client:
            resp = client.post(url, headers=headers, json=payload)
        if 200 <= resp.status_code < 300:
            return None
        return f"provider_http_{resp.status_code}"
    except httpx.TimeoutException:
        return "provider_timeout"
    except Exception:
        return "provider_request_error"


def send_event_notification(
    complaint: Dict[str, Any],
    event_type: str,
    status_value: str,
    resolution_note: str = "",
) -> Dict[str, str]:
    """
    Safely dispatch a deduplicated email notification for a complaint lifecycle event.
    Never raises; always records outcome in SQLite notification_logs without secrets/emails.
    """
    cid = str(complaint.get("id", "")).strip()
    if not cid or event_type not in VALID_EVENTS:
        return {"state": "skipped", "reason": "invalid_event"}

    clean_status = (status_value or complaint.get("status") or "Pending").strip()
    claimed = claim_notification_slot(cid, event_type, clean_status)
    if not claimed:
        return {"state": "deduplicated", "reason": "already_logged"}

    recipient = extract_valid_email(get_complaint_recipient_email(cid))
    if not recipient:
        finalize_notification_slot(cid, event_type, clean_status, "skipped", "no_valid_recipient_email")
        return {"state": "skipped", "reason": "no_valid_recipient_email"}

    cfg = _config()
    if cfg["provider"] == "none":
        finalize_notification_slot(cid, event_type, clean_status, "skipped", "email_provider_none")
        return {"state": "skipped", "reason": "email_provider_none"}
    if not cfg["api_key"] or not cfg["email_from"]:
        finalize_notification_slot(cid, event_type, clean_status, "skipped", "missing_email_config")
        return {"state": "skipped", "reason": "missing_email_config"}

    msg = _build_message(complaint, event_type, clean_status, resolution_note, cfg["app_base_url"])
    err = _send_via_provider(cfg, recipient, msg)
    if err is None:
        finalize_notification_slot(cid, event_type, clean_status, "sent", "")
        return {"state": "sent", "reason": ""}

    finalize_notification_slot(cid, event_type, clean_status, "failed", err)
    return {"state": "failed", "reason": err}
