import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { resetDb, seedCities, seedJobs, setJobLocation, testPool } from "./helpers.js";

const pool = testPool();
const app = createApp({ pool });

beforeEach(async () => {
  await resetDb(pool);
  await seedCities(pool);
  await seedJobs(pool, [
    { sourceId: "athens", title: "Backend Engineer", company: "Initech", postedAt: "2026-10-05" },
    { sourceId: "lisbon", title: "Backend Engineer", company: "Initech", postedAt: "2026-10-04" },
    { sourceId: "remote-lisbon", title: "Backend Engineer", company: "Initech", postedAt: "2026-10-03" },
    { sourceId: "remote-anywhere", title: "Backend Engineer", company: "Initech", postedAt: "2026-10-02" },
  ]);
  await setJobLocation(pool, "athens", { city: "Athens" });
  await setJobLocation(pool, "lisbon", { city: "Lisbon" });
  await setJobLocation(pool, "remote-lisbon", { city: "Lisbon", isRemote: true });
  await setJobLocation(pool, "remote-anywhere", { city: null, isRemote: true });
});

afterAll(async () => {
  await pool.end();
});

const matchIds = async (userId: string) =>
  (await request(app).get(`/users/${userId}/matches`).expect(200)).body.items.map(
    (item: { source_id: string }) => item.source_id,
  );

describe("location preference", () => {
  it("matches jobs in the preferred city plus remote jobs anywhere", async () => {
    await request(app).post("/users/u1/preferences").send({ titles: ["backend engineer"], location: "athens" }).expect(200);

    expect(await matchIds("u1")).toEqual(["athens", "remote-lisbon", "remote-anywhere"]);
  });

  it("ignores location when no preference is set", async () => {
    await request(app).post("/users/u2/preferences").send({ titles: ["backend engineer"] }).expect(200);

    expect(await matchIds("u2")).toEqual(["athens", "lisbon", "remote-lisbon", "remote-anywhere"]);
  });

  it("echoes the saved location", async () => {
    const res = await request(app)
      .post("/users/u3/preferences")
      .send({ titles: ["backend engineer"], location: " Lisbon " })
      .expect(200);

    expect(res.body.location).toBe("Lisbon");
  });

  it("rejects a city that is not in the cities table", async () => {
    await request(app).post("/users/u5/preferences").send({ titles: ["backend engineer"], location: "Atlantis" }).expect(400);
  });

  it("stores and echoes the canonical city name", async () => {
    const res = await request(app)
      .post("/users/u6/preferences")
      .send({ titles: ["backend engineer"], location: "lisbon" })
      .expect(200);

    expect(res.body.location).toBe("Lisbon");
  });

  it("rejects a blank location", async () => {
    await request(app).post("/users/u4/preferences").send({ titles: ["backend engineer"], location: "  " }).expect(400);
  });
});
