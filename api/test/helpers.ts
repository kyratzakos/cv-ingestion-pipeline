import pg from "pg";
import { inject } from "vitest";
import { normalizeTitle } from "../src/titles.js";

export function testPool(): pg.Pool {
  return new pg.Pool({ connectionString: inject("databaseUrl") });
}

export async function resetDb(pool: pg.Pool): Promise<void> {
  await pool.query("TRUNCATE jobs, users, preferences, apply_runs, applications RESTART IDENTITY CASCADE");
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

export function testRedisUrl(): string {
  return inject("redisUrl");
}
