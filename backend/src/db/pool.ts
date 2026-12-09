import pg from "pg";

export function createPool(connectionString: string): pg.Pool {
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 5_000 });
  pool.on("error", (error) => console.error("An idle database connection failed:", error.message));
  return pool;
}
