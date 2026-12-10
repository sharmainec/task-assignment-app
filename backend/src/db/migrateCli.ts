import { loadConfigOrExit } from "../config.js";
import { migrate } from "./migrate.js";
import { createPool } from "./pool.js";

const pool = createPool(loadConfigOrExit(process.env).DATABASE_URL);
try {
  const client = await pool.connect();
  try {
    const applied = await migrate(client);
    console.log(applied.length ? `Applied ${applied.join(", ")}` : "Database is up to date");
  } finally {
    client.release();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
