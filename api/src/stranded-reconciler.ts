import type { Redis } from "ioredis";
import { applicationJobId, enqueueApplications, type ApplicationJobData, type ApplyQueue } from "./apply-queue.js";
import type { ApplicationStatus } from "./application-status.js";
import type { Db } from "./db.js";

export const DEFAULT_RECONCILE_INTERVAL_MS = 30_000;
export const DEFAULT_RECONCILE_GRACE_MS = 60_000;
const BATCH_SIZE = 500;
const STRANDED_STATUS: ApplicationStatus = "queued";

export async function reconcileStranded(db: Db, queue: ApplyQueue, graceMs: number): Promise<number> {
  const redis = (await queue.client) as unknown as Redis;
  let afterId = 0;
  let recovered = 0;
  for (;;) {
    const { rows } = await db.query<ApplicationJobData>(
      `SELECT id::int AS "applicationId", generation, user_id AS "userId" FROM applications
       WHERE status = $4 AND updated_at < now() - make_interval(secs => $1::double precision / 1000)
         AND id > $2
       ORDER BY id LIMIT $3`,
      [graceMs, afterId, BATCH_SIZE, STRANDED_STATUS],
    );
    if (rows.length === 0) return recovered;

    const pipeline = redis.pipeline();
    for (const row of rows) pipeline.exists(queue.toKey(applicationJobId(row)));
    const exists = (await pipeline.exec()) ?? [];
    const stranded = rows.filter((_, i) => exists[i]?.[1] === 0);

    await enqueueApplications(queue, stranded);
    recovered += stranded.length;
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
