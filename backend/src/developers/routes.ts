import { Router } from "express";
import type pg from "pg";
import { ApiError } from "../errors.js";
import { IdParams } from "../http.js";
import { findDeveloper, listDevelopers } from "./queries.js";

export function developersRouter(pool: pg.Pool): Router {
  const router = Router();

  router.get("/", async (_req, res) => {
    res.json(await listDevelopers(pool));
  });

  router.get("/:id", async (req, res) => {
    const { id } = IdParams.parse(req.params);
    const developer = await findDeveloper(pool, id);
    if (!developer) throw new ApiError(404, "NOT_FOUND", `Developer ${id} does not exist`);
    res.json(developer);
  });

  return router;
}
