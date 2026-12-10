import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { migrate } from "../src/db/migrate.js";
import { createTestDatabase, type TestDatabase } from "./helpers/testDatabase.js";

const SUBTASKS_RULE = "task_done_requires_subtasks_done";
const PARENT_RULE = "subtask_reopen_requires_parent_not_done";

type Status = "To-do" | "In Progress" | "Done";

let testDatabase: TestDatabase;
let db: pg.Client;

async function insertTask(
  client: pg.Client,
  title: string,
  options: { parent?: number; status?: Status } = {},
): Promise<number> {
  const { rows } = await client.query<{ id: number }>(
    "INSERT INTO tasks (title, parent_id, status) VALUES ($1, $2, $3) RETURNING id",
    [title, options.parent ?? null, options.status ?? "To-do"],
  );
  return rows[0]!.id;
}

function setStatus(client: pg.Client, id: number, status: Status): Promise<pg.QueryResult> {
  return client.query("UPDATE tasks SET status = $2 WHERE id = $1", [id, status]);
}

async function statusOf(id: number): Promise<Status | undefined> {
  const { rows } = await db.query<{ status: Status }>("SELECT status FROM tasks WHERE id = $1", [id]);
  return rows[0]?.status;
}

function settle(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => error,
  );
}

async function rejection(work: () => Promise<unknown>): Promise<unknown> {
  await db.query("SAVEPOINT rejection");
  const outcome = await settle(work());
  await db.query(outcome ? "ROLLBACK TO SAVEPOINT rejection" : "RELEASE SAVEPOINT rejection");
  return outcome;
}

function expectSubtasksNotDone(outcome: unknown, subtaskIds: number[]): void {
  expect(outcome, "expected the change to be rejected").toBeInstanceOf(pg.DatabaseError);
  expect(outcome).toMatchObject({
    code: "23514",
    constraint: SUBTASKS_RULE,
    table: "tasks",
    detail: `subtask_ids=${subtaskIds.join(",")}`,
  });
}

function expectParentDone(outcome: unknown, parentId: number): void {
  expect(outcome, "expected the change to be rejected").toBeInstanceOf(pg.DatabaseError);
  expect(outcome).toMatchObject({ code: "23514", constraint: PARENT_RULE, table: "tasks", detail: `parent_id=${parentId}` });
}

async function brokenParents(): Promise<number> {
  const { rows } = await db.query<{ count: number }>(
    `SELECT count(*)::int AS count
     FROM tasks parent
     JOIN tasks child ON child.parent_id = parent.id
     WHERE parent.status = 'Done' AND child.status <> 'Done'`,
  );
  return rows[0]!.count;
}

beforeAll(async () => {
  testDatabase = await createTestDatabase("subtasks_test");
  db = await testDatabase.connect();
  await migrate(db);
}, 30_000);

afterAll(async () => {
  await db?.end();
  await testDatabase?.drop();
}, 30_000);

