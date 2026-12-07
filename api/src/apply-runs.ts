import { Router } from "express";
import { z } from "zod";
import { applicationJobId, enqueueApplications, type ApplicationJobData, type ApplyQueue } from "./apply-queue.js";
import { sqlStatus, type ApplicationStatus } from "./application-status.js";
import type { Db } from "./db.js";
import { MATCH_FROM_WHERE } from "./matches.js";
import { requireUser } from "./users.js";
import { parseOr400 } from "./validation.js";

export interface ApplyRunCreated {
  run_id: number;
  enqueued: number;
  skipped: number;
}

export interface ApplyRunStatus extends ApplyRunCreated {
  user_id: string;
  created_at: string;
  counts: Record<ApplicationStatus, number>;
  attempts: number;
  done: boolean;
}

// One statement, so concurrent runs for the same user serialise on the applications rows:
// a pair that is queued/processing/succeeded is left alone (skipped); a failed pair is moved
// to this run with a new generation and re-enqueued.
const START_RUN_SQL = `
  WITH new_run AS (SELECT nextval(pg_get_serial_sequence('apply_runs', 'id')) AS id),
  matched AS (SELECT j.id ${MATCH_FROM_WHERE}),
  upserted AS (
    INSERT INTO applications (user_id, job_id, run_id, status)
    SELECT $1, m.id, r.id, ${sqlStatus("queued")} FROM matched m CROSS JOIN new_run r
    ON CONFLICT (user_id, job_id) DO UPDATE
      SET run_id = EXCLUDED.run_id, status = ${sqlStatus("queued")}, attempts = 0, last_error = NULL,
          generation = applications.generation + 1, updated_at = now()
      WHERE applications.status = ${sqlStatus("failed")}
    RETURNING id, generation
  ),
  run AS (
    INSERT INTO apply_runs (id, user_id, matched, enqueued)
    SELECT r.id, $1, (SELECT count(*) FROM matched), (SELECT count(*) FROM upserted) FROM new_run r
    RETURNING id, matched, enqueued
  )
  SELECT run.id::int AS run_id, run.matched, run.enqueued,
         coalesce((SELECT json_agg(json_build_object('applicationId', id, 'generation', generation)) FROM upserted), '[]') AS applications
  FROM run`;

export async function startApplyRun(db: Db, queue: ApplyQueue, userId: string): Promise<ApplyRunCreated> {
  const { rows } = await db.query<{
    run_id: number;
    matched: number;
    enqueued: number;
    applications: Omit<ApplicationJobData, "userId">[];
  }>(START_RUN_SQL, [userId]);
  const run = rows[0];
  const applications = run.applications.map((a) => ({ ...a, userId }));

  try {
    await enqueueApplications(queue, applications);
  } catch (err) {
    // Rows we could not enqueue are marked failed so the next run picks them up again.
    await db.query(
      `UPDATE applications SET status = ${sqlStatus("failed")}, last_error = 'enqueue failed', updated_at = now()
       WHERE run_id = $1 AND status = ${sqlStatus("queued")}`,
      [run.run_id],
    );
    throw err;
  }

  await requeueStranded(db, queue, userId, run.run_id);
  return { run_id: run.run_id, enqueued: run.enqueued, skipped: run.matched - run.enqueued };
}

// Rows an earlier run committed as queued but never got into BullMQ (the API died between the
// commit and the enqueue) would otherwise be skipped forever. Job ids are deterministic, so
// re-adding one whose job does exist by the time addBulk runs is a no-op.
async function requeueStranded(db: Db, queue: ApplyQueue, userId: string, currentRunId: number): Promise<void> {
  const { rows } = await db.query<{ applicationId: number; generation: number }>(
    `SELECT id AS "applicationId", generation FROM applications
     WHERE user_id = $1 AND status = ${sqlStatus("queued")} AND run_id <> $2`,
    [userId, currentRunId],
  );
  const stranded: ApplicationJobData[] = [];
  for (const row of rows) {
    const data = { ...row, userId };
    if (!(await queue.getJob(applicationJobId(data)))) stranded.push(data);
  }
  await enqueueApplications(queue, stranded);
}

export async function getApplyRun(db: Db, userId: string, runId: number): Promise<ApplyRunStatus | undefined> {
  const { rows } = await db.query(
    `SELECT r.id::int AS run_id, r.user_id, r.created_at, r.matched, r.enqueued,
            count(a.id) FILTER (WHERE a.status = ${sqlStatus("queued")})::int     AS queued,
            count(a.id) FILTER (WHERE a.status = ${sqlStatus("processing")})::int AS processing,
            count(a.id) FILTER (WHERE a.status = ${sqlStatus("succeeded")})::int  AS succeeded,
            count(a.id) FILTER (WHERE a.status = ${sqlStatus("failed")})::int     AS failed,
            coalesce(sum(a.attempts), 0)::int                       AS attempts
     FROM apply_runs r
     LEFT JOIN applications a ON a.run_id = r.id
     WHERE r.id = $1 AND r.user_id = $2
     GROUP BY r.id`,
    [runId, userId],
  );
  const r = rows[0];
  if (!r) return undefined;
  return {
    run_id: r.run_id,
    user_id: r.user_id,
    created_at: r.created_at,
    enqueued: r.enqueued,
    skipped: r.matched - r.enqueued,
    counts: { queued: r.queued, processing: r.processing, succeeded: r.succeeded, failed: r.failed },
    attempts: r.attempts,
    done: r.queued + r.processing === 0,
  };
}

const runParamsSchema = z.object({ runId: z.coerce.number().int().positive() });

export function applyRunsRouter(db: Db, queue: ApplyQueue): Router {
  const router = Router();

  router.post("/users/:id/apply-runs", async (req, res) => {
    if (!(await requireUser(db, req.params.id, res))) return;
    res.status(201).json(await startApplyRun(db, queue, req.params.id));
  });

  router.get("/users/:id/apply-runs/:runId", async (req, res) => {
    const params = parseOr400(runParamsSchema, req.params, res);
    if (!params) return;
    const run = await getApplyRun(db, req.params.id, params.runId);
    if (!run) {
      res.status(404).json({ error: "apply run not found" });
      return;
    }
    res.json(run);
  });

  return router;
}
