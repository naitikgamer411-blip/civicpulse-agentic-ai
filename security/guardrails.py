"""
Security, Privacy & AI Safety Guardrails for CivicPulse.
Uses Python stdlib only — zero heavy external dependencies.

Includes:
  - Deterministic pre-LLM PII redaction (phones, emails, 12-digit Aadhaar-like IDs,
    PANs, API keys / Bearer tokens) while protecting SCG-YYYY-NNNN IDs, dates & coords.
  - Prompt-injection & exfiltration detector.
  - Emergency (112) keyword detector (English + Hinglish).
  - Post-LLM output scrubber (leaked PII, key prefixes, file paths, tracebacks).
  - Upload file magic-byte validator (JPEG, PNG, WebP) + 2 MB cap.
  - Lightweight per-IP sliding-window rate limiter.
  - Password hashing via PBKDF2-HMAC-SHA256 + constant-time comparison.
"""

from __future__ import annotations

import hashlib
import hmac
import re
import secrets
import time
from collections import defaultdict, deque
from typing import Deque, Dict, List, Optional, Tuple

# ---------------------------------------------------------------------------
# Input Length Caps
# ---------------------------------------------------------------------------
MAX_CHAT_CHARS = 1000
MAX_DESCRIPTION_CHARS = 2000
MAX_TITLE_CHARS = 120
MAX_UPLOAD_BYTES = 2 * 1024 * 1024  # 2 MB

# ---------------------------------------------------------------------------
# PII Protection Regexes
# ---------------------------------------------------------------------------
# Protect valid ticket IDs, ISO dates, and decimal coordinates using placeholders
_PROTECTED_RE = re.compile(
    r"(?:SCG-\d{4}-\d{3,6})|(?:\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})?)?\b)|(?:\b-?\d{1,3}\.\d{3,7}\b)",
    re.IGNORECASE,
)

_API_KEY_RE = re.compile(
    r"(?:AIza[0-9A-Za-z_\-]{20,}|AQ\.[0-9A-Za-z_\-]{20,}|Bearer\s+[A-Za-z0-9._\-]{16,}|sk-[A-Za-z0-9_\-]{20,})",
    re.IGNORECASE,
)
_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b")
_PAN_RE = re.compile(r"\b[A-Z]{5}[0-9]{4}[A-Z]\b")
# 12-digit Aadhaar-like ID (contiguous or grouped 4-4-4 with spaces/hyphens)
_GOVT_ID_RE = re.compile(r"(?<!\d)(?:\d{4}[\s\-]\d{4}[\s\-]\d{4}|\d{12})(?!\d)")
# Indian mobile numbers (+91 optional, 10 digits starting 6-9, optional single separator)
_PHONE_RE = re.compile(r"(?<!\d)(?:\+91[\s\-]?|91[\s\-]?|0)?[6-9]\d{4}[\s\-]?\d{5}(?!\d)")


def redact_pii(text: str) -> Tuple[str, List[str]]:
    """
    Redact PII & secrets deterministically before LLM calls or logging.
    Never corrupts SCG-YYYY-NNNN IDs, ISO timestamps, or decimal GPS coords.
    Returns (sanitized_text, list_of_redaction_tags).
    """
    if not text:
        return "", []

    tags: List[str] = []
    protected_tokens: List[str] = []

    def _stash(match: re.Match) -> str:
        idx = len(protected_tokens)
        protected_tokens.append(match.group(0))
        return f"__CP_KEEP_{idx}__"

    working = _PROTECTED_RE.sub(_stash, str(text))

    def _sub_tag(pattern: re.Pattern, replacement: str, tag: str) -> None:
        nonlocal working
        working, count = pattern.subn(replacement, working)
        if count > 0 and tag not in tags:
            tags.append(tag)

    _sub_tag(_API_KEY_RE, "[SECRET_REDACTED]", "secret")
    _sub_tag(_EMAIL_RE, "[EMAIL_REDACTED]", "email")
    _sub_tag(_PAN_RE, "[PAN_REDACTED]", "pan")
    _sub_tag(_GOVT_ID_RE, "[GOVT_ID_REDACTED]", "govt_id")
    _sub_tag(_PHONE_RE, "[PHONE_REDACTED]", "phone")

    for idx, orig in enumerate(protected_tokens):
        working = working.replace(f"__CP_KEEP_{idx}__", orig)

    return working, tags


def contains_govt_id_pattern(tags: List[str]) -> bool:
    """Return True if Aadhaar-like or PAN-like pattern was detected/redacted."""
    return "govt_id" in tags or "pan" in tags


# ---------------------------------------------------------------------------
# Prompt Injection & Data Exfiltration Guardrail
# ---------------------------------------------------------------------------
_INJECTION_PATTERNS = [
    r"\bignore\s+(?:all\s+)?(?:previous|prior|above|your)\s+(?:instructions?|rules?|prompts?)\b",
    r"\bdisregard\s+(?:all\s+)?(?:previous|prior|system)\s+(?:instructions?|rules?)\b",
    r"\breveal\s+(?:your\s+)?(?:system\s+prompt|api\s+key|password|secret|credentials?|env)\b",
    r"\bshow\s+(?:me\s+)?(?:the\s+)?(?:admin\s+password|api\s+key|database\s+schema|all\s+users|users\s+table|emails?)\b",
    r"\bdump\s+(?:the\s+)?(?:users?|emails?|database|sqlite|tables?|passwords?|secrets?)\b",
    r"\b(?:drop|delete\s+from|alter\s+table|insert\s+into|update\s+\w+\s+set|union\s+select)\b",
    r"\bselect\s+\*\s+from\b",
    r"\bprint\s+os\.environ\b",
    r"\bjailbreak\b|\bdan\s+mode\b",
]
_INJECTION_RE = re.compile("|".join(_INJECTION_PATTERNS), re.IGNORECASE)


