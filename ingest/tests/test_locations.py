import logging

import pytest

from ingest.pipeline import process_records


def record(**overrides):
    base = {
        "id": "a1",
        "title": "Backend Engineer",
        "company": "Initech",
        "location": "Berlin",
        "posted_at": "2026-10-17",
        "url": "https://jobs.example.com/a1",
    }
    base.update(overrides)
    return base


def only_job(**overrides):
    result = process_records([record(**overrides)])
    assert result.rejects == []
    return result.jobs[0]


def location_of(job):
    loc = job.location
    return (loc.city, loc.country, loc.is_remote, loc.lat, loc.lon)


BERLIN = ("Berlin", "DE", False, 52.52, 13.405)


@pytest.mark.parametrize(
    "location",
    [
        "Berlin",
        "Berlin, DE",
        " berlin ",
        {"city": "Berlin", "country": "DE", "lat": 52.5, "lon": 13.4},
    ],
)
def test_on_site_shapes_normalize_to_the_known_city(location):
    assert location_of(only_job(location=location)) == BERLIN


def test_remote_with_city_keeps_the_city_and_is_remote():
    job = only_job(location="Remote (Lisbon)")

    assert location_of(job) == ("Lisbon", "PT", True, 38.7223, -9.1393)


@pytest.mark.parametrize(
    "title",
    [
        "Backend Engineer - Remote",
        "BACKEND ENGINEER - REMOTE",
        "Backend Engineer – Remote",
        "Backend Engineer (100% remote)",
        "Backend Engineer (100% REMOTE)",
        "Lead Mobile Developer - Remote (m/f/d)",
        "Backend Engineer – Remote (f/m/x)",
        "Backend Engineer | Remote !!!",
        "Backend Engineer - Remote URGENT",
        "Backend Engineer - Remote [Berlin]",
    ],
)
def test_title_remote_markers_make_the_job_remote(title):
    job = only_job(title=title, location="Berlin")

    assert (job.location.city, job.location.is_remote) == ("Berlin", True)


@pytest.mark.parametrize(
    "title",
    [
        "Backend Engineer | Hybrid",
        "Backend Engineer - URGENT",
        "Remote Sensing Engineer",
        "Backend Engineer - Remote Sensing (m/f/d)",
    ],
)
def test_titles_without_a_remote_marker_stay_on_site(title):
    assert only_job(title=title, location="Berlin").location.is_remote is False


ATHENS = ("Athens", "GR", False, 37.9838, 23.7275)
UNUSABLE_LOCATIONS = [12345, None, "", "Atlantis", {"city": "Atlantis"}]


@pytest.mark.parametrize("location", UNUSABLE_LOCATIONS)
@pytest.mark.parametrize("title", ["QA Engineer [Athens]", "QA ENGINEER [ATHENS]"])
def test_unusable_location_is_recovered_from_a_title_city_tag(location, title):
    assert location_of(only_job(title=title, location=location)) == ATHENS


def test_missing_location_field_is_recovered_from_the_title():
    raw = record(title="QA Engineer [Athens]")
    del raw["location"]

    assert location_of(process_records([raw]).jobs[0]) == ATHENS


@pytest.mark.parametrize("location", UNUSABLE_LOCATIONS)
def test_unusable_location_with_only_a_remote_marker_is_remote_without_city(location):
    job = only_job(title="DevOps Engineer (100% remote)", location=location)

    assert location_of(job) == (None, None, True, None, None)


def test_recovered_title_city_with_a_remote_marker_is_remote_in_that_city():
    job = only_job(title="QA Engineer [Athens] - Remote", location=12345)

    assert (job.location.city, job.location.is_remote) == ("Athens", True)


@pytest.mark.parametrize(
    "title", ["Backend Engineer", "Backend Engineer [Atlantis]", "Backend Engineer | Hybrid"]
)
def test_unusable_location_without_title_hint_is_rejected(title):
    result = process_records([record(id="x", title=title, location=12345)])

    assert result.jobs == []
    assert [(r.source_id, r.reason) for r in result.rejects] == [("x", "unrecognized location")]


def test_title_city_conflicting_with_the_field_keeps_the_field_and_warns(caplog):
    with caplog.at_level(logging.WARNING):
        job = only_job(id="c1", title="QA Engineer [Athens]", location="Lisbon, PT")

    assert job.location.city == "Lisbon"
    assert any(
        r.levelno == logging.WARNING and "c1" in r.getMessage() and "Athens" in r.getMessage()
        for r in caplog.records
    )


def test_title_city_agreeing_with_the_field_does_not_warn(caplog):
    with caplog.at_level(logging.WARNING):
        only_job(title="QA Engineer [Athens]", location="Athens, GR")

    assert caplog.records == []


def test_city_rows_cover_every_known_city():
    from ingest.locations import city_rows

    rows = city_rows()

    assert ("Athens", "GR", 37.9838, 23.7275) in rows
    assert sorted(name for name, _, _, _ in rows) == [
        "Amsterdam", "Athens", "Berlin", "Lisbon", "London", "Thessaloniki",
    ]
