import { Router } from "express";
import { z } from "zod";
import type { Db } from "./db.js";
import { parseOr400 } from "./validation.js";

const nonEmptyStrings = z.array(z.string().trim().min(1)).optional();

export const preferencesSchema = z
  .object({
    titles: nonEmptyStrings,
    companies: nonEmptyStrings,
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
     INSERT INTO preferences (user_id, titles, companies, updated_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (user_id) DO UPDATE
       SET titles = EXCLUDED.titles, companies = EXCLUDED.companies, updated_at = now()`,
    [userId, prefs.titles ?? [], prefs.companies ?? []],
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
