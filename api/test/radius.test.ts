import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { resetDb, seedCities, seedJobs, setJobLocation, testPool } from "./helpers.js";

const pool = testPool();
const app = createApp({ pool });

const ATHENS = { city: "Athens", lat: 37.9838, lon: 23.7275 };
const THESSALONIKI = { city: "Thessaloniki", lat: 40.6401, lon: 22.9444 };
const BERLIN = { city: "Berlin", lat: 52.52, lon: 13.405 };

beforeEach(async () => {
  await resetDb(pool);
  await seedCities(pool);
  await seedJobs(pool, [
    { sourceId: "athens", title: "Backend Engineer", company: "Initech", postedAt: "2026-10-05" },
    { sourceId: "thessaloniki", title: "Backend Engineer", company: "Initech", postedAt: "2026-10-04" },
    { sourceId: "berlin", title: "Backend Engineer", company: "Initech", postedAt: "2026-10-03" },
    { sourceId: "remote-berlin", title: "Backend Engineer", company: "Initech", postedAt: "2026-10-02" },
  ]);
  await setJobLocation(pool, "athens", ATHENS);
  await setJobLocation(pool, "thessaloniki", THESSALONIKI);
  await setJobLocation(pool, "berlin", BERLIN);
  await setJobLocation(pool, "remote-berlin", { ...BERLIN, isRemote: true });
});

afterAll(async () => {
  await pool.end();
});

const savePrefs = (userId: string, body: object) => request(app).post(`/users/${userId}/preferences`).send(body);

const matchIds = async (userId: string) =>
  (await request(app).get(`/users/${userId}/matches`).expect(200)).body.items.map(
    (item: { source_id: string }) => item.source_id,
  );

describe("radius preference", () => {
  it("includes jobs in cities within the radius", async () => {
    await savePrefs("u1", { titles: ["backend engineer"], location: "Athens", radius_km: 400 }).expect(200);

    expect(await matchIds("u1")).toEqual(["athens", "thessaloniki", "remote-berlin"]);
  });

  it("excludes jobs in cities outside the radius", async () => {
    await savePrefs("u2", { titles: ["backend engineer"], location: "Athens", radius_km: 100 }).expect(200);

    expect(await matchIds("u2")).toEqual(["athens", "remote-berlin"]);
  });

  it("keeps plain city matching when no radius is set", async () => {
    await savePrefs("u3", { titles: ["backend engineer"], location: "Athens" }).expect(200);

    expect(await matchIds("u3")).toEqual(["athens", "remote-berlin"]);
  });

  it("takes the origin from the cities table even when no job is stored in that city", async () => {
    await pool.query("DELETE FROM jobs WHERE source_id = 'athens'");
    await savePrefs("u7", { titles: ["backend engineer"], location: "Athens", radius_km: 400 }).expect(200);

    expect(await matchIds("u7")).toEqual(["thessaloniki", "remote-berlin"]);
  });

  it("echoes the saved radius", async () => {
    const res = await savePrefs("u4", { titles: ["backend engineer"], location: "Athens", radius_km: 250 }).expect(200);

    expect(res.body.radius_km).toBe(250);
  });

  it("rejects a radius without a location", async () => {
    await savePrefs("u5", { titles: ["backend engineer"], radius_km: 100 }).expect(400);
  });

  it.each([0, -5, "100"])("rejects a non-positive or non-numeric radius (%s)", async (radius_km) => {
    await savePrefs("u6", { titles: ["backend engineer"], location: "Athens", radius_km }).expect(400);
  });
});
