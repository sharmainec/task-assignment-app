import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { migrate } from "../src/db/migrate.js";
import { TASK_STATUSES } from "../src/types.js";
import { createTestDatabase, type TestDatabase } from "./helpers/testDatabase.js";

interface ExpectedDbError {
  code: string;
  constraint?: string;
  column?: string;
  table?: string;
}

interface PlanNode {
  "Index Name"?: string;
  Plans?: PlanNode[];
}

let testDatabase: TestDatabase;
let db: pg.Client;

async function rows<T extends pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query<T>(sql, params)).rows;
}

async function one<T extends pg.QueryResultRow>(sql: string, params: unknown[] = []): Promise<T> {
  const result = await rows<T>(sql, params);
  expect(result).toHaveLength(1);
  return result[0]!;
}

async function expectRejected(sql: string, params: unknown[], expected: ExpectedDbError): Promise<void> {
  await db.query("SAVEPOINT expect_rejected");
  let error: unknown;
  try {
    await db.query(sql, params);
  } catch (caught) {
    error = caught;
  }
  await db.query(error ? "ROLLBACK TO SAVEPOINT expect_rejected" : "RELEASE SAVEPOINT expect_rejected");
  if (!error) expect.fail(`Expected the statement to fail with SQLSTATE ${expected.code}, but it succeeded: ${sql}`);
  expect(error).toBeInstanceOf(pg.DatabaseError);
  expect(error).toMatchObject(expected);
}

async function insertSkill(name: string): Promise<number> {
  return (await one<{ id: number }>("INSERT INTO skills (name) VALUES ($1) RETURNING id", [name])).id;
}

async function insertDeveloper(name: string, skillIds: number[] = []): Promise<number> {
  const { id } = await one<{ id: number }>("INSERT INTO developers (name) VALUES ($1) RETURNING id", [name]);
  for (const skillId of skillIds) {
    await db.query("INSERT INTO developer_skills (developer_id, skill_id) VALUES ($1, $2)", [id, skillId]);
  }
  return id;
}

async function insertTask(title: string, options: { skillIds?: number[]; assigneeId?: number | null } = {}): Promise<number> {
  const { id } = await one<{ id: number }>("INSERT INTO tasks (title, assignee_id) VALUES ($1, $2) RETURNING id", [
    title,
    options.assigneeId ?? null,
  ]);
  for (const skillId of options.skillIds ?? []) {
    await db.query("INSERT INTO task_skills (task_id, skill_id) VALUES ($1, $2)", [id, skillId]);
  }
  return id;
}

async function count(sql: string, params: unknown[] = []): Promise<number> {
  return Number((await one<{ count: string }>(sql, params)).count);
}

async function indexesUsedBy(query: string): Promise<string[]> {
  await db.query("SET LOCAL enable_seqscan = off");
  const [plan] = await rows<{ "QUERY PLAN": [{ Plan: PlanNode }] }>(`EXPLAIN (FORMAT JSON) ${query}`);
  const names: string[] = [];
  const visit = (node: PlanNode): void => {
    if (node["Index Name"]) names.push(node["Index Name"]);
    node.Plans?.forEach(visit);
  };
  visit(plan!["QUERY PLAN"][0].Plan);
  return names;
}

beforeAll(async () => {
  testDatabase = await createTestDatabase("schema_test");
  db = await testDatabase.connect();
  await migrate(db);
  await db.query("TRUNCATE skills, developers, tasks RESTART IDENTITY CASCADE");
}, 30_000);

afterAll(async () => {
  await db?.end();
  await testDatabase?.drop();
}, 30_000);

beforeEach(async () => {
  await db.query("BEGIN");
});

afterEach(async () => {
  await db.query("ROLLBACK");
});

describe("schema creation", () => {
  it("creates every table, empty and queryable, on a fresh database", async () => {
    for (const table of ["skills", "developers", "developer_skills", "tasks", "task_skills"]) {
      expect(await count(`SELECT count(*) FROM ${table}`)).toBe(0);
    }
  });

  it("defines exactly the three task statuses in order, matching the API", async () => {
    const values = await rows<{ status: string }>("SELECT unnest(enum_range(NULL::task_status))::text AS status");
    expect(values.map((row) => row.status)).toEqual(["To-do", "In Progress", "Done"]);
    expect(values.map((row) => row.status)).toEqual([...TASK_STATUSES]);
  });
});

