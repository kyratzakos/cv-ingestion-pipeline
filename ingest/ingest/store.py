from __future__ import annotations

from typing import List

import psycopg
from psycopg.types.json import Jsonb

from ingest.locations import city_rows
from ingest.models import Job

INSERT_JOB = """
INSERT INTO jobs (source_id, title, company, location_raw, posted_at, url, posted_at_estimated,
                  normalized_title, seniority, city, country, is_remote, lat, lon,
                  merged_source_ids)
VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
ON CONFLICT (source_id) DO NOTHING
"""

UPSERT_CITY = """
INSERT INTO cities (name, country, lat, lon)
VALUES (%s, %s, %s, %s)
ON CONFLICT (name) DO UPDATE SET country = EXCLUDED.country, lat = EXCLUDED.lat, lon = EXCLUDED.lon
"""


def store_cities(conn: psycopg.Connection) -> None:
    with conn.cursor() as cur:
        cur.executemany(UPSERT_CITY, city_rows())


def store_jobs(conn: psycopg.Connection, jobs: List[Job]) -> None:
    with conn.cursor() as cur:
        cur.executemany(
            INSERT_JOB,
            [
                (
                    job.source_id,
                    job.title,
                    job.company,
                    Jsonb(job.location_raw) if job.location_raw is not None else None,
                    job.posted_at,
                    job.url,
                    job.posted_at_estimated,
                    job.normalized_title,
                    job.seniority,
                    job.location.city,
                    job.location.country,
                    job.location.is_remote,
                    job.location.lat,
                    job.location.lon,
                    job.merged_source_ids,
                )
                for job in jobs
            ],
        )
