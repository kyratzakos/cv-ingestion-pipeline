import type { Response } from "express";
import type { Db } from "./db.js";

// Like parseOr400: answers 404 and returns false when the user does not exist.
export async function requireUser(db: Db, userId: string, res: Response): Promise<boolean> {
  const { rowCount } = await db.query("SELECT 1 FROM users WHERE id = $1", [userId]);
  if ((rowCount ?? 0) > 0) return true;
  res.status(404).json({ error: "user not found" });
  return false;
}
