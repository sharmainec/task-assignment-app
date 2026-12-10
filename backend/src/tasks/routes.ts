import { Router } from "express";
import type pg from "pg";
import { withTransaction } from "../db/transaction.js";
import { ApiError } from "../errors.js";
import { IdParams } from "../http.js";
import type { Classify } from "../llm/skills.js";
import { findTaskTree, listTasks, updateTask } from "./queries.js";
import { CreateTask, UpdateTask } from "./schemas.js";
import { createTaskWithSkills } from "./service.js";

export function tasksRouter(pool: pg.Pool, classify: Classify): Router {
  const router = Router();

  router.post("/", async (req, res) => {
    const input = CreateTask.parse(req.body);
    const task = await createTaskWithSkills(pool, input, classify);
    res.status(201).location(`/api/tasks/${task.id}`).json(task);
  });

  router.get("/", async (_req, res) => {
    res.json(await listTasks(pool));
  });

  router.get("/:id", async (req, res) => {
    const { id } = IdParams.parse(req.params);
    const task = await findTaskTree(pool, id);
    if (!task) throw new ApiError(404, "NOT_FOUND", `Task ${id} does not exist`);
    res.json(task);
  });

  router.patch("/:id", async (req, res) => {
    const { id } = IdParams.parse(req.params);
    const input = UpdateTask.parse(req.body);
    res.json(await withTransaction(pool, (client) => updateTask(client, id, input)));
  });

  return router;
}
