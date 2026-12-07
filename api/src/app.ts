import express, { type ErrorRequestHandler, type Express } from "express";
import type { ApplyQueue } from "./apply-queue.js";
import { applyRunsRouter } from "./apply-runs.js";
import type { Db } from "./db.js";
import { matchesRouter } from "./matches.js";
import { preferencesRouter } from "./preferences.js";

export interface AppDeps {
  pool: Db;
  applyQueue?: ApplyQueue;
}

export function createApp({ pool, applyQueue }: AppDeps): Express {
  const app = express();
  app.use(express.json());

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });
  app.use(preferencesRouter(pool));
  app.use(matchesRouter(pool));
  if (applyQueue) app.use(applyRunsRouter(pool, applyQueue));

  const onError: ErrorRequestHandler = (err, _req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    if (err?.type === "entity.parse.failed") {
      res.status(400).json({ error: "invalid JSON body" });
      return;
    }
    const status = Number(err?.status ?? err?.statusCode);
    if (status >= 400 && status < 500) {
      res.status(status).json({ error: err.expose && err.message ? err.message : "bad request" });
      return;
    }
    console.error(err);
    res.status(500).json({ error: "internal error" });
  };
  app.use(onError);

  return app;
}
