import type { Redis } from "ioredis";
import { applicationJobId, enqueueApplications, type ApplicationJobData, type ApplyQueue } from "./apply-queue.js";
import { ACTIVE_STATUSES } from "./application-status.js";
import { markFailed } from "./apply-worker-core.js";
import type { Db } from "./db.js";

export const DEFAULT_RECONCILE_INTERVAL_MS = 30_000;
export const DEFAULT_RECONCILE_GRACE_MS = 60_000;
const BATCH_SIZE = 500;
const ENDED_WITHOUT_OUTCOME = "job ended without recording an outcome";

type JobState = "missing" | "ended" | "pending";

async function jobStates(queue: ApplyQueue, rows: ApplicationJobData[]): Promise<JobState[]> {
  const redis = (await queue.client) as unknown as Redis;
  const pipeline = redis.pipeline();
  for (const row of rows) {
    const id = applicationJobId(row);
    pipeline.exists(queue.toKey(id));
    pipeline.zscore(queue.keys.failed, id);
    pipeline.zscore(queue.keys.completed, id);
  }
  const replies = (await pipeline.exec()) ?? [];
  return rows.map((_, i) => {
    const [exists, failed, completed] = replies.slice(i * 3, i * 3 + 3).map((r) => r?.[1]);
    if (exists === 0) return "missing";
    return failed !== null || completed !== null ? "ended" : "pending";
  });
}

export async function reconcileStranded(db: Db, queue: ApplyQueue, graceMs: number): Promise<number> {
  let afterId = 0;
  let recovered = 0;
  for (;;) {
    const { rows } = await db.query<ApplicationJobData>(
      `SELECT id::int AS "applicationId", generation, user_id AS "userId" FROM applications
       WHERE status = ANY($4::text[]) AND updated_at < now() - make_interval(secs => $1::double precision / 1000)
         AND id > $2
       ORDER BY id LIMIT $3`,
      [graceMs, afterId, BATCH_SIZE, ACTIVE_STATUSES],
    );
    if (rows.length === 0) return recovered;

    const states = await jobStates(queue, rows);
    const missing = rows.filter((_, i) => states[i] === "missing");
    const ended = rows.filter((_, i) => states[i] === "ended");

    await enqueueApplications(queue, missing);
    for (const row of ended) await markFailed(db, row, ENDED_WITHOUT_OUTCOME);
    recovered += missing.length + ended.length;
    afterId = rows[rows.length - 1].applicationId;
  }
}

export interface StrandedReconcilerOptions {
  db: Db;
  queue: ApplyQueue;
  intervalMs?: number;
  graceMs?: number;
  onRecovered?: (count: number) => void;
}

export function startStrandedReconciler({
  db,
  queue,
  intervalMs = DEFAULT_RECONCILE_INTERVAL_MS,
  graceMs = DEFAULT_RECONCILE_GRACE_MS,
  onRecovered,
}: StrandedReconcilerOptions): { close(): Promise<void> } {
  let timer: NodeJS.Timeout | undefined;
  let closed = false;
  let inFlight: Promise<void> = Promise.resolve();

  const tick = () => {
    inFlight = reconcileStranded(db, queue, graceMs)
      .then((count) => {
        if (count > 0) onRecovered?.(count);
      })
      .catch((err: unknown) => console.error("stranded reconciler failed:", err))
      .finally(() => {
        if (!closed) timer = setTimeout(tick, intervalMs);
      });
  };
  timer = setTimeout(tick, intervalMs);

  return {
    async close() {
      closed = true;
      clearTimeout(timer);
      await inFlight;
    },
  };
}
