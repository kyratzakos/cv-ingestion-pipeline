from __future__ import annotations

from dataclasses import replace
from datetime import date
from typing import Dict, List, Optional, Tuple
from urllib.parse import urlsplit, urlunsplit

from ingest.models import Job

WINDOW_DAYS = 7


def _sort_key(job: Job) -> Tuple[date, str]:
    return (job.posted_at or date.max, job.source_id)


def _posting_key(job: Job) -> Tuple[str, str, Optional[str], Optional[str]]:
    city = job.location.city.lower() if job.location.city else None
    return (job.company.strip().lower(), job.normalized_title, job.seniority, city)


def normalize_url(url: Optional[str]) -> Optional[str]:
    """Strip query string and fragment, lowercase scheme and host, drop trailing slash."""
    if not isinstance(url, str) or not url.strip():
        return None
    parts = urlsplit(url.strip())
    return urlunsplit((parts.scheme.lower(), parts.netloc.lower(), parts.path.rstrip("/"), "", ""))


class _DisjointSet:
    def __init__(self, n: int):
        self.parent = list(range(n))

    def find(self, i: int) -> int:
        while self.parent[i] != i:
            self.parent[i] = self.parent[self.parent[i]]
            i = self.parent[i]
        return i

    def union(self, a: int, b: int) -> None:
        self.parent[self.find(b)] = self.find(a)


def deduplicate(jobs: List[Job]) -> Tuple[List[Job], int]:
    """Collapse duplicate postings into the earliest one. Returns (survivors, merged count)."""
    ordered = sorted(jobs, key=_sort_key)
    groups = _DisjointSet(len(ordered))

    anchors: Dict[tuple, int] = {}
    for i, job in enumerate(ordered):
        if job.posted_at is None:
            continue
        key = _posting_key(job)
        anchor = anchors.get(key)
        if anchor is not None and (job.posted_at - ordered[anchor].posted_at).days <= WINDOW_DAYS:
            groups.union(anchor, i)
        else:
            anchors[key] = i

    by_url: Dict[str, int] = {}
    for i, job in enumerate(ordered):
        url = normalize_url(job.url)
        if url is None:
            continue
        if url in by_url:
            groups.union(by_url[url], i)
        else:
            by_url[url] = i

    members: Dict[int, List[int]] = {}
    for i in range(len(ordered)):
        members.setdefault(groups.find(i), []).append(i)

    survivors = []
    for indexes in members.values():
        group = sorted((ordered[i] for i in indexes), key=_sort_key)
        survivor = group[0]
        survivor.merged_source_ids = [job.source_id for job in group[1:]]
        survivor.location = replace(survivor.location, is_remote=any(job.location.is_remote for job in group))
        survivors.append(survivor)
    position = {id(job): i for i, job in enumerate(jobs)}
    survivors.sort(key=lambda job: position[id(job)])
    return survivors, len(ordered) - len(survivors)
