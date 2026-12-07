from __future__ import annotations

import calendar
import re
from datetime import date, timedelta
from typing import Any, Mapping, Tuple

from ingest.models import Rejected

_AGO = re.compile(r"^(\d+|a|an)\s+(day|week|month)s?\s+ago$")
_LAST = re.compile(r"^last\s+(week|month)$")
_ISO_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _months_before(reference: date, months: int) -> date:
    total = reference.year * 12 + (reference.month - 1) - months
    year, month = divmod(total, 12)
    month += 1
    day = min(reference.day, calendar.monthrange(year, month)[1])
    return date(year, month, day)


def _shift(reference: date, count: int, unit: str) -> date:
    if unit == "day":
        return reference - timedelta(days=count)
    if unit == "week":
        return reference - timedelta(weeks=count)
    return _months_before(reference, count)


def _resolve_relative(text: str, reference_date: date):
    if text == "today":
        return reference_date
    if text == "yesterday":
        return reference_date - timedelta(days=1)
    match = _AGO.match(text)
    if match:
        count = 1 if match.group(1) in ("a", "an") else int(match.group(1))
        return _shift(reference_date, count, match.group(2))
    match = _LAST.match(text)
    if match:
        return _shift(reference_date, 1, match.group(1))
    return None


def reference_date_from_env(environ: Mapping[str, str]) -> date:
    value = environ.get("INGEST_REFERENCE_DATE", "").strip()
    return date.fromisoformat(value) if value else date.today()


def parse_posted_at(value: Any, reference_date: date) -> Tuple[date, bool]:
    if value is None or (isinstance(value, str) and not value.strip()):
        raise Rejected("missing posted_at")
    if not isinstance(value, str):
        raise Rejected(f"unrecognized posted_at: {value}")
    text = " ".join(value.split()).lower()
    try:
        resolved = _resolve_relative(text, reference_date)
    except (OverflowError, ValueError):
        raise Rejected(f"invalid posted_at: {value.strip()}") from None
    if resolved is not None:
        return resolved, True
    if not _ISO_DATE.match(text):
        raise Rejected(f"unrecognized posted_at: {value.strip()}")
    try:
        return date.fromisoformat(text), False
    except ValueError:
        raise Rejected(f"invalid posted_at: {value.strip()}") from None
