import pg from "pg";
import { inject } from "vitest";
import { normalizeTitle } from "../src/titles.js";

export function testPool(): pg.Pool {
  return new pg.Pool({ connectionString: inject("databaseUrl") });
}

export async function resetDb(pool: pg.Pool): Promise<void> {
  await pool.query("TRUNCATE jobs, users, preferences, apply_runs, applications, cities RESTART IDENTITY CASCADE");
}

export interface JobSeed {
  sourceId: string;
  title: string;
  company: string;
  postedAt: string;
  location?: unknown;
  url?: string;
}

export async function seedJobs(pool: pg.Pool, jobs: JobSeed[]): Promise<void> {
  for (const job of jobs) {
    const { normalized_title, seniority } = normalizeTitle(job.title);
    await pool.query(
      `INSERT INTO jobs (source_id, title, company, location_raw, posted_at, url, normalized_title, seniority)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        job.sourceId,
        job.title,
        job.company,
        JSON.stringify(job.location ?? "Berlin"),
        job.postedAt,
        job.url ?? `https://jobs.example.com/${job.sourceId}`,
        normalized_title,
        seniority,
      ],
    );
  }
}

export async function setJobLocation(
  pool: pg.Pool,
  sourceId: string,
  location: { city: string | null; isRemote?: boolean; lat?: number; lon?: number },
): Promise<void> {
  await pool.query("UPDATE jobs SET city = $2, is_remote = $3, lat = $4, lon = $5 WHERE source_id = $1", [
    sourceId,
    location.city,
    location.isRemote ?? false,
    location.lat ?? null,
    location.lon ?? null,
  ]);
}

export interface CitySeed {
  name: string;
  country: string;
  lat: number;
  lon: number;
}

export const KNOWN_CITIES: CitySeed[] = [
  { name: "Athens", country: "GR", lat: 37.9838, lon: 23.7275 },
  { name: "Thessaloniki", country: "GR", lat: 40.6401, lon: 22.9444 },
  { name: "Berlin", country: "DE", lat: 52.52, lon: 13.405 },
  { name: "Amsterdam", country: "NL", lat: 52.3676, lon: 4.9041 },
  { name: "Lisbon", country: "PT", lat: 38.7223, lon: -9.1393 },
  { name: "London", country: "GB", lat: 51.5072, lon: -0.1276 },
];

export async function seedCities(pool: pg.Pool, cities: CitySeed[] = KNOWN_CITIES): Promise<void> {
  for (const city of cities) {
    await pool.query("INSERT INTO cities (name, country, lat, lon) VALUES ($1, $2, $3, $4)", [
      city.name,
      city.country,
      city.lat,
      city.lon,
    ]);
  }
}

export function testRedisUrl(): string {
  return inject("redisUrl");
}
