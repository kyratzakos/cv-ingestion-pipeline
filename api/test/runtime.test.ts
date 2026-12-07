import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { shutdownOnce } from "../src/runtime.js";
import { testPool } from "./helpers.js";

const pool = testPool();

afterAll(async () => {
  await pool.end();
});

describe("shutdown", () => {
  it("runs every closer once even when signalled twice", async () => {
    const calls: string[] = [];
    const shutdown = shutdownOnce([
      async () => {
        calls.push("server");
      },
      async () => {
        calls.push("pool");
      },
    ]);

    await Promise.all([shutdown(), shutdown()]);
    await shutdown();

    expect(calls).toEqual(["server", "pool"]);
  });

  it("keeps closing the rest when one closer fails", async () => {
    const calls: string[] = [];
    const shutdown = shutdownOnce([
      async () => {
        throw new Error("ERR_SERVER_NOT_RUNNING");
      },
      async () => {
        calls.push("redis");
      },
      async () => {
        calls.push("pool");
      },
    ]);

    await expect(shutdown()).resolves.toBeUndefined();
    expect(calls).toEqual(["redis", "pool"]);
  });
});

describe("request body errors", () => {
  const app = createApp({ pool });

  it("returns 413 for a body over the size limit", async () => {
    const titles = Array.from({ length: 20_000 }, (_, i) => `backend engineer ${i}`);
    const res = await request(app).post("/users/alice/preferences").send({ titles }).expect(413);
    expect(res.body).toEqual({ error: "request entity too large" });
  });

  it("returns 415 for an unsupported charset", async () => {
    await request(app)
      .post("/users/alice/preferences")
      .set("Content-Type", "application/json; charset=klingon")
      .send('{"titles":["backend engineer"]}')
      .expect(415);
  });

  it("still returns 400 for malformed JSON", async () => {
    const res = await request(app)
      .post("/users/alice/preferences")
      .set("Content-Type", "application/json")
      .send("{not json")
      .expect(400);
    expect(res.body).toEqual({ error: "invalid JSON body" });
  });
});
