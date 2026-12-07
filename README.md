# cv-ingestion-pipeline

A service that ingests messy job postings, matches them to user preferences and queues application runs fairly between users.

- **ingest** (Python): one-shot worker. Loads `jobs.json`, validates, normalizes titles and locations, deduplicates and writes to Postgres. Broken records are logged and stored in `rejected_jobs`.
- **api** (Node.js, Express, TypeScript): preferences, paginated matches and apply-runs.
- **apply-worker** (Node.js, BullMQ): processes queued applications from Redis.
- **postgres** and **redis**.

## Running it

```sh
docker compose up --build
```

Postgres starts and loads `db/schema.sql`, ingest runs once and exits, then the api and apply-worker start. Ingest ends with a summary line:

```
ingest done: read=5000 rejected=141 stored=3684 merged=1175
```

The API listens on `http://localhost:3000`. The schema is applied only when the Postgres volume is created (there are no migrations), so after a schema change run `docker compose down -v` to start fresh. Re-running ingest against an existing database is safe: inserts are `ON CONFLICT DO NOTHING`.

### Configuration

All variables are optional. See `.env.example`.

| Variable | Default | Purpose |
|---|---|---|
| `API_PORT`, `POSTGRES_PORT`, `REDIS_PORT` | 3000, 5432, 6379 | Host ports, if the defaults are taken |
| `INGEST_REFERENCE_DATE` | 2026-11-03 | `YYYY-MM-DD` date that relative dates ("3 days ago") are resolved against. Keep it fixed: re-runs are only idempotent against the same reference date. An invalid value aborts ingest. |
| `APPLY_CONCURRENCY` | 5 | Applications the apply-worker processes in parallel |
| `APPLY_RECONCILE_INTERVAL_MS` | 30000 | How often the apply-worker looks for stranded `queued` or `processing` applications |
| `APPLY_RECONCILE_GRACE_MS` | 60000 | How long since its last update a `queued` or `processing` row must be before it counts as stranded |

### Example calls

```sh
# Save preferences. titles and/or companies are required; seniority, location and radius_km are optional.
curl -X POST localhost:3000/users/alice/preferences -H 'content-type: application/json' \
  -d '{"titles":["Backend Engineer"],"seniority":"senior","location":"Athens","radius_km":600}'

# Matches, newest first. page defaults to 1, limit to 20 (max 100).
curl 'localhost:3000/users/alice/matches?page=1&limit=10'

# Queue an application for every current match. Returns {"run_id","enqueued","skipped"}.
curl -X POST localhost:3000/users/alice/apply-runs

# Progress of a run: counts per status, total attempts, done.
curl localhost:3000/users/alice/apply-runs/1
```

Calling `apply-runs` twice in a row enqueues nothing the second time (`"enqueued":0,"skipped":N`).

### Tests

```sh
# Python ingest tests (pure, no database), run in the ingest image
docker compose run --rm --no-deps --build ingest pytest -q

# API tests (Vitest + supertest). Needs Docker: Testcontainers starts a throwaway Postgres and Redis.
cd api && npm ci && npm test
npx tsc --noEmit   # typecheck
```

There are 112 pytest and 91 Vitest tests. The API tests run against a real Postgres with the real schema, and the queue tests against a real Redis and BullMQ worker, with the 200–800 ms delay and the failure rate injected so they are deterministic.

## Design decisions

### Broken records

A record is rejected (logged with its reason and stored in `rejected_jobs` together with the raw JSON) when it is not an object, when `id`, `title` or `company` is missing, blank or not a string, when `posted_at` is missing, unparseable, an impossible date or a relative date too far back to represent (`"1000000 days ago"`), when `url` is not a string or cannot be parsed, or when no usable location can be found (see below). `id` is checked first, then `posted_at`, so a record with several faults is reported under the first of those. A bad value in one record never stops the run: it only rejects that record. Rejects are deduplicated on the raw record plus reason, so re-running ingest does not duplicate them. On the provided dataset, 141 of 5,000 records are rejected.

### Relative dates

`today`, `yesterday`, `N days/weeks/months ago`, `a week/month ago` and `last week/month` are resolved against `INGEST_REFERENCE_DATE` (compose default `2026-11-03`, the day after the newest real date in `jobs.json`; the day of the run if unset outside compose). These rows get `posted_at_estimated = true`, so callers can tell a real date from an estimate. A relative date only makes sense against when the data was exported; we don't know that, so the reference date is a setting rather than hidden in the code.

Re-running ingest is idempotent only while the reference date stays fixed. On a different reference date, relative dates shift, postings can land in different 7-day dedup windows, and a posting merged away in the first run can survive the second and be inserted as a duplicate (inserts are `ON CONFLICT (source_id) DO NOTHING`, so the earlier survivor is not updated either). That is why compose pins a default.

