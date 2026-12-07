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
  const queue = new Queue<ApplicationJobData>(APPLY_QUEUE_NAME, {
    connection,
    defaultJobOptions: {
      attempts: APPLY_ATTEMPTS,
      backoff: { type: "exponential", delay: backoffMs },
      removeOnComplete: { count: 10_000 },
      removeOnFail: { count: 10_000 },
    },
  });
  queue.on("error", (err) => console.error("apply queue error:", err.message));
  return queue;
}

export function applicationJobId({ applicationId, generation }: Pick<ApplicationJobData, "applicationId" | "generation">): string {
  return `app-${applicationId}-g${generation}`;
}

export const MAX_PRIORITY = 2_097_152;
export const VCLOCK_KEY = `${APPLY_QUEUE_NAME}:vclock`;
export const LAST_KEY = `${APPLY_QUEUE_NAME}:last`;

export const PENDING_KEY = `${APPLY_QUEUE_NAME}:pending`;
export const PENDING_TTL_MS = 30_000;

const RESERVE_SCRIPT = `
  local busy = redis.call('LLEN', KEYS[3]) + redis.call('LLEN', KEYS[4]) + redis.call('ZCARD', KEYS[5])
             + redis.call('LLEN', KEYS[6]) + redis.call('ZCARD', KEYS[7]) + tonumber(redis.call('GET', KEYS[8]) or '0')
  if busy == 0 then redis.call('DEL', KEYS[1], KEYS[2]) end
  local clock = tonumber(redis.call('GET', KEYS[1]) or '0')
  local max = tonumber(ARGV[1])
  local starts = {}
  local total = 0
  for i = 3, #ARGV, 2 do
    local count = tonumber(ARGV[i + 1])
    local start = math.max(clock, tonumber(redis.call('HGET', KEYS[2], ARGV[i]) or '0'))
    redis.call('HSET', KEYS[2], ARGV[i], math.min(start + count, max))
    starts[#starts + 1] = start
    total = total + count
  end
  redis.call('INCRBY', KEYS[8], total)
  redis.call('PEXPIRE', KEYS[8], ARGV[2])
  return starts`;

const RELEASE_SCRIPT = `
  if redis.call('DECRBY', KEYS[1], ARGV[1]) <= 0 then redis.call('DEL', KEYS[1]) end`;

const ADVANCE_SCRIPT = `
  local p = tonumber(ARGV[1])
  if p > tonumber(redis.call('GET', KEYS[1]) or '0') then redis.call('SET', KEYS[1], p) end`;

type RedisLike = Pick<Redis, "eval">;

export async function advanceClock(redis: RedisLike, priority: number): Promise<void> {
  await redis.eval(ADVANCE_SCRIPT, 1, VCLOCK_KEY, priority);
}

function groupByUser(applications: ApplicationJobData[]): Map<string, ApplicationJobData[]> {
  const byUser = new Map<string, ApplicationJobData[]>();
  for (const a of applications) {
    const list = byUser.get(a.userId);
    if (list) list.push(a);
    else byUser.set(a.userId, [a]);
  }
  return byUser;
}

export async function enqueueApplications(queue: ApplyQueue, applications: ApplicationJobData[]): Promise<void> {
  if (applications.length === 0) return;
  const redis = (await queue.client) as unknown as RedisLike;
  const k = queue.keys;
  const byUser = [...groupByUser(applications)];

  const starts = (await redis.eval(
    RESERVE_SCRIPT,
    8,
    VCLOCK_KEY,
    LAST_KEY,
    k.wait,
    k.paused,
    k.prioritized,
    k.active,
    k.delayed,
    PENDING_KEY,
    MAX_PRIORITY,
    PENDING_TTL_MS,
    ...byUser.flatMap(([userId, userApps]) => [userId, userApps.length]),
  )) as number[];

  const jobs: { name: string; data: ApplicationJobData; opts: { jobId: string; priority: number } }[] = [];
  byUser.forEach(([, userApps], u) => {
    const start = Number(starts[u]);
    if (start + userApps.length > MAX_PRIORITY) {
      console.warn(`apply queue: priorities clamped at ${MAX_PRIORITY}; the virtual clock only resets when the queue drains`);
    }
    userApps.forEach((data, i) =>
      jobs.push({ name: "apply", data, opts: { jobId: applicationJobId(data), priority: Math.min(start + i + 1, MAX_PRIORITY) } }),
    );
  });

  try {
    await queue.addBulk(jobs);
  } finally {
    await redis.eval(RELEASE_SCRIPT, 1, PENDING_KEY, applications.length);
  }
}
