import { Redis } from "ioredis";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { Worker } from "bullmq";
import { APPLY_ATTEMPTS, APPLY_QUEUE_NAME, LAST_KEY, VCLOCK_KEY, applicationJobId, createApplyQueue, type ApplicationJobData } from "../src/apply-queue.js";
import { processApplication, startApplyWorker, type Simulate } from "../src/apply-worker-core.js";
import { createApp } from "../src/app.js";
import { startStrandedReconciler } from "../src/stranded-reconciler.js";
import { resetDb, seedJobs, testPool, testRedisUrl } from "./helpers.js";

const pool = testPool();
const redis = new Redis(testRedisUrl(), { maxRetriesPerRequest: null });
const applyQueue = createApplyQueue(redis, { backoffMs: 10 });
const app = createApp({ pool, applyQueue });

beforeEach(async () => {
  await resetDb(pool);
  await applyQueue.obliterate({ force: true });
  await redis.del(VCLOCK_KEY, LAST_KEY);
  await seedJobs(pool, [
    { sourceId: "j1", title: "Senior Backend Engineer", company: "Initech", postedAt: "2026-10-01" },
    { sourceId: "j2", title: "Backend Engineer (m/f/d)", company: "Wayne Systems", postedAt: "2026-10-20" },
    { sourceId: "j3", title: "Product Manager", company: "Initech", postedAt: "2026-10-15" },
    { sourceId: "j4", title: "backend engineer - Remote", company: "Initech", postedAt: "2026-10-10" },
  ]);
  await request(app).post("/users/alice/preferences").send({ titles: ["backend engineer"] }).expect(200);
});

let worker: { close(): Promise<void> } | undefined;
let reconciler: { close(): Promise<void> } | undefined;

function runWorker(simulate: Simulate) {
  worker = startApplyWorker({ db: pool, connection: redis, concurrency: 5, simulate });
}

function runReconciler({ graceMs }: { graceMs: number }) {
  reconciler = startStrandedReconciler({ db: pool, queue: applyQueue, intervalMs: 50, graceMs });
}

afterEach(async () => {
  await reconciler?.close();
  reconciler = undefined;
  await worker?.close();
  worker = undefined;
});

async function getRun(runId: number) {
  return (await request(app).get(`/users/alice/apply-runs/${runId}`).expect(200)).body;
}

