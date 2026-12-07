CREATE TABLE jobs (
    id           BIGSERIAL PRIMARY KEY,
    source_id    TEXT NOT NULL UNIQUE,
    title        TEXT NOT NULL,
    company      TEXT NOT NULL,
    location_raw JSONB,
    posted_at    DATE,
    url          TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX jobs_company_ci_idx ON jobs (lower(btrim(company)));
CREATE INDEX jobs_posted_at_idx ON jobs (posted_at DESC NULLS LAST, id DESC);

CREATE TABLE users (
    id         TEXT PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE preferences (
    user_id    TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    titles     TEXT[] NOT NULL DEFAULT '{}',
    companies  TEXT[] NOT NULL DEFAULT '{}',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE jobs ADD COLUMN posted_at_estimated BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE rejected_jobs (
    id         BIGSERIAL PRIMARY KEY,
    source_id  TEXT,
    reason     TEXT NOT NULL,
    raw        JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX rejected_jobs_raw_reason_idx ON rejected_jobs (md5(raw::text), reason);

ALTER TABLE jobs ADD COLUMN normalized_title TEXT NOT NULL;
ALTER TABLE jobs ADD COLUMN seniority TEXT
    CHECK (seniority IN ('junior', 'mid', 'senior', 'lead', 'principal'));
CREATE INDEX jobs_normalized_title_idx ON jobs (normalized_title);

ALTER TABLE preferences ADD COLUMN normalized_titles TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE preferences ADD COLUMN seniority TEXT
    CHECK (seniority IN ('junior', 'mid', 'senior', 'lead', 'principal'));

ALTER TABLE jobs
    ADD COLUMN city      TEXT,
    ADD COLUMN country   TEXT,
    ADD COLUMN is_remote BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN lat       DOUBLE PRECISION,
    ADD COLUMN lon       DOUBLE PRECISION;

CREATE INDEX jobs_city_ci_idx ON jobs (lower(city));

ALTER TABLE preferences ADD COLUMN location TEXT;

CREATE TABLE apply_runs (
    id         BIGSERIAL PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    matched    INT NOT NULL,
    enqueued   INT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE applications (
    id         BIGSERIAL PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    job_id     BIGINT NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
    run_id     BIGINT NOT NULL REFERENCES apply_runs (id) ON DELETE CASCADE,
    status     TEXT NOT NULL CHECK (status IN ('queued', 'processing', 'succeeded', 'failed')),
    attempts   INT NOT NULL DEFAULT 0,
    claim      INT NOT NULL DEFAULT 0,
    generation INT NOT NULL DEFAULT 1,
    last_error TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, job_id)
);

CREATE INDEX applications_run_id_idx ON applications (run_id);

ALTER TABLE preferences ADD COLUMN radius_km DOUBLE PRECISION CHECK (radius_km > 0);

CREATE FUNCTION haversine_km(lat1 DOUBLE PRECISION, lon1 DOUBLE PRECISION,
                             lat2 DOUBLE PRECISION, lon2 DOUBLE PRECISION)
RETURNS DOUBLE PRECISION
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN 2 * 6371 * asin(sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2)
    + cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lon2 - lon1) / 2), 2)
));

ALTER TABLE jobs ADD COLUMN merged_source_ids TEXT[] NOT NULL DEFAULT '{}';

CREATE TABLE cities (
    name    TEXT PRIMARY KEY,
    country TEXT NOT NULL,
    lat     DOUBLE PRECISION NOT NULL,
    lon     DOUBLE PRECISION NOT NULL
);

CREATE UNIQUE INDEX cities_name_ci_idx ON cities (lower(name));
