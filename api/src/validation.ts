import type { Response } from "express";
import { z } from "zod";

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

export function parseOr400<T extends z.ZodType>(schema: T, input: unknown, res: Response): z.infer<T> | undefined {
  const result = schema.safeParse(input);
  if (!result.success) {
    res.status(400).json({ error: "invalid request", issues: result.error.issues });
    return undefined;
  }
  return result.data;
}
