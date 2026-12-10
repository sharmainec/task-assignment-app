import { readFile } from "node:fs/promises";
import type { Express } from "express";
import pg from "pg";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { migrate } from "../../src/db/migrate.js";
import { createPool } from "../../src/db/pool.js";
import { createTestDatabase, type TestDatabase } from "../helpers/testDatabase.js";
import { findsNoSkills } from "../helpers/classifiers.js";

const seedSql = await readFile(new URL("../../migrations/002_seed_developers_and_skills.sql", import.meta.url), "utf8");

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

async function createTask(title: string, skills: string[]): Promise<number> {
  const response = await request(app)
    .post("/api/tasks")
    .send({ title, skillIds: skills.map((name) => ids[name]) });
  return response.body.id;
}

async function taskRow(id: number): Promise<{ status: string; assignee_id: number | null }> {
  const { rows } = await pool.query<{ status: string; assignee_id: number | null }>(
    "SELECT status, assignee_id FROM tasks WHERE id = $1",
    [id],
  );
  return rows[0]!;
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
  testDatabase = await createTestDatabase("api_tasks_update_test");
  const client = await testDatabase.connect();
  await migrate(client);
  await client.end();
  pool = createPool(testDatabase.url);
  app = createApp(pool, { classify: findsNoSkills });
  ids = await idsByName();
}, 30_000);

afterEach(async () => {
  await pool.query("DELETE FROM tasks");
  await pool.query("DELETE FROM developer_skills");
  await pool.query(seedSql);
});

afterAll(async () => {
  await pool?.end();
  await testDatabase?.drop();
}, 30_000);

describe("PATCH /api/tasks/:id assigning", () => {
  it("assigns a developer who has every required skill and moves updatedAt forward", async () => {
    const task = await createTask("Profile page", ["Frontend", "Backend"]);
    const { subtasks, ...before } = (await request(app).get(`/api/tasks/${task}`)).body;
    expect(subtasks).toEqual([]);

    const response = await patch(task, { assigneeId: ids["Carol"] });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      ...before,
      assignee: { id: ids["Carol"], name: "Carol" },
      updatedAt: expect.any(String),
    });
    expect(Date.parse(response.body.updatedAt)).toBeGreaterThan(Date.parse(before.updatedAt));
    expect(await taskRow(task)).toEqual({ status: "To-do", assignee_id: ids["Carol"] });
  });

  it("assigns anyone to a task that requires no skills", async () => {
    const task = await createTask("Write release notes", []);

    const response = await patch(task, { assigneeId: ids["Dave"] });

    expect(response.status).toBe(200);
    expect(response.body.assignee).toEqual({ id: ids["Dave"], name: "Dave" });
  });

  it("refuses a developer who lacks a required skill with SKILL_MISMATCH and changes nothing", async () => {
    const task = await createTask("Homepage", ["Frontend"]);

    const response = await patch(task, { assigneeId: ids["Bob"] });

    expect(response.status).toBe(422);
    expect(response.body.error).toEqual({
      code: "SKILL_MISMATCH",
      message: "The developer is missing required skills: Frontend",
      details: { missingSkills: ["Frontend"] },
    });
    expect(await taskRow(task)).toEqual({ status: "To-do", assignee_id: null });
  });

  it("lists every missing skill, sorted by name", async () => {
    const task = await createTask("Profile page", ["Frontend", "Backend"]);
    const { rows } = await pool.query<{ id: number }>("INSERT INTO developers (name) VALUES ('Erin') RETURNING id");

    const response = await patch(task, { assigneeId: rows[0]!.id });

    expect(response.status).toBe(422);
    expect(response.body.error.details).toEqual({ missingSkills: ["Backend", "Frontend"] });
    await pool.query("DELETE FROM developers WHERE name = 'Erin'");
  });

  it("refuses a developer that does not exist with UNKNOWN_DEVELOPER and changes nothing", async () => {
    const task = await createTask("Homepage", ["Frontend"]);

    const response = await patch(task, { assigneeId: 2147483647 });

    expect(response.status).toBe(422);
    expect(response.body.error).toEqual({ code: "UNKNOWN_DEVELOPER", message: "Developer 2147483647 does not exist" });
    expect(await taskRow(task)).toEqual({ status: "To-do", assignee_id: null });
  });

  it("unassigns a task when assigneeId is null", async () => {
    const task = await createTask("Homepage", ["Frontend"]);
    await patch(task, { assigneeId: ids["Alice"] });

    const response = await patch(task, { assigneeId: null });

    expect(response.status).toBe(200);
    expect(response.body.assignee).toBeNull();
    expect(await taskRow(task)).toEqual({ status: "To-do", assignee_id: null });
  });
});

