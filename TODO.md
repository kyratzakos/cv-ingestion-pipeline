# TODO

## Description

Build a service that ingests messy job postings, matches them to users, and queues application runs fairly. Spend 3–4 hours. We do not expect everything finished — we care more about your decisions and how you explain them.

## Context

You get [jobs.json](./jobs.json): about 5,000 synthetic job postings. Expect duplicates, inconsistent titles ("Sr. Backend Eng (m/f/d)", "Senior Backend Engineer – Remote"), mixed location formats and some broken records.

## Required

1. **Ingestion worker (Python)**

   - Load [jobs.json](./jobs.json), validate records, skip and log the broken ones.
   - Deduplicate postings (a similar position at the same company, posted within a short time window, possibly with small differences in title, date or URL), so that matching searches over fewer rows and stays fast.
   - Normalize titles with rules, no LLM calls: strip noise like gender tags, "remote", seniority abbreviations; produce a normalized_title and a seniority field.
   - Store results in PostgreSQL.

2. **API (Node.js + Express)**

   - POST `/users/:id/preferences` — desired title(s) and location.
   - GET `/users/:id/matches?page=&limit=` — jobs matching the preferences, paginated.
   - POST `/users/:id/apply-runs` — enqueue the user's current matches for "application" (simulate each with a 200–800 ms delay and a 10% random failure).

3. **Fair queueing (BullMQ + Redis)**

   A user with 500 queued jobs must not block a user with 5. Describe and implement your approach.

4. **Delivery**

   - docker compose up starts everything (Postgres, Redis, worker, API).
   - A few meaningful tests.
   - README.md: how to run it, your design decisions, trade-offs, and what you would do with more time.

## Bonus (truly optional)

- Location filter by radius in km.
- Idempotent apply-runs (calling twice does not double-apply).
- Retries with backoff for failed applications.

## Rules

- Use any libraries you like. AI assistants are allowed — note in the README where you used them. You will be asked to explain and change your code live.