### Locations

Locations come as strings (`"Berlin"`, `"Athens, GR"`), objects (`{"city": ...}`), `Remote (City)`, or junk such as numbers. They are resolved against a small static table of the six cities in the dataset, which also gives country and coordinates. Ingest also writes that table to `cities`, which the API uses to validate a preferred location and as the radius origin. When the field is unusable we try to recover from the title: a `[City]` tag gives the city, and a remote marker (`- Remote`, `(100% Remote)`) makes the job remote with no city. If the field and a title tag disagree, the field wins and a warning is logged. A record with no city and no remote marker is rejected. `Remote (UnknownCity)` counts as unusable.

### Title normalization

Rule-based, with no LLM. Titles are lowercased, then gender tags (`(m/f/d)`), work-mode noise (`- Remote`, `(Hybrid)`), bracket tags, `urgent` and `!` are stripped. Seniority words (`jr`, `junior`, `mid`, `sr`, `senior`, `lead`, `principal`) are pulled into a separate `seniority` field, and `eng`/`dev` are expanded. `Sr. Backend Eng (m/f/d)` and `Senior Backend Engineer – Remote` both become `backend engineer` with seniority `senior`.

The API normalizes the user's desired titles with the same rules, ported to TypeScript (`api/src/titles.ts`). To stop the two copies drifting, both are tested against one shared fixture, `fixtures/normalization-cases.json`.

### Deduplication

Two postings are the same position when they share company (trimmed, case-insensitive), normalized title, seniority and city, and were posted within 7 days of the earliest posting in the group. The window is anchored on the first posting, not chained, so a weekly repost doesn't merge forever. Postings with the same URL (ignoring query string, fragment, trailing slash and scheme/host case) are always merged, whatever their date or title. The earliest posting survives. It records the merged ids in `merged_source_ids` and is remote if any member was. On the dataset, 1,175 postings merge away and 3,684 jobs are stored.

Dedup runs in ingest, so matching searches the smaller table. The `stored=` count in the summary is attempted inserts, not rows actually written on a re-run.

### Matching

Preferences need at least one of `titles` or `companies`. Location alone would match thousands of rows and is rejected. Every given filter must match (AND):

- **titles**: exact match on normalized title against any desired title. `backend` does not match `backend engineer`. Seniority in a desired title is stripped, so `Senior Backend Engineer` matches every seniority. To filter by level, use the explicit `seniority` field.
- **companies**: case-insensitive, trimmed.
- **location**: a job matches if it is remote, in that city, or, when `radius_km` is set, within that distance (haversine, in SQL). The user's origin comes from the `cities` table, which ingest fills from its static city table. A `location` that is not in `cities` is rejected with 400, and the stored location is the canonical city name.

Results are ordered by `posted_at` newest first, paginated with `page`/`limit` and returned with a `total`.

### Apply-runs, idempotency and retries

`POST /users/:id/apply-runs` runs one SQL statement that creates an `apply_runs` row and upserts an `applications` row per current match, unique on `(user_id, job_id)`. Pairs that are already queued, processing or succeeded are skipped, so calling it twice never applies twice, even concurrently. Pairs that previously failed are moved to the new run and re-enqueued with an incremented `generation`. The BullMQ job id is `app-<applicationId>-g<generation>`, so BullMQ itself also refuses duplicates, and a stale job from an earlier generation can't overwrite a newer one.

The worker simulates each application with a 200–800 ms delay and a 10% failure rate. Failures retry up to 3 attempts with exponential backoff (1 s, 2 s). After the last attempt the application is marked `failed` and a later run picks it up. This also happens when BullMQ fails a job without the processor finishing it (a job that stalled past `maxStalledCount` because its worker died): the worker's `failed` handler marks the row `failed`, and is a no-op when the processor already did. If enqueueing to Redis fails, the run's rows are marked failed for the same reason. The API's Redis client fails fast rather than queueing commands until Redis returns, so this happens within the request instead of hanging it. Connection errors from Postgres or Redis are logged rather than crashing the process, and compose restarts `api` and `apply-worker` (`restart: unless-stopped`) if they do exit. If the API dies between committing the rows and enqueueing them, the rows stay `queued` with no BullMQ job behind them. A reconciler in the apply-worker recovers them without any user action: every `APPLY_RECONCILE_INTERVAL_MS` it takes `queued` and `processing` rows not updated for `APPLY_RECONCILE_GRACE_MS` and checks their job `app-<applicationId>-g<generation>` in Redis. Missing jobs are enqueued through the normal path, so they get fair-queue priorities. A job that already ended (failed or completed) while its row never got an outcome, for example because Postgres was down for the final write and for the `failed` handler, has its row marked `failed`, so a later run picks it up. Rows whose job is still waiting, delayed or running are left alone. Deterministic job ids make a re-add of a job that does exist a no-op, and the generation guard makes a stale one harmless.

