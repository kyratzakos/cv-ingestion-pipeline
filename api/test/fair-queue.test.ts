import { Redis } from "ioredis";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  APPLY_ATTEMPTS,
  createApplyQueue,
  enqueueApplications,
  LAST_KEY,
  PENDING_KEY,
  VCLOCK_KEY,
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
  await redis.del(VCLOCK_KEY, LAST_KEY, PENDING_KEY);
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
  it("continues a user's next batch after that user's own last priority", async () => {
    await enqueueApplications(queue, apps("alice", 1, 3));
    await enqueueApplications(queue, apps("bob", 100, 2));
    await enqueueApplications(queue, apps("alice", 10, 2));

    expect(await priorities("alice")).toEqual([1, 2, 3, 4, 5]);
    expect(await priorities("bob")).toEqual([1, 2]);
  });

  it("keeps the queue's retry options on prioritized jobs", async () => {
    await enqueueApplications(queue, apps("alice", 1, 1));

    const [job] = await queue.getJobs(["prioritized", "waiting"]);
    expect(job.opts).toMatchObject({ priority: 1, attempts: APPLY_ATTEMPTS, backoff: { type: "exponential", delay: 10 } });
  });
});

describe("virtual clock", () => {
  it("restarts priorities at 1 once the queue has drained", async () => {
    await seedJobs(pool, jobsTitled("be", "Backend Engineer", 3));
    await request(app).post("/users/alice/preferences").send({ titles: ["backend engineer"] }).expect(200);
    runWorker(async () => {});
    const { body } = await request(app).post("/users/alice/apply-runs").expect(201);
    await until(() => runStatus("alice", body.run_id), (r) => r.done);
    await until(() => queue.getJobCounts("wait", "prioritized", "active", "delayed"), (c) => Object.values(c).every((n) => n === 0));
    await worker?.close();
    worker = undefined;

    await enqueueApplications(queue, apps("alice", 100, 2));
    await enqueueApplications(queue, apps("bob", 200, 2));

    expect(await priorities("alice")).toEqual([1, 2]);
    expect(await priorities("bob")).toEqual([1, 2]);
  });

  it("a retry keeps its priority and runs ahead of jobs enqueued after it", async () => {
    await seedJobs(pool, [...jobsTitled("be", "Backend Engineer", 1), ...jobsTitled("de", "Data Engineer", 20)]);
    await request(app).post("/users/alice/preferences").send({ titles: ["backend engineer"] }).expect(200);
    await request(app).post("/users/bob/preferences").send({ titles: ["data engineer"] }).expect(200);
    await request(app).post("/users/alice/apply-runs").expect(201);
    const bob = await request(app).post("/users/bob/apply-runs").expect(201);

    const completed: string[] = [];
    let aliceAttempts = 0;
    runWorker(async ({ userId }) => {
      if (userId === "alice" && ++aliceAttempts === 1) throw new Error("flaky");
      await new Promise((r) => setTimeout(r, 10));
      completed.push(userId);
    }, 1);

    await until(() => runStatus("bob", bob.body.run_id), (r) => r.done);

    expect(aliceAttempts).toBe(2);
    expect(completed.indexOf("alice")).toBeLessThan(5);
  });
});

describe("virtual clock reset on an idle queue", () => {
  it("keeps every user's reservation when one batch spans several users", async () => {
    await enqueueApplications(queue, [...apps("alice", 1, 2), ...apps("bob", 100, 2)]);
    await enqueueApplications(queue, apps("alice", 10, 2));

    expect(await priorities("alice")).toEqual([1, 2, 3, 4]);
    expect(await priorities("bob")).toEqual([1, 2]);
    expect(await redis.get(PENDING_KEY)).toBeNull();
  });

  it("does not reset while another enqueue has reserved but not yet added its jobs", async () => {
    const slow = createApplyQueue(redis);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const addBulk = slow.addBulk.bind(slow);
    slow.addBulk = async (jobs) => {
      await gate;
      return addBulk(jobs);
    };

    const alice = enqueueApplications(slow, apps("alice", 1, 2));
    await until(() => redis.get(PENDING_KEY), (v) => v === "2");
    await enqueueApplications(queue, apps("bob", 100, 2));
    release();
    await alice;
    await enqueueApplications(queue, apps("alice", 10, 2));

    expect(await priorities("alice")).toEqual([1, 2, 3, 4]);
    expect(await priorities("bob")).toEqual([1, 2]);
    expect(await redis.get(PENDING_KEY)).toBeNull();
    await slow.close();
  });

  it("releases the reservation when adding the jobs fails", async () => {
    const broken = createApplyQueue(redis);
    broken.addBulk = async () => {
      throw new Error("redis down");
    };

    await expect(enqueueApplications(broken, apps("alice", 1, 2))).rejects.toThrow("redis down");
    expect(await redis.get(PENDING_KEY)).toBeNull();
    await broken.close();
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
    const aliceDoneWhenBobFinished = completed.slice(0, completed.lastIndexOf("bob")).filter((u) => u === "alice").length;

    expect(aliceDoneWhenBobFinished - aliceDoneBeforeBob).toBeLessThan(50);
    expect(aliceDoneWhenBobFinished).toBeLessThan(450);

    await until(() => runStatus("alice", alice.body.run_id), (r) => r.done, 60_000);
  }, 90_000);

  it("an older user's last 10 jobs are not stuck behind a later user's 500", async () => {
    await seedJobs(pool, [...jobsTitled("be", "Backend Engineer", 500), ...jobsTitled("de", "Data Engineer", 500)]);
    await request(app).post("/users/alice/preferences").send({ titles: ["backend engineer"] }).expect(200);
    await request(app).post("/users/bob/preferences").send({ titles: ["data engineer"] }).expect(200);

    const completed: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let aliceStarted = 0;
    runWorker(async ({ userId }) => {
      if (userId === "alice" && ++aliceStarted > 490) await gate;
      await new Promise((r) => setTimeout(r, 2));
      completed.push(userId);
    });

    const alice = await request(app).post("/users/alice/apply-runs").expect(201);
    await until(async () => completed.length, (n) => n >= 490, 60_000);

    const bob = await request(app).post("/users/bob/apply-runs").expect(201);
    expect(bob.body.enqueued).toBe(500);
    release();

    await until(() => runStatus("bob", bob.body.run_id), (r) => r.done, 60_000);
    await until(() => runStatus("alice", alice.body.run_id), (r) => r.done);
    const afterBobArrived = completed.slice(490);
    const completionsUntilAliceDone = afterBobArrived.lastIndexOf("alice") + 1;

    expect(completionsUntilAliceDone).toBeGreaterThanOrEqual(10);
    expect(completionsUntilAliceDone).toBeLessThanOrEqual(20);
  }, 120_000);
});
