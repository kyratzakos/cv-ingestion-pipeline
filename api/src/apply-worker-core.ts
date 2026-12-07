import { setTimeout as sleep } from "node:timers/promises";
import { Worker, type Job, type WorkerOptions } from "bullmq";
import type { Redis } from "ioredis";
import { APPLY_ATTEMPTS, APPLY_QUEUE_NAME, advanceClock, type ApplicationJobData } from "./apply-queue.js";
import type { Db } from "./db.js";

export type Simulate = (data: ApplicationJobData) => Promise<void>;

export const MIN_DELAY_MS = 200;
export const MAX_DELAY_MS = 800;
export const FAILURE_RATE = 0.1;

export class SimulatedApplicationError extends Error {}

// Stand-in for submitting an application: waits 200–800 ms and fails 10% of the time.
// `rng` and `wait` are injectable so tests can make it deterministic.
export function createSimulator({
  rng = Math.random,
  wait = (ms: number) => sleep(ms),
}: { rng?: () => number; wait?: (ms: number) => Promise<unknown> } = {}): Simulate {
  return async () => {
    await wait(MIN_DELAY_MS + Math.floor(rng() * (MAX_DELAY_MS - MIN_DELAY_MS + 1)));
    if (rng() < FAILURE_RATE) throw new SimulatedApplicationError("simulated application failure");
  };
}

export async function processApplication(
  db: Db,
  data: ApplicationJobData,
  attempt: { number: number; max: number },
  simulate: Simulate,
): Promise<void> {
  // Guard on generation so a stale job from an earlier run never touches a re-enqueued row.
  const claimed = await db.query(
    `UPDATE applications SET status = 'processing', attempts = $3, updated_at = now()
     WHERE id = $1 AND generation = $2 AND status IN ('queued', 'processing')`,
    [data.applicationId, data.generation, attempt.number],
  );
  if (claimed.rowCount === 0) return;

  try {
    await simulate(data);
  } catch (err) {
    const final = attempt.number >= attempt.max;
    await db.query(
      `UPDATE applications SET status = $3, last_error = $4, updated_at = now()
       WHERE id = $1 AND generation = $2`,
      [data.applicationId, data.generation, final ? "failed" : "queued", String(err instanceof Error ? err.message : err)],
    );
    throw err;
  }

  await db.query(
    `UPDATE applications SET status = 'succeeded', last_error = NULL, updated_at = now()
     WHERE id = $1 AND generation = $2`,
    [data.applicationId, data.generation],
  );
}

export async function markFailed(db: Db, data: ApplicationJobData, error: string): Promise<void> {
  await db.query(
    `UPDATE applications SET status = 'failed', last_error = $3, updated_at = now()
     WHERE id = $1 AND generation = $2 AND status IN ('queued', 'processing')`,
    [data.applicationId, data.generation, error],
  );
}

export interface ApplyWorkerOptions {
  db: Db;
  connection: Redis;
  concurrency: number;
  simulate?: Simulate;
  workerOptions?: Pick<WorkerOptions, "stalledInterval" | "maxStalledCount" | "lockDuration">;
}

export function startApplyWorker({
  db,
  connection,
  concurrency,
  simulate = createSimulator(),
  workerOptions,
}: ApplyWorkerOptions): Worker<ApplicationJobData> {
  const worker = new Worker<ApplicationJobData>(
    APPLY_QUEUE_NAME,
    async (job: Job<ApplicationJobData>) => {
      await advanceClock(connection, job.opts.priority ?? 0);
      const attempt = { number: job.attemptsMade + 1, max: job.opts.attempts ?? APPLY_ATTEMPTS };
      await processApplication(db, job.data, attempt, simulate);
    },
    { connection, concurrency, ...workerOptions },
  );
  // BullMQ can fail a job without the processor finishing it (a job that stalled past
  // maxStalledCount is failed on its next pickup without running). Once the job is finally
  // failed, make sure its row is too; a no-op when the processor already marked it.
  worker.on("failed", (job, err) => {
    if (!job) return;
    void (async () => {
      if (!(await job.isFailed())) return;
      await markFailed(db, job.data, err.message);
    })().catch((e: unknown) => console.error(`could not mark application ${job.data.applicationId} failed:`, e));
  });
  return worker;
}