### Fair queueing

Fair queueing is start-time fair queuing on plain BullMQ priorities (lower runs first), driven by a virtual clock:

- `applications:vclock` is the priority of the most recently started job. When the worker starts a job it raises the clock to that job's priority (`max(vclock, priority)`, one Lua call).
- `applications:last` is a hash holding the last priority handed to each user.
- On enqueue, one Lua script computes `start = max(vclock, last[user])`, gives the batch priorities `start+1 … start+n` and sets `last[user] = start+n`, atomically.

A newcomer therefore slots in at the current clock instead of at 1, and a user's next batch continues after their own previous one. If user A has 500 queued and 20 have started, user B's 5 get priorities 21–25 and run next. If A has 10 left at 491–500 when B enqueues 500, B gets 491–990, so the two take turns and A's last 10 finish within about 20 jobs. Retries keep their original priority (BullMQ's default), so a retry does not lose its turn. When the queue is empty (nothing waiting, prioritized, active or delayed, and no reservation still being added) the script resets the clock and the per-user hash before assigning. All users in one enqueue are reserved in a single script call. A short-lived `applications:pending` counter covers jobs that are reserved but not yet added, so neither a multi-user batch (the reconciler) nor two concurrent apply-runs can reset the clock under each other. This needs no BullMQ Pro groups.

Observed end to end: one user had 1,145 applications queued. A second user enqueued 3 a few seconds later, and their run finished while the first user still had 1,111 queued. Tests (`api/test/fair-queue.test.ts`) check both directions against a real worker: 5 jobs arriving behind a 500-job backlog, and an older user's last 10 jobs when another user then enqueues 500.

## Trade-offs

- **Fairness is virtual-clock based, not strict round-robin.** Ordering is fair to within the worker concurrency (`APPLY_CONCURRENCY`), since the clock moves when jobs start, not per user turn. The clock only grows between resets, which happen only when the queue is completely empty. BullMQ caps priority at 2^21: past that, priorities are clamped (and a warning is logged), so a long-lived deployment that never drains would need periodic rebasing. Prioritized inserts are $O(log n)$ rather than $O(1)$.
- **Static city table.** Six cities cover this dataset. Real data needs a geocoder or gazetteer. Users can only pick one of these cities as their location, and the API only knows them once ingest has run.
- **Exact title matching.** Predictable and index-friendly, but `backend` does not find `backend engineer`. Fuzzy matching was left out on purpose: it is easy to add badly.
- **Title rules exist twice** (Python and TypeScript). The shared fixture keeps them in sync, but it is still duplication.
- **Ingest is one batch.** The whole file is loaded into memory and deduplicated against itself, not against what is already in the database. That is fine for 5,000 records, but not for a continuous feed.
- **No migrations.** One schema file, re-created with `down -v`.
- **OFFSET pagination**, which gets slower on deep pages and can shift if new jobs arrive between pages.

## With more time

- Authentication: right now any caller can act as any user id.
- Deduplicate incrementally against the database, so ingest can run on a stream or a schedule.
- A real geocoder and a proper location model (countries, multiple cities, hybrid).
- Fuzzy or synonym title matching (e.g. trigram similarity) with ranking, plus keyset pagination.
- Rebase the virtual clock periodically on a queue that never drains, or move to per-user group queues (BullMQ Pro groups or one queue per user with a round-robin dispatcher) for strict fairness.
- A transactional outbox instead of the stranded-row reconciler, so a crash between commit and enqueue costs nothing rather than up to grace + interval of delay.
- Migrations (e.g. node-pg-migrate or Alembic), structured logging and metrics (queue depth per user, reject reasons), and an OpenAPI spec.

## Where AI was used

The implementation of the above repo was built with Claude Code (Opus 5.5 on High and Medium): stress-testing the plan, breaking it into tickets, parallel implementer agents writing code and tests ticket by ticket (test-first). 

I chose the design decisions above, reviewed every ticket and committed each one manually.

### Skills

Skills I used while building this repo. Most of them come from Matt's Pocock skill repo.

- /grilling — stress-tests a plan or design by questioning it hard before any code is written.
- /to-tickets — turns an agreed plan into tickets as markdown files under `.scratch/<feature>/`.
- /triage — sorts those tickets with the status labels (`needs-triage`, `ready-for-agent`, and so on).
- /implement-spec — implements a ticket or spec, test-first.

Work Type Breakdown (source /team-onboarding):
  
- Plan Design 50%
- Improve Quality 50%
