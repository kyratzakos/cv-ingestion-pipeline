import pg from "pg";
import { inject } from "vitest";

export function testPool(): pg.Pool {
  return new pg.Pool({ connectionString: inject("databaseUrl") });
}

export async function resetDb(pool: pg.Pool): Promise<void> {
  await pool.query("TRUNCATE jobs, users, preferences RESTART IDENTITY CASCADE");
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
    await pool.query(
      `INSERT INTO jobs (source_id, title, company, location_raw, posted_at, url)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        job.sourceId,
        job.title,
        job.company,
        JSON.stringify(job.location ?? "Berlin"),
        job.postedAt,
        job.url ?? `https://jobs.example.com/${job.sourceId}`,
      ],
    );
  }
}