describe("PATCH /api/tasks/:id changing status", () => {
  it.each(["In Progress", "Done", "To-do"])("sets the status to %s", async (status) => {
    const task = await createTask("Homepage", ["Frontend"]);
    await patch(task, { status: status === "To-do" ? "Done" : "To-do" });

    const response = await patch(task, { status });

    expect(response.status).toBe(200);
    expect(response.body.status).toBe(status);
    expect((await taskRow(task)).status).toBe(status);
  });

  it("keeps the assignee when only the status changes", async () => {
    const task = await createTask("Homepage", ["Frontend"]);
    await patch(task, { assigneeId: ids["Alice"] });

    const response = await patch(task, { status: "Done" });

    expect(response.body.assignee).toEqual({ id: ids["Alice"], name: "Alice" });
    expect(await taskRow(task)).toEqual({ status: "Done", assignee_id: ids["Alice"] });
  });

  it("changes only the status without waiting on the assignee's skill check", async () => {
    const task = await createTask("Homepage", ["Frontend"]);
    await patch(task, { assigneeId: ids["Alice"] });
    const holder = await testDatabase.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM developers WHERE id = $1 FOR NO KEY UPDATE", [ids["Alice"]]);

      const response = await Promise.race([
        patch(task, { status: "Done" }).then((result) => result.status),
        new Promise((resolve) => setTimeout(() => resolve("blocked"), 2_000)),
      ]);

      expect(response).toBe(200);
    } finally {
      await holder.query("ROLLBACK");
      await holder.end();
    }
  });

  it("assigns and changes status together", async () => {
    const task = await createTask("Homepage", ["Frontend"]);

    const response = await patch(task, { assigneeId: ids["Alice"], status: "In Progress" });

    expect(response.status).toBe(200);
    expect(await taskRow(task)).toEqual({ status: "In Progress", assignee_id: ids["Alice"] });
  });

  it("saves neither change when the assignment in the same request is refused", async () => {
    const task = await createTask("Homepage", ["Frontend"]);

    const response = await patch(task, { assigneeId: ids["Bob"], status: "Done" });

    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe("SKILL_MISMATCH");
    expect(await taskRow(task)).toEqual({ status: "To-do", assignee_id: null });
  });
});

describe("PATCH /api/tasks/:id invalid requests", () => {
  it.each([
    ["an empty body", {}, ""],
    ["a status that is not one of the three", { status: "done" }, "status"],
    ["an assigneeId that is not a positive whole number", { assigneeId: 0 }, "assigneeId"],
    ["an assigneeId given as text", { assigneeId: "1" }, "assigneeId"],
    ["a field that cannot be changed", { title: "Renamed" }, ""],
  ])("rejects %s with VALIDATION_ERROR", async (_case, body, path) => {
    const task = await createTask("Homepage", ["Frontend"]);

    const response = await patch(task, body);

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("VALIDATION_ERROR");
    expect(response.body.error.details.issues.map((issue: { path: string }) => issue.path)).toContain(path);
    expect(await taskRow(task)).toEqual({ status: "To-do", assignee_id: null });
  });

  it("returns NOT_FOUND for a task that does not exist", async () => {
    const response = await patch(2147483647, { status: "Done" });

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: { code: "NOT_FOUND", message: "Task 2147483647 does not exist" } });
  });

  it("returns VALIDATION_ERROR for a task id that is not a positive whole number", async () => {
    const response = await request(app).patch("/api/tasks/abc").send({ status: "Done" });

    expect(response.status).toBe(400);
    expect(response.body.error).toMatchObject({ code: "VALIDATION_ERROR", details: { issues: [{ path: "id" }] } });
  });
});

describe("PATCH /api/tasks/:id with concurrent changes", () => {
  it("refuses an assignment when another connection removes the skill before the assignment commits", async () => {
    const task = await createTask("Homepage", ["Frontend"]);
    const other = await testDatabase.connect();
    try {
      await other.query("BEGIN");
      await other.query("DELETE FROM developer_skills WHERE developer_id = $1 AND skill_id = $2", [
        ids["Alice"],
        ids["Frontend"],
      ]);
      await other.query("SET CONSTRAINTS ALL IMMEDIATE");

      const assignment = patch(task, { assigneeId: ids["Alice"] }).then((response) => response);
      await waitForLockWaiters(1);
      await other.query("COMMIT");

      const response = await assignment;
      expect(response.status).toBe(422);
      expect(response.body.error).toMatchObject({ code: "SKILL_MISMATCH", details: { missingSkills: ["Frontend"] } });
      expect(await taskRow(task)).toEqual({ status: "To-do", assignee_id: null });
    } finally {
      await other.end();
    }
  });

  it("assigns two tasks to the same developer at the same time", async () => {
    const homepage = await createTask("Homepage", ["Frontend"]);
    const profile = await createTask("Profile page", ["Frontend"]);
    const holder = await testDatabase.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM developers WHERE id = $1 FOR NO KEY UPDATE", [ids["Alice"]]);

      const first = patch(homepage, { assigneeId: ids["Alice"] }).then((response) => response.status);
      const second = patch(profile, { assigneeId: ids["Alice"] }).then((response) => response.status);
      await waitForLockWaiters(2);
      await holder.query("ROLLBACK");

      expect(await Promise.all([first, second])).toEqual([200, 200]);
      expect((await taskRow(homepage)).assignee_id).toBe(ids["Alice"]);
      expect((await taskRow(profile)).assignee_id).toBe(ids["Alice"]);
    } finally {
      await holder.end();
    }
  });

  it("enforces the skill rule even when the database default isolation level is REPEATABLE READ", async () => {
    await pool.query(`ALTER DATABASE "${testDatabase.name}" SET default_transaction_isolation = 'repeatable read'`);
    const repeatableReadPool = createPool(testDatabase.url);
    try {
      const { rows } = await repeatableReadPool.query<{ default_transaction_isolation: string }>(
        "SHOW default_transaction_isolation",
      );
      expect(rows[0]!.default_transaction_isolation).toBe("repeatable read");
      const repeatableReadApp = createApp(repeatableReadPool, { classify: findsNoSkills });
      const task = await createTask("Homepage", ["Frontend"]);

      const assigned = await request(repeatableReadApp).patch(`/api/tasks/${task}`).send({ assigneeId: ids["Alice"] });
      const refused = await request(repeatableReadApp).patch(`/api/tasks/${task}`).send({ assigneeId: ids["Bob"] });

      expect(assigned.status).toBe(200);
      expect(refused.status).toBe(422);
      expect(refused.body.error.code).toBe("SKILL_MISMATCH");
    } finally {
      await repeatableReadPool.end();
      await pool.query(`ALTER DATABASE "${testDatabase.name}" RESET default_transaction_isolation`);
    }
  });
});
