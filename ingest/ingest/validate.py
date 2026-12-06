from __future__ import annotations

from ingest.models import Rejected


def require_text(raw: dict, key: str) -> str:
    value = raw.get(key)
    if not isinstance(value, str) or not value.strip():
        raise Rejected(f"missing {key}")
    return value