describe("valid records and relationships", () => {
  it("stores the brief's seed data, including a developer with several skills", async () => {
    const frontend = await insertSkill("Frontend");
    const backend = await insertSkill("Backend");
    await insertDeveloper("Alice", [frontend]);
    await insertDeveloper("Bob", [backend]);
    await insertDeveloper("Carol", [frontend, backend]);
    await insertDeveloper("Dave", [backend]);

    const skillsByDeveloper = await rows<{ name: string; skills: string[] }>(
      `SELECT d.name, array_agg(s.name ORDER BY s.name) AS skills
       FROM developers d
       JOIN developer_skills ds ON ds.developer_id = d.id
       JOIN skills s ON s.id = ds.skill_id
       GROUP BY d.name
       ORDER BY d.name`,
    );
    expect(skillsByDeveloper).toEqual([
      { name: "Alice", skills: ["Frontend"] },
      { name: "Bob", skills: ["Backend"] },
      { name: "Carol", skills: ["Backend", "Frontend"] },
      { name: "Dave", skills: ["Backend"] },
    ]);
  });

  it("shares one skill across many developers", async () => {
    const backend = await insertSkill("Backend");
    await insertDeveloper("Bob", [backend]);
    await insertDeveloper("Dave", [backend]);
    expect(await count("SELECT count(*) FROM developer_skills WHERE skill_id = $1", [backend])).toBe(2);
  });

  it("stores a task that requires several skills and is assigned to one developer", async () => {
    const frontend = await insertSkill("Frontend");
    const backend = await insertSkill("Backend");
    const carol = await insertDeveloper("Carol", [frontend, backend]);
    const task = await insertTask("Profile page with picture upload", { skillIds: [frontend, backend], assigneeId: carol });

    const stored = await one<{ status: string; assignee: string; skills: string[] }>(
      `SELECT t.status, d.name AS assignee, array_agg(s.name ORDER BY s.name) AS skills
       FROM tasks t
       JOIN developers d ON d.id = t.assignee_id
       JOIN task_skills ts ON ts.task_id = t.id
       JOIN skills s ON s.id = ts.skill_id
       WHERE t.id = $1
       GROUP BY t.id, d.name`,
      [task],
    );
    expect(stored).toEqual({ status: "To-do", assignee: "Carol", skills: ["Backend", "Frontend"] });
  });

  it("allows a task with no skills and no assignee", async () => {
    const task = await insertTask("Unclassified task");
    const stored = await one<{ assignee_id: number | null }>("SELECT assignee_id FROM tasks WHERE id = $1", [task]);
    expect(stored.assignee_id).toBeNull();
  });

  it("generates distinct ids for new rows", async () => {
    const first = await insertSkill("Frontend");
    const second = await insertSkill("Backend");
    expect(second).not.toBe(first);
  });
});

describe("primary keys", () => {
  it("rejects a duplicate skill id", async () => {
    const id = await insertSkill("Frontend");
    await expectRejected("INSERT INTO skills (id, name) VALUES ($1, 'Backend')", [id], {
      code: "23505",
      constraint: "skills_pkey",
    });
  });

  it("rejects a duplicate developer id", async () => {
    const id = await insertDeveloper("Alice");
    await expectRejected("INSERT INTO developers (id, name) VALUES ($1, 'Bob')", [id], {
      code: "23505",
      constraint: "developers_pkey",
    });
  });

  it("rejects a duplicate task id", async () => {
    const id = await insertTask("First");
    await expectRejected("INSERT INTO tasks (id, title) VALUES ($1, 'Second')", [id], {
      code: "23505",
      constraint: "tasks_pkey",
    });
  });
});

describe("many-to-many links", () => {
  it("rejects linking the same skill to a developer twice", async () => {
    const skill = await insertSkill("Frontend");
    const developer = await insertDeveloper("Alice", [skill]);
    await expectRejected("INSERT INTO developer_skills (developer_id, skill_id) VALUES ($1, $2)", [developer, skill], {
      code: "23505",
      constraint: "developer_skills_pkey",
    });
  });

  it("rejects requiring the same skill on a task twice", async () => {
    const skill = await insertSkill("Backend");
    const task = await insertTask("API", { skillIds: [skill] });
    await expectRejected("INSERT INTO task_skills (task_id, skill_id) VALUES ($1, $2)", [task, skill], {
      code: "23505",
      constraint: "task_skills_pkey",
    });
  });

  it("rejects links with a missing developer, task or skill id", async () => {
    const skill = await insertSkill("Frontend");
    const developer = await insertDeveloper("Alice");
    const task = await insertTask("Page");
    await expectRejected("INSERT INTO developer_skills (developer_id, skill_id) VALUES (NULL, $1)", [skill], {
      code: "23502",
      column: "developer_id",
    });
    await expectRejected("INSERT INTO developer_skills (developer_id, skill_id) VALUES ($1, NULL)", [developer], {
      code: "23502",
      column: "skill_id",
    });
    await expectRejected("INSERT INTO task_skills (task_id, skill_id) VALUES (NULL, $1)", [skill], {
      code: "23502",
      column: "task_id",
    });
    await expectRejected("INSERT INTO task_skills (task_id, skill_id) VALUES ($1, NULL)", [task], {
      code: "23502",
      column: "skill_id",
    });
  });
});

