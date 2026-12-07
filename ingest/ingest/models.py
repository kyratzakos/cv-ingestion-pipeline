from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from typing import Any, List, Optional

from ingest.titles import Seniority


@dataclass(frozen=True)
class Location:
    city: Optional[str]
    country: Optional[str]
    is_remote: bool
    lat: Optional[float]
    lon: Optional[float]


@dataclass
class Job:
    source_id: str
    title: str
    company: str
    location_raw: Any
    posted_at: Optional[date]
    url: Optional[str]
    location: Location
    posted_at_estimated: bool = False
    normalized_title: str = ""
    seniority: Optional[Seniority] = None
    merged_source_ids: List[str] = field(default_factory=list)


@dataclass
class Reject:
    source_id: Optional[str]
    reason: str
    raw: Any


@dataclass
class IngestResult:
    jobs: List[Job] = field(default_factory=list)
    rejects: List[Reject] = field(default_factory=list)
    merged: int = 0


class Rejected(Exception):
    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason
