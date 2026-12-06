import { Redis } from "ioredis";
import { createApplyQueue } from "./apply-queue.js";
import { createApp } from "./app.js";
import { createPool } from "./db.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
const redisUrl = process.env.REDIS_URL;
if (!redisUrl) throw new Error("REDIS_URL is required");
const port = Number(process.env.PORT ?? 3000);

const pool = createPool(databaseUrl);
const redis = new Redis(redisUrl, { maxRetriesPerRequest: null });
const applyQueue = createApplyQueue(redis);
const server = createApp({ pool, applyQueue }).listen(port, () => {
  console.log(`api listening on :${port}`);
});

const shutdown = () => {
  server.close(
    () =>
      void applyQueue
        .close()
        .then(() => redis.quit())
        .then(() => pool.end())
        .then(() => process.exit(0)),
  );
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
