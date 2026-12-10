import express, { type Express } from "express";
import type pg from "pg";
import { developersRouter } from "./developers/routes.js";
import { errorHandler, notFound } from "./errors.js";
import { SkillIdentificationError, type Classify } from "./llm/skills.js";
import { skillsRouter } from "./skills/routes.js";
import { tasksRouter } from "./tasks/routes.js";

const notConfigured: Classify = () => Promise.reject(new SkillIdentificationError("not_configured", "No skill classifier was given"));

export function createApp(pool: pg.Pool, options: { classify?: Classify } = {}): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "512kb" }));

  app.get("/api/health", async (_req, res) => {
    try {
      await pool.query("SELECT 1");
      res.json({ status: "ok" });
    } catch (error) {
      console.error("Health check failed:", error);
      res.status(503).json({ status: "unavailable" });
    }
  });

  app.use("/api/skills", skillsRouter(pool));
  app.use("/api/developers", developersRouter(pool));
  app.use("/api/tasks", tasksRouter(pool, options.classify ?? notConfigured));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
