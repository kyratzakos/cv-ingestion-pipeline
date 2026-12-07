import pg from "pg";

export type Db = Pick<pg.Pool, "query">;

export function createPool(connectionString: string): pg.Pool {
  const pool = new pg.Pool({ connectionString });
  pool.on("error", (err) => console.error("postgres pool error:", err.message));
  return pool;
}
