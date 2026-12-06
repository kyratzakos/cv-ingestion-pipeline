import { Redis } from "ioredis";
import { startApplyWorker } from "./apply-worker-core.js";
import { createPool } from "./db.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
const redisUrl = process.env.REDIS_URL;
if (!redisUrl) throw new Error("REDIS_URL is required");
const concurrency = Number(process.env.APPLY_CONCURRENCY ?? 5);
if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error("APPLY_CONCURRENCY must be a positive integer");

const pool = createPool(databaseUrl);
const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
const worker = startApplyWorker({ db: pool, connection, concurrency });

worker.on("failed", (job, err) => {
  console.log(`application ${job?.data.applicationId} attempt ${job?.attemptsMade} failed: ${err.message}`);
});
console.log(`apply-worker started (concurrency ${concurrency})`);

const shutdown = () => {
  void worker
    .close()
    .then(() => connection.quit())
    .then(() => pool.end())
    .then(() => process.exit(0));
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
