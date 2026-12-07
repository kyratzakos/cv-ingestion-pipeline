from __future__ import annotations

import json
import os
import sys

import psycopg

from ingest.dates import reference_date_from_env
from ingest.pipeline import process_records
from ingest.rejects import store_rejects
from ingest.store import store_cities, store_jobs


def main() -> int:
    path = os.environ.get("JOBS_FILE", "/data/jobs.json")
    database_url = os.environ["DATABASE_URL"]

    with open(path, encoding="utf-8") as f:
        records = json.load(f)

    result = process_records(records, reference_date_from_env(os.environ))
    for reject in result.rejects:
        print(f"reject source_id={reject.source_id} reason={reject.reason}")

    with psycopg.connect(database_url) as conn:
        store_cities(conn)
        store_jobs(conn, result.jobs)
        store_rejects(conn, result.rejects)

    print(f"ingest done: read={len(records)} rejected={len(result.rejects)} stored={len(result.jobs)} merged={result.merged}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
