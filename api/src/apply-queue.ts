import { Queue } from "bullmq";
import type { Redis } from "ioredis";

export const APPLY_QUEUE_NAME = "applications";
export const APPLY_ATTEMPTS = 3;
export const DEFAULT_BACKOFF_MS = 1000;

export interface ApplicationJobData {
  userId: string;
  applicationId: number;
  generation: number;
}

export type ApplyQueue = Queue<ApplicationJobData>;

export interface ApplyQueueOptions {
  backoffMs?: number;
}

export function createApplyQueue(connection: Redis, { backoffMs = DEFAULT_BACKOFF_MS }: ApplyQueueOptions = {}): ApplyQueue {
  return new Queue<ApplicationJobData>(APPLY_QUEUE_NAME, {
    connection,
    defaultJobOptions: {
      attempts: APPLY_ATTEMPTS,
      backoff: { type: "exponential", delay: backoffMs },
      removeOnComplete: { count: 10_000 },
      removeOnFail: { count: 10_000 },
    },
  });
}

// `generation` changes only when a failed application is re-enqueued, so the id stays
// deterministic per (application, generation) and never collides with an earlier run's job
// still retained in Redis.
export function applicationJobId({ applicationId, generation }: Pick<ApplicationJobData, "applicationId" | "generation">): string {
  return `app-${applicationId}-g${generation}`;
}

// The single enqueue path for apply runs.
export async function enqueueApplications(queue: ApplyQueue, applications: ApplicationJobData[]): Promise<void> {
  if (applications.length === 0) return;
  await queue.addBulk(
    applications.map((data) => ({ name: "apply", data, opts: { jobId: applicationJobId(data) } })),
  );
}
