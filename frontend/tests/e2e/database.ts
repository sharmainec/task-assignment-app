import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import pg from "pg";

export const API_PORT = 3100;
export const WEB_PORT = 5174;
export const BACKEND_DIR = fileURLToPath(new URL("../../../backend", import.meta.url));

const DATABASE_NAME = "taskapp_e2e";

function adminUrl(): URL {
  const backendEnv = `${BACKEND_DIR}/.env`;
  if (!process.env.DATABASE_URL && existsSync(backendEnv)) process.loadEnvFile(backendEnv);
  const configured = process.env.TEST_DATABASE_ADMIN_URL ?? process.env.DATABASE_URL;
  if (!configured) {
    throw new Error("Set DATABASE_URL or TEST_DATABASE_ADMIN_URL, or create backend/.env, so the end-to-end tests can reach PostgreSQL");
  }
  const url = new URL(configured);
  url.pathname = "/postgres";
  return url;
}

export function e2eDatabaseUrl(): string {
  const url = adminUrl();
  url.pathname = `/${DATABASE_NAME}`;
  return url.toString();
}

async function withClient<T>(connectionString: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

export async function dropDatabase(): Promise<void> {
  await withClient(adminUrl().toString(), (client) => client.query(`DROP DATABASE IF EXISTS ${DATABASE_NAME} WITH (FORCE)`));
}

export async function recreateDatabase(): Promise<void> {
  await dropDatabase();
  await withClient(adminUrl().toString(), (client) => client.query(`CREATE DATABASE ${DATABASE_NAME}`));
}

export async function resetTasks(): Promise<void> {
  await withClient(e2eDatabaseUrl(), (client) => client.query("TRUNCATE tasks RESTART IDENTITY CASCADE"));
}