async function waitForRun(runId: number, done: (body: any) => boolean) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const body = await getRun(runId);
    if (done(body)) return body;
    if (Date.now() > deadline) throw new Error(`run ${runId} did not settle: ${JSON.stringify(body)}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

afterAll(async () => {
  await applyQueue.close();
  await redis.quit();
  await pool.end();
});

describe("POST /users/:id/apply-runs", () => {
  it("enqueues every current match once; a second run skips them all", async () => {
    const first = await request(app).post("/users/alice/apply-runs").expect(201);
    expect(first.body).toMatchObject({ enqueued: 3, skipped: 0 });
    expect(await applyQueue.count()).toBe(3);

    const second = await request(app).post("/users/alice/apply-runs").expect(201);
    expect(second.body).toMatchObject({ enqueued: 0, skipped: 3 });
    expect(second.body.run_id).not.toBe(first.body.run_id);
    expect(await applyQueue.count()).toBe(3);
  });
});

describe("apply worker", () => {
  it("processes every application of a run to succeeded", async () => {
    runWorker(async () => {});
    const { body } = await request(app).post("/users/alice/apply-runs").expect(201);

    const run = await waitForRun(body.run_id, (r) => r.done);

    expect(run).toMatchObject({
      run_id: body.run_id,
      enqueued: 3,
      skipped: 0,
      counts: { queued: 0, processing: 0, succeeded: 3, failed: 0 },
      attempts: 3,
    });
  });

  it("retries a failing application and succeeds on a later attempt", async () => {
    const seen = new Map<number, number>();
    runWorker(async ({ applicationId }) => {
      const n = (seen.get(applicationId) ?? 0) + 1;
      seen.set(applicationId, n);
      if (n === 1) throw new Error("flaky");
    });
    const { body } = await request(app).post("/users/alice/apply-runs").expect(201);

    const run = await waitForRun(body.run_id, (r) => r.done);

    expect(run.counts).toEqual({ queued: 0, processing: 0, succeeded: 3, failed: 0 });
    expect(run.attempts).toBe(6);
  });

  it("marks an application failed after 3 attempts; a later run re-enqueues it", async () => {
    let failing = true;
    runWorker(async () => {
      if (failing) throw new Error("always down");
    });
    const first = await request(app).post("/users/alice/apply-runs").expect(201);

    const failedRun = await waitForRun(first.body.run_id, (r) => r.done);
    expect(failedRun.counts).toEqual({ queued: 0, processing: 0, succeeded: 0, failed: 3 });
    expect(failedRun.attempts).toBe(9);

    failing = false;
    const second = await request(app).post("/users/alice/apply-runs").expect(201);
    expect(second.body).toMatchObject({ enqueued: 3, skipped: 0 });

    const retriedRun = await waitForRun(second.body.run_id, (r) => r.done);
    expect(retriedRun.counts).toEqual({ queued: 0, processing: 0, succeeded: 3, failed: 0 });

    const third = await request(app).post("/users/alice/apply-runs").expect(201);
    expect(third.body).toMatchObject({ enqueued: 0, skipped: 3 });
  });

  it("shows applications as processing while they run", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    runWorker(() => gate);
    const { body } = await request(app).post("/users/alice/apply-runs").expect(201);

    const inFlight = await waitForRun(body.run_id, (r) => r.counts.processing === 3);
    expect(inFlight.done).toBe(false);

    release();
    const run = await waitForRun(body.run_id, (r) => r.done);
    expect(run.counts.succeeded).toBe(3);
  });
});

describe("applications stranded as queued", () => {
  it("are recovered by the reconciler without a new run when the API died between the DB commit and the enqueue", async () => {
    const { body } = await request(app).post("/users/alice/apply-runs").expect(201);
    await applyQueue.obliterate({ force: true });

    runWorker(async () => {});
    runReconciler({ graceMs: 0 });

    const run = await waitForRun(body.run_id, (r) => r.done);
    expect(run.counts).toEqual({ queued: 0, processing: 0, succeeded: 3, failed: 0 });
    expect(run.attempts).toBe(3);
  });

  it("are left alone by the reconciler while still inside the grace period", async () => {
    const { body } = await request(app).post("/users/alice/apply-runs").expect(201);
    await applyQueue.obliterate({ force: true });

    runWorker(async () => {});
    runReconciler({ graceMs: 60_000 });
    await new Promise((r) => setTimeout(r, 300));

    const run = await getRun(body.run_id);
    expect(run.counts).toEqual({ queued: 3, processing: 0, succeeded: 0, failed: 0 });
  });

  it("are not re-added by the reconciler while their BullMQ job still exists", async () => {
    await request(app).post("/users/alice/apply-runs").expect(201);
    const before = (await applyQueue.getJobs(["prioritized", "waiting"])).map((j) => [j.id, j.opts.priority]);

    runReconciler({ graceMs: 0 });
    await new Promise((r) => setTimeout(r, 300));

    const after = (await applyQueue.getJobs(["prioritized", "waiting"])).map((j) => [j.id, j.opts.priority]);
    expect(after).toEqual(before);
    expect(await redis.hget(LAST_KEY, "alice")).toBe("3");
  });

  it("are marked failed when the enqueue itself throws, so the next run retries them", async () => {
    const broken = createApplyQueue(redis);
    broken.addBulk = async () => {
      throw new Error("redis down");
    };
    const brokenApp = createApp({ pool, applyQueue: broken });
    await request(brokenApp).post("/users/alice/apply-runs").expect(500);

    runWorker(async () => {});
    const retried = await request(app).post("/users/alice/apply-runs").expect(201);
    expect(retried.body).toMatchObject({ enqueued: 3, skipped: 0 });
    const run = await waitForRun(retried.body.run_id, (r) => r.done);
    expect(run.counts.succeeded).toBe(3);
    await broken.close();
  });
});

describe("applications stuck in processing", () => {
  async function stickInProcessing() {
    const { body } = await request(app).post("/users/alice/apply-runs").expect(201);
    await applyQueue.obliterate({ force: true });
    await pool.query("UPDATE applications SET status = 'processing', claim = claim + 1");
    return body.run_id as number;
  }

  it("are marked failed when their BullMQ job ended without recording an outcome, so the next run retries them", async () => {
    const runId = await stickInProcessing();
    const { rows } = await pool.query<{ id: string; generation: number }>("SELECT id, generation FROM applications");
    for (const row of rows) {
      await applyQueue.add("apply", { applicationId: Number(row.id), generation: row.generation, userId: "alice" }, {
        jobId: applicationJobId({ applicationId: Number(row.id), generation: row.generation }),
        attempts: 1,
      });
    }
    const broken = new Worker<ApplicationJobData>(
      APPLY_QUEUE_NAME,
      async () => {
        throw new Error("postgres down");
      },
      { connection: redis },
    );
    const deadline = Date.now() + 10_000;
    while ((await applyQueue.getFailedCount()) < rows.length) {
      if (Date.now() > deadline) throw new Error("jobs did not fail");
      await new Promise((r) => setTimeout(r, 25));
    }
    await broken.close();
    expect((await getRun(runId)).counts.processing).toBe(3);

    runReconciler({ graceMs: 0 });
    const run = await waitForRun(runId, (r) => r.done);
    expect(run.counts).toEqual({ queued: 0, processing: 0, succeeded: 0, failed: 3 });

    runWorker(async () => {});
    const retried = await request(app).post("/users/alice/apply-runs").expect(201);
    expect(retried.body).toMatchObject({ enqueued: 3, skipped: 0 });
    expect((await waitForRun(retried.body.run_id, (r) => r.done)).counts.succeeded).toBe(3);
  });

  it("are re-enqueued when their BullMQ job is gone", async () => {
    const runId = await stickInProcessing();

    runWorker(async () => {});
    runReconciler({ graceMs: 0 });

    const run = await waitForRun(runId, (r) => r.done);
    expect(run.counts).toEqual({ queued: 0, processing: 0, succeeded: 3, failed: 0 });
  });

  it("are left alone while their BullMQ job is still running", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    runWorker(() => gate);
    const { body } = await request(app).post("/users/alice/apply-runs").expect(201);
    await waitForRun(body.run_id, (r) => r.counts.processing === 3);

    runReconciler({ graceMs: 0 });
    await new Promise((r) => setTimeout(r, 300));
    expect((await getRun(body.run_id)).counts.processing).toBe(3);

    release();
    const run = await waitForRun(body.run_id, (r) => r.done);
    expect(run.counts).toEqual({ queued: 0, processing: 0, succeeded: 3, failed: 0 });
    expect(run.attempts).toBe(3);
  });
});

describe("failures outside the processor", () => {
  it("marks an application failed when its job stalls past the limit (e.g. its worker died)", async () => {
    const { body } = await request(app).post("/users/alice/apply-runs").expect(201);

    const dead = new Worker<ApplicationJobData>(APPLY_QUEUE_NAME, null, { connection: redis, lockDuration: 200 });
    const job = (await dead.getNextJob("dead-token"))!;
    void processApplication(pool, job.data, { number: 1, max: APPLY_ATTEMPTS }, () => new Promise(() => {}));
    await waitForRun(body.run_id, (r) => r.counts.processing === 1);

    worker = startApplyWorker({
      db: pool,
      connection: redis,
      concurrency: 5,
      simulate: async () => {},
      workerOptions: { stalledInterval: 100, maxStalledCount: 0 },
    });

    const run = await waitForRun(body.run_id, (r) => r.done);
    expect(run.counts).toEqual({ queued: 0, processing: 0, succeeded: 2, failed: 1 });
    await dead.close(true);
  });
});

describe("the same job delivered twice at once", () => {
  function deferred() {
    let settle!: (fail: boolean) => void;
    const done = new Promise<void>((resolve, reject) => {
      settle = (fail) => (fail ? reject(new Error("simulated application failure")) : resolve());
    });
    return { done, succeed: () => settle(false), fail: () => settle(true) };
  }

  async function overlap() {
    await request(app).post("/users/alice/apply-runs").expect(201);
    await applyQueue.obliterate({ force: true });
    const { rows } = await pool.query<{ id: string; generation: number; user_id: string }>(
      "SELECT id, generation, user_id FROM applications ORDER BY id LIMIT 1",
    );
    const data: ApplicationJobData = { applicationId: Number(rows[0].id), generation: rows[0].generation, userId: rows[0].user_id };
    const first = deferred();
    const second = deferred();
    const attempt = { number: 1, max: APPLY_ATTEMPTS };
    const a = processApplication(pool, data, attempt, () => first.done);
    await new Promise((r) => setTimeout(r, 50));
    const b = processApplication(pool, data, attempt, () => second.done);
    await new Promise((r) => setTimeout(r, 50));
    const status = async () =>
      (await pool.query<{ status: string }>("SELECT status FROM applications WHERE id = $1", [data.applicationId])).rows[0].status;
    return { first, second, a, b, status };
  }

  it("keeps succeeded when the later execution fails afterwards", async () => {
    const { first, second, a, b, status } = await overlap();
    first.succeed();
    await a;
    second.fail();
    await expect(b).resolves.toBeUndefined();
    expect(await status()).toBe("succeeded");
  });

  it("keeps succeeded when the earlier execution succeeds after the later one failed", async () => {
    const { first, second, a, b, status } = await overlap();
    second.fail();
    await expect(b).rejects.toThrow("simulated application failure");
    expect(await status()).toBe("queued");
    first.succeed();
    await a;
    expect(await status()).toBe("succeeded");
  });

  it("ignores a failure from an execution whose claim was taken over", async () => {
    const { first, second, a, b, status } = await overlap();
    first.fail();
    await expect(a).resolves.toBeUndefined();
    expect(await status()).toBe("processing");
    second.succeed();
    await b;
    expect(await status()).toBe("succeeded");
  });
});

describe("GET /users/:id/apply-runs/:runId", () => {
  it("returns 404 for an unknown run or another user's run", async () => {
    const { body } = await request(app).post("/users/alice/apply-runs").expect(201);
    await request(app).post("/users/bob/preferences").send({ titles: ["backend engineer"] }).expect(200);

    await request(app).get(`/users/alice/apply-runs/${body.run_id + 100}`).expect(404);
    await request(app).get(`/users/bob/apply-runs/${body.run_id}`).expect(404);
  });

  it("rejects a non-numeric run id", async () => {
    await request(app).get("/users/alice/apply-runs/abc").expect(400);
  });

  it("returns 404 when starting a run for an unknown user", async () => {
    await request(app).post("/users/nobody/apply-runs").expect(404);
  });
});
