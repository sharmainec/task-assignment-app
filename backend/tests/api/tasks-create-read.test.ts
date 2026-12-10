import type { Express } from "express";
import type pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { migrate } from "../../src/db/migrate.js";
import { createPool } from "../../src/db/pool.js";
import { createTestDatabase, type TestDatabase } from "../helpers/testDatabase.js";
import { findsNoSkills } from "../helpers/classifiers.js";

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

function skill(name: string): { id: number | undefined; name: string } {
  return { id: ids[name], name };
}

async function taskCount(): Promise<number> {
  const { rows } = await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM tasks");
  return rows[0]!.count;
}

async function requiredSkillIds(taskId: number): Promise<number[]> {
  const { rows } = await pool.query<{ skill_id: number }>(
    "SELECT skill_id FROM task_skills WHERE task_id = $1 ORDER BY skill_id",
    [taskId],
  );
  return rows.map((row) => row.skill_id);
}

beforeAll(async () => {
  testDatabase = await createTestDatabase("api_tasks_create_read_test");
  const client = await testDatabase.connect();
  await migrate(client);
  await client.end();
  pool = createPool(testDatabase.url);
  app = createApp(pool, { classify: findsNoSkills });
  ids = await idsByName();
}, 30_000);

afterAll(async () => {
  await pool?.end();
  await testDatabase?.drop();
}, 30_000);

