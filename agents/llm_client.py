"""
Gemini API Client Wrapper (google-genai) with Safe Structured JSON Fallback.
Reads GEMINI_API_KEY and GEMINI_MODEL from environment / .env file.
If no API key is configured or the API call fails, returns None so agents
seamlessly fall back to deterministic, policy-grounded local reasoning.
"""

from __future__ import annotations

import base64
import json
import os
import re
from typing import Any, Dict, Optional, Tuple

from dotenv import load_dotenv

load_dotenv()

DEFAULT_MODEL = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite")


def _parse_data_url(data_url: Optional[str]) -> Optional[Tuple[str, bytes]]:
    """Decode a base64 image data URL into (mime_type, raw_bytes)."""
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
    """Extract and parse a JSON object from model output safely."""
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


class GeminiClient:
    """Thin wrapper over google-genai with graceful offline/no-key fallback."""

    def __init__(self) -> None:
        self.api_key = (os.getenv("GEMINI_API_KEY") or "").strip()
        self.model = (os.getenv("GEMINI_MODEL") or DEFAULT_MODEL).strip()
        self._client = None
        if self.api_key:
            try:
                from google import genai  # type: ignore

                self._client = genai.Client(api_key=self.api_key)
            except Exception as exc:
                print(f"[llm_client] Failed to initialize google-genai Client: {exc}")
                self._client = None

    @property
    def is_live(self) -> bool:
        return self._client is not None

    def status(self) -> Dict[str, Any]:
        return {
            "provider": "Google Gemini (google-genai)" if self.is_live else "Policy-Grounded Fallback Engine",
            "model": self.model if self.is_live else "deterministic-v2",
            "live": self.is_live,
        }

    def generate_json(
        self,
        prompt: str,
        system_instruction: str = "",
        image_data_url: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        """Call Gemini for structured JSON output; return None on fallback."""
        if not self._client:
            return None

        try:
            from google.genai import types  # type: ignore

            contents: Any = [prompt]
            parsed_img = _parse_data_url(image_data_url)
            if parsed_img:
                mime_type, raw_bytes = parsed_img
                contents.append(types.Part.from_bytes(data=raw_bytes, mime_type=mime_type))

            config = types.GenerateContentConfig(
                system_instruction=system_instruction or None,
                response_mime_type="application/json",
                temperature=0.1,
            )
            response = self._client.models.generate_content(
                model=self.model,
                contents=contents,
                config=config,
            )
            return _extract_json_block(getattr(response, "text", "") or "")
        except Exception as exc:
            print(f"[llm_client] Gemini JSON call failed, using fallback: {exc}")
            return None

    def generate_text(self, prompt: str, system_instruction: str = "") -> Optional[str]:
        """Call Gemini for natural-language assistant responses; return None on fallback."""
        if not self._client:
            return None

        try:
            from google.genai import types  # type: ignore

            config = types.GenerateContentConfig(
                system_instruction=system_instruction or None,
                temperature=0.25,
            )
            response = self._client.models.generate_content(
                model=self.model,
                contents=prompt,
                config=config,
            )
            text = (getattr(response, "text", "") or "").strip()
            return text or None
        except Exception as exc:
            print(f"[llm_client] Gemini text call failed, using fallback: {exc}")
            return None


_client_singleton: Optional[GeminiClient] = None


def get_llm_client() -> GeminiClient:
    global _client_singleton
    if _client_singleton is None:
        _client_singleton = GeminiClient()
    return _client_singleton
