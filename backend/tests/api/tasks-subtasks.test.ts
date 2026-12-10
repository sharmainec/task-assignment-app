import type { Express } from "express";
import type pg from "pg";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { migrate } from "../../src/db/migrate.js";
import { createPool } from "../../src/db/pool.js";
import { createTestDatabase, type TestDatabase } from "../helpers/testDatabase.js";
import { findsNoSkills } from "../helpers/classifiers.js";

type TreeNode = { id: number; title: string; parentId: number | null; subtasks: TreeNode[] };
type DraftNode = { title: string; skillIds?: (number | undefined)[]; subtasks?: DraftNode[] };

let testDatabase: TestDatabase;
let pool: pg.Pool;
let app: Express;
let ids: Record<string, number>;

async function idsByName(): Promise<Record<string, number>> {
  const { rows } = await pool.query<{ id: number; name: string }>(
    "SELECT id, name FROM skills UNION ALL SELECT id, name FROM developers",
  );
  return Object.fromEntries(rows.map((row) => [row.name, row.id]));
}

async function taskCount(): Promise<number> {
  const { rows } = await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM tasks");
  return rows[0]!.count;
}

async function statusOf(id: number): Promise<string | undefined> {
  const { rows } = await pool.query<{ status: string }>("SELECT status FROM tasks WHERE id = $1", [id]);
  return rows[0]?.status;
}

function outline(node: TreeNode): unknown {
  return { title: node.title, subtasks: node.subtasks.map(outline) };
}

function chain(depth: number): DraftNode {
  let node: DraftNode = { title: `Level ${depth}` };
  for (let level = depth - 1; level >= 1; level--) node = { title: `Level ${level}`, subtasks: [node] };
  return node;
}

async function createTree(body: DraftNode): Promise<TreeNode> {
  const response = await request(app).post("/api/tasks").send(body);
  expect(response.status).toBe(201);
  return response.body as TreeNode;
}

function patch(id: number, body: object): request.Test {
  return request(app).patch(`/api/tasks/${id}`).send(body);
}

