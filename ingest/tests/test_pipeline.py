from datetime import date

from ingest.pipeline import process_records


def record(**overrides):
    base = {
        "id": "a1",
        "title": "Senior Backend Engineer",
        "company": "Initech",
        "location": "Berlin, DE",
        "posted_at": "2026-10-17",
        "url": "https://jobs.example.com/a1",
    }
    base.update(overrides)
    return base


def test_valid_record_becomes_a_job_with_raw_fields():
    result = process_records([record()])

    assert result.rejects == []
    assert len(result.jobs) == 1
    job = result.jobs[0]
    assert job.source_id == "a1"
    assert job.title == "Senior Backend Engineer"
    assert job.company == "Initech"
    assert job.location_raw == "Berlin, DE"
    assert job.posted_at == date(2026, 10, 17)
    assert job.url == "https://jobs.example.com/a1"


def test_object_location_is_kept_raw():
    loc = {"city": "Athens", "country": "GR", "lat": 37.98, "lon": 23.72}
    result = process_records([record(location=loc)])

    assert result.jobs[0].location_raw == loc


def test_records_without_string_title_or_company_are_rejected():
    result = process_records([
        record(id="no-title", title=None),
        record(id="no-company", company=None),
        record(id="ok"),
    ])

    assert [j.source_id for j in result.jobs] == ["ok"]
    assert sorted((r.source_id, r.reason) for r in result.rejects) == [
        ("no-company", "missing company"),
        ("no-title", "missing title"),
    ]


def test_blank_title_or_company_is_rejected():
    result = process_records([
        record(id="blank-title", title="   "),
        record(id="blank-company", company=""),
    ])

    assert result.jobs == []
    assert sorted((r.source_id, r.reason) for r in result.rejects) == [
        ("blank-company", "missing company"),
        ("blank-title", "missing title"),
    ]
