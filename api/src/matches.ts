import { Router } from "express";
import { z } from "zod";
import type { Db } from "./db.js";
import { parseOr400 } from "./validation.js";

export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 100;

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .default(DEFAULT_LIMIT)
    .transform((n) => Math.min(n, MAX_LIMIT)),
});

export interface MatchItem {
  id: number;
  source_id: string;
  title: string;
  company: string;
  location: unknown;
  posted_at: string | null;
  url: string | null;
  city: string | null;
  is_remote: boolean;
}

export interface MatchPage {
  items: MatchItem[];
  page: number;
  limit: number;
  total: number;
}

// The user's origin is taken from any geocoded job in their preferred city, so the
// API needs no gazetteer of its own: ingest already resolved city coordinates.
const WITHIN_RADIUS = `(p.radius_km IS NOT NULL AND j.lat IS NOT NULL
    AND (SELECT haversine_km(o.lat, o.lon, j.lat, j.lon)
         FROM jobs o
         WHERE lower(o.city) = lower(p.location) AND o.lat IS NOT NULL
         LIMIT 1) <= p.radius_km)`;

// Each condition sees the job as `j` and the user's preferences row as `p`.
const MATCH_CONDITIONS = [
  `(cardinality(p.normalized_titles) = 0 OR j.normalized_title = ANY(p.normalized_titles))`,
  `(cardinality(p.companies) = 0
    OR lower(btrim(j.company)) IN (SELECT lower(btrim(c)) FROM unnest(p.companies) c))`,
  `(p.seniority IS NULL OR j.seniority = p.seniority)`,
  `(p.location IS NULL OR j.is_remote OR lower(j.city) = lower(p.location) OR ${WITHIN_RADIUS})`,
];

export const MATCH_FROM = `
  FROM jobs j
  JOIN preferences p ON p.user_id = $1
  WHERE ${MATCH_CONDITIONS.join("\n    AND ")}`;

export async function userExists(db: Db, userId: string): Promise<boolean> {
  const { rowCount } = await db.query("SELECT 1 FROM users WHERE id = $1", [userId]);
  return (rowCount ?? 0) > 0;
}

export async function findMatches(db: Db, userId: string, page: number, limit: number): Promise<MatchPage> {
  const [count, rows] = await Promise.all([
    db.query<{ total: string }>(`SELECT count(*) AS total ${MATCH_FROM}`, [userId]),
    db.query<MatchItem>(
      `SELECT j.id::int AS id, j.source_id, j.title, j.company, j.location_raw AS location,
              to_char(j.posted_at, 'YYYY-MM-DD') AS posted_at, j.url,
              j.city, j.is_remote
       ${MATCH_FROM}
       ORDER BY j.posted_at DESC NULLS LAST, j.id DESC
       LIMIT $2 OFFSET $3`,
      [userId, limit, (page - 1) * limit],
    ),
  ]);
  return { items: rows.rows, page, limit, total: Number(count.rows[0].total) };
}

export function matchesRouter(db: Db): Router {
  const router = Router();

  router.get("/users/:id/matches", async (req, res) => {
    const pagination = parseOr400(paginationSchema, req.query, res);
    if (!pagination) return;
    if (!(await userExists(db, req.params.id))) {
      res.status(404).json({ error: "user not found" });
      return;
    }
    res.json(await findMatches(db, req.params.id, pagination.page, pagination.limit));
  });

  return router;
}
