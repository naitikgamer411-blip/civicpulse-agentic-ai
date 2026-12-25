"""
Gemini API Client Wrapper (google-genai) with Safety Thresholds,
defensive key sanitization, transient retry, and non-sensitive fallback diagnostics.
"""

from __future__ import annotations

import base64
import json
import os
import re
import time
from typing import Any, Dict, List, Optional, Tuple

from dotenv import load_dotenv

load_dotenv()

DEFAULT_MODEL = "gemini-3.5-flash-lite"


def _sanitize_api_key(raw: Optional[str]) -> str:
    key = (raw or "").lstrip("\ufeff").strip()
    if key.startswith("GEMINI_API_KEY="):
        key = key.split("=", 1)[1].strip()
    key = key.strip('"').strip("'").strip()
    if key.lower() in ("", "your_gemini_api_key_here", "none", "null"):
        return ""
    return key


def _sanitize_error_reason(exc: Exception) -> str:
    msg = str(exc) or exc.__class__.__name__
    low = msg.lower()
    if "429" in msg or "quota" in low or "rate limit" in low or "resource_exhausted" in low:
        return "Gemini quota or rate limit exceeded (429)."
    if "401" in msg or "403" in msg or "api_key" in low or "permission" in low or "invalid" in low:
        return "Gemini API authentication failed (check GEMINI_API_KEY)."
    if "404" in msg or "not_found" in low:
        return "Configured GEMINI_MODEL was not found (404)."
    if "timeout" in low or "timed out" in low or "deadline" in low:
        return "Gemini request timed out."
    if "connect" in low or "network" in low or "dns" in low or "name resolution" in low:
        return "Network error reaching Gemini API."
    return f"Gemini request failed ({exc.__class__.__name__})."


def _parse_data_url(data_url: Optional[str]) -> Optional[Tuple[str, bytes]]:
    if not data_url or not data_url.startswith("data:image/"):
        return None
    match = re.match(r"^data:(image/[a-zA-Z0-9.+-]+);base64,(.+)$", data_url, re.DOTALL)
    if not match:
        return None
    try:
        return match.group(1), base64.b64decode(match.group(2))
    except Exception:
        return None


def _extract_json_block(text: str) -> Optional[Dict[str, Any]]:
    if not text:
        return None
    cleaned = text.strip()
    cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
    cleaned = re.sub(r"\s*```$", "", cleaned)
    try:
        parsed = json.loads(cleaned)
        return parsed if isinstance(parsed, dict) else None
    except json.JSONDecodeError:
        match = re.search(r"\{.*\}", cleaned, re.DOTALL)
        if match:
            try:
                parsed = json.loads(match.group(0))
                return parsed if isinstance(parsed, dict) else None
            except json.JSONDecodeError:
                return None
    return None


def _build_safety_settings(types_mod: Any) -> Optional[List[Any]]:
    try:
        categories = [
            types_mod.HarmCategory.HARM_CATEGORY_HARASSMENT,
            types_mod.HarmCategory.HARM_CATEGORY_HATE_SPEECH,
            types_mod.HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
            types_mod.HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
        ]
        return [
            types_mod.SafetySetting(
                category=cat,
                threshold=types_mod.HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE,
            )
            for cat in categories
        ]
    except Exception:
        return None


