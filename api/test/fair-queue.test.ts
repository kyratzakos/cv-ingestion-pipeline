import { Redis } from "ioredis";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  APPLY_ATTEMPTS,
  clearOutstanding,
  createApplyQueue,
  enqueueApplications,
  outstandingCount,
  type ApplicationJobData,
} from "../src/apply-queue.js";
import { startApplyWorker, type Simulate } from "../src/apply-worker-core.js";
import { createApp } from "../src/app.js";
import { resetDb, seedJobs, testPool, testRedisUrl, type JobSeed } from "./helpers.js";

const pool = testPool();
const redis = new Redis(testRedisUrl(), { maxRetriesPerRequest: null });
const queue = createApplyQueue(redis, { backoffMs: 10 });
const app = createApp({ pool, applyQueue: queue });

beforeEach(async () => {
  await resetDb(pool);
  await queue.obliterate({ force: true });
  await clearOutstanding(redis);
});

let worker: { close(): Promise<void> } | undefined;

function runWorker(simulate: Simulate, concurrency = 5) {
  worker = startApplyWorker({ db: pool, connection: redis, concurrency, simulate });
}

afterEach(async () => {
  await worker?.close();
  worker = undefined;
});

afterAll(async () => {
  await queue.close();
  await redis.quit();
  await pool.end();
});

function jobsTitled(prefix: string, title: string, count: number): JobSeed[] {
  return Array.from({ length: count }, (_, i) => ({
    sourceId: `${prefix}${i}`,
    title,
    company: "Initech",
    postedAt: "2026-10-01",
  }));
}

async function until<T>(read: () => Promise<T>, done: (v: T) => boolean, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await read();
    if (done(v)) return v;
    if (Date.now() > deadline) throw new Error(`condition not met: ${JSON.stringify(v)}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

async function runStatus(userId: string, runId: number) {
  return (await request(app).get(`/users/${userId}/apply-runs/${runId}`).expect(200)).body;
}

function apps(userId: string, from: number, count: number, generation = 1): ApplicationJobData[] {
  return Array.from({ length: count }, (_, i) => ({ userId, applicationId: from + i, generation }));
}

async function priorities(userId: string, generation = 1): Promise<number[]> {
  const jobs = await queue.getJobs(["prioritized", "waiting", "active"]);
  return jobs
    .filter((j) => j.data.userId === userId && j.data.generation === generation)
    .map((j) => j.opts.priority ?? 0)
    .sort((a, b) => a - b);
}

describe("enqueueApplications priorities", () => {
  it("gives each application its position in the user's outstanding backlog", async () => {
    await enqueueApplications(queue, apps("alice", 1, 3));
    await enqueueApplications(queue, apps("bob", 100, 2));
    await enqueueApplications(queue, apps("alice", 10, 2));

    expect(await priorities("alice")).toEqual([1, 2, 3, 4, 5]);
    expect(await priorities("bob")).toEqual([1, 2]);
    expect(await outstandingCount(redis, "alice")).toBe(5);
    expect(await outstandingCount(redis, "bob")).toBe(2);
  });

  it("keeps the queue's retry options on prioritized jobs", async () => {
    await enqueueApplications(queue, apps("alice", 1, 1));

    const [job] = await queue.getJobs(["prioritized", "waiting"]);
    expect(job.opts).toMatchObject({ priority: 1, attempts: APPLY_ATTEMPTS, backoff: { type: "exponential", delay: 10 } });
  });
});

describe("outstanding counter", () => {
  beforeEach(async () => {
    await seedJobs(pool, jobsTitled("be", "Backend Engineer", 3));
    await request(app).post("/users/alice/preferences").send({ titles: ["backend engineer"] }).expect(200);
  });

  it("drops to zero once every application succeeds, including after retries", async () => {
    const seen = new Map<number, number>();
    runWorker(async ({ applicationId }) => {
      const n = (seen.get(applicationId) ?? 0) + 1;
      seen.set(applicationId, n);
      if (n === 1) throw new Error("flaky");
    });
    const { body } = await request(app).post("/users/alice/apply-runs").expect(201);
    expect(await outstandingCount(redis, "alice")).toBe(3);

    const run = await until(() => runStatus("alice", body.run_id), (r) => r.done);

    expect(run.counts.succeeded).toBe(3);
    expect(await until(() => outstandingCount(redis, "alice"), (n) => n === 0)).toBe(0);
  });

  it("releases on final failure and counts a failed pair again when a later run re-enqueues it", async () => {
    let failing = true;
    let release!: () => void;
    let gate: Promise<void> = Promise.resolve();
    runWorker(async () => {
      if (failing) throw new Error("always down");
      await gate;
    });
    const first = await request(app).post("/users/alice/apply-runs").expect(201);
    await until(() => runStatus("alice", first.body.run_id), (r) => r.done);
    expect(await until(() => outstandingCount(redis, "alice"), (n) => n === 0)).toBe(0);

    failing = false;
    gate = new Promise<void>((r) => (release = r));
    const second = await request(app).post("/users/alice/apply-runs").expect(201);
    expect(second.body.enqueued).toBe(3);
    expect(await outstandingCount(redis, "alice")).toBe(3);
    expect(await priorities("alice", 2)).toEqual([1, 2, 3]);

    release();
    await until(() => runStatus("alice", second.body.run_id), (r) => r.done);
    expect(await until(() => outstandingCount(redis, "alice"), (n) => n === 0)).toBe(0);
  });
});

describe("fairness between users", () => {
  it("a user with 5 applications is not stuck behind another user's 500", async () => {
    await seedJobs(pool, [...jobsTitled("be", "Backend Engineer", 500), ...jobsTitled("de", "Data Engineer", 5)]);
    await request(app).post("/users/alice/preferences").send({ titles: ["backend engineer"] }).expect(200);
    await request(app).post("/users/bob/preferences").send({ titles: ["data engineer"] }).expect(200);

    const completed: string[] = [];
    runWorker(async ({ userId }) => {
      await new Promise((r) => setTimeout(r, 2));
      completed.push(userId);
    });

    const alice = await request(app).post("/users/alice/apply-runs").expect(201);
    expect(alice.body.enqueued).toBe(500);
    await until(async () => completed.length, (n) => n >= 20);

    const aliceDoneBeforeBob = completed.length;
    const bob = await request(app).post("/users/bob/apply-runs").expect(201);
    expect(bob.body.enqueued).toBe(5);

    await until(() => runStatus("bob", bob.body.run_id), (r) => r.done);
    const aliceDoneWhenBobFinished = completed.filter((u) => u === "alice").length;

    // Without priorities bob would wait for alice's whole remaining backlog (~480 jobs).
    expect(aliceDoneWhenBobFinished - aliceDoneBeforeBob).toBeLessThan(50);
    expect(aliceDoneWhenBobFinished).toBeLessThan(450);

    await until(() => runStatus("alice", alice.body.run_id), (r) => r.done, 60_000);
  }, 90_000);
});
