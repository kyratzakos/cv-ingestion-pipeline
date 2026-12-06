import { createApp } from "./app.js";
import { createPool } from "./db.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
const port = Number(process.env.PORT ?? 3000);

const pool = createPool(databaseUrl);
const server = createApp({ pool }).listen(port, () => {
  console.log(`api listening on :${port}`);
});

const shutdown = () => {
  server.close(() => void pool.end().then(() => process.exit(0)));
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