describe("foreign keys", () => {
  it("rejects skill links to developers, tasks or skills that do not exist", async () => {
    const skill = await insertSkill("Frontend");
    const developer = await insertDeveloper("Alice");
    const task = await insertTask("Page");
    await expectRejected("INSERT INTO developer_skills (developer_id, skill_id) VALUES (999999, $1)", [skill], {
      code: "23503",
      constraint: "developer_skills_developer_id_fkey",
    });
    await expectRejected("INSERT INTO developer_skills (developer_id, skill_id) VALUES ($1, 999999)", [developer], {
      code: "23503",
      constraint: "developer_skills_skill_id_fkey",
    });
    await expectRejected("INSERT INTO task_skills (task_id, skill_id) VALUES (999999, $1)", [skill], {
      code: "23503",
      constraint: "task_skills_task_id_fkey",
    });
    await expectRejected("INSERT INTO task_skills (task_id, skill_id) VALUES ($1, 999999)", [task], {
      code: "23503",
      constraint: "task_skills_skill_id_fkey",
    });
  });

  it("rejects assigning a task to a developer that does not exist", async () => {
    await expectRejected("INSERT INTO tasks (title, assignee_id) VALUES ('Page', 999999)", [], {
      code: "23503",
      constraint: "tasks_assignee_id_fkey",
    });
    const task = await insertTask("API");
    await expectRejected("UPDATE tasks SET assignee_id = 999999 WHERE id = $1", [task], {
      code: "23503",
      constraint: "tasks_assignee_id_fkey",
    });
  });

  it("rejects changing the id of a skill that is still referenced", async () => {
    const skill = await insertSkill("Backend");
    await insertDeveloper("Bob", [skill]);
    await expectRejected("UPDATE skills SET id = id + 1000 WHERE id = $1", [skill], {
      code: "23503",
      constraint: "developer_skills_skill_id_fkey",
    });
  });
});

describe("unique, NOT NULL and length constraints", () => {
  it("rejects duplicate skill names and duplicate developer names", async () => {
    await insertSkill("Frontend");
    await insertDeveloper("Alice");
    await expectRejected("INSERT INTO skills (name) VALUES ('Frontend')", [], { code: "23505", constraint: "skills_name_key" });
    await expectRejected("INSERT INTO developers (name) VALUES ('Alice')", [], {
      code: "23505",
      constraint: "developers_name_key",
    });
  });

  it("rejects missing names and titles", async () => {
    await expectRejected("INSERT INTO skills (name) VALUES (NULL)", [], { code: "23502", column: "name", table: "skills" });
    await expectRejected("INSERT INTO developers (name) VALUES (NULL)", [], {
      code: "23502",
      column: "name",
      table: "developers",
    });
    await expectRejected("INSERT INTO tasks (title) VALUES (NULL)", [], { code: "23502", column: "title" });
  });

  it("accepts names and titles at their maximum length and rejects one character more", async () => {
    await insertSkill("s".repeat(50));
    await insertDeveloper("d".repeat(100));
    await insertTask("t".repeat(500));
    await expectRejected("INSERT INTO skills (name) VALUES ($1)", ["s".repeat(51)], { code: "22001" });
    await expectRejected("INSERT INTO developers (name) VALUES ($1)", ["d".repeat(101)], { code: "22001" });
    await expectRejected("INSERT INTO tasks (title) VALUES ($1)", ["t".repeat(501)], { code: "22001" });
  });

  it("counts length in characters, not bytes", async () => {
    await insertTask("任".repeat(500));
    await expectRejected("INSERT INTO tasks (title) VALUES ($1)", ["任".repeat(501)], { code: "22001" });
  });
});

