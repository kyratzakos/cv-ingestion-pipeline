import { Redis } from "ioredis";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApplyQueue } from "../src/apply-queue.js";
import { startApplyWorker, type Simulate } from "../src/apply-worker-core.js";
import { createApp } from "../src/app.js";
import { resetDb, seedJobs, testPool, testRedisUrl } from "./helpers.js";

const pool = testPool();
const redis = new Redis(testRedisUrl(), { maxRetriesPerRequest: null });
const applyQueue = createApplyQueue(redis, { backoffMs: 10 });
const app = createApp({ pool, applyQueue });

beforeEach(async () => {
  await resetDb(pool);
  await applyQueue.obliterate({ force: true });
  await seedJobs(pool, [
    { sourceId: "j1", title: "Senior Backend Engineer", company: "Initech", postedAt: "2026-10-01" },
    { sourceId: "j2", title: "Backend Engineer (m/f/d)", company: "Wayne Systems", postedAt: "2026-10-20" },
    { sourceId: "j3", title: "Product Manager", company: "Initech", postedAt: "2026-10-15" },
    { sourceId: "j4", title: "backend engineer - Remote", company: "Initech", postedAt: "2026-10-10" },
  ]);
  await request(app).post("/users/alice/preferences").send({ titles: ["backend engineer"] }).expect(200);
});

let worker: { close(): Promise<void> } | undefined;

function runWorker(simulate: Simulate) {
  worker = startApplyWorker({ db: pool, connection: redis, concurrency: 5, simulate });
}

afterEach(async () => {
  await worker?.close();
  worker = undefined;
});

async function waitForRun(runId: number, done: (body: any) => boolean) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const res = await request(app).get(`/users/alice/apply-runs/${runId}`).expect(200);
    if (done(res.body)) return res.body;
    if (Date.now() > deadline) throw new Error(`run ${runId} did not settle: ${JSON.stringify(res.body)}`);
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
