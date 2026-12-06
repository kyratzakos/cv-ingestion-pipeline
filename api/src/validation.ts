import type { Response } from "express";
import type { z } from "zod";

export function parseOr400<T extends z.ZodType>(schema: T, input: unknown, res: Response): z.infer<T> | undefined {
  const result = schema.safeParse(input);
  if (!result.success) {
    res.status(400).json({ error: "invalid request", issues: result.error.issues });
    return undefined;
  }
  return result.data;
}
