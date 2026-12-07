import { Redis } from "ioredis";

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

export type RedisRole = "worker" | "producer";

export function createRedis(url: string, role: RedisRole): Redis {
  return new Redis(
    url,
    role === "worker" ? { maxRetriesPerRequest: null } : { maxRetriesPerRequest: 1, enableOfflineQueue: false },
  );
}

export function shutdownOnce(closers: (() => Promise<unknown>)[]): () => Promise<void> {
  let running: Promise<void> | undefined;
  return () =>
    (running ??= (async () => {
      for (const close of closers) {
        try {
          await close();
        } catch (err) {
          console.error("shutdown step failed:", err);
        }
      }
    })());
}

export function onShutdown(...closers: (() => Promise<unknown>)[]): void {
  const shutdown = shutdownOnce(closers);
  const exit = () => void shutdown().then(() => process.exit(0));
  process.on("SIGTERM", exit);
  process.on("SIGINT", exit);
}
