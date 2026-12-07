# Title normalization rules are mirrored in Python and TypeScript

Ingest (Python) normalizes job titles, and the API (TypeScript) has to normalize a user's desired titles the same way so that matching is an exact comparison on `normalized_title`. We chose to implement the rules twice, `ingest/ingest/titles.py` and `api/src/titles.ts`, rather than calling across services or storing desired titles un-normalized. Both implementations are run against one shared fixture, `fixtures/normalization-cases.json`, by pytest and Vitest. A change to one is not done until the fixture covers it and both suites pass.

## Considered Options

- **API calls a normalization endpoint on the ingest side:** rejected. It adds a runtime dependency between a one-shot batch job and the API.
- **Normalize in SQL:** rejected. The rules are regex-heavy and much harder to test there.
