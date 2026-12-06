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
