import { Redis } from "ioredis";

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

// BullMQ needs maxRetriesPerRequest: null on the connections it uses.
export function createRedis(url: string): Redis {
  return new Redis(url, { maxRetriesPerRequest: null });
}

// On SIGTERM/SIGINT, run the closers one after another, then exit.
export function onShutdown(...closers: (() => Promise<unknown>)[]): void {
  const shutdown = () => {
    void closers
      .reduce<Promise<unknown>>((done, close) => done.then(close), Promise.resolve())
      .then(() => process.exit(0));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
