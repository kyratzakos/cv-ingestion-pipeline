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

export function onShutdown(...closers: (() => Promise<unknown>)[]): void {
  const shutdown = () => {
    void closers
      .reduce<Promise<unknown>>((done, close) => done.then(close), Promise.resolve())
      .then(() => process.exit(0));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
