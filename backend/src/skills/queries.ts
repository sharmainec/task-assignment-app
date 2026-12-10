import type pg from "pg";
import type { Skill, SkillDetail } from "../types.js";

export async function listSkills(db: pg.Pool): Promise<Skill[]> {
  const { rows } = await db.query<Skill>("SELECT id, name FROM skills ORDER BY name, id");
  return rows;
}

export async function findSkill(db: pg.Pool, id: number): Promise<SkillDetail | undefined> {
  const { rows } = await db.query<SkillDetail>(
    `SELECT s.id, s.name,
       COALESCE(
         (SELECT json_agg(json_build_object('id', d.id, 'name', d.name) ORDER BY d.name, d.id)
          FROM developer_skills ds JOIN developers d ON d.id = ds.developer_id
          WHERE ds.skill_id = s.id),
         '[]'
       ) AS developers
     FROM skills s
     WHERE s.id = $1`,
    [id],
  );
  return rows[0];
}

export async function listSkillDescriptions(db: pg.Pool): Promise<(Skill & { description: string | null })[]> {
  const { rows } = await db.query<Skill & { description: string | null }>(
    "SELECT id, name, description FROM skills ORDER BY name, id",
  );
  return rows;
}
