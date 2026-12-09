import type pg from "pg";
import type { Developer, DeveloperDetail } from "../types.js";

const SKILLS_OF_DEVELOPER = `COALESCE(
  (SELECT json_agg(json_build_object('id', s.id, 'name', s.name) ORDER BY s.name, s.id)
   FROM developer_skills ds JOIN skills s ON s.id = ds.skill_id
   WHERE ds.developer_id = d.id),
  '[]'
) AS skills`;

export async function listDevelopers(db: pg.Pool): Promise<Developer[]> {
  const { rows } = await db.query<Developer>(
    `SELECT d.id, d.name, ${SKILLS_OF_DEVELOPER}
     FROM developers d
     ORDER BY d.name, d.id`,
  );
  return rows;
}

export async function findDeveloper(db: pg.Pool, id: number): Promise<DeveloperDetail | undefined> {
  const { rows } = await db.query<DeveloperDetail>(
    `SELECT d.id, d.name, ${SKILLS_OF_DEVELOPER},
       COALESCE(
         (SELECT json_agg(json_build_object('id', t.id, 'title', t.title, 'status', t.status) ORDER BY t.id)
          FROM tasks t
          WHERE t.assignee_id = d.id),
         '[]'
       ) AS tasks
     FROM developers d
     WHERE d.id = $1`,
    [id],
  );
  return rows[0];
}
