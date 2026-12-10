import pg from "pg";
import { ApiError } from "../errors.js";
import type { SkillSource, Task, TaskTree } from "../types.js";
import type { UpdateTaskInput } from "./schemas.js";

type Queryable = pg.Pool | pg.PoolClient;

export type TaskToInsert = {
  title: string;
  skillIds: number[];
  skillSource: SkillSource;
  subtasks: TaskToInsert[];
};

export function unknownSkills(missing: number[]): ApiError {
  const message = missing.length === 1 ? `Skill ${missing[0]} does not exist` : `Skills ${missing.join(", ")} do not exist`;
  return new ApiError(422, "UNKNOWN_SKILL", message, { skillIds: missing });
}

const SELECT_TASKS = `SELECT t.id, t.title, t.status,
    COALESCE(
      (SELECT json_agg(json_build_object('id', s.id, 'name', s.name) ORDER BY s.name, s.id)
       FROM task_skills ts JOIN skills s ON s.id = ts.skill_id
       WHERE ts.task_id = t.id),
      '[]'
    ) AS skills,
    CASE WHEN d.id IS NULL THEN NULL ELSE json_build_object('id', d.id, 'name', d.name) END AS assignee,
    t.parent_id AS "parentId",
    t.skill_source AS "skillSource",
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

export async function findTaskTree(db: Queryable, id: number): Promise<TaskTree | undefined> {
  const { rows } = await db.query<Task>(
    `WITH RECURSIVE subtree AS (
       SELECT id FROM tasks WHERE id = $1
       UNION ALL
       SELECT child.id FROM tasks child JOIN subtree ON child.parent_id = subtree.id
     )
     ${SELECT_TASKS} WHERE t.id IN (SELECT id FROM subtree) ORDER BY t.id`,
    [id],
  );
  const nodes = new Map<number, TaskTree>();
  for (const row of rows) {
    const node: TaskTree = { ...row, subtasks: [] };
    nodes.set(row.id, node);
    if (row.id !== id && row.parentId !== null) nodes.get(row.parentId)?.subtasks.push(node);
  }
  return nodes.get(id);
}

async function insertTaskTree(
  client: pg.PoolClient,
  input: TaskToInsert,
  parentId: number | null,
  missingSkillIds: Set<number>,
): Promise<number> {
  const { rows } = await client.query<{ id: number }>(
    "INSERT INTO tasks (title, parent_id, skill_source) VALUES ($1, $2, $3) RETURNING id",
    [input.title, parentId, input.skillSource],
  );
  const id = rows[0]!.id;

  const linked = await client.query<{ skill_id: number }>(
    `INSERT INTO task_skills (task_id, skill_id)
     SELECT $1, s.id FROM skills s WHERE s.id = ANY($2::int[])
     RETURNING skill_id`,
    [id, input.skillIds],
  );
  const found = new Set(linked.rows.map((row) => row.skill_id));
  for (const skillId of input.skillIds) if (!found.has(skillId)) missingSkillIds.add(skillId);

  for (const subtask of input.subtasks) await insertTaskTree(client, subtask, id, missingSkillIds);
  return id;
}

export async function createTask(client: pg.PoolClient, input: TaskToInsert): Promise<TaskTree> {
  const missingSkillIds = new Set<number>();
  const id = await insertTaskTree(client, input, null, missingSkillIds);

  if (missingSkillIds.size > 0) throw unknownSkills([...missingSkillIds]);

  const task = await findTaskTree(client, id);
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