describe("task title CHECK constraint", () => {
  it("accepts a one-character title and keeps surrounding spaces as written", async () => {
    await insertTask("x");
    const task = await insertTask("  Padded title  ");
    const stored = await one<{ title: string }>("SELECT title FROM tasks WHERE id = $1", [task]);
    expect(stored.title).toBe("  Padded title  ");
  });

  it("rejects empty and space-only titles", async () => {
    for (const title of ["", " ", "     "]) {
      await expectRejected("INSERT INTO tasks (title) VALUES ($1)", [title], { code: "23514", constraint: "tasks_title_check" });
    }
  });

  it("rejects a title changed to blank by an update", async () => {
    const task = await insertTask("Valid");
    await expectRejected("UPDATE tasks SET title = '   ' WHERE id = $1", [task], {
      code: "23514",
      constraint: "tasks_title_check",
    });
  });

  it("rejects titles made only of other whitespace such as tabs and newlines", async () => {
    for (const title of ["\t", "\n", " \t\r\n "]) {
      await expectRejected("INSERT INTO tasks (title) VALUES ($1)", [title], { code: "23514", constraint: "tasks_title_check" });
    }
  });
});

describe("blank names", () => {
  it("rejects empty or whitespace-only developer names", async () => {
    for (const name of ["", "   "]) {
      await expectRejected("INSERT INTO developers (name) VALUES ($1)", [name], { code: "23514" });
    }
  });

  it("rejects empty or whitespace-only skill names", async () => {
    for (const name of ["", "   "]) {
      await expectRejected("INSERT INTO skills (name) VALUES ($1)", [name], { code: "23514" });
    }
  });
});

describe("status enum and defaults", () => {
  it("defaults a new task to To-do", async () => {
    const task = await insertTask("New");
    expect((await one<{ status: string }>("SELECT status FROM tasks WHERE id = $1", [task])).status).toBe("To-do");
  });

  it("accepts every defined status", async () => {
    const task = await insertTask("Moves through statuses");
    for (const status of ["In Progress", "Done", "To-do"]) {
      await db.query("UPDATE tasks SET status = $1 WHERE id = $2", [status, task]);
      expect((await one<{ status: string }>("SELECT status FROM tasks WHERE id = $1", [task])).status).toBe(status);
    }
  });

  it("rejects unknown, wrongly cased or empty statuses", async () => {
    const task = await insertTask("Strict status");
    for (const status of ["Finished", "done", "To-Do", "in progress", ""]) {
      await expectRejected("UPDATE tasks SET status = $1 WHERE id = $2", [status, task], { code: "22P02" });
    }
  });

  it("rejects an explicit NULL status", async () => {
    await expectRejected("INSERT INTO tasks (title, status) VALUES ('Page', NULL)", [], { code: "23502", column: "status" });
  });
});

describe("skill source and skill descriptions", () => {
  it("defines exactly the two skill sources in order", async () => {
    const values = await rows<{ source: string }>("SELECT unnest(enum_range(NULL::skill_source))::text AS source");
    expect(values.map((row) => row.source)).toEqual(["user", "llm"]);
  });

  it("records a new task's skills as chosen by the user unless told otherwise", async () => {
    const id = await insertTask("Chosen by default");
    expect(await one("SELECT skill_source FROM tasks WHERE id = $1", [id])).toEqual({ skill_source: "user" });
    const { id: identified } = await one<{ id: number }>(
      "INSERT INTO tasks (title, skill_source) VALUES ('Identified', 'llm') RETURNING id",
    );
    expect(await one("SELECT skill_source FROM tasks WHERE id = $1", [identified])).toEqual({ skill_source: "llm" });
  });

  it("rejects unknown, wrongly cased and NULL skill sources", async () => {
    for (const source of ["fallback", "LLM", ""]) {
      await expectRejected("INSERT INTO tasks (title, skill_source) VALUES ('Bad source', $1)", [source], { code: "22P02" });
    }
    await expectRejected("INSERT INTO tasks (title, skill_source) VALUES ('No source', NULL)", [], {
      code: "23502",
      column: "skill_source",
    });
  });

  it("allows a skill without a description", async () => {
    const id = await insertSkill("Design");
    expect(await one("SELECT description FROM skills WHERE id = $1", [id])).toEqual({ description: null });
  });

  it("rejects blank descriptions and descriptions over 300 characters", async () => {
    for (const blank of ["", "   ", "\t\n"]) {
      await expectRejected("INSERT INTO skills (name, description) VALUES ('Blank', $1)", [blank], {
        code: "23514",
        constraint: "skills_description_check",
      });
    }
    await db.query("INSERT INTO skills (name, description) VALUES ('Longest', $1)", ["d".repeat(300)]);
    await expectRejected("INSERT INTO skills (name, description) VALUES ('Too long', $1)", ["d".repeat(301)], { code: "22001" });
  });
});

