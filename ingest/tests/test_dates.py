from datetime import date

import pytest

from ingest.dates import reference_date_from_env
from ingest.pipeline import process_records

REFERENCE = date(2026, 11, 3)


def record(**overrides):
    base = {
        "id": "a1",
        "title": "Backend Engineer",
        "company": "Initech",
        "location": "Berlin, DE",
        "posted_at": "2026-10-17",
        "url": "https://jobs.example.com/a1",
    }
    base.update(overrides)
    return base


def ingest_one(posted_at):
    return process_records([record(posted_at=posted_at)], reference_date=REFERENCE)


def test_yesterday_resolves_against_reference_date_and_is_estimated():
    result = ingest_one("yesterday")

    assert result.rejects == []
    job = result.jobs[0]
    assert job.posted_at == date(2026, 11, 2)
    assert job.posted_at_estimated is True


@pytest.mark.parametrize(
    "phrase, expected",
    [
        ("today", date(2026, 11, 3)),
        ("yesterday", date(2026, 11, 2)),
        ("3 days ago", date(2026, 10, 31)),
        ("1 day ago", date(2026, 11, 2)),
        ("2 weeks ago", date(2026, 10, 20)),
        ("a week ago", date(2026, 10, 27)),
        ("last week", date(2026, 10, 27)),
        ("2 months ago", date(2026, 9, 3)),
        ("a month ago", date(2026, 10, 3)),
        ("last month", date(2026, 10, 3)),
        ("  Yesterday ", date(2026, 11, 2)),
    ],
)
def test_relative_phrases_resolve_against_reference_date(phrase, expected):
    job = ingest_one(phrase).jobs[0]

    assert job.posted_at == expected
    assert job.posted_at_estimated is True


def test_month_arithmetic_clamps_to_last_day_of_month():
    result = process_records([record(posted_at="1 month ago")], reference_date=date(2026, 3, 31))

    assert result.jobs[0].posted_at == date(2026, 2, 28)


def test_iso_date_is_not_estimated():
    job = ingest_one("2026-10-17").jobs[0]

    assert job.posted_at == date(2026, 10, 17)
    assert job.posted_at_estimated is False


@pytest.mark.parametrize(
    "posted_at, reason",
    [
        (None, "missing posted_at"),
        ("", "missing posted_at"),
        ("   ", "missing posted_at"),
        ("2026-13-45", "invalid posted_at: 2026-13-45"),
        ("2026-02-30", "invalid posted_at: 2026-02-30"),
        ("sometime soon", "unrecognized posted_at: sometime soon"),
        ("a fortnight ago", "unrecognized posted_at: a fortnight ago"),
        (20261103, "unrecognized posted_at: 20261103"),
    ],
)
def test_unusable_posted_at_is_rejected_with_reason(posted_at, reason):
    result = ingest_one(posted_at)

    assert result.jobs == []
    assert [(r.source_id, r.reason) for r in result.rejects] == [("a1", reason)]
    assert result.rejects[0].raw == record(posted_at=posted_at)


def test_reference_date_comes_from_env():
    assert reference_date_from_env({"INGEST_REFERENCE_DATE": "2026-11-03"}) == date(2026, 11, 3)


def test_reference_date_defaults_to_today():
    assert reference_date_from_env({}) == date.today()


def test_invalid_reference_date_env_fails_loudly():
    with pytest.raises(ValueError):
        reference_date_from_env({"INGEST_REFERENCE_DATE": "next tuesday"})
