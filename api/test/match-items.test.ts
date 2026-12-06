import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { resetDb, seedJobs, setJobLocation, testPool } from "./helpers.js";

const pool = testPool();
const app = createApp({ pool });

beforeEach(async () => {
  await resetDb(pool);
  await seedJobs(pool, [
    { sourceId: "messy", title: "Backend Engineer - Remote", company: "Initech", postedAt: "2026-10-05", location: 12345 },
    { sourceId: "office", title: "Backend Engineer", company: "Initech", postedAt: "2026-10-04", location: "Athens, GR" },
  ]);
  await setJobLocation(pool, "messy", { city: null, isRemote: true });
  await setJobLocation(pool, "office", { city: "Athens" });
});

afterAll(async () => {
  await pool.end();
});

describe("match items", () => {
  it("expose the normalized city and is_remote alongside the raw location", async () => {
    await request(app).post("/users/zoe/preferences").send({ titles: ["backend engineer"] }).expect(200);

    const res = await request(app).get("/users/zoe/matches").expect(200);

    expect(res.body.items).toMatchObject([
      { source_id: "messy", location: 12345, city: null, is_remote: true },
      { source_id: "office", location: "Athens, GR", city: "Athens", is_remote: false },
    ]);
  });
});
