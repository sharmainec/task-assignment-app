import { Router } from "express";
import type pg from "pg";
import { ApiError } from "../errors.js";
import { IdParams } from "../http.js";
import { findSkill, listSkills } from "./queries.js";

export function skillsRouter(pool: pg.Pool): Router {
  const router = Router();

  router.get("/", async (_req, res) => {
    res.json(await listSkills(pool));
  });

  router.get("/:id", async (req, res) => {
    const { id } = IdParams.parse(req.params);
    const skill = await findSkill(pool, id);
    if (!skill) throw new ApiError(404, "NOT_FOUND", `Skill ${id} does not exist`);
    res.json(skill);
  });

  return router;
}
