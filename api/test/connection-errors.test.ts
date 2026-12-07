import net from "node:net";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApplyQueue, LAST_KEY, PENDING_KEY, VCLOCK_KEY } from "../src/apply-queue.js";
import { startApplyWorker } from "../src/apply-worker-core.js";
import { createApp } from "../src/app.js";
import { createPool } from "../src/db.js";
import { createRedis } from "../src/runtime.js";
import { resetDb, seedJobs, testPool, testRedisUrl } from "./helpers.js";

const pool = testPool();

beforeEach(async () => {
  await resetDb(pool);
});

afterAll(async () => {
  await pool.end();
});

function redisProxy() {
  const target = new URL(testRedisUrl());
  const sockets = new Set<net.Socket>();
  const server = net.createServer((client) => {
    const upstream = net.connect(Number(target.port), target.hostname);
    for (const s of [client, upstream]) {
      sockets.add(s);
      s.on("error", () => {});
      s.on("close", () => sockets.delete(s));
    }
    client.pipe(upstream).pipe(client);
  });
  return {
    async start(): Promise<string> {
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      return `redis://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
    },
    cut() {
      server.close();
      for (const s of sockets) s.destroy();
    },
  };
}

describe("connection errors", () => {
  it("are logged, not thrown, by the pool, the queue and the worker", async () => {
    const db = createPool("postgresql://unused@127.0.0.1:1/none");
    const redis = createRedis(testRedisUrl(), "worker");
    const queue = createApplyQueue(redis);
    const worker = startApplyWorker({ db: pool, connection: redis, concurrency: 1, simulate: async () => {} });

    expect(() => db.emit("error", new Error("terminating connection due to administrator command"))).not.toThrow();
    expect(() => queue.emit("error", new Error("ECONNRESET"))).not.toThrow();
    expect(() => worker.emit("error", new Error("ECONNRESET"))).not.toThrow();

    await worker.close();
    await queue.close();
    await redis.quit();
    await db.end();
  });

  it("POST /users/:id/apply-runs fails fast and marks the run's rows failed when Redis is unreachable", async () => {
    const proxy = redisProxy();
    const redis = createRedis(await proxy.start(), "producer");
    const queue = createApplyQueue(redis);
    await queue.waitUntilReady();
    await redis.del(VCLOCK_KEY, LAST_KEY, PENDING_KEY);
    const app = createApp({ pool, applyQueue: queue });
    await seedJobs(pool, [{ sourceId: "j1", title: "Backend Engineer", company: "Initech", postedAt: "2026-10-01" }]);
    await request(app).post("/users/alice/preferences").send({ titles: ["backend engineer"] }).expect(200);

    proxy.cut();
    while (redis.status === "ready") await new Promise((r) => setTimeout(r, 10));

    const started = Date.now();
    await request(app).post("/users/alice/apply-runs").timeout(5_000).expect(500);
    expect(Date.now() - started).toBeLessThan(2_000);

    const { rows } = await pool.query<{ status: string }>("SELECT status FROM applications");
    expect(rows.map((r) => r.status)).toEqual(["failed"]);

    redis.disconnect();
    await queue.close().catch(() => {});
  });
});