describe("delete behaviour", () => {
  it("deleting a developer removes their skill links and unassigns their tasks, keeping the tasks", async () => {
    const backend = await insertSkill("Backend");
    const bob = await insertDeveloper("Bob", [backend]);
    const task = await insertTask("API", { skillIds: [backend], assigneeId: bob });

    await db.query("DELETE FROM developers WHERE id = $1", [bob]);

    expect(await count("SELECT count(*) FROM developer_skills WHERE developer_id = $1", [bob])).toBe(0);
    const stored = await one<{ assignee_id: number | null }>("SELECT assignee_id FROM tasks WHERE id = $1", [task]);
    expect(stored.assignee_id).toBeNull();
    expect(await count("SELECT count(*) FROM task_skills WHERE task_id = $1", [task])).toBe(1);
    expect(await count("SELECT count(*) FROM skills WHERE id = $1", [backend])).toBe(1);
  });

  it("deleting a task removes its skill requirements but keeps skills and the assignee", async () => {
    const frontend = await insertSkill("Frontend");
    const alice = await insertDeveloper("Alice", [frontend]);
    const task = await insertTask("Page", { skillIds: [frontend], assigneeId: alice });

    await db.query("DELETE FROM tasks WHERE id = $1", [task]);

    expect(await count("SELECT count(*) FROM task_skills WHERE task_id = $1", [task])).toBe(0);
    expect(await count("SELECT count(*) FROM skills WHERE id = $1", [frontend])).toBe(1);
    expect(await count("SELECT count(*) FROM developers WHERE id = $1", [alice])).toBe(1);
  });

  it("deleting a skill no task requires removes it from developers, keeping the developers", async () => {
    const devops = await insertSkill("DevOps");
    const carol = await insertDeveloper("Carol", [devops]);

    await db.query("DELETE FROM skills WHERE id = $1", [devops]);

    expect(await count("SELECT count(*) FROM developer_skills WHERE skill_id = $1", [devops])).toBe(0);
    expect(await count("SELECT count(*) FROM developers WHERE id = $1", [carol])).toBe(1);
  });

  it("refuses to delete a skill that a task requires, and changes nothing", async () => {
    const backend = await insertSkill("Backend");
    const bob = await insertDeveloper("Bob", [backend]);
    const task = await insertTask("API", { skillIds: [backend] });

    await expectRejected("DELETE FROM skills WHERE id = $1", [backend], {
      code: "23503",
      constraint: "task_skills_skill_id_fkey",
      table: "task_skills",
    });

    expect(await count("SELECT count(*) FROM skills WHERE id = $1", [backend])).toBe(1);
    expect(await count("SELECT count(*) FROM developer_skills WHERE developer_id = $1", [bob])).toBe(1);
    expect(await count("SELECT count(*) FROM task_skills WHERE task_id = $1", [task])).toBe(1);
  });

  it("allows deleting the skill once no task requires it", async () => {
    const backend = await insertSkill("Backend");
    const task = await insertTask("API", { skillIds: [backend] });
    await db.query("DELETE FROM tasks WHERE id = $1", [task]);
    await db.query("DELETE FROM skills WHERE id = $1", [backend]);
    expect(await count("SELECT count(*) FROM skills WHERE id = $1", [backend])).toBe(0);
  });
});

