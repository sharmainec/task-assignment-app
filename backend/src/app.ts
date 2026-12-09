import express, { type Express } from "express";
import type pg from "pg";
import { developersRouter } from "./developers/routes.js";
import { errorHandler, notFound } from "./errors.js";
import { skillsRouter } from "./skills/routes.js";
import { tasksRouter } from "./tasks/routes.js";

export function createApp(pool: pg.Pool): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json());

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
  app.use("/api/tasks", tasksRouter(pool));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
