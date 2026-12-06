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
  })
  .refine((p) => (p.titles?.length ?? 0) > 0 || (p.companies?.length ?? 0) > 0, {
    message: "provide at least one of titles or companies",
  });

export type Preferences = z.infer<typeof preferencesSchema>;

export async function savePreferences(db: Db, userId: string, prefs: Preferences): Promise<void> {
  await db.query(
    `WITH u AS (
       INSERT INTO users (id) VALUES ($1) ON CONFLICT (id) DO NOTHING
     )
     INSERT INTO preferences (user_id, titles, companies, updated_at, normalized_titles, seniority)
     VALUES ($1, $2, $3, now(), $4, $5)
     ON CONFLICT (user_id) DO UPDATE
       SET titles = EXCLUDED.titles, companies = EXCLUDED.companies, updated_at = now(),
           normalized_titles = EXCLUDED.normalized_titles, seniority = EXCLUDED.seniority`,
    [
      userId,
      prefs.titles ?? [],
      prefs.companies ?? [],
      (prefs.titles ?? []).map((t) => normalizeTitle(t).normalized_title),
      prefs.seniority ?? null,
    ],
  );
}

export function preferencesRouter(db: Db): Router {
  const router = Router();

  router.post("/users/:id/preferences", async (req, res) => {
    const prefs = parseOr400(preferencesSchema, req.body ?? {}, res);
    if (!prefs) return;
    await savePreferences(db, req.params.id, prefs);
    res.json({ user_id: req.params.id, ...prefs });
  });

  return router;
}
