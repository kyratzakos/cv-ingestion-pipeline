from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from typing import Any, List, Optional


@dataclass
class Job:
    source_id: str
    title: str
    company: str
    location_raw: Any
    posted_at: Optional[date]
    url: Optional[str]
    posted_at_estimated: bool = False
    normalized_title: str = ""
    seniority: Optional[str] = None
    city: Optional[str] = None
    country: Optional[str] = None
    is_remote: bool = False
    lat: Optional[float] = None
    lon: Optional[float] = None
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
