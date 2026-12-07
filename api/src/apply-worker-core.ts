import { setTimeout as sleep } from "node:timers/promises";
import { Worker, type Job, type WorkerOptions } from "bullmq";
import type { Redis } from "ioredis";
import { ACTIVE_STATUSES, type ApplicationStatus } from "./application-status.js";
import { APPLY_ATTEMPTS, APPLY_QUEUE_NAME, advanceClock, type ApplicationJobData } from "./apply-queue.js";
import type { Db } from "./db.js";

export type Simulate = (data: ApplicationJobData) => Promise<void>;

export const MIN_DELAY_MS = 200;
export const MAX_DELAY_MS = 800;
export const FAILURE_RATE = 0.1;

export class SimulatedApplicationError extends Error {}

export function createSimulator({
  rng = Math.random,
  wait = (ms: number) => sleep(ms),
}: { rng?: () => number; wait?: (ms: number) => Promise<unknown> } = {}): Simulate {
  return async () => {
    await wait(MIN_DELAY_MS + Math.floor(rng() * (MAX_DELAY_MS - MIN_DELAY_MS + 1)));
    if (rng() < FAILURE_RATE) throw new SimulatedApplicationError("simulated application failure");
  };
}

type Guard = { kind: "active" } | { kind: "claim"; claim: number };

async function updateApplication(
  db: Db,
  data: ApplicationJobData,
  status: ApplicationStatus,
  set: string,
  values: unknown[],
  guard: Guard,
): Promise<number | undefined> {
  const params: unknown[] = [data.applicationId, data.generation, status, ...values];
  let where: string;
  if (guard.kind === "active") {
    params.push(ACTIVE_STATUSES);
    where = `status = ANY($${params.length}::text[])`;
  } else {
    params.push("processing", guard.claim);
    where = `status = $${params.length - 1} AND claim = $${params.length}`;
  }
  const { rows } = await db.query<{ claim: number }>(
    `UPDATE applications SET status = $3, ${set}, updated_at = now()
     WHERE id = $1 AND generation = $2 AND ${where}
     RETURNING claim`,
    params,
  );
  return rows[0]?.claim;
}

export async function processApplication(
  db: Db,
  data: ApplicationJobData,
  attempt: { number: number; max: number },
  simulate: Simulate,
): Promise<void> {
  const claim = await updateApplication(db, data, "processing", "attempts = $4, claim = claim + 1", [attempt.number], {
    kind: "active",
  });
  if (claim === undefined) return;

  try {
    await simulate(data);
  } catch (err) {
    const next: ApplicationStatus = attempt.number >= attempt.max ? "failed" : "queued";
    const message = String(err instanceof Error ? err.message : err);
    const owned = await updateApplication(db, data, next, "last_error = $4", [message], { kind: "claim", claim });
    if (owned === undefined) return;
    throw err;
  }

  await updateApplication(db, data, "succeeded", "last_error = NULL", [], { kind: "active" });
}

export async function markFailed(db: Db, data: ApplicationJobData, error: string): Promise<void> {
  await updateApplication(db, data, "failed", "last_error = $4", [error], { kind: "active" });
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
  worker.on("error", (err) => console.error("apply worker error:", err.message));
  worker.on("failed", (job, err) => {
    if (!job) return;
    void (async () => {
      if (!(await job.isFailed())) return;
      await markFailed(db, job.data, err.message);
    })().catch((e: unknown) => console.error(`could not mark application ${job.data.applicationId} failed:`, e));
  });
  return worker;
}