describe("within one transaction", () => {
  beforeEach(() => db.query("BEGIN"));
  afterEach(() => db.query("ROLLBACK"));

  describe("the parent link", () => {
    it("stores a root task with no parent and subtasks three levels deep", async () => {
      const root = await insertTask(db, "Launch");
      const design = await insertTask(db, "Design", { parent: root });
      const build = await insertTask(db, "Build", { parent: root });
      const api = await insertTask(db, "API", { parent: build });

      const { rows } = await db.query<{ id: number; parent_id: number | null }>(
        "SELECT id, parent_id FROM tasks ORDER BY id",
      );
      expect(rows).toEqual([
        { id: root, parent_id: null },
        { id: design, parent_id: root },
        { id: build, parent_id: root },
        { id: api, parent_id: build },
      ]);
    });

    it("rejects a parent that does not exist", async () => {
      const deleted = await insertTask(db, "Deleted");
      await db.query("DELETE FROM tasks WHERE id = $1", [deleted]);
      const outcome = await rejection(() => insertTask(db, "Orphan", { parent: deleted }));
      expect(outcome).toMatchObject({ code: "23503", constraint: "tasks_parent_id_fkey" });
    });

    it("rejects a task that is its own parent", async () => {
      const task = await insertTask(db, "Loop");
      const outcome = await rejection(() => db.query("UPDATE tasks SET parent_id = id WHERE id = $1", [task]));
      expect(outcome).toMatchObject({ code: "23514", constraint: "tasks_parent_precedes_child" });
    });

    it("rejects a cycle by refusing a parent newer than its child", async () => {
      const root = await insertTask(db, "Root");
      const child = await insertTask(db, "Child", { parent: root });
      const outcome = await rejection(() => db.query("UPDATE tasks SET parent_id = $2 WHERE id = $1", [root, child]));
      expect(outcome).toMatchObject({ code: "23514", constraint: "tasks_parent_precedes_child" });
    });

    it("deletes the whole subtree with its skill links when a parent is deleted", async () => {
      const root = await insertTask(db, "Root");
      const child = await insertTask(db, "Child", { parent: root });
      await insertTask(db, "Grandchild", { parent: child });
      const { rows: skills } = await db.query<{ id: number }>("SELECT id FROM skills WHERE name = 'Backend'");
      await db.query("INSERT INTO task_skills (task_id, skill_id) VALUES ($1, $2)", [child, skills[0]!.id]);
      await insertTask(db, "Unrelated");

      await db.query("DELETE FROM tasks WHERE id = $1", [root]);

      const { rows } = await db.query<{ title: string }>("SELECT title FROM tasks");
      expect(rows).toEqual([{ title: "Unrelated" }]);
      expect((await db.query("SELECT 1 FROM task_skills")).rows).toHaveLength(0);
    });

    it("applies the skill rule to a subtask on its own", async () => {
      const root = await insertTask(db, "Root");
      const child = await insertTask(db, "Child", { parent: root });
      const { rows: skills } = await db.query<{ id: number }>("SELECT id FROM skills WHERE name = 'Backend'");
      const { rows: developers } = await db.query<{ id: number; name: string }>(
        "SELECT id, name FROM developers WHERE name IN ('Alice', 'Bob')",
      );
      const id = Object.fromEntries(developers.map((row) => [row.name, row.id]));
      await db.query("INSERT INTO task_skills (task_id, skill_id) VALUES ($1, $2)", [child, skills[0]!.id]);

      await db.query("UPDATE tasks SET assignee_id = $2 WHERE id = $1", [child, id.Bob]);
      await db.query("SET CONSTRAINTS task_assignee_has_required_skills IMMEDIATE");
      const outcome = await rejection(async () => {
        await db.query("UPDATE tasks SET assignee_id = $2 WHERE id = $1", [child, id.Alice]);
        await db.query("SET CONSTRAINTS task_assignee_has_required_skills IMMEDIATE");
      });
      await db.query("SET CONSTRAINTS task_assignee_has_required_skills DEFERRED");

      expect(outcome).toMatchObject({ code: "23514", constraint: "task_assignee_has_required_skills" });
    });
  });

  describe("completing a task", () => {
    it("rejects Done while a direct subtask is unfinished and keeps the previous status", async () => {
      const root = await insertTask(db, "Root", { status: "In Progress" });
      const todo = await insertTask(db, "To do", { parent: root });
      const working = await insertTask(db, "Working", { parent: root, status: "In Progress" });
      await insertTask(db, "Finished", { parent: root, status: "Done" });

      expectSubtasksNotDone(await rejection(() => setStatus(db, root, "Done")), [todo, working]);
      expect(await statusOf(root)).toBe("In Progress");
    });

    it("allows Done once every subtask is Done", async () => {
      const root = await insertTask(db, "Root");
      const first = await insertTask(db, "First", { parent: root });
      const second = await insertTask(db, "Second", { parent: root });

      await setStatus(db, first, "Done");
      await setStatus(db, second, "Done");
      await setStatus(db, root, "Done");

      expect(await statusOf(root)).toBe("Done");
    });

    it("allows Done for a task with no subtasks", async () => {
      const task = await insertTask(db, "Alone");
      await setStatus(db, task, "Done");
      expect(await statusOf(task)).toBe("Done");
    });

    it("enforces the rule at every level, so a Done task has nothing unfinished below it", async () => {
      const root = await insertTask(db, "Root");
      const child = await insertTask(db, "Child", { parent: root });
      const grandchild = await insertTask(db, "Grandchild", { parent: child });

      expectSubtasksNotDone(await rejection(() => setStatus(db, child, "Done")), [grandchild]);
      expectSubtasksNotDone(await rejection(() => setStatus(db, root, "Done")), [child]);

      await setStatus(db, grandchild, "Done");
      await setStatus(db, child, "Done");
      await setStatus(db, root, "Done");
      expect(await brokenParents()).toBe(0);
    });

    it("checks after the whole statement, so one statement can complete a parent and its subtasks", async () => {
      const root = await insertTask(db, "Root");
      const child = await insertTask(db, "Child", { parent: root });

      await db.query("UPDATE tasks SET status = 'Done' WHERE id IN ($1, $2)", [root, child]);

      expect([await statusOf(root), await statusOf(child)]).toEqual(["Done", "Done"]);
    });

    it("never completes a parent automatically when its last subtask is Done", async () => {
      const root = await insertTask(db, "Root");
      const child = await insertTask(db, "Child", { parent: root });

      await setStatus(db, child, "Done");

      expect(await statusOf(root)).toBe("To-do");
    });
  });

  describe("subtasks of a Done task", () => {
    async function doneTree(): Promise<{ root: number; child: number }> {
      const root = await insertTask(db, "Root");
      const child = await insertTask(db, "Child", { parent: root, status: "Done" });
      await setStatus(db, root, "Done");
      return { root, child };
    }

    it.each(["To-do", "In Progress"] as const)("rejects reopening a subtask to %s and keeps it Done", async (status) => {
      const { root, child } = await doneTree();
      expectParentDone(await rejection(() => setStatus(db, child, status)), root);
      expect(await statusOf(child)).toBe("Done");
    });

    it("rejects adding an unfinished subtask", async () => {
      const { root } = await doneTree();
      expectParentDone(await rejection(() => insertTask(db, "Late", { parent: root })), root);
    });

    it("rejects moving an unfinished task under it", async () => {
      const { root } = await doneTree();
      const other = await insertTask(db, "Other");
      const outcome = await rejection(() => db.query("UPDATE tasks SET parent_id = $2 WHERE id = $1", [other, root]));
      expectParentDone(outcome, root);
    });

    it("allows reopening the parent first, then the subtask", async () => {
      const { root, child } = await doneTree();
      await setStatus(db, root, "In Progress");
      await setStatus(db, child, "To-do");
      expect([await statusOf(root), await statusOf(child)]).toEqual(["In Progress", "To-do"]);
    });

    it("allows adding a subtask that is already Done", async () => {
      const { root } = await doneTree();
      await insertTask(db, "Done already", { parent: root, status: "Done" });
      expect(await brokenParents()).toBe(0);
    });

    it("never reopens a parent automatically", async () => {
      const root = await insertTask(db, "Root", { status: "In Progress" });
      const child = await insertTask(db, "Child", { parent: root, status: "Done" });
      await setStatus(db, child, "To-do");
      expect(await statusOf(root)).toBe("In Progress");
    });
  });
});

