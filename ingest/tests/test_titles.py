import json
from pathlib import Path

import pytest

from ingest.pipeline import process_records
from ingest.titles import normalize_title


def _cases_file() -> Path:
    for parent in Path(__file__).resolve().parents:
        candidate = parent / "fixtures" / "normalization-cases.json"
        if candidate.exists():
            return candidate
    raise FileNotFoundError("fixtures/normalization-cases.json not found")


CASES = json.loads(_cases_file().read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", CASES, ids=[c["input"] for c in CASES])
def test_shared_normalization_cases(case):
    assert normalize_title(case["input"]) == (case["normalized_title"], case["seniority"])


def test_ingested_jobs_carry_normalized_title_and_seniority():
    result = process_records([
        {"id": "a", "title": "Sr. Backend Eng (m/f/d)", "company": "Initech", "posted_at": "2026-10-01", "location": "Berlin"},
        {"id": "b", "title": "Senior Backend Engineer – Remote", "company": "Hooli", "posted_at": "2026-10-01", "location": "Berlin"},
        {"id": "c", "title": "Backend Engineer", "company": "Initech", "posted_at": "2026-10-01", "location": "Berlin"},
    ])

    assert [(j.title, j.normalized_title, j.seniority) for j in result.jobs] == [
        ("Sr. Backend Eng (m/f/d)", "backend engineer", "senior"),
        ("Senior Backend Engineer – Remote", "backend engineer", "senior"),
        ("Backend Engineer", "backend engineer", None),
    ]
