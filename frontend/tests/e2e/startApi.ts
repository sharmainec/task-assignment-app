import { spawn, spawnSync } from "node:child_process";
import { API_PORT, BACKEND_DIR, e2eDatabaseUrl, recreateDatabase } from "./database.ts";
import { FAKE_LLM_PORT, startFakeLlm } from "./fakeLlm.ts";

const env = {
  ...process.env,
  DATABASE_URL: e2eDatabaseUrl(),
  PORT: String(API_PORT),
  LLM_API_KEY: "e2e-fake-key",
  LLM_BASE_URL: `http://localhost:${FAKE_LLM_PORT}/v1/`,
  LLM_MODEL: "e2e-fake-model",
};

await recreateDatabase();
const fakeLlm = await startFakeLlm();

const migration = spawnSync("npm", ["run", "migrate"], { cwd: BACKEND_DIR, env, stdio: "inherit" });
if (migration.status !== 0) process.exit(migration.status ?? 1);

const api = spawn(`${BACKEND_DIR}/node_modules/.bin/tsx`, ["src/server.ts"], { cwd: BACKEND_DIR, env, stdio: "inherit" });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => api.kill(signal));
}
api.on("exit", (code) => fakeLlm.close(() => process.exit(code ?? 0)));
