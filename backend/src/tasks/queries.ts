import pg from "pg";
import { ApiError } from "../errors.js";
import type { Task } from "../types.js";
import type { CreateTaskInput, UpdateTaskInput } from "./schemas.js";

type Queryable = pg.Pool | pg.PoolClient;

const SELECT_TASKS = `SELECT t.id, t.title, t.status,
    COALESCE(
      (SELECT json_agg(json_build_object('id', s.id, 'name', s.name) ORDER BY s.name, s.id)
       FROM task_skills ts JOIN skills s ON s.id = ts.skill_id
       WHERE ts.task_id = t.id),
      '[]'
    ) AS skills,
    CASE WHEN d.id IS NULL THEN NULL ELSE json_build_object('id', d.id, 'name', d.name) END AS assignee,
    t.created_at AS "createdAt",
    t.updated_at AS "updatedAt"
  FROM tasks t
  LEFT JOIN developers d ON d.id = t.assignee_id`;

export async function listTasks(db: Queryable): Promise<Task[]> {
  const { rows } = await db.query<Task>(`${SELECT_TASKS} ORDER BY t.id`);
  return rows;
}

export async function findTask(db: Queryable, id: number): Promise<Task | undefined> {
  const { rows } = await db.query<Task>(`${SELECT_TASKS} WHERE t.id = $1`, [id]);
  return rows[0];
}

export async function createTask(client: pg.PoolClient, input: CreateTaskInput): Promise<Task> {
  const { rows } = await client.query<{ id: number }>("INSERT INTO tasks (title) VALUES ($1) RETURNING id", [input.title]);
  const id = rows[0]!.id;

  const linked = await client.query<{ skill_id: number }>(
    `INSERT INTO task_skills (task_id, skill_id)
     SELECT $1, s.id FROM skills s WHERE s.id = ANY($2::int[])
     RETURNING skill_id`,
    [id, input.skillIds],
  );
  const found = new Set(linked.rows.map((row) => row.skill_id));
  const missing = input.skillIds.filter((skillId) => !found.has(skillId));
  if (missing.length > 0) {
    const message = missing.length === 1 ? `Skill ${missing[0]} does not exist` : `Skills ${missing.join(", ")} do not exist`;
    throw new ApiError(422, "UNKNOWN_SKILL", message, { skillIds: missing });
  }

  const task = await findTask(client, id);
  if (!task) throw new Error(`Task ${id} was not found after it was created`);
  return task;
}

export async function updateTask(client: pg.PoolClient, id: number, input: UpdateTaskInput): Promise<Task> {
  const values: unknown[] = [id];
  const changes = ["updated_at = now()"];
  if (input.assigneeId !== undefined) {
    values.push(input.assigneeId);
    changes.push(`assignee_id = $${values.length}`);
  }
  if (input.status !== undefined) {
    values.push(input.status);
    changes.push(`status = $${values.length}`);
  }

  try {
    const { rowCount } = await client.query(`UPDATE tasks SET ${changes.join(", ")} WHERE id = $1`, values);
    if (rowCount === 0) throw new ApiError(404, "NOT_FOUND", `Task ${id} does not exist`);
  } catch (error) {
    if (error instanceof pg.DatabaseError && error.constraint === "tasks_assignee_id_fkey") {
      throw new ApiError(422, "UNKNOWN_DEVELOPER", `Developer ${input.assigneeId} does not exist`);
    }
    throw error;
  }

  const task = await findTask(client, id);
  if (!task) throw new Error(`Task ${id} was not found after it was updated`);
  return task;
}
