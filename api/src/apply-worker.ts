import { startApplyWorker } from "./apply-worker-core.js";
import { createPool } from "./db.js";
import { createRedis, onShutdown, requireEnv } from "./runtime.js";
import { createApplyQueue } from "./apply-queue.js";
import { DEFAULT_RECONCILE_GRACE_MS, DEFAULT_RECONCILE_INTERVAL_MS, startStrandedReconciler } from "./stranded-reconciler.js";

function positiveIntEnv(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a positive integer`);
  return value;
}

const databaseUrl = requireEnv("DATABASE_URL");
const redisUrl = requireEnv("REDIS_URL");
const concurrency = positiveIntEnv("APPLY_CONCURRENCY", 5);
const reconcileIntervalMs = positiveIntEnv("APPLY_RECONCILE_INTERVAL_MS", DEFAULT_RECONCILE_INTERVAL_MS);
const reconcileGraceMs = positiveIntEnv("APPLY_RECONCILE_GRACE_MS", DEFAULT_RECONCILE_GRACE_MS);

const pool = createPool(databaseUrl);
const connection = createRedis(redisUrl, "worker");
const worker = startApplyWorker({ db: pool, connection, concurrency });
const queue = createApplyQueue(connection);
const reconciler = startStrandedReconciler({
  db: pool,
  queue,
  intervalMs: reconcileIntervalMs,
  graceMs: reconcileGraceMs,
  onRecovered: (count) => console.log(`reconciler recovered ${count} stranded application(s)`),
});

worker.on("failed", (job, err) => {
  console.log(`application ${job?.data.applicationId} attempt ${job?.attemptsMade} failed: ${err.message}`);
});
console.log(
  `apply-worker started (concurrency ${concurrency}, reconcile every ${reconcileIntervalMs} ms, grace ${reconcileGraceMs} ms)`,
);

onShutdown(
  () => reconciler.close(),
  () => worker.close(),
  () => queue.close(),
  () => connection.quit(),
  () => pool.end(),
);
