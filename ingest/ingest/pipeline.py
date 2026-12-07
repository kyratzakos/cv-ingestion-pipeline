from __future__ import annotations

from datetime import date
from typing import Any, Iterable, Optional

from ingest.dates import parse_posted_at
from ingest.dedup import deduplicate
from ingest.locations import normalize_location
from ingest.models import IngestResult, Job, Reject, Rejected
from ingest.titles import normalize_title
from ingest.validate import optional_url, require_text


def to_job(raw: dict, reference_date: date) -> Job:
    source_id = require_text(raw, "id")
    location_raw = raw.get("location")
    posted_at, posted_at_estimated = parse_posted_at(raw.get("posted_at"), reference_date)
    title = require_text(raw, "title")
    normalized = normalize_title(title)
    return Job(
        source_id=source_id,
        title=title,
        company=require_text(raw, "company"),
        location_raw=location_raw,
        posted_at=posted_at,
        url=optional_url(raw),
        location=normalize_location(location_raw, title, source_id),
        posted_at_estimated=posted_at_estimated,
        normalized_title=normalized.normalized_title,
        seniority=normalized.seniority,
    )


def process_records(records: Iterable[Any], reference_date: Optional[date] = None) -> IngestResult:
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
    result.jobs, result.merged = deduplicate(result.jobs)
    return result
