from __future__ import annotations

from typing import List

import psycopg
from psycopg.types.json import Jsonb

from ingest.models import Reject

INSERT_REJECT = """
INSERT INTO rejected_jobs (source_id, reason, raw)
VALUES (%s, %s, %s)
ON CONFLICT DO NOTHING
"""


def store_rejects(conn: psycopg.Connection, rejects: List[Reject]) -> None:
    with conn.cursor() as cur:
        cur.executemany(
            INSERT_REJECT,
            [
                (
                    str(reject.source_id) if reject.source_id is not None else None,
                    reject.reason,
                    Jsonb(reject.raw),
                )
                for reject in rejects
            ],
        )
