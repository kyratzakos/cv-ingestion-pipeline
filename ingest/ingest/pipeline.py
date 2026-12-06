from __future__ import annotations

from typing import Any, Iterable

from ingest.models import IngestResult, Job, Reject, Rejected
from ingest.validate import parse_posted_at, require_text


def to_job(raw: dict) -> Job:
    return Job(
        source_id=raw.get("id"),
        title=require_text(raw, "title"),
        company=require_text(raw, "company"),
        location_raw=raw.get("location"),
        posted_at=parse_posted_at(raw.get("posted_at")),
        url=raw.get("url"),
    )


def process(records: Iterable[Any]) -> IngestResult:
    result = IngestResult()
    for raw in records:
        source_id = raw.get("id") if isinstance(raw, dict) else None
        if not isinstance(raw, dict):
            result.rejects.append(Reject(source_id, "not an object", raw))
            continue
        try:
            result.jobs.append(to_job(raw))
        except Rejected as rejected:
            result.rejects.append(Reject(source_id, rejected.reason, raw))
    return result
