"""Rule-based title normalization. Mirrored by api/src/titles.ts; both are
checked against fixtures/normalization-cases.json, so change them together."""

from __future__ import annotations

import re
from typing import Optional, Tuple

_NOISE = [
    re.compile(r"\((?:[a-z]\s*/\s*)+[a-z]\)"),
    re.compile(r"\((?:\d+%\s*)?(?:remote|hybrid|on-?site)\)"),
    re.compile(r"\[[^\]]*\]"),
    re.compile(r"!+"),
    re.compile(r"(?:^|\s)[-–—|]\s*(?:remote|hybrid|on-?site|urgent)\b"),
    re.compile(r"\burgent\b"),
]

_SENIORITY = [
    (re.compile(r"\b(?:jr\b\.?|junior\b)"), "junior"),
    (re.compile(r"\bmid(?:[-\s]?level)?\b"), "mid"),
    (re.compile(r"\b(?:sr\b\.?|senior\b)"), "senior"),
    (re.compile(r"\blead\b"), "lead"),
    (re.compile(r"\bprincipal\b"), "principal"),
]

_ABBREVIATIONS = [
    (re.compile(r"\beng\b\.?"), "engineer"),
    (re.compile(r"\bdev\b\.?"), "developer"),
]

_EDGE_PUNCTUATION = re.compile(r"^[\s\-–—|,:]+|[\s\-–—|,:]+$")
_WHITESPACE = re.compile(r"\s+")


def normalize_title(raw: str) -> Tuple[str, Optional[str]]:
    title = raw.lower()
    for pattern in _NOISE:
        title = pattern.sub(" ", title)

    found = [
        (match.start(), level)
        for pattern, level in _SENIORITY
        for match in [pattern.search(title)]
        if match
    ]
    seniority = min(found)[1] if found else None
    for pattern, _ in _SENIORITY:
        title = pattern.sub(" ", title)

    for pattern, replacement in _ABBREVIATIONS:
        title = pattern.sub(replacement, title)

    title = _WHITESPACE.sub(" ", title)
    title = _EDGE_PUNCTUATION.sub("", title)
    return title, seniority
