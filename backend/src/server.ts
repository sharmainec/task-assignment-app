import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createPool } from "./db/pool.js";

const config = loadConfig(process.env);
const pool = createPool(config.DATABASE_URL);
const server = createApp(pool).listen(config.PORT, () => {
  console.log(`API listening on http://localhost:${config.PORT}`);
});

function shutdown(): void {
  server.close(() => void pool.end());
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
