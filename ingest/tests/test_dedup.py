from ingest.pipeline import process_records


def record(id, **overrides):
    base = {
        "id": id,
        "title": "Senior Backend Engineer",
        "company": "Initech",
        "location": "Berlin, DE",
        "posted_at": "2026-10-10",
        "url": f"https://jobs.example.com/{id}",
    }
    base.update(overrides)
    return base


def ids(result):
    return sorted(j.source_id for j in result.jobs)


def test_same_role_within_7_days_collapses_to_one_job():
    result = process_records([record("a"), record("b", posted_at="2026-10-17")])

    assert ids(result) == ["a"]
    assert result.merged == 1


def test_postings_8_days_apart_stay_separate():
    result = process_records([record("a"), record("b", posted_at="2026-10-18")])

    assert ids(result) == ["a", "b"]
    assert result.merged == 0


def test_window_is_measured_from_the_earliest_posting():
    result = process_records([
        record("a", posted_at="2026-10-01"),
        record("b", posted_at="2026-10-06"),
        record("c", posted_at="2026-10-11"),
    ])

    assert ids(result) == ["a", "c"]


def test_junior_and_senior_of_the_same_role_stay_separate():
    result = process_records([record("a"), record("b", title="Junior Backend Engineer")])

    assert ids(result) == ["a", "b"]


def test_missing_seniority_is_its_own_key_value():
    result = process_records([record("a"), record("b", title="Backend Engineer")])

    assert ids(result) == ["a", "b"]


def test_different_city_or_company_stays_separate():
    result = process_records([
        record("a"),
        record("b", location="London"),
        record("c", company="Hooli"),
    ])

    assert ids(result) == ["a", "b", "c"]


def test_company_and_city_compare_case_insensitively():
    result = process_records([record("a"), record("b", company=" INITECH ", location="berlin")])

    assert ids(result) == ["a"]


def test_remote_flag_is_not_part_of_the_key():
    result = process_records([record("a"), record("b", location="Remote (Berlin)")])

    assert ids(result) == ["a"]


def test_url_variants_differing_only_by_query_string_collapse():
    result = process_records([
        record("a", title="Backend Engineer", url="https://jobs.example.com/x1"),
        record("b", title="Data Scientist", url="https://Jobs.Example.com/x1/?utm_source=board#apply",
               posted_at="2026-12-01"),
    ])

    assert ids(result) == ["a"]
    assert result.merged == 1


def test_different_url_paths_do_not_collapse():
    result = process_records([
        record("a", title="Backend Engineer", url="https://jobs.example.com/x1"),
        record("b", title="Data Scientist", url="https://jobs.example.com/x2"),
    ])

    assert ids(result) == ["a", "b"]


def test_survivor_is_earliest_lists_merged_ids_and_ors_remote():
    result = process_records([
        record("late", posted_at="2026-10-15", location="Remote (Berlin)"),
        record("early", posted_at="2026-10-10"),
        record("mid", posted_at="2026-10-12"),
    ])

    assert len(result.jobs) == 1
    survivor = result.jobs[0]
    assert survivor.source_id == "early"
    assert sorted(survivor.merged_source_ids) == ["late", "mid"]
    assert survivor.location.is_remote is True
    assert result.merged == 2


def test_unique_jobs_have_no_merged_ids():
    result = process_records([record("a")])

    assert result.jobs[0].merged_source_ids == []
