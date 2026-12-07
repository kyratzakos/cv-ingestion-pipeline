import { createApplyQueue } from "./apply-queue.js";
import { createApp } from "./app.js";
import { createPool } from "./db.js";
import { createRedis, onShutdown, requireEnv } from "./runtime.js";

const databaseUrl = requireEnv("DATABASE_URL");
const redisUrl = requireEnv("REDIS_URL");
const port = Number(process.env.PORT ?? 3000);

const pool = createPool(databaseUrl);
const redis = createRedis(redisUrl, "producer");
const applyQueue = createApplyQueue(redis);
const server = createApp({ pool, applyQueue }).listen(port, () => {
  console.log(`api listening on :${port}`);
});

onShutdown(
  () => new Promise((resolve) => server.close(resolve)),
  () => applyQueue.close(),
  () => redis.quit(),
  () => pool.end(),
);