describe("POST /api/tasks", () => {
  it("creates an unassigned To-do task with its required skills", async () => {
    const response = await request(app)
      .post("/api/tasks")
      .send({ title: "As a logged-in user, I want to update my profile", skillIds: [ids["Frontend"], ids["Backend"]] });

    expect(response.status).toBe(201);
    const task = response.body;
    expect(response.headers["location"]).toBe(`/api/tasks/${task.id}`);
    expect(task).toEqual({
      id: expect.any(Number),
      title: "As a logged-in user, I want to update my profile",
      status: "To-do",
      skills: [skill("Backend"), skill("Frontend")],
      assignee: null,
      parentId: null,
      skillSource: "user",
      createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
      updatedAt: task.createdAt,
      subtasks: [],
    });
    const { rows } = await pool.query("SELECT title, status, assignee_id, skill_source FROM tasks WHERE id = $1", [task.id]);
    expect(rows).toEqual([
      { title: "As a logged-in user, I want to update my profile", status: "To-do", assignee_id: null, skill_source: "user" },
    ]);
    expect(await requiredSkillIds(task.id)).toEqual([ids["Frontend"]!, ids["Backend"]!].sort((a, b) => a - b));
  });

  it.each([
    ["omitted", {}],
    ["empty", { skillIds: [] }],
  ])("treats skillIds %s as not chosen, and saves no skills when none are identified", async (_case, extra) => {
    const response = await request(app).post("/api/tasks").send({ title: "Write release notes", ...extra });

    expect(response.status).toBe(201);
    expect(response.body.skills).toEqual([]);
    expect(response.body.skillSource).toBe("llm");
    expect(await requiredSkillIds(response.body.id)).toEqual([]);
  });

  it("stores a repeated skill id once", async () => {
    const response = await request(app)
      .post("/api/tasks")
      .send({ title: "Homepage", skillIds: [ids["Frontend"], ids["Frontend"]] });

    expect(response.status).toBe(201);
    expect(response.body.skills).toEqual([skill("Frontend")]);
    expect(await requiredSkillIds(response.body.id)).toEqual([ids["Frontend"]]);
  });

  it("trims spaces around the title and accepts 500 characters after trimming", async () => {
    const title = "x".repeat(500);
    const response = await request(app).post("/api/tasks").send({ title: `  ${title}\n` });

    expect(response.status).toBe(201);
    expect(response.body.title).toBe(title);
  });

  it.each([
    ["a blank title", { title: "" }, "title"],
    ["a title of spaces, tabs and newlines", { title: " \t\n " }, "title"],
    ["a title of a character PostgreSQL treats as space", { title: "\u0085" }, "title"],
    ["a title over 500 characters", { title: "x".repeat(501) }, "title"],
    ["a title with a NUL character", { title: "a\u0000b" }, "title"],
    ["a missing title", {}, "title"],
    ["a title that is not a string", { title: 5 }, "title"],
    ["skillIds that is not an array", { title: "Homepage", skillIds: "1" }, "skillIds"],
    ["a skill id that is not a positive whole number", { title: "Homepage", skillIds: [0] }, "skillIds.0"],
    ["a skill id above the id range", { title: "Homepage", skillIds: [2147483648] }, "skillIds.0"],
    ["an assignee, which creation does not accept", { title: "Homepage", assigneeId: 1 }, ""],
    ["a status, which creation does not accept", { title: "Homepage", status: "Done" }, ""],
    ["a body that is an array", [{ title: "Homepage" }], ""],
  ])("rejects %s with VALIDATION_ERROR and creates nothing", async (_case, body, path) => {
    const before = await taskCount();

    const response = await request(app).post("/api/tasks").send(body);

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("VALIDATION_ERROR");
    expect(response.body.error.details.issues.map((issue: { path: string }) => issue.path)).toContain(path);
    expect(await taskCount()).toBe(before);
  });

  it("rejects a request with no body", async () => {
    const response = await request(app).post("/api/tasks");

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("rejects a skill that does not exist with UNKNOWN_SKILL and creates nothing", async () => {
    const before = await taskCount();

    const response = await request(app)
      .post("/api/tasks")
      .send({ title: "Homepage", skillIds: [ids["Frontend"], 2147483647] });

    expect(response.status).toBe(422);
    expect(response.body.error).toEqual({
      code: "UNKNOWN_SKILL",
      message: "Skill 2147483647 does not exist",
      details: { skillIds: [2147483647] },
    });
    expect(await taskCount()).toBe(before);
  });

  it("lists each unknown skill once when several do not exist", async () => {
    const response = await request(app)
      .post("/api/tasks")
      .send({ title: "Homepage", skillIds: [2147483646, ids["Backend"], 2147483647, 2147483646] });

    expect(response.status).toBe(422);
    expect(response.body.error).toEqual({
      code: "UNKNOWN_SKILL",
      message: "Skills 2147483646, 2147483647 do not exist",
      details: { skillIds: [2147483646, 2147483647] },
    });
  });

  it("keeps serving requests after more failed creations than the pool has connections", async () => {
    for (let attempt = 0; attempt < 12; attempt++) {
      const failed = await request(app).post("/api/tasks").send({ title: "Homepage", skillIds: [2147483647] });
      expect(failed.status).toBe(422);
    }

    const response = await request(app).post("/api/tasks").send({ title: "Homepage" });

    expect(response.status).toBe(201);
  }, 20_000);
});

describe("GET /api/tasks/:id", () => {
  it("returns the task exactly as it was created", async () => {
    const created = await request(app).post("/api/tasks").send({ title: "Audit logs", skillIds: [ids["Backend"]] });

    const response = await request(app).get(`/api/tasks/${created.body.id}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual(created.body);
  });

  it("includes the assignee's id and name", async () => {
    const created = await request(app).post("/api/tasks").send({ title: "Profile page", skillIds: [ids["Backend"]] });
    await pool.query("UPDATE tasks SET assignee_id = $1 WHERE id = $2", [ids["Carol"], created.body.id]);

    const response = await request(app).get(`/api/tasks/${created.body.id}`);

    expect(response.body.assignee).toEqual({ id: ids["Carol"], name: "Carol" });
  });

  it("returns NOT_FOUND for a task that does not exist", async () => {
    const response = await request(app).get("/api/tasks/2147483647");

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: { code: "NOT_FOUND", message: "Task 2147483647 does not exist" } });
  });

  it("returns VALIDATION_ERROR for an id that is not a positive whole number", async () => {
    const response = await request(app).get("/api/tasks/abc");

    expect(response.status).toBe(400);
    expect(response.body.error).toMatchObject({ code: "VALIDATION_ERROR", details: { issues: [{ path: "id" }] } });
  });
});

describe("GET /api/tasks", () => {
  it("lists every task in creation order, each with its skills and assignee", async () => {
    await pool.query("DELETE FROM tasks");
    const homepage = await request(app).post("/api/tasks").send({ title: "Homepage", skillIds: [ids["Frontend"]] });
    const audit = await request(app).post("/api/tasks").send({ title: "Audit logs", skillIds: [ids["Backend"]] });
    await pool.query("UPDATE tasks SET assignee_id = $1 WHERE id = $2", [ids["Bob"], audit.body.id]);

    const response = await request(app).get("/api/tasks");

    expect(response.status).toBe(200);
    const { subtasks: homepageSubtasks, ...homepageTask } = homepage.body;
    const { subtasks: auditSubtasks, ...auditTask } = audit.body;
    expect([homepageSubtasks, auditSubtasks]).toEqual([[], []]);
    expect(response.body).toEqual([homepageTask, { ...auditTask, assignee: { id: ids["Bob"], name: "Bob" } }]);
  });

  it("returns an empty list when there are no tasks", async () => {
    await pool.query("DELETE FROM tasks");

    const response = await request(app).get("/api/tasks");

    expect(response.status).toBe(200);
    expect(response.body).toEqual([]);
  });
});
