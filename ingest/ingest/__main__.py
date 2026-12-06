from __future__ import annotations

import json
import os
import sys

import psycopg

from ingest.pipeline import process
from ingest.store import store_jobs


def main() -> int:
    path = os.environ.get("JOBS_FILE", "/data/jobs.json")
    database_url = os.environ["DATABASE_URL"]

    with open(path, encoding="utf-8") as f:
        records = json.load(f)

    result = process(records)
    for reject in result.rejects:
        print(f"reject source_id={reject.source_id} reason={reject.reason}")

    with psycopg.connect(database_url) as conn:
        store_jobs(conn, result.jobs)

    print(f"ingest done: read={len(records)} rejected={len(result.rejects)} stored={len(result.jobs)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
