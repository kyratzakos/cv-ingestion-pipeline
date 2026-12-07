from __future__ import annotations

from typing import Optional
from urllib.parse import urlsplit

from ingest.models import Rejected


def require_text(raw: dict, key: str) -> str:
    value = raw.get(key)
    if not isinstance(value, str) or not value.strip():
        raise Rejected(f"missing {key}")
    return value


def optional_url(raw: dict, key: str = "url") -> Optional[str]:
    value = raw.get(key)
    if value is None or (isinstance(value, str) and not value.strip()):
        return value
    if not isinstance(value, str):
        raise Rejected(f"invalid {key}")
    try:
        urlsplit(value.strip())
    except ValueError:
        raise Rejected(f"invalid {key}: {value.strip()}") from None
    return value
