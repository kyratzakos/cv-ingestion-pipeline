import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { resetDb, seedJobs, testPool } from "./helpers.js";

const pool = testPool();
const app = createApp({ pool });

beforeEach(async () => {
  await resetDb(pool);
  await seedJobs(pool, [
    { sourceId: "j1", title: "Senior Backend Engineer", company: "Initech", postedAt: "2026-10-01" },
    { sourceId: "j2", title: "Backend Engineer (m/f/d)", company: "Wayne Systems", postedAt: "2026-10-20" },
    { sourceId: "j3", title: "Product Manager", company: " initech ", postedAt: "2026-10-15" },
    { sourceId: "j4", title: "Data Scientist", company: "Initech Labs", postedAt: "2026-10-30" },
    { sourceId: "j5", title: "backend engineer - Remote", company: "Initech", postedAt: "2026-10-10" },
  ]);
});

afterAll(async () => {
  await pool.end();
});

const sourceIdOf = (item: { source_id: string }) => item.source_id;

describe("preferences -> matches", () => {
  it("matches titles case-insensitively, newest first", async () => {
    await request(app).post("/users/alice/preferences").send({ titles: ["BACKEND engineer"] }).expect(200);

    const res = await request(app).get("/users/alice/matches").expect(200);

    expect(res.body.total).toBe(3);
    expect(res.body.page).toBe(1);
    expect(res.body.limit).toBe(20);
    expect(res.body.items.map(sourceIdOf)).toEqual(["j2", "j5", "j1"]);
  });

  it("matches company exactly after trim, case-insensitively", async () => {
    await request(app).post("/users/bob/preferences").send({ companies: ["INITECH"] }).expect(200);

    const res = await request(app).get("/users/bob/matches").expect(200);

    expect(res.body.items.map(sourceIdOf)).toEqual(["j3", "j5", "j1"]);
  });

  it("ANDs title and company filters, ORs within a list", async () => {
    await request(app)
      .post("/users/carol/preferences")
      .send({ titles: ["backend engineer", "data scientist"], companies: ["Initech", "Initech Labs"] })
      .expect(200);

    const res = await request(app).get("/users/carol/matches").expect(200);

    expect(res.body.items.map(sourceIdOf)).toEqual(["j4", "j5", "j1"]);
  });

  it("replaces preferences on a second POST", async () => {
    await request(app).post("/users/dan/preferences").send({ titles: ["backend engineer"] }).expect(200);
    await request(app).post("/users/dan/preferences").send({ titles: ["product manager"] }).expect(200);

    const res = await request(app).get("/users/dan/matches").expect(200);

    expect(res.body.items.map(sourceIdOf)).toEqual(["j3"]);
  });

  it("paginates", async () => {
    await request(app).post("/users/erin/preferences").send({ titles: ["backend engineer"] }).expect(200);

    const res = await request(app).get("/users/erin/matches?page=2&limit=2").expect(200);

    expect(res.body).toMatchObject({ page: 2, limit: 2, total: 3 });
    expect(res.body.items.map(sourceIdOf)).toEqual(["j1"]);
  });

  it("caps limit at 100", async () => {
    await request(app).post("/users/erin/preferences").send({ titles: ["backend engineer"] }).expect(200);

    const res = await request(app).get("/users/erin/matches?limit=1000").expect(200);

    expect(res.body.limit).toBe(100);
  });
});

describe("title normalization and seniority", () => {
  it("normalizes the desired title and compares it exactly with the job's normalized title", async () => {
    await request(app).post("/users/fay/preferences").send({ titles: ["Senior Backend Engineer"] }).expect(200);

    const res = await request(app).get("/users/fay/matches").expect(200);

    expect(res.body.items.map(sourceIdOf)).toEqual(["j2", "j5", "j1"]);
  });

  it("does not match a partial title", async () => {
    await request(app).post("/users/fay/preferences").send({ titles: ["backend"] }).expect(200);

    const res = await request(app).get("/users/fay/matches").expect(200);

    expect(res.body.total).toBe(0);
  });

  it("filters by seniority and excludes jobs without one", async () => {
    await seedJobs(pool, [
      { sourceId: "j6", title: "Sr. Backend Eng (m/f/d)", company: "Hooli", postedAt: "2026-10-25" },
      { sourceId: "j7", title: "Jr. Backend Engineer !!!", company: "Hooli", postedAt: "2026-10-26" },
    ]);
    await request(app)
      .post("/users/gus/preferences")
      .send({ titles: ["backend engineer"], seniority: "senior" })
      .expect(200);

    const res = await request(app).get("/users/gus/matches").expect(200);

    expect(res.body.items.map(sourceIdOf)).toEqual(["j6", "j1"]);
  });

  it("rejects an unknown seniority", async () => {
    await request(app)
      .post("/users/gus/preferences")
      .send({ titles: ["backend engineer"], seniority: "rockstar" })
      .expect(400);
  });
});

describe("validation", () => {
  it("rejects preferences with neither titles nor companies", async () => {
    await request(app).post("/users/alice/preferences").send({}).expect(400);
    await request(app).post("/users/alice/preferences").send({ titles: [], companies: [] }).expect(400);
  });

  it("returns 404 for matches of an unknown user", async () => {
    await request(app).get("/users/nobody/matches").expect(404);
  });

  it("rejects a non-positive page", async () => {
    await request(app).post("/users/alice/preferences").send({ titles: ["x"] }).expect(200);
    await request(app).get("/users/alice/matches?page=0").expect(400);
  });
});
