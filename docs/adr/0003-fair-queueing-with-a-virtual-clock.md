# Fair queueing uses a virtual clock on plain BullMQ priorities

A user with 500 queued applications must not block a user with 5. We use start-time fair queuing on BullMQ's built-in priorities (lower runs first) instead of BullMQ Pro groups (paid) or one queue per user with a round-robin dispatcher (extra moving parts):

- `applications:vclock` holds the priority of the most recently **started** job. The worker raises it atomically when a job starts.
- `applications:last` is a hash of the last priority handed to each user.
- A user's batch of `n` gets `start+1 … start+n` with `start = max(vclock, last[user])`. A newcomer slots in at the current clock rather than at 1, and a user's next batch continues after their own previous one. One Lua script assigns this atomically.
- Retries keep their job's priority, so a retry does not lose its turn.

## Considered Options

- **Priority = position in the user's outstanding backlog:** the first implementation. Rejected after code review because a later large batch (priorities 1–500) could starve an earlier user's remaining tail (e.g. 491–500).

## Consequences

- Ordering is fair to within the worker concurrency (`APPLY_CONCURRENCY`), not strictly round-robin per job.
- The reset must not fire between a reservation and the `addBulk` that adds its jobs, or it wipes `last` for users just reserved. So one script call reserves every user in an enqueue, and `applications:pending` (incremented on reserve, decremented after `addBulk`, with a TTL in case the process dies in between) counts as busy.
- BullMQ caps priority at 2^21. Both keys reset when the queue is completely empty; until then priorities clamp at the cap. A long-lived deployment would need periodic rebasing.
