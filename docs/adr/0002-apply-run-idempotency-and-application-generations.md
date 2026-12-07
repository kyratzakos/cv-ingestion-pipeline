# Apply-run idempotency is enforced in Postgres, with a generation per re-enqueue

An application is unique per `(user_id, job_id)`. Starting an apply-run is **one SQL statement** that creates the run and upserts the user's current matches. Because concurrent runs for the same user then serialise on the `applications` rows:

- a pair that is `queued`, `processing` or `succeeded` is skipped;
- a `failed` pair is moved to the new run with `generation + 1` and enqueued again.

BullMQ job ids are deterministic per `(application, generation)` (`app-<applicationId>-g<generation>`; BullMQ forbids `:` in ids). A re-enqueued failure therefore never collides with the earlier failed job that Redis still retains.

## Consequences

- Every worker write to an application row is guarded on `id` **and** `generation`, so a stale job from an earlier generation can never overwrite a newer attempt.
- BullMQ can deliver the same job twice at once (a lost lock triggers a stalled re-delivery). Each claim therefore bumps a `claim` counter on the row. A failure or retry write applies only while the row is still `processing` under that execution's claim. A `succeeded` write applies whenever the row is still `queued` or `processing`, because the application has already been submitted by then. So a stale execution can never overwrite `succeeded` and cause a second apply.
- Rows whose enqueue throws are marked `failed`, so the next run picks them up.
- BullMQ can fail a job without the processor finishing it: a job that stalled past `maxStalledCount` is failed on its next pickup without running. The worker's `failed` event handler therefore also marks the row `failed` once the job is finally failed. When the processor already did it, this is a no-op.
- BullMQ requires `maxRetriesPerRequest: null` on a Worker's Redis connection, which makes commands wait for Redis to come back. `createRedis` takes a role. The apply-worker's connection uses that setting. The API's producer connection instead fails fast (`maxRetriesPerRequest: 1`, no offline queue), so when Redis is down `POST /apply-runs` marks its rows `failed` and returns 500 instead of hanging.
