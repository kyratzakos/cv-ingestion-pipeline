import { startApplyWorker } from "./apply-worker-core.js";
import { createPool } from "./db.js";
import { createRedis, onShutdown, requireEnv } from "./runtime.js";

const databaseUrl = requireEnv("DATABASE_URL");
const redisUrl = requireEnv("REDIS_URL");
const concurrency = Number(process.env.APPLY_CONCURRENCY ?? 5);
if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error("APPLY_CONCURRENCY must be a positive integer");

const pool = createPool(databaseUrl);
const connection = createRedis(redisUrl);
const worker = startApplyWorker({ db: pool, connection, concurrency });

worker.on("failed", (job, err) => {
  console.log(`application ${job?.data.applicationId} attempt ${job?.attemptsMade} failed: ${err.message}`);
});
console.log(`apply-worker started (concurrency ${concurrency})`);

onShutdown(
  () => worker.close(),
  () => connection.quit(),
  () => pool.end(),
);