async function waitForLockWaiters(count: number): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const { rows } = await pool.query<{ waiting: number }>(
      "SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
    );
    if (rows[0]!.waiting >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Fewer than ${count} connections waited for a lock`);
}

beforeAll(async () => {
  testDatabase = await createTestDatabase("api_tasks_subtasks_test");
  const client = await testDatabase.connect();
  await migrate(client);
  await client.end();
  pool = createPool(testDatabase.url);
  app = createApp(pool, { classify: findsNoSkills });
  ids = await idsByName();
}, 30_000);

afterEach(async () => {
  await pool.query("DELETE FROM tasks");
});

afterAll(async () => {
  await pool?.end();
  await testDatabase?.drop();
}, 30_000);

describe("POST /api/tasks with subtasks", () => {
  it("creates a task, its subtasks and theirs in one request, each with its own skills", async () => {
    const response = await request(app)
      .post("/api/tasks")
      .send({
        title: "Launch the profile page",
        skillIds: [ids["Frontend"]],
        subtasks: [
          { title: "Design the form" },
          {
            title: "Build the API",
            skillIds: [ids["Backend"]],
            subtasks: [{ title: "Write the query", skillIds: [ids["Backend"], ids["Frontend"]] }, { title: "Add tests" }],
          },
        ],
      });

    expect(response.status).toBe(201);
    const root = response.body as TreeNode & { skills: { name: string }[]; status: string; assignee: null };
    expect(response.headers["location"]).toBe(`/api/tasks/${root.id}`);
    expect(outline(root)).toEqual({
      title: "Launch the profile page",
      subtasks: [
        { title: "Design the form", subtasks: [] },
        {
          title: "Build the API",
          subtasks: [
            { title: "Write the query", subtasks: [] },
            { title: "Add tests", subtasks: [] },
          ],
        },
      ],
    });

    const [design, build] = root.subtasks as [TreeNode, TreeNode];
    const [query] = build.subtasks as [TreeNode];
    expect([root.parentId, design.parentId, build.parentId, query.parentId]).toEqual([null, root.id, root.id, build.id]);
    expect(build.subtasks[1]).toMatchObject({ status: "To-do", assignee: null, skills: [], subtasks: [] });
    expect((query as unknown as { skills: { name: string }[] }).skills.map((skill) => skill.name)).toEqual([
      "Backend",
      "Frontend",
    ]);

    const { rows } = await pool.query("SELECT title, parent_id, status, assignee_id FROM tasks ORDER BY id");
    expect(rows).toEqual([
      { title: "Launch the profile page", parent_id: null, status: "To-do", assignee_id: null },
      { title: "Design the form", parent_id: root.id, status: "To-do", assignee_id: null },
      { title: "Build the API", parent_id: root.id, status: "To-do", assignee_id: null },
      { title: "Write the query", parent_id: build.id, status: "To-do", assignee_id: null },
      { title: "Add tests", parent_id: build.id, status: "To-do", assignee_id: null },
    ]);
  });

  it(`accepts subtasks nested 10 levels deep`, async () => {
    const root = await createTree(chain(10));
    expect(await taskCount()).toBe(10);
    let node = root;
    while (node.subtasks[0]) node = node.subtasks[0];
    expect(node.title).toBe("Level 10");
  });

  it("accepts 100 tasks in one request", async () => {
    await createTree({ title: "Root", subtasks: Array.from({ length: 99 }, (_, index) => ({ title: `Subtask ${index + 1}` })) });
    expect(await taskCount()).toBe(100);
  });

  it("accepts the largest tree the limits allow, with every title written as JSON escapes", async () => {
    const title = "\\u5b57".repeat(500);
    const task = `{"title":"${title}","skillIds":[${ids.Frontend},${ids.Backend}]}`;
    const body = `{"title":"${title}","skillIds":[${ids.Frontend},${ids.Backend}],"subtasks":[${Array(99).fill(task).join(",")}]}`;
    expect(Buffer.byteLength(body)).toBeGreaterThan(300_000);

    const response = await request(app).post("/api/tasks").set("Content-Type", "application/json").send(body);

    expect(response.status).toBe(201);
    const { rows } = await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM tasks WHERE title = $1", ["字".repeat(500)]);
    expect(rows[0]!.count).toBe(100);
  });

  it.each([
    [
      "a blank title on a deep subtask",
      { title: "Root", subtasks: [{ title: "Child", subtasks: [{ title: "Fine" }, { title: "   " }] }] },
      "subtasks.0.subtasks.1.title",
    ],
    ["subtasks that are not a list", { title: "Root", subtasks: { title: "Child" } }, "subtasks"],
    ["a subtask with an unknown field", { title: "Root", subtasks: [{ title: "Child", assigneeId: 1 }] }, "subtasks.0"],
    ["a subtask with an invalid skill id", { title: "Root", subtasks: [{ title: "Child", skillIds: ["1"] }] }, "subtasks.0.skillIds.0"],
    ["subtasks nested 11 levels deep", chain(11), `${"subtasks.0.".repeat(9)}subtasks`],
    [
      "101 tasks in one request",
      { title: "Root", subtasks: Array.from({ length: 100 }, (_, index) => ({ title: `Subtask ${index + 1}` })) },
      "subtasks",
    ],
  ])("rejects %s with VALIDATION_ERROR and creates nothing", async (_case, body, path) => {
    const response = await request(app).post("/api/tasks").send(body);

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("VALIDATION_ERROR");
    expect(response.body.error.details.issues.map((issue: { path: string }) => issue.path)).toContain(path);
    expect(await taskCount()).toBe(0);
  });

  it("rejects an unknown skill on a deep subtask with UNKNOWN_SKILL and creates none of the tree", async () => {
    const response = await request(app)
      .post("/api/tasks")
      .send({
        title: "Root",
        skillIds: [ids["Frontend"]],
        subtasks: [{ title: "Child", subtasks: [{ title: "Grandchild", skillIds: [ids["Backend"], 999_999] }] }],
      });

    expect(response.status).toBe(422);
    expect(response.body.error).toEqual({
      code: "UNKNOWN_SKILL",
      message: "Skill 999999 does not exist",
      details: { skillIds: [999_999] },
    });
    expect(await taskCount()).toBe(0);
    const { rows } = await pool.query("SELECT 1 FROM task_skills");
    expect(rows).toHaveLength(0);
  });

  it("lists each unknown skill once across the whole tree", async () => {
    const response = await request(app)
      .post("/api/tasks")
      .send({ title: "Root", skillIds: [999_998], subtasks: [{ title: "Child", skillIds: [999_999, 999_998] }] });

    expect(response.status).toBe(422);
    expect(response.body.error.details).toEqual({ skillIds: [999_998, 999_999] });
  });
});

describe("reading tasks with subtasks", () => {
  it("returns a task with its whole subtree from GET /api/tasks/:id, and a subtask with its own", async () => {
    const created = await createTree({ title: "Root", subtasks: [{ title: "Child", subtasks: [{ title: "Grandchild" }] }] });
    await createTree({ title: "Unrelated" });

    const root = await request(app).get(`/api/tasks/${created.id}`);
    const child = await request(app).get(`/api/tasks/${created.subtasks[0]!.id}`);

    expect(root.status).toBe(200);
    expect(root.body).toEqual(created);
    expect(outline(child.body as TreeNode)).toEqual({ title: "Child", subtasks: [{ title: "Grandchild", subtasks: [] }] });
    expect(child.body.parentId).toBe(created.id);
  });

  it("lists every task flat in creation order with its parentId from GET /api/tasks", async () => {
    const root = await createTree({ title: "Root", subtasks: [{ title: "Child", subtasks: [{ title: "Grandchild" }] }] });
    const child = root.subtasks[0]!;

    const response = await request(app).get("/api/tasks");

    expect(response.status).toBe(200);
    expect(response.body.map((task: TreeNode) => [task.title, task.parentId, "subtasks" in task])).toEqual([
      ["Root", null, false],
      ["Child", root.id, false],
      ["Grandchild", child.id, false],
    ]);
  });
});

describe("PATCH /api/tasks/:id with subtasks", () => {
  it("refuses Done while subtasks are unfinished with SUBTASKS_NOT_DONE and changes nothing", async () => {
    const root = await createTree({ title: "Root", subtasks: [{ title: "First" }, { title: "Second" }, { title: "Third" }] });
    const [first, second, third] = root.subtasks as [TreeNode, TreeNode, TreeNode];
    await patch(second.id, { status: "Done" });
    await patch(third.id, { status: "In Progress" });

    const response = await patch(root.id, { status: "Done" });

    expect(response.status).toBe(422);
    expect(response.body.error).toEqual({
      code: "SUBTASKS_NOT_DONE",
      message: `Every subtask must be Done first. Not Done: ${first.id}, ${third.id}`,
      details: { subtaskIds: [first.id, third.id] },
    });
    expect(await statusOf(root.id)).toBe("To-do");
  });

  it("completes a three-level tree from the bottom up", async () => {
    const root = await createTree({ title: "Root", subtasks: [{ title: "Child", subtasks: [{ title: "Grandchild" }] }] });
    const child = root.subtasks[0]!;
    const grandchild = child.subtasks[0]!;

    expect((await patch(child.id, { status: "Done" })).body.error.details).toEqual({ subtaskIds: [grandchild.id] });
    expect((await patch(grandchild.id, { status: "Done" })).status).toBe(200);
    expect((await patch(child.id, { status: "Done" })).status).toBe(200);
    const response = await patch(root.id, { status: "Done" });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ id: root.id, status: "Done", parentId: null });
    expect(response.body).not.toHaveProperty("subtasks");
  });

  it("refuses to reopen a subtask of a Done task with PARENT_TASK_DONE until the parent is reopened", async () => {
    const root = await createTree({ title: "Root", subtasks: [{ title: "Child" }] });
    const child = root.subtasks[0]!;
    await patch(child.id, { status: "Done" });
    await patch(root.id, { status: "Done" });

    const refused = await patch(child.id, { status: "To-do" });

    expect(refused.status).toBe(422);
    expect(refused.body.error).toEqual({
      code: "PARENT_TASK_DONE",
      message: `The parent task ${root.id} is Done. Reopen it first.`,
      details: { parentId: root.id },
    });
    expect(await statusOf(child.id)).toBe("Done");

    expect((await patch(root.id, { status: "In Progress" })).status).toBe(200);
    expect((await patch(child.id, { status: "To-do" })).status).toBe(200);
  });

  it("assigns a subtask by its own required skills, not its parent's", async () => {
    const root = await createTree({
      title: "Root",
      skillIds: [ids["Frontend"]],
      subtasks: [{ title: "Child", skillIds: [ids["Backend"]] }],
    });
    const child = root.subtasks[0]!;

    const refused = await patch(child.id, { assigneeId: ids["Alice"] });
    const allowed = await patch(child.id, { assigneeId: ids["Bob"] });

    expect(refused.status).toBe(422);
    expect(refused.body.error).toMatchObject({ code: "SKILL_MISMATCH", details: { missingSkills: ["Backend"] } });
    expect(allowed.status).toBe(200);
    expect(allowed.body.assignee).toEqual({ id: ids["Bob"], name: "Bob" });
  });

  it("refuses to complete a parent when another connection reopens a subtask while the request waits", async () => {
    const root = await createTree({ title: "Root", subtasks: [{ title: "Child" }] });
    const child = root.subtasks[0]!;
    await patch(child.id, { status: "Done" });

    const other = await pool.connect();
    try {
      await other.query("BEGIN");
      await other.query("UPDATE tasks SET status = 'In Progress' WHERE id = $1", [child.id]);
      const completing = patch(root.id, { status: "Done" }).then((response) => response);
      await waitForLockWaiters(1);
      await other.query("COMMIT");

      const response = await completing;
      expect(response.status).toBe(422);
      expect(response.body.error).toMatchObject({ code: "SUBTASKS_NOT_DONE", details: { subtaskIds: [child.id] } });
    } finally {
      other.release();
    }
    expect(await statusOf(root.id)).toBe("To-do");
  });
});
