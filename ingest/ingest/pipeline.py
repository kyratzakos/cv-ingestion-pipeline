from __future__ import annotations

from datetime import date
from typing import Any, Iterable, Optional

from ingest.dates import parse_posted_at
from ingest.models import IngestResult, Job, Reject, Rejected
from ingest.validate import require_text


def to_job(raw: dict, reference_date: date) -> Job:
    posted_at, posted_at_estimated = parse_posted_at(raw.get("posted_at"), reference_date)
    return Job(
        source_id=raw.get("id"),
        title=require_text(raw, "title"),
        company=require_text(raw, "company"),
        location_raw=raw.get("location"),
        posted_at=posted_at,
        url=raw.get("url"),
        posted_at_estimated=posted_at_estimated,
    )


def process(records: Iterable[Any], reference_date: Optional[date] = None) -> IngestResult:
    reference_date = reference_date or date.today()
    result = IngestResult()
    for raw in records:
        source_id = raw.get("id") if isinstance(raw, dict) else None
        if not isinstance(raw, dict):
            result.rejects.append(Reject(source_id, "not an object", raw))
            continue
        try:
            result.jobs.append(to_job(raw, reference_date))
        except Rejected as rejected:
            result.rejects.append(Reject(source_id, rejected.reason, raw))
    return result
