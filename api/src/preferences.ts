import { Router } from "express";
import { z } from "zod";
import type { Db } from "./db.js";
import { SENIORITIES, normalizeTitle } from "./titles.js";
import { parseOr400 } from "./validation.js";

const nonEmptyStrings = z.array(z.string().trim().min(1)).optional();

export const preferencesSchema = z
  .object({
    titles: nonEmptyStrings,
    companies: nonEmptyStrings,
    seniority: z.enum(SENIORITIES).optional(),
    location: z.string().trim().min(1).optional(),
    radius_km: z.number().positive().optional(),
  })
  .refine((p) => (p.titles?.length ?? 0) > 0 || (p.companies?.length ?? 0) > 0, {
    message: "provide at least one of titles or companies",
  })
  .refine((p) => p.radius_km === undefined || p.location !== undefined, {
    message: "radius_km requires location",
    path: ["radius_km"],
  });

export type Preferences = z.infer<typeof preferencesSchema>;

export async function savePreferences(db: Db, userId: string, prefs: Preferences): Promise<void> {
  await db.query(
    `WITH u AS (
       INSERT INTO users (id) VALUES ($1) ON CONFLICT (id) DO NOTHING
     )
     INSERT INTO preferences (user_id, titles, companies, updated_at, normalized_titles, seniority, location, radius_km)
     VALUES ($1, $2, $3, now(), $4, $5, $6, $7)
     ON CONFLICT (user_id) DO UPDATE
       SET titles = EXCLUDED.titles, companies = EXCLUDED.companies, updated_at = now(),
           normalized_titles = EXCLUDED.normalized_titles, seniority = EXCLUDED.seniority,
           location = EXCLUDED.location, radius_km = EXCLUDED.radius_km`,
    [
      userId,
      prefs.titles ?? [],
      prefs.companies ?? [],
      (prefs.titles ?? []).map((t) => normalizeTitle(t).normalized_title),
      prefs.seniority ?? null,
      prefs.location ?? null,
      prefs.radius_km ?? null,
    ],
  );
}

export async function canonicalCity(db: Db, name: string): Promise<string | null> {
  const { rows } = await db.query<{ name: string }>("SELECT name FROM cities WHERE lower(name) = lower($1)", [name]);
  return rows[0]?.name ?? null;
}

export function preferencesRouter(db: Db): Router {
  const router = Router();

  router.post("/users/:id/preferences", async (req, res) => {
    const prefs = parseOr400(preferencesSchema, req.body ?? {}, res);
    if (!prefs) return;
    if (prefs.location !== undefined) {
      const city = await canonicalCity(db, prefs.location);
      if (city === null) {
        res.status(400).json({ error: "invalid request", issues: [{ path: ["location"], message: `unknown city: ${prefs.location}` }] });
        return;
      }
      prefs.location = city;
    }
    await savePreferences(db, req.params.id, prefs);
    res.json({ user_id: req.params.id, ...prefs });
  });

  return router;
}
