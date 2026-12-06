from __future__ import annotations

from datetime import date
from typing import Any, Optional

from ingest.models import Rejected


def require_text(raw: dict, key: str) -> str:
    value = raw.get(key)
    if not isinstance(value, str) or not value.strip():
        raise Rejected(f"missing {key}")
    return value


def parse_posted_at(value: Any) -> Optional[date]:
    if not isinstance(value, str):
        return None
    try:
        return date.fromisoformat(value.strip())
    except ValueError:
        return None
