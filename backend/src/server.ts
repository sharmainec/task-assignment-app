import { createApp } from "./app.js";
import { loadConfigOrExit } from "./config.js";
import { createPool } from "./db/pool.js";
import { createClassifier } from "./llm/skills.js";

const config = loadConfigOrExit(process.env);
const pool = createPool(config.DATABASE_URL);
const classify = createClassifier({
  apiKey: config.LLM_API_KEY,
  model: config.LLM_MODEL,
  baseUrl: config.LLM_BASE_URL,
  timeoutMs: config.LLM_TIMEOUT_MS,
});
console.log(
  config.LLM_API_KEY
    ? `Skill identification uses ${config.LLM_MODEL}`
    : "LLM_API_KEY is not set, so tasks saved without skills will be refused",
);
const server = createApp(pool, { classify }).listen(config.PORT, () => {
  console.log(`API listening on http://localhost:${config.PORT}`);
});

function shutdown(): void {
  server.close(() => void pool.end());
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