describe("committed transactions", () => {
  let first: pg.Client;
  let second: pg.Client;

  beforeEach(async () => {
    [first, second] = await Promise.all([testDatabase.connect(), testDatabase.connect()]);
  });

  afterEach(async () => {
    await Promise.all([first.end(), second.end()]);
    await db.query("DELETE FROM tasks");
  });

  async function backendPid(client: pg.Client): Promise<number> {
    return (await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
  }

  async function waitForLockWait(pid: number): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt++) {
      const { rows } = await db.query("SELECT 1 FROM pg_stat_activity WHERE pid = $1 AND wait_event_type = 'Lock'", [pid]);
      if (rows.length) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`Backend ${pid} never waited for a lock`);
  }

  it("rejects reopening a subtask while its parent is being completed", async () => {
    const root = await insertTask(db, "Root");
    const child = await insertTask(db, "Child", { parent: root, status: "Done" });
    const secondPid = await backendPid(second);

    await first.query("BEGIN");
    await setStatus(first, root, "Done");
    await second.query("BEGIN");
    const reopening = settle(setStatus(second, child, "To-do"));
    await waitForLockWait(secondPid);
    await first.query("COMMIT");

    expectParentDone(await reopening, root);
    await second.query("ROLLBACK");
    expect(await brokenParents()).toBe(0);
  });

  it("rejects completing a parent while a subtask is being reopened", async () => {
    const root = await insertTask(db, "Root");
    const child = await insertTask(db, "Child", { parent: root, status: "Done" });
    const secondPid = await backendPid(second);

    await first.query("BEGIN");
    await setStatus(first, child, "In Progress");
    await second.query("BEGIN");
    const completing = settle(setStatus(second, root, "Done"));
    await waitForLockWait(secondPid);
    await first.query("COMMIT");

    expectSubtasksNotDone(await completing, [child]);
    await second.query("ROLLBACK");
    expect(await statusOf(root)).toBe("To-do");
  });

  it("rejects adding a subtask while its parent is being completed", async () => {
    const root = await insertTask(db, "Root");
    const secondPid = await backendPid(second);

    await first.query("BEGIN");
    await setStatus(first, root, "Done");
    await second.query("BEGIN");
    const adding = settle(insertTask(second, "Late", { parent: root }));
    await waitForLockWait(secondPid);
    await first.query("COMMIT");

    expectParentDone(await adding, root);
    await second.query("ROLLBACK");
    expect(await brokenParents()).toBe(0);
  });

  it("rejects completing a parent while a subtask is being added", async () => {
    const root = await insertTask(db, "Root");
    const secondPid = await backendPid(second);

    await first.query("BEGIN");
    const late = await insertTask(first, "Late", { parent: root });
    await second.query("BEGIN");
    const completing = settle(setStatus(second, root, "Done"));
    await waitForLockWait(secondPid);
    await first.query("COMMIT");

    expectSubtasksNotDone(await completing, [late]);
    await second.query("ROLLBACK");
    expect(await statusOf(root)).toBe("To-do");
  });

  it("lets two subtasks of one parent change at the same time without waiting", async () => {
    const root = await insertTask(db, "Root");
    const a = await insertTask(db, "A", { parent: root, status: "Done" });
    const b = await insertTask(db, "B", { parent: root, status: "Done" });

    await Promise.all([first.query("BEGIN"), second.query("BEGIN")]);
    await second.query("SET LOCAL lock_timeout = '2s'");
    await setStatus(first, a, "To-do");
    await setStatus(second, b, "In Progress");
    const commits = await Promise.all([settle(first.query("COMMIT")), settle(second.query("COMMIT"))]);

    expect(commits).toEqual([undefined, undefined]);
    expect([await statusOf(a), await statusOf(b)]).toEqual(["To-do", "In Progress"]);
  });

  describe("isolation levels other than READ COMMITTED", () => {
    it.each(["REPEATABLE READ", "SERIALIZABLE"])("refuses to complete a task at %s", async (level) => {
      const task = await insertTask(db, "Alone");

      await first.query(`BEGIN ISOLATION LEVEL ${level}`);
      const outcome = await settle(setStatus(first, task, "Done"));
      await first.query("ROLLBACK");

      expect(outcome).toMatchObject({ code: "0A000", constraint: SUBTASKS_RULE, table: "tasks" });
    });

    it.each(["REPEATABLE READ", "SERIALIZABLE"])("refuses to add a subtask at %s", async (level) => {
      const root = await insertTask(db, "Root");

      await first.query(`BEGIN ISOLATION LEVEL ${level}`);
      const outcome = await settle(insertTask(first, "Child", { parent: root }));
      await first.query("ROLLBACK");

      expect(outcome).toMatchObject({ code: "0A000", constraint: PARENT_RULE, table: "tasks" });
    });

    it("still commits a REPEATABLE READ transaction that creates a root task or starts work on it", async () => {
      await first.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      const task = await insertTask(first, "Root");
      await setStatus(first, task, "In Progress");
      await first.query("COMMIT");

      expect(await statusOf(task)).toBe("In Progress");
    });
  });
});
