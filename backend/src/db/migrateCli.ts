import { migrate } from "./migrate.js";
import { pool } from "./pool.js";

const client = await pool.connect();
try {
  const applied = await migrate(client);
  console.log(applied.length ? `Applied ${applied.join(", ")}` : "Database is up to date");
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