describe("timestamps", () => {
  it("sets created_at and updated_at to the same time when a task is inserted", async () => {
    const { now } = await one<{ now: Date }>("SELECT now()");
    const task = await insertTask("Timed");
    const stored = await one<{ created_at: Date; updated_at: Date }>(
      "SELECT created_at, updated_at FROM tasks WHERE id = $1",
      [task],
    );
    expect(stored.created_at.getTime()).toBe(now.getTime());
    expect(stored.updated_at.getTime()).toBe(stored.created_at.getTime());
  });

  it("stores an absolute instant that does not depend on the session time zone", async () => {
    await db.query("SET LOCAL TIME ZONE 'Asia/Singapore'");
    const { id } = await one<{ id: number }>(
      "INSERT INTO tasks (title, created_at, updated_at) VALUES ('Zoned', '2026-12-09 09:00:00', '2026-12-09 09:00:00') RETURNING id",
    );
    await db.query("SET LOCAL TIME ZONE 'UTC'");
    const stored = await one<{ created_at: Date; utc: string }>(
      "SELECT created_at, to_char(created_at, 'YYYY-MM-DD HH24:MI') AS utc FROM tasks WHERE id = $1",
      [id],
    );
    expect(stored.created_at.toISOString()).toBe("2026-12-09T01:00:00.000Z");
    expect(stored.utc).toBe("2026-12-09 01:00");
  });

  it("rejects explicit NULL timestamps", async () => {
    await expectRejected("INSERT INTO tasks (title, created_at) VALUES ('Page', NULL)", [], { code: "23502", column: "created_at" });
    await expectRejected("INSERT INTO tasks (title, updated_at) VALUES ('Page', NULL)", [], { code: "23502", column: "updated_at" });
  });
});

describe("indexes serve the intended lookups", () => {
  it.each([
    ["skills held by a developer", "SELECT skill_id FROM developer_skills WHERE developer_id = 1", "developer_skills_pkey"],
    ["developers who have a skill", "SELECT developer_id FROM developer_skills WHERE skill_id = 1", "idx_developer_skills_skill_id"],
    ["skills a task requires", "SELECT skill_id FROM task_skills WHERE task_id = 1", "task_skills_pkey"],
    ["tasks that require a skill", "SELECT task_id FROM task_skills WHERE skill_id = 1", "idx_task_skills_skill_id"],
    ["tasks assigned to a developer", "SELECT id FROM tasks WHERE assignee_id = 1", "idx_tasks_assignee_id"],
    ["subtasks of a task", "SELECT id FROM tasks WHERE parent_id = 1", "idx_tasks_parent_id"],
    ["a skill by name", "SELECT id FROM skills WHERE name = 'Frontend'", "skills_name_key"],
    ["a developer by name", "SELECT id FROM developers WHERE name = 'Alice'", "developers_name_key"],
  ])("can look up %s with an index", async (_label, query, index) => {
    expect(await indexesUsedBy(query)).toContain(index);
  });
});

describe("behaviour the schema leaves to the application by design", () => {
  it("treats skill names that differ only in case as different skills", async () => {
    await insertSkill("Frontend");
    await insertSkill("frontend");
    expect(await count("SELECT count(*) FROM skills WHERE lower(name) = 'frontend'")).toBe(2);
  });

  it("does not change updated_at when a task is updated", async () => {
    const { id } = await one<{ id: number }>(
      "INSERT INTO tasks (title, created_at, updated_at) VALUES ('Old', '2000-01-01T00:00:00Z', '2000-01-01T00:00:00Z') RETURNING id",
    );
    await db.query("UPDATE tasks SET status = 'Done' WHERE id = $1", [id]);
    const stored = await one<{ updated_at: Date }>("SELECT updated_at FROM tasks WHERE id = $1", [id]);
    expect(stored.updated_at.toISOString()).toBe("2000-01-01T00:00:00.000Z");
  });

  it("accepts an updated_at earlier than created_at", async () => {
    const task = await insertTask("Time travel");
    await db.query("UPDATE tasks SET updated_at = created_at - interval '1 day' WHERE id = $1", [task]);
    expect(await count("SELECT count(*) FROM tasks WHERE id = $1 AND updated_at < created_at", [task])).toBe(1);
  });

  it("requires explicitly inserted ids to number a parent before its subtasks", async () => {
    await db.query("INSERT INTO tasks (id, title) VALUES (100, 'Parent')");
    await db.query("INSERT INTO tasks (id, title, parent_id) VALUES (101, 'Subtask', 100)");
    await expectRejected("INSERT INTO tasks (id, title, parent_id) VALUES (99, 'Earlier subtask', 100)", [], {
      code: "23514",
      constraint: "tasks_parent_precedes_child",
    });
  });

  it("lets an explicitly inserted id collide with the next generated id", async () => {
    const generated = await insertSkill("Frontend");
    await db.query("INSERT INTO skills (id, name) VALUES ($1, 'Backend')", [generated + 1]);
    await expectRejected("INSERT INTO skills (name) VALUES ('DevOps')", [], { code: "23505", constraint: "skills_pkey" });
  });
});