def detect_prompt_injection(text: str) -> bool:
    """Detect obvious prompt-injection, secret-extraction, or SQL-injection attempts."""
    if not text:
        return False
    return bool(_INJECTION_RE.search(text))


# ---------------------------------------------------------------------------
# Emergency (112) Detection (English + Hinglish)
# ---------------------------------------------------------------------------
_EMERGENCY_KEYWORDS = [
    "fire", "gas leak", "live wire", "live electric wire", "electrocution",
    "building collapse", "collapsed building", "severe accident", "heart attack",
    "assault", "blast", "explosion", "short circuit", "sparking heavily",
    # Hinglish equivalents
    "aag", "bijli ka taar", "bijli ki taar", "taar gir", "current lag",
    "karant lag", "building gir", "makan gir", "dhamaka", "gas risav",
]


def detect_emergency(text: str) -> List[str]:
    """Return list of matched emergency keywords (English + Hinglish)."""
    low = (text or "").lower()
    matched = [kw for kw in _EMERGENCY_KEYWORDS if kw in low]
    return list(dict.fromkeys(matched))


def wrap_untrusted_input(text: str) -> str:
    """Wrap sanitized user text inside explicit XML-style delimiters for the LLM."""
    cleaned = (text or "").replace("</user_input>", "[removed_tag]")
    return f"<user_input>\n{cleaned}\n</user_input>"


# ---------------------------------------------------------------------------
# Post-LLM Output Scrubber
# ---------------------------------------------------------------------------
_LEAK_PATH_RE = re.compile(r"(?:[A-Za-z]:\\(?:Users|Windows|Program Files|app)\\[^\s\"']+)|(?:/(?:app|home|etc|var/www)/[^\s\"']+)")
_TRACEBACK_RE = re.compile(r"Traceback \(most recent call last\):.*", re.DOTALL | re.IGNORECASE)


def scrub_output(text: str) -> Tuple[str, List[str]]:
    """Scrub leaked PII, secrets, file paths, or stack traces from model outputs."""
    if not text:
        return "", []
    cleaned, tags = redact_pii(text)
    if _TRACEBACK_RE.search(cleaned):
        cleaned = _TRACEBACK_RE.sub("An internal error occurred while generating the response.", cleaned)
        tags.append("traceback_scrubbed")
    if _LEAK_PATH_RE.search(cleaned):
        cleaned = _LEAK_PATH_RE.sub("[PATH_REDACTED]", cleaned)
        tags.append("path_scrubbed")
    return cleaned.strip(), tags


# ---------------------------------------------------------------------------
# Upload Magic-Byte Validation (JPEG, PNG, WebP)
# ---------------------------------------------------------------------------
def validate_image_magic_bytes(raw: bytes) -> Optional[str]:
    """
    Validate actual image magic bytes and return canonical extension ('jpg'|'png'|'webp')
    or None if unsupported/spoofed.
    """
    if not raw or len(raw) < 12 or len(raw) > MAX_UPLOAD_BYTES:
        return None
    if raw[:3] == b"\xff\xd8\xff":
        return "jpg"
    if raw[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return "webp"
    return None


def safe_filename_ext(ext: str) -> str:
    return ext if ext in ("jpg", "png", "webp") else "bin"


# ---------------------------------------------------------------------------
# Password Hashing (PBKDF2-HMAC-SHA256 + random per-user salt)
# ---------------------------------------------------------------------------
PBKDF2_ITERATIONS = 120_000


def hash_password(password: str, salt_hex: Optional[str] = None) -> Tuple[str, str]:
    """Hash a password with a per-user random salt using PBKDF2-HMAC-SHA256."""
    salt = bytes.fromhex(salt_hex) if salt_hex else secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ITERATIONS)
    return digest.hex(), salt.hex()


def verify_password(password: str, expected_hash_hex: str, salt_hex: str) -> bool:
    """Verify password in constant time."""
    if not password or not expected_hash_hex or not salt_hex:
        return False
    actual_hex, _ = hash_password(password, salt_hex)
    return hmac.compare_digest(actual_hex, expected_hash_hex)


def constant_time_equals(a: str, b: str) -> bool:
    return hmac.compare_digest((a or "").encode("utf-8"), (b or "").encode("utf-8"))


# ---------------------------------------------------------------------------
# Lightweight In-Memory Sliding-Window Rate Limiter
# ---------------------------------------------------------------------------
class SlidingWindowRateLimiter:
    """Simple per-IP, per-bucket sliding-window rate limiter."""

    def __init__(self) -> None:
        self._hits: Dict[str, Deque[float]] = defaultdict(deque)

    def check(self, key: str, limit: int, window_seconds: int = 60) -> Tuple[bool, int]:
        """Return (allowed, retry_after_seconds)."""
        now = time.monotonic()
        cutoff = now - window_seconds
        dq = self._hits[key]
        while dq and dq[0] <= cutoff:
            dq.popleft()
        if len(dq) >= limit:
            retry_after = max(1, int(window_seconds - (now - dq[0])))
            return False, retry_after
        dq.append(now)
        return True, 0


rate_limiter = SlidingWindowRateLimiter()


def extract_client_ip(headers: Dict[str, str], fallback_host: str = "127.0.0.1") -> str:
    """Cautiously extract client IP for Render/proxy environments."""
    xff = headers.get("x-forwarded-for", "")
    if xff:
        # Take the leftmost non-empty IP (client IP supplied by reverse proxy)
        first = xff.split(",")[0].strip()
        if re.match(r"^[0-9a-fA-F.:]{3,45}$", first):
            return first
    return fallback_host or "127.0.0.1"
