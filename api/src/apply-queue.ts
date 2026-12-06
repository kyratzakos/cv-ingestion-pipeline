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

// Fair queueing: each user's not-yet-finished jobs are tracked in a Redis set (job ids, so
// removal is idempotent across retries and redeliveries). A new application gets BullMQ
// priority = its position in that user's backlog, so a newcomer's first jobs (priority 1, 2, …)
// run ahead of a large backlog's tail. BullMQ caps priority at 2^21.
export const MAX_PRIORITY = 2_097_152;
const OUTSTANDING_PREFIX = `${APPLY_QUEUE_NAME}:outstanding:`;

export function outstandingKey(userId: string): string {
  return OUTSTANDING_PREFIX + userId;
}

// Atomically: count the backlog, then add the new job ids. Returns the count before adding.
const RESERVE_SCRIPT = `
  local before = redis.call('SCARD', KEYS[1])
  redis.call('SADD', KEYS[1], unpack(ARGV))
  return before`;

type RedisLike = Pick<Redis, "eval" | "scard" | "srem" | "scan" | "del">;

export async function outstandingCount(redis: RedisLike, userId: string): Promise<number> {
  return redis.scard(outstandingKey(userId));
}

export async function releaseOutstanding(redis: RedisLike, data: ApplicationJobData): Promise<void> {
  await redis.srem(outstandingKey(data.userId), applicationJobId(data));
}

export async function clearOutstanding(redis: RedisLike): Promise<void> {
  let cursor = "0";
  do {
    const [next, keys] = await redis.scan(cursor, "MATCH", `${OUTSTANDING_PREFIX}*`, "COUNT", 1000);
    if (keys.length > 0) await redis.del(...keys);
    cursor = next;
  } while (cursor !== "0");
}

function groupByUser(applications: ApplicationJobData[]): Map<string, ApplicationJobData[]> {
  const byUser = new Map<string, ApplicationJobData[]>();
  for (const a of applications) byUser.set(a.userId, [...(byUser.get(a.userId) ?? []), a]);
  return byUser;
}

// The single enqueue path for apply runs.
export async function enqueueApplications(queue: ApplyQueue, applications: ApplicationJobData[]): Promise<void> {
  if (applications.length === 0) return;
  const redis = (await queue.client) as unknown as RedisLike;

  const jobs: { name: string; data: ApplicationJobData; opts: { jobId: string; priority: number } }[] = [];
  for (const [userId, userApps] of groupByUser(applications)) {
    const ids = userApps.map(applicationJobId);
    const before = Number(await redis.eval(RESERVE_SCRIPT, 1, outstandingKey(userId), ...ids));
    userApps.forEach((data, i) =>
      jobs.push({ name: "apply", data, opts: { jobId: ids[i], priority: Math.min(before + i + 1, MAX_PRIORITY) } }),
    );
  }

  try {
    await queue.addBulk(jobs);
  } catch (err) {
    await Promise.all(jobs.map((j) => releaseOutstanding(redis, j.data)));
    throw err;
  }
}