class GeminiClient:
    def __init__(self) -> None:
        self.api_key = _sanitize_api_key(os.getenv("GEMINI_API_KEY"))
        raw_model = (os.getenv("GEMINI_MODEL") or DEFAULT_MODEL).strip().strip('"').strip("'")
        self.model = raw_model or DEFAULT_MODEL
        self._client = None
        self.last_error: Optional[str] = None
        if self.api_key:
            try:
                from google import genai  # type: ignore

                self._client = genai.Client(api_key=self.api_key)
                print(f"[llm_client] Gemini client initialized (model={self.model}, key_len={len(self.api_key)})")
            except Exception as exc:
                self.last_error = _sanitize_error_reason(exc)
                print(f"[llm_client] Init failed: {self.last_error}")
                self._client = None
        else:
            self.last_error = "GEMINI_API_KEY is not configured."
            print("[llm_client] Fallback mode active: GEMINI_API_KEY is not configured.")

    @property
    def is_live(self) -> bool:
        return self._client is not None

    def status(self) -> Dict[str, Any]:
        return {
            "provider": "Google Gemini (google-genai)" if self.is_live else "Policy-Grounded Fallback Engine",
            "model": self.model if self.is_live else "deterministic-v2",
            "live": self.is_live,
            "fallbackReason": None if self.is_live else self.last_error,
        }

    def generate_json(
        self,
        prompt: str,
        system_instruction: str = "",
        image_data_url: Optional[str] = None,
        image_bytes: Optional[bytes] = None,
        image_mime: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        if not self._client:
            self.last_error = "GEMINI_API_KEY is not configured."
            return None

        try:
            from google.genai import types  # type: ignore

            contents: Any = [prompt]
            if image_bytes and image_mime:
                contents.append(types.Part.from_bytes(data=image_bytes, mime_type=image_mime))
            else:
                parsed_img = _parse_data_url(image_data_url)
                if parsed_img:
                    mime_type, raw_bytes = parsed_img
                    contents.append(types.Part.from_bytes(data=raw_bytes, mime_type=mime_type))

            config = types.GenerateContentConfig(
                system_instruction=system_instruction or None,
                response_mime_type="application/json",
                temperature=0.1,
                safety_settings=_build_safety_settings(types),
            )
            response = self._client.models.generate_content(
                model=self.model,
                contents=contents,
                config=config,
            )
            self.last_error = None
            return _extract_json_block(getattr(response, "text", "") or "")
        except Exception as exc:
            self.last_error = _sanitize_error_reason(exc)
            print(f"[llm_client] Gemini JSON call failed: {self.last_error}")
            return None

    def generate_text(
        self,
        prompt: str,
        system_instruction: str = "",
        history: Optional[List[Dict[str, str]]] = None,
        temperature: float = 0.35,
    ) -> Tuple[Optional[str], Optional[str]]:
        if not self._client:
            reason = "GEMINI_API_KEY is not configured."
            self.last_error = reason
            return None, reason

        try:
            from google.genai import types  # type: ignore

            contents: List[Any] = []
            if history:
                for turn in history[-8:]:
                    role_raw = (turn.get("role") or "").lower()
                    content_text = (turn.get("content") or turn.get("text") or "").strip()
                    if not content_text:
                        continue
                    role = "model" if role_raw in ("assistant", "model", "ai") else "user"
                    contents.append(
                        types.Content(role=role, parts=[types.Part.from_text(text=content_text[:1000])])
                    )

            contents.append(types.Content(role="user", parts=[types.Part.from_text(text=prompt)]))

            config = types.GenerateContentConfig(
                system_instruction=system_instruction or None,
                temperature=temperature,
                safety_settings=_build_safety_settings(types),
            )
            last_exc: Optional[Exception] = None
            for attempt in range(2):
                try:
                    response = self._client.models.generate_content(
                        model=self.model,
                        contents=contents,
                        config=config,
                    )
                    text = (getattr(response, "text", "") or "").strip()
                    if text:
                        self.last_error = None
                        return text, None
                    last_exc = RuntimeError("Empty model response")
                except Exception as inner_exc:
                    last_exc = inner_exc
                    cls_name = inner_exc.__class__.__name__
                    if attempt == 0 and (cls_name == "ServerError" or "503" in str(inner_exc) or "500" in str(inner_exc)):
                        time.sleep(0.8)
                        continue
                    break

            reason = _sanitize_error_reason(last_exc) if last_exc else "Gemini returned an empty response."
            self.last_error = reason
            print(f"[llm_client] Gemini text call failed: {reason}")
            return None, reason
        except Exception as exc:
            reason = _sanitize_error_reason(exc)
            self.last_error = reason
            print(f"[llm_client] Gemini text call failed: {reason}")
            return None, reason


_client_singleton: Optional[GeminiClient] = None


def get_llm_client() -> GeminiClient:
    global _client_singleton
    if _client_singleton is None:
        _client_singleton = GeminiClient()
    return _client_singleton
