import { setTimeout as sleep } from "node:timers/promises";
import { Worker, type Job, type WorkerOptions } from "bullmq";
import type { Redis } from "ioredis";
import { sqlStatus, type ApplicationStatus } from "./application-status.js";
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

const IS_ACTIVE = `status IN (${sqlStatus("queued")}, ${sqlStatus("processing")})`;

// Every write is guarded on generation so a stale job from an earlier run never touches a
// re-enqueued row. `values` become $3, $4, …; `condition` narrows the WHERE further.
// Returns the number of rows updated.
async function updateApplication(
  db: Db,
  data: ApplicationJobData,
  set: string,
  values: unknown[] = [],
  condition?: string,
): Promise<number> {
  const { rowCount } = await db.query(
    `UPDATE applications SET ${set}, updated_at = now()
     WHERE id = $1 AND generation = $2${condition ? ` AND ${condition}` : ""}`,
    [data.applicationId, data.generation, ...values],
  );
  return rowCount ?? 0;
}

export async function processApplication(
  db: Db,
  data: ApplicationJobData,
  attempt: { number: number; max: number },
  simulate: Simulate,
): Promise<void> {
  const claimed = await updateApplication(db, data, `status = ${sqlStatus("processing")}, attempts = $3`, [attempt.number], IS_ACTIVE);
  if (claimed === 0) return;

  try {
    await simulate(data);
  } catch (err) {
    const next: ApplicationStatus = attempt.number >= attempt.max ? "failed" : "queued";
    await updateApplication(db, data, "status = $3, last_error = $4", [next, String(err instanceof Error ? err.message : err)]);
    throw err;
  }

  await updateApplication(db, data, `status = ${sqlStatus("succeeded")}, last_error = NULL`);
}

export async function markFailed(db: Db, data: ApplicationJobData, error: string): Promise<void> {
  await updateApplication(db, data, `status = ${sqlStatus("failed")}, last_error = $3`, [error], IS_ACTIVE);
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